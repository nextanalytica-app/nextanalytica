/**
 * The self-host's capture: the Worker's own `fetch` (index.ts) under node:http, unchanged, so a customer's server
 * captures through the code path our cloud runs. What Cloudflare does around the Worker is done here: its asset layer
 * (`preWorker`, and `fileAssets` for the `ASSETS` binding), `cf-connecting-ip` set from the proxy's header only, and
 * `waitUntil` tracked so deliveries finish before the process stops. Node only: nothing in index.ts imports it.
 */
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { join, resolve, sep } from "node:path";
import worker, { type Env } from "./index";
import type { Assets } from "./assets";

/** The header the proxy (Caddy, infra/docker/Caddyfile.selfhost) overwrites with the address it saw. */
export const CLIENT_IP_HEADER = "x-na-client-ip";

export type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const typeOf = (path: string) =>
  path.endsWith(".js") ? "text/javascript; charset=utf-8" : path.endsWith(".json") ? "application/json" : "application/octet-stream";

/**
 * Cloudflare's assets binding over a folder: a file by the request's path, with a strong ETag (computed once per file;
 * dist doesn't change while the process runs) and a 304 on a matching `If-None-Match`. `_headers` isn't served, nor
 * anything outside the folder.
 */
export function fileAssets(dir: string): Assets {
  const root = resolve(dir);
  const files = new Map<string, { body: Buffer; etag: string }>();
  const notFound = () => new Response("Not found", { status: 404 });
  return {
    async fetch(req) {
      if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
      let path: string;
      try { path = decodeURIComponent(new URL(req.url).pathname); } catch { return notFound(); }
      if (path === "/_headers" || path.split(/[/\\]/).includes("..") || path.includes("\0")) return notFound();
      const file = join(root, path);
      if (!file.startsWith(root + sep)) return notFound();
      let f = files.get(file);
      if (!f) {
        if (!(await stat(file).catch(() => null))?.isFile()) return notFound();
        const body = await readFile(file);
        f = { body, etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"` };
        files.set(file, f);
      }
      const inm = req.headers.get("if-none-match");
      if (inm === f.etag || inm === `W/${f.etag}`) return new Response(null, { status: 304, headers: { etag: f.etag } });
      return new Response(req.method === "HEAD" ? null : f.body, { headers: { etag: f.etag, "content-type": typeOf(path) } });
    },
  };
}

/** The paths Cloudflare's asset layer answers before the Worker (not in wrangler.toml's `run_worker_first`). */
const SERVED_FIRST = /^\/(q\.js|q\/[A-Za-z-]{2,10}\.js|manifest\.json)$/;
const binders = new Map<string, Assets>();

/**
 * What Cloudflare's asset layer answers before the Worker runs, with the headers release.mjs's `_headers` gives (an
 * asset without its own `Cache-Control` gets Cloudflare's default). Null for any other path, or for a file dist doesn't
 * have: Cloudflare hands that request to the Worker too.
 */
export async function preWorker(req: Request, dir: string): Promise<Response | null> {
  const path = new URL(req.url).pathname;
  if ((req.method !== "GET" && req.method !== "HEAD") || !SERVED_FIRST.test(path)) return null;
  let assets = binders.get(dir);
  if (!assets) { assets = fileAssets(dir); binders.set(dir, assets); }
  const r = await assets.fetch(req);
  if (r.status === 404) return null;
  const headers = new Headers(r.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("x-content-type-options", "nosniff");
  headers.set("cache-control", path === "/manifest.json" ? "public, max-age=60" : "public, max-age=0, must-revalidate");
  return new Response(r.body, { status: r.status, headers });
}

/** Hop-by-hop headers: they describe this connection, not the request, and Cloudflare doesn't pass them on either. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);
const HOST = /^[\w.-]+(:\d+)?$/;

/** An IPv4 address as Cloudflare gives it: Node's dual-stack socket says `::ffff:203.0.113.9`. */
const unmapped = (ip: string | undefined) => (ip?.toLowerCase().startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip);

/** The Web request the Worker sees: the client's address only from the proxy's header, else the socket's peer. */
function toRequest(req: IncomingMessage): Request {
  const host = HOST.test(req.headers.host ?? "") ? req.headers.host! : "capture";
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || HOP.has(k) || k === "cf-connecting-ip" || k === CLIENT_IP_HEADER) continue;
    for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
  }
  // Fail closed: a value that isn't one address (empty, a list) never stands in for the sender's.
  const proxied = req.headers[CLIENT_IP_HEADER];
  const ip = unmapped(typeof proxied === "string" && isIP(proxied) ? proxied : req.socket.remoteAddress);
  if (ip) headers.set("cf-connecting-ip", ip);
  const method = req.method ?? "GET";
  if (method === "GET" || method === "HEAD") return new Request(`https://${host}${req.url}`, { method, headers });
  // Streamed, not buffered: the Worker's own readCapped caps it, and a chunk is read only when the Worker asks. Built
  // from the request's iterator rather than Readable.toWeb, whose Node stream type isn't the Workers' ReadableStream.
  // The iterator is made on the first read only (and no chunk is pulled ahead): a body the Worker never reads is left
  // untouched, and Node discards it. A body not all arrived by the answer closes its connection (captureServer).
  let chunks: AsyncIterator<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) { const { done, value } = await (chunks ??= req[Symbol.asyncIterator]()).next(); if (done) c.close(); else c.enqueue(value); },
    async cancel() { await chunks?.return?.(); },
  }, { highWaterMark: 0 });
  // Node's fetch needs `duplex` for a stream body, a field the Workers types don't name (their runtime doesn't need
  // it), so the init is built apart from the call.
  const init = { method, headers, body, duplex: "half" as const };
  return new Request(`https://${host}${req.url}`, init);
}

async function send(res: ServerResponse, method: string | undefined, r: Response) {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => { if (!HOP.has(k) && k !== "set-cookie" && k !== "content-length") headers[k] = v; });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  if (method === "HEAD" || r.status === 204 || r.status === 304) {
    await r.body?.cancel();
    res.writeHead(r.status, headers).end();
    return;
  }
  // The bytes as the handler made them: a z/ copy goes out still Brotli or gzip, nothing compresses it again.
  const body = Buffer.from(await r.arrayBuffer());
  res.writeHead(r.status, { ...headers, "content-length": String(body.length) }).end(body);
}

/**
 * The capture server: `preWorker` first, else the handler (the Worker's `fetch`). `pending()` counts the `waitUntil`
 * promises not yet settled; `drain(ms)` waits for them, at most `ms`.
 */
export function captureServer(o: { env: Env; dist: string; handler?: Handler }): { server: Server; pending(): number; drain(ms: number): Promise<void> } {
  const handler: Handler = o.handler ?? ((req, env, ctx) => worker.fetch(req, env, ctx));
  const pending = new Set<Promise<void>>();
  // The two calls the Worker makes on its context; the rest of Cloudflare's ExecutionContext has no meaning here.
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      const t: Promise<void> = Promise.resolve(p)
        .then(() => undefined, (e: unknown) => { console.error(JSON.stringify({ level: "error", msg: "capture: waitUntil failed", error: e instanceof Error ? e.message : String(e) })); })
        .finally(() => { pending.delete(t); });
      pending.add(t);
    },
    passThroughOnException() {},
  } as unknown as ExecutionContext;

  const server = createServer(async (req, res) => {
    try {
      if (!req.url?.startsWith("/")) { res.writeHead(400).end(); return; }
      const request = toRequest(req);
      const r = (await preWorker(request, o.dist)) ?? (await handler(request, o.env, ctx));
      // A body not all here when we answer (readCapped's 413, or one still arriving): once the iterator exists Node won't
      // drain the rest, so the connection closes after the answer. A turn of the event loop first lets the parser take
      // body bytes that came in the same packet as the headers, so a small unread body keeps its connection.
      if (!req.complete) {
        await new Promise((r) => setImmediate(r));
        if (!req.complete) res.shouldKeepAlive = false;
      }
      await send(res, req.method, r);
    } catch (e) {
      console.error(JSON.stringify({ level: "error", msg: "capture: unexpected error", error: e instanceof Error ? e.message : String(e) }));
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    }
  });
  return {
    server,
    pending: () => pending.size,
    async drain(ms) {
      const end = Date.now() + ms;
      while (pending.size && Date.now() < end) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([Promise.allSettled([...pending]), new Promise((r) => { timer = setTimeout(r, end - Date.now()); })]);
        clearTimeout(timer);
      }
    },
  };
}

type Capture = ReturnType<typeof captureServer>;

/**
 * A stop: the server closes and the requests in flight finish (at most `ms.close`), so a handler that hasn't called
 * `waitUntil` yet isn't cut off; then their deliveries drain (at most `ms.drain`); what is left is logged, never lost
 * silently; then `end` (the pool).
 */
export async function stopCapture(c: Capture, end: () => Promise<void>, ms = { close: 10_000, drain: 30_000 }): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  // close() ends only the connections idle at that moment; a keep-alive one busy then goes idle after its answer.
  const idle = setInterval(() => c.server.closeIdleConnections(), 100);
  try {
    await Promise.race([new Promise<void>((r) => c.server.close(() => r())), new Promise<void>((r) => { timer = setTimeout(r, ms.close); })]);
  } finally {
    clearTimeout(timer);
    clearInterval(idle);
  }
  await c.drain(ms.drain);
  const n = c.pending();
  if (n) console.error(JSON.stringify({ level: "error", msg: `capture stopped with ${n} deliveries unfinished` }));
  await end();
}

/**
 * Cloudflare ends a `waitUntil` 30 s after the answer; Node never does, and the Worker's Kafka REST post and verify
 * report carry no time limit of their own. A call without a signal gets one here; a call with its own keeps it.
 */
export function timedFetch(f: typeof fetch, ms: number): typeof fetch {
  return (input, init) => (init?.signal ? f(input, init) : f(input, { ...init, signal: AbortSignal.timeout(ms) }));
}

/**
 * The Worker's bindings from the service's settings, or the name of the first required one that is missing. Without
 * rate-limit bindings (the Worker's in-memory ceilings apply), mail or `cf`; the operator's block lists when set.
 */
export function captureEnv(vars: Record<string, string | undefined>, kv: (connectionString: string) => KVNamespace, dist: string): Env | string {
  for (const k of ["PG_GLOBAL_URL", "KAFKA_REST_URL"]) if (!vars[k]) return k;
  return {
    ASSETS: fileAssets(dist), KEYS: kv(vars.PG_GLOBAL_URL!), KAFKA_REST_URL: vars.KAFKA_REST_URL!, TOPIC: vars.TOPIC ?? "events",
    VERIFY_URL: vars.VERIFY_URL, VERIFY_TOKEN: vars.VERIFY_TOKEN, ADMIN_TOKEN: vars.ADMIN_TOKEN,
    ...(vars.BLOCKED_NETS ? { BLOCKED_NETS: vars.BLOCKED_NETS } : {}), ...(vars.BLOCKED_KEYS ? { BLOCKED_KEYS: vars.BLOCKED_KEYS } : {}),
  };
}
