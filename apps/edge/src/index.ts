import { collect, cutIp, kafkaRest, memoryLimiter, type Limit, type ProjectEntry, type Seen, type Sink, type Verify, type VerifyApp } from "./collect";
import { configCache, configResponse } from "./config";
import { cachedLookup, ipKeyOf, keyIn, listOf, readCapped, throttled, type Alarm } from "./guard";
import { consumeQueue, deliver, edgeErrors, REPORT_MS, type Kafkas, type QueueLike } from "./delivery";
import { serverEvents } from "./server";
import { cdpEvents } from "./cdp";
import { mcpCalls } from "./mcp";
import { crawlHits } from "./crawls";
import { rangeStore } from "./ranges";
import { admin } from "./admin";
import { serveAsset, type Assets } from "./assets";
import type { Signals } from "./devsignals";

/**
 * The edge Worker at t.nextanalytica.app: `/t.js` is the tracker (static assets, pre-compressed; assets.ts), `POST /e` collects. Project keys
 * live in a KV namespace (key → { projectId, domain, tz, retention_days, … }), written by the API when a project is
 * connected. `GET /c` is the project's tracker config, what its owner switched on in Settings, checked and cached.
 */
/** Cloudflare's rate limiting binding (`[[ratelimits]]` in wrangler.toml): one count per key per period. */
type RateLimiter = { limit(o: { key: string }): Promise<{ success: boolean }> };
export interface Env {
  /** The tracker's files (`[assets]` in wrangler.toml): packages/tracker/dist, with its Brotli and gzip copies in z/. */
  ASSETS: Assets;
  /** The EU's Kafka REST proxy (and its auth); the US's, for projects whose data lives in the US (A35). */
  KEYS: KVNamespace; KAFKA_REST_URL: string; KAFKA_REST_AUTH?: string; TOPIC?: string;
  KAFKA_REST_URL_US?: string; KAFKA_REST_AUTH_US?: string;
  /**
   * The buckets, each a `[[ratelimits]]` binding counted per Cloudflare location: a key's events (`RATE_LIMITER`), an
   * address across keys (`IP_LIMITER`), an address at one key (`KEY_IP_LIMITER`). Without a binding, the same ceiling
   * per isolate.
   */
  RATE_LIMITER?: RateLimiter; IP_LIMITER?: RateLimiter; KEY_IP_LIMITER?: RateLimiter;
  /** The operator's block lists: cut networks (`203.0.113.0`, `2001:db8:85a3::`) and keys, comma-separated. */
  BLOCKED_NETS?: string; BLOCKED_KEYS?: string;
  /** The durable buffer to Kafka (a Cloudflare Queue, Workers Paid), and the error tracker's DSN (a secret). */
  EVENTS?: QueueLike; SENTRY_DSN?: string; SENTRY_ENVIRONMENT?: string;
  /** The App API's `POST /api/edge/verify` and its secret: where a found tag is reported. Without them nothing verifies. */
  VERIFY_URL?: string; VERIFY_TOKEN?: string;
  /**
   * The admin doors (`/_admin/keys`, `/_admin/mail`, admin.ts): their bearer secret (none: both answer 404), Cloudflare
   * Email Service's send binding and the sender it sends from ("nextanalytica <hello@nextanalytica.app>").
   */
  ADMIN_TOKEN?: string; EMAIL?: SendEmail; MAIL_FROM?: string;
}

/**
 * Reports to the API, once per key and host (and source) in a minute per isolate: the key list is cached that long, so
 * the same page keeps reporting until the new entry is read. The answer isn't awaited by the visitor's request.
 * `verify` is a found tag; `verifyApp` a registered app's first release batch; `seen` is traffic noted and not stored
 * (development hosts and builds, a not-yet-live project's server events, the wizard's check), with the kinds of events in it.
 */
const reported = new Map<string, number>();
function reporter(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, ctx: Pick<ExecutionContext, "waitUntil">, f: typeof fetch, now: () => number) {
  /** `id` is the minute's dedupe; null reports every time. */
  return (id: string | null, payload: Record<string, unknown>) => {
    if (!env.VERIFY_URL || !env.VERIFY_TOKEN) return;
    if (id !== null) {
      const t = now(), last = reported.get(id);
      if (last !== undefined && t - last < 60_000) return;
      if (reported.size > 5_000) reported.clear();
      reported.set(id, t);
    }
    ctx.waitUntil(f(env.VERIFY_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.VERIFY_TOKEN}` }, body: JSON.stringify(payload) })
      .then((r) => { if (!r.ok) console.error(JSON.stringify({ level: "error", msg: "edge: verify answered", status: r.status })); })
      .catch((e) => console.error(JSON.stringify({ level: "error", msg: "edge: verify failed", error: String(e) }))));
  };
}
export function verifier(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, ctx: Pick<ExecutionContext, "waitUntil">, f: typeof fetch = fetch, now: () => number = Date.now): Verify {
  const report = reporter(env, ctx, f, now);
  return (key, host) => report(`${key}|${host}`, { key, host });
}
export function appVerifier(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, ctx: Pick<ExecutionContext, "waitUntil">, f: typeof fetch = fetch, now: () => number = Date.now): VerifyApp {
  const report = reporter(env, ctx, f, now);
  return (key, pl, id) => report(`${key}|${pl}|${id.toLowerCase()}|app`, { key, kind: "app", pl, id });
}
export function noter(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, ctx: Pick<ExecutionContext, "waitUntil">, f: typeof fetch = fetch, now: () => number = Date.now): Seen {
  const report = reporter(env, ctx, f, now);
  return (key, host, source, kinds) => report(`${key}|${host}|${source}|seen`, { key, host, kind: "seen", source, kinds });
}

/** A development host's or build's signals (errors, statuses, vitals; `app`: a build's, on `<platform>.<app id>`): every batch's list is reported, an empty one not at all; at most five POSTs a second per key and host in this isolate (the extra batch's signals are dropped, never queued). */
const signaled = new Map<string, { start: number; n: number }>();
export function signaler(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, ctx: Pick<ExecutionContext, "waitUntil">, f: typeof fetch = fetch, now: () => number = Date.now): Signals {
  const report = reporter(env, ctx, f, now);
  return (key, host, signals, app) => {
    if (!signals.length) return;
    const id = `${key}|${host}`, t = now(), w = signaled.get(id);
    if (w && t - w.start < 1_000) { if (w.n >= 5) return; w.n++; }
    else { if (signaled.size > 5_000) signaled.clear(); signaled.set(id, { start: t, n: 1 }); }
    report(null, app ? { key, host, kind: "signals", app: true, signals } : { key, host, kind: "signals", signals });
  };
}

/** Where a batch goes: the queue when bound, else Kafka with retries; a loss is reported, never silent. */
/** Each region's ingest: the EU's always, the US's once its proxy is set (KAFKA_REST_URL_US). */
export const kafkasFor = (env: Env): Kafkas => ({
  eu: kafkaRest(env.KAFKA_REST_URL, env.TOPIC ?? "events", env.KAFKA_REST_AUTH),
  ...(env.KAFKA_REST_URL_US ? { us: kafkaRest(env.KAFKA_REST_URL_US, env.TOPIC ?? "events", env.KAFKA_REST_AUTH_US) } : {}),
});

/**
 * Tells the App API that a batch was dropped (`kind: "lost"` on the verify route), which counts it for the watchdog.
 * At most one POST a minute per isolate, so a storm of losses is one count; it carries nothing about the batch.
 */
let lastLossReport = 0;
export function lossReporter(env: Pick<Env, "VERIFY_URL" | "VERIFY_TOKEN">, f: typeof fetch = fetch, now: () => number = Date.now): () => Promise<void> {
  return async () => {
    if (!env.VERIFY_URL || !env.VERIFY_TOKEN) return;
    const t = now();
    if (t - lastLossReport < 60_000) return;
    lastLossReport = t;
    await f(env.VERIFY_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.VERIFY_TOKEN}` }, body: JSON.stringify({ kind: "lost" }), signal: AbortSignal.timeout(REPORT_MS) }).catch(() => undefined);
  };
}

function sinkFor(env: Env, ctx: ExecutionContext): Sink {
  const kafka = kafkasFor(env);
  const tracker = edgeErrors(env.SENTRY_DSN, env.SENTRY_ENVIRONMENT ?? "production");
  const report = async (msg: string, extra: Record<string, string> = {}) => { console.error(JSON.stringify({ level: "error", msg, ...extra })); await tracker?.(msg, extra); };
  // The sink hands rows to delivery after the answer: the collector's 204 means accepted for delivery, not stored (delivery.ts).
  return async (rows, region) => { ctx.waitUntil(deliver(rows, { queue: env.EVENTS, kafka, report, lost: lossReporter(env), region })); };
}

/**
 * The day's salt for counting visitors without cookies: random, kept two days in the key list, then gone, so a day's
 * hash can't be recomputed later. Two isolates racing on the first request of a day may split that day's counting for
 * a moment; the first salt written wins after.
 */
const salts = new Map<string, string>();
export async function daySalt(kv: Pick<KVNamespace, "get" | "put">, date: string): Promise<string> {
  const cached = salts.get(date);
  if (cached) return cached;
  let s = await kv.get(`salt:${date}`);
  if (!s) { s = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join(""); await kv.put(`salt:${date}`, s, { expirationTtl: 2 * 86_400 }); }
  salts.clear();
  salts.set(date, s);
  return s;
}

/**
 * The buckets' ceilings, the same as wrangler.toml's bindings. One key carries all of a project's visitors (3,000
 * batches in 10 s); one address may send 1,000 across all projects (a carrier's NAT holds many people) and 300 to one
 * project, a tenth of its share, so it takes ten addresses to crowd a project out.
 */
const fallbacks = { key: memoryLimiter(3000, 10_000), ip: memoryLimiter(1000, 10_000), keyIp: memoryLimiter(300, 10_000) };
const bucket = (b: RateLimiter | undefined, fallback: Limit): Limit => (b ? async (key) => (await b.limit({ key })).success : fallback);

/** The key list, read through a minute's cache in this isolate. */
let lookups: { kv: KVNamespace; look: (k: string) => Promise<ProjectEntry | null> } | null = null;
const lookupFor = (kv: KVNamespace) => {
  if (lookups?.kv !== kv) lookups = { kv, look: cachedLookup(async (k: string) => (await kv.get<ProjectEntry>(k, "json")) ?? null) };
  return lookups.look;
};

/** Staff hear of an overflowing bucket once per project and kind in ten minutes per isolate: Workers Logs and Sentry. */
let alarms: { dsn?: string; send: Alarm } | null = null;
const alarmFor = (env: Env): Alarm => {
  if (alarms?.dsn !== env.SENTRY_DSN || !alarms) {
    const tracker = edgeErrors(env.SENTRY_DSN, env.SENTRY_ENVIRONMENT ?? "production");
    alarms = { dsn: env.SENTRY_DSN, send: throttled((kind, extra) => { console.warn(JSON.stringify({ level: "warn", msg: kind, ...extra })); void tracker?.(kind, extra); }) };
  }
  return alarms.send;
};

/** Whether the operator blocked this sender's network or this request's key (checked before the key list is read). */
const blocked = (env: Env, ip: string | null, key?: string) =>
  (!!ip && !!env.BLOCKED_NETS && listOf(env.BLOCKED_NETS).has(cutIp(ip))) || (!!key && !!env.BLOCKED_KEYS && listOf(env.BLOCKED_KEYS).has(key.toLowerCase()));

const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" };

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // the tracker's files: only their paths reach the Worker first (run_worker_first), and they're answered here
    const asset = await serveAsset(req, url, env.ASSETS);
    if (asset) return asset;
    // the API's admin doors come first, with no CORS (a browser never calls them)
    const adm = await admin(req, url.pathname, env);
    if (adm) return adm;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const lookup = lookupFor(env.KEYS);
    if (url.pathname === "/c" && req.method === "GET") return configResponse(url, req, { lookup, cache: configCache });
    const ip = req.headers.get("cf-connecting-ip");
    const salt = (date: string) => daySalt(env.KEYS, date);
    const alarm = alarmFor(env);
    if (url.pathname === "/e" && req.method === "POST" && (env.BLOCKED_NETS || env.BLOCKED_KEYS)) {
      if (blocked(env, ip, env.BLOCKED_KEYS ? await keyIn(req) : undefined)) return new Response(null, { status: 403, headers: cors });
    }
    // server events (E4.1): a project's own servers, with its server key; no CORS (a browser never sends these)
    if (url.pathname === "/s" && req.method === "POST") {
      // the operator's block lists and the address's share come first, before the key list is read
      if (blocked(env, ip)) return new Response(null, { status: 403 });
      const ipk = await ipKeyOf(ip ?? undefined, salt, Date.now());
      if (ipk && !(await bucket(env.IP_LIMITER, fallbacks.ip)(`ip:${ipk}`))) return new Response(null, { status: 429 });
      const r = await serverEvents(req, { keyFor: async h => (await env.KEYS.get<{ key: string }>(`srv:${h}`, "json"))?.key ?? null, lookup, sink: sinkFor(env, ctx), limit: bucket(env.RATE_LIMITER, fallbacks.key), seen: noter(env, ctx),
        blocked: key => blocked(env, null, key) });
      return new Response(r.status === 202 ? JSON.stringify({ accepted: r.rows }) : null, { status: r.status, headers: r.status === 202 ? { "content-type": "application/json" } : {} });
    }
    // a customer's CDP (Segment, RudderStack), with the same server key; no CORS either (cdp.ts). No per-address
    // bucket: a CDP sends every customer's calls from a few shared addresses, so one would throttle them all together.
    // The key's own share is the ceiling, and a request without a key's shape is refused before the key list is read.
    if (url.pathname === "/cdp" && req.method === "POST") {
      if (blocked(env, ip)) return new Response(null, { status: 403 });
      const r = await cdpEvents(req, { keyFor: async h => (await env.KEYS.get<{ key: string }>(`srv:${h}`, "json"))?.key ?? null, lookup, sink: sinkFor(env, ctx), limit: bucket(env.RATE_LIMITER, fallbacks.key), seen: noter(env, ctx),
        blocked: key => blocked(env, null, key) });
      return new Response(r.status === 200 ? JSON.stringify({ accepted: r.rows, skipped: r.skipped }) : null, { status: r.status, headers: r.status === 200 ? { "content-type": "application/json" } : {} });
    }
    // AI crawler hits from a site's own server, CDN or plugin (crawls.ts), with the same server key; no CORS. No per-address
    // bucket, as /cdp: a CDN sends many sites' hits from shared addresses. The key's own crawl share (`crawl:<key>`, apart
    // from /s's `srv:<key>`) is the ceiling, so a crawl burst never refuses a server-sent order.
    if (url.pathname === "/b" && req.method === "POST") {
      if (blocked(env, ip)) return new Response(null, { status: 403 });
      const r = await crawlHits(req, { keyFor: async h => (await env.KEYS.get<{ key: string }>(`srv:${h}`, "json"))?.key ?? null, lookup, sink: sinkFor(env, ctx), limit: bucket(env.RATE_LIMITER, fallbacks.key), seen: noter(env, ctx),
        blocked: key => blocked(env, null, key), ranges: rangeStore(env.KEYS, fetch, Date.now, p => ctx.waitUntil(p)) });
      return new Response(r.status === 202 ? JSON.stringify({ accepted: r.accepted, skipped: r.skipped }) : null, { status: r.status, headers: r.status === 202 ? { "content-type": "application/json" } : {} });
    }
    // tool calls of a customer's MCP server (mcp.ts), with the same server key; no CORS. No per-address bucket, as /b: serverless
    // hosts send many customers' calls from shared addresses. The key's own mcp share (`mcp:<key>`) is the ceiling.
    if (url.pathname === "/m" && req.method === "POST") {
      if (blocked(env, ip)) return new Response(null, { status: 403 });
      const r = await mcpCalls(req, { keyFor: async h => (await env.KEYS.get<{ key: string }>(`srv:${h}`, "json"))?.key ?? null, lookup, sink: sinkFor(env, ctx), limit: bucket(env.RATE_LIMITER, fallbacks.key), seen: noter(env, ctx),
        blocked: key => blocked(env, null, key) });
      return new Response(r.status === 202 ? JSON.stringify({ accepted: r.accepted }) : null, { status: r.status, headers: r.status === 202 ? { "content-type": "application/json" } : {} });
    }
    // the wizard's check (Node, no CORS): is this key one the edge knows? Noted as seen; the address's share applies.
    if (url.pathname === "/check" && req.method === "POST") {
      if (blocked(env, ip)) return new Response(null, { status: 403 });
      const ipk = await ipKeyOf(ip ?? undefined, salt, Date.now());
      if (ipk && !(await bucket(env.IP_LIMITER, fallbacks.ip)(`ip:${ipk}`))) return new Response(null, { status: 429 });
      let k: unknown;
      const read = await readCapped(req, 1_024);
      if (read.ok) { try { k = (JSON.parse(read.text) as { k?: unknown } | null)?.k; } catch { /* not JSON: unknown */ } }
      const project = typeof k === "string" && k.length > 0 && k.length <= 200 && !blocked(env, null, k) ? await lookup(k) : null;
      if (project) noter(env, ctx)(k as string, "wizard", "check", []);
      return new Response(JSON.stringify({ known: !!project }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname !== "/e" || req.method !== "POST") return new Response("Not found", { status: 404 });
    const cf = (req as Request & { cf?: { country?: string; regionCode?: string; region?: string; city?: string; asn?: number } }).cf ?? {};
    const r = await collect(req, {
      lookup, alarm,
      ipLimit: bucket(env.IP_LIMITER, fallbacks.ip), keyIpLimit: bucket(env.KEY_IP_LIMITER, fallbacks.keyIp), limit: bucket(env.RATE_LIMITER, fallbacks.key),
      // The response doesn't wait for Kafka: the queue holds the batch (when bound), else retries, else a reported loss.
      sink: sinkFor(env, ctx),
      place: { country: cf.country, region: cf.region, regionCode: cf.regionCode, city: cf.city },
      // The owner's IP rule: the address and the user agent are used here, in memory, and never passed on.
      // A request without a user agent is a bot: "" says the header was missing.
      ip: ip ?? undefined, ua: req.headers.get("user-agent") ?? "", asn: typeof cf.asn === "number" ? cf.asn : undefined,
      daySalt: salt,
      verify: verifier(env, ctx), verifyApp: appVerifier(env, ctx), seen: noter(env, ctx), signals: signaler(env, ctx),
    });
    return new Response(null, { status: r.status, headers: cors });
  },
  /** The `EVENTS` queue's consumer: batches on to Kafka; what fails is retried, then dead-lettered by Cloudflare. */
  async queue(batch: MessageBatch<Parameters<QueueLike["send"]>[0]>, env: Env): Promise<void> {
    const tracker = edgeErrors(env.SENTRY_DSN, env.SENTRY_ENVIRONMENT ?? "production");
    await consumeQueue(batch, kafkasFor(env), async (msg, extra) => { console.error(JSON.stringify({ level: "error", msg, ...extra })); await tracker?.(msg, extra); });
  },
};
