import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ALIAS_CACHE } from "../../../packages/tracker/served.mjs";
import type { Env } from "../src/index";
import { readCapped } from "../src/guard";
import { captureEnv, captureServer, fileAssets, stopCapture, timedFetch, type Handler } from "../src/node";

/**
 * The capture adapter: the Worker's own fetch handler under node:http, with the files Cloudflare's asset layer serves
 * before the Worker runs, the client's address from the proxy's header only, and deliveries drained before it stops.
 */
const dist = mkdtempSync(join(tmpdir(), "na-capture-"));
const plain = "/*t*/ console.log(1)";
mkdirSync(join(dist, "z"));
mkdirSync(join(dist, "q"));
writeFileSync(join(dist, "t.js"), plain);
writeFileSync(join(dist, "z/t.js.br"), brotliCompressSync(plain));
writeFileSync(join(dist, "z/t.js.gz"), gzipSync(plain, { level: 9 }));
writeFileSync(join(dist, "q.js"), "/*q*/");
writeFileSync(join(dist, "q/en.js"), "/*en*/");
writeFileSync(join(dist, "manifest.json"), "{}");
writeFileSync(join(dist, "_headers"), "/*\n  X-Content-Type-Options: nosniff\n");
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const store = new Map<string, string>();
const KEYS = {
  async get(k: string, type?: string) { const v = store.get(k) ?? null; return v !== null && type === "json" ? JSON.parse(v) : v; },
  async put(k: string, v: string) { store.set(k, v); },
  async delete(k: string) { store.delete(k); },
} as unknown as KVNamespace;
const env: Env = { ASSETS: fileAssets(dist), KEYS, KAFKA_REST_URL: "http://127.0.0.1:9" };

const servers: Server[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r)))); });
async function start(o: { handler?: Handler; dist?: string } = {}) {
  const c = captureServer({ env: o.dist ? { ...env, ASSETS: fileAssets(o.dist) } : env, dist: o.dist ?? dist, handler: o.handler });
  servers.push(c.server);
  await new Promise<void>((r) => c.server.listen(0, "127.0.0.1", r));
  return { ...c, port: (c.server.address() as AddressInfo).port };
}
/** Raw bytes, with node:http: fetch would decode the Brotli. */
function call(port: number, path: string, o: { method?: string; headers?: Record<string, string>; body?: Buffer; agent?: Agent } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers: o.headers, agent: o.agent }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end(o.body);
  });
}

describe("captureServer", () => {
  it("serves the tracker's files as Cloudflare does", async () => {
    const { port } = await start();
    const br = await call(port, "/t.js", { headers: { "accept-encoding": "br" } });
    expect(br.status).toBe(200);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.body.equals(readFileSync(join(dist, "z/t.js.br")))).toBe(true);
    expect(br.headers["cache-control"]).toBe(ALIAS_CACHE);
    const etag = br.headers.etag;
    expect(etag).toMatch(/^"[\w-]{27}"$/);
    const again = await call(port, "/t.js", { headers: { "accept-encoding": "br", "if-none-match": etag! } });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);

    const q = await call(port, "/q.js");
    expect(q.status).toBe(200);
    expect(q.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(q.headers["cache-control"]).toBe("public, max-age=0, must-revalidate");
    expect(q.headers["access-control-allow-origin"]).toBe("*");
    expect(q.headers["x-content-type-options"]).toBe("nosniff");
    expect(q.body.toString()).toBe("/*q*/");
    expect((await call(port, "/q/en.js")).status).toBe(200);
    const m = await call(port, "/manifest.json");
    expect(m.status).toBe(200);
    expect(m.headers["cache-control"]).toBe("public, max-age=60");
    expect(m.headers["content-type"]).toBe("application/json");
    expect((await call(port, "/_headers")).status).toBe(404);
    expect((await call(port, "/z/t.js.br")).status).toBe(404);
    expect((await call(port, "/..%2f..%2fpackage.json")).status).toBe(404);
  });

  it("answers the Worker's binding with an ETag and 304, and refuses what isn't a file of dist", async () => {
    const assets = fileAssets(dist);
    const r = await assets.fetch(new Request("https://capture/z/t.js.br"));
    const etag = r.headers.get("etag")!;
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect((await assets.fetch(new Request("https://capture/z/t.js.br", { headers: { "if-none-match": etag } }))).status).toBe(304);
    expect((await assets.fetch(new Request("https://capture/z/t.js.br", { headers: { "if-none-match": `W/${etag}` } }))).status).toBe(304);
    for (const p of ["/_headers", "/..%2f..%2fpackage.json", "/%2e%2e/x", "/q", "/nope.js"]) {
      expect((await assets.fetch(new Request(`https://capture${p}`))).status, p).toBe(404);
    }
  });

  it("the client's address comes only from the proxy", async () => {
    const { port } = await start({ handler: async (req) => new Response(JSON.stringify({ cf: req.headers.get("cf-connecting-ip"), raw: req.headers.get("x-na-client-ip") })) });
    const own = JSON.parse((await call(port, "/e", { headers: { "cf-connecting-ip": "198.51.100.7" } })).body.toString());
    expect(own.cf).toMatch(/^((::ffff:)?127\.0\.0\.1|::1)$/);
    const proxied = JSON.parse((await call(port, "/e", { headers: { "cf-connecting-ip": "198.51.100.7", "x-na-client-ip": "203.0.113.9" } })).body.toString());
    expect(proxied).toEqual({ cf: "203.0.113.9", raw: null });
  });

  it("takes the proxy's header only when it is an address", async () => {
    const { port } = await start({ handler: async (req) => new Response(req.headers.get("cf-connecting-ip")) });
    for (const bad of ["", "not-an-ip", "203.0.113.9, 198.51.100.7"]) {
      const r = await call(port, "/e", { headers: { "x-na-client-ip": bad } });
      expect(r.body.toString(), JSON.stringify(bad)).toMatch(/^((::ffff:)?127\.0\.0\.1|::1)$/);
    }
    expect((await call(port, "/e", { headers: { "x-na-client-ip": "2001:db8::1" } })).body.toString()).toBe("2001:db8::1");
    // an IPv4 address as Cloudflare gives it, not mapped into IPv6 (the bucket would count every IPv4 sender as one /64)
    expect((await call(port, "/e", { headers: { "x-na-client-ip": "::ffff:203.0.113.9" } })).body.toString()).toBe("203.0.113.9");
  });

  it("an unread body doesn't stall the connection", async () => {
    const { port } = await start({ handler: async () => new Response("Not found", { status: 404 }) });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      expect((await call(port, "/nope", { method: "POST", body: Buffer.alloc(200_000, 7), agent })).status).toBe(404);
      const next = call(port, "/q.js", { agent });
      const late = new Promise<"late">((r) => setTimeout(() => r("late"), 1_500));
      const r = await Promise.race([next, late]);
      expect(r === "late" ? r : r.status).toBe(200);
    } finally { agent.destroy(); }
  });

  it("a body reaches the handler as it was sent", async () => {
    const { port } = await start({ handler: async (req) => new Response(String((await req.arrayBuffer()).byteLength)) });
    const r = await call(port, "/e", { method: "POST", body: Buffer.alloc(70_000, 7) });
    expect(r.body.toString()).toBe("70000");
  });

  it("answers 500 when the handler throws", async () => {
    const { port } = await start({ handler: async () => { throw new Error("boom"); } });
    expect((await call(port, "/e")).status).toBe(500);
  });

  it("waits for deliveries before it stops", async () => {
    let delivered = false;
    const c = await start({ handler: async (_req, _env, ctx) => { ctx.waitUntil(new Promise<void>((r) => setTimeout(() => { delivered = true; r(); }, 50))); return new Response(null, { status: 202 }); } });
    expect((await call(c.port, "/e", { method: "POST" })).status).toBe(202);
    expect(c.pending()).toBe(1);
    await c.drain(1_000);
    expect(delivered).toBe(true);
    expect(c.pending()).toBe(0);

    const stuck = await start({ handler: async (_req, _env, ctx) => { ctx.waitUntil(new Promise(() => {})); return new Response(null, { status: 202 }); } });
    await call(stuck.port, "/e", { method: "POST" });
    const t2 = Date.now();
    await stuck.drain(20);
    expect(Date.now() - t2).toBeLessThan(200);
  });

  it("a stop waits for a request in flight, then its deliveries", async () => {
    let delivered = false, entered!: () => void;
    const inside = new Promise<void>((r) => { entered = r; });
    const c = await start({ handler: async (_req, _env, ctx) => {
      entered();
      await new Promise((r) => setTimeout(r, 100));
      ctx.waitUntil(new Promise<void>((r) => setTimeout(() => { delivered = true; r(); }, 50)));
      return new Response(null, { status: 202 });
    } });
    const answer = call(c.port, "/e", { method: "POST", headers: { connection: "close" } });
    await inside;
    let ended = false;
    await stopCapture(c, async () => { ended = true; }, { close: 2_000, drain: 2_000 });
    expect((await answer).status).toBe(202);
    expect(delivered).toBe(true);
    expect(ended).toBe(true);
  });

  it("a stop doesn't wait out its bound for a keep-alive connection that was busy", async () => {
    let entered!: () => void, release!: () => void;
    const inside = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const c = await start({ handler: async () => { entered(); await gate; return new Response("ok"); } });
    const agent = new Agent({ keepAlive: true });
    try {
      const answer = call(c.port, "/e", { agent });
      await inside;
      const t = Date.now();
      const stopped = stopCapture(c, async () => {}, { close: 5_000, drain: 100 });
      release();
      expect((await answer).status).toBe(200);
      await stopped;
      expect(Date.now() - t).toBeLessThan(2_000);
    } finally { agent.destroy(); }
  });

  it("keeps the connection for a small body the handler didn't read", async () => {
    const { port } = await start({ handler: async () => new Response(null, { status: 202 }) });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      for (let i = 0; i < 3; i++) {
        const r = await call(port, "/e", { method: "POST", body: Buffer.from("abc"), agent });
        expect(r.status).toBe(202);
        expect(r.headers.connection, `request ${i}`).toBe("keep-alive");
      }
    } finally { agent.destroy(); }
  });

  it("closes a connection whose body wasn't read to the end", async () => {
    const { port } = await start({ handler: async (req) => { const r = await readCapped(req, 1_024); return new Response(null, { status: r.ok ? 200 : r.status }); } });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const first = await new Promise<{ status: number; closed: Promise<void> }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port, path: "/e", method: "POST", agent, headers: { "transfer-encoding": "chunked" } }, (res) => {
          req.on("error", () => {});
          const closed = new Promise<void>((r) => { if (req.socket?.destroyed) r(); else req.socket?.once("close", () => r()); });
          res.resume();
          resolve({ status: res.statusCode!, closed });
        });
        req.on("error", reject);
        req.end(Buffer.alloc(200_000, 7));
      });
      expect(first.status).toBe(413);
      const late = (ms: number) => new Promise<"late">((r) => setTimeout(() => r("late"), ms));
      expect(await Promise.race([first.closed.then(() => "closed"), late(1_500)])).toBe("closed");
      // The server still answers, on a new connection (the global agent's), after closing that one.
      const next = await Promise.race([call(port, "/q.js"), late(1_500)]);
      expect(next === "late" ? next : next.status).toBe(200);
    } finally { agent.destroy(); }
  });

  it("a stop says what it leaves unfinished", async () => {
    const c = await start({ handler: async (_req, _env, ctx) => { ctx.waitUntil(new Promise(() => {})); return new Response(null, { status: 202 }); } });
    await call(c.port, "/e", { method: "POST", headers: { connection: "close" } });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await stopCapture(c, async () => {}, { close: 200, drain: 20 });
      expect(err.mock.calls.map((a) => String(a[0]))).toContainEqual(JSON.stringify({ level: "error", msg: "capture stopped with 1 deliveries unfinished" }));
    } finally { err.mockRestore(); }
  });

  const built = join(dirname(fileURLToPath(import.meta.url)), "../../../packages/tracker/dist");
  it.skipIf(!existsSync(join(built, "t.js")))("serves the built tracker", async () => {
    const { port } = await start({ dist: built });
    const r = await call(port, "/t.js", { headers: { "accept-encoding": "br" } });
    expect(r.status).toBe(200);
    expect(r.body.equals(readFileSync(join(built, "z/t.js.br")))).toBe(true);
  });
});

describe("timedFetch", () => {
  /** A fetch that never answers, failing only when its signal aborts. */
  const hanging = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_r, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  }));
  it("gives a call without a signal a time limit", async () => {
    await expect(timedFetch(hanging, 30)("http://127.0.0.1:9/")).rejects.toThrow();
  });
  it("keeps a call's own signal", async () => {
    const own = new AbortController();
    const p = timedFetch(hanging, 10)("http://127.0.0.1:9/", { signal: own.signal });
    expect(hanging.mock.lastCall?.[1]?.signal).toBe(own.signal);
    own.abort();
    await expect(p).rejects.toThrow();
  });
});

describe("captureEnv", () => {
  const vars = { PG_GLOBAL_URL: "postgres://x", KAFKA_REST_URL: "http://kafka:8082" };
  it("names the first required setting that is missing", () => {
    expect(captureEnv({}, () => KEYS, dist)).toBe("PG_GLOBAL_URL");
    expect(captureEnv({ PG_GLOBAL_URL: "postgres://x" }, () => KEYS, dist)).toBe("KAFKA_REST_URL");
  });
  it("passes the operator's block lists only when they are set", () => {
    const plain = captureEnv(vars, () => KEYS, dist);
    if (typeof plain === "string") throw new Error(plain);
    expect(plain.TOPIC).toBe("events");
    expect("BLOCKED_NETS" in plain || "BLOCKED_KEYS" in plain || "SENTRY_DSN" in plain).toBe(false);
    const listed = captureEnv({ ...vars, BLOCKED_NETS: "203.0.113.0", BLOCKED_KEYS: "k1", SENTRY_DSN: "https://x" }, () => KEYS, dist);
    if (typeof listed === "string") throw new Error(listed);
    expect([listed.BLOCKED_NETS, listed.BLOCKED_KEYS, listed.SENTRY_DSN]).toEqual(["203.0.113.0", "k1", undefined]);
  });
});
