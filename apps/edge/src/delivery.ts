import type { Region, Row, Sink } from "./collect";

/**
 * Getting events from the edge to Kafka. A Worker can't hold a request open for Kafka, and a failed send used to
 * be logged and lost (the comment said "retried by the platform's queue"; there was none). The edge needs a durable
 * buffer with retries in front of Kafka, and on Cloudflare that buffer is a Queue: the Worker enqueues (durable once
 * accepted), a consumer forwards with retries and a dead-letter queue. So: with the `EVENTS` queue bound, rows go
 * there and the `queue()` handler sends them on; without it (no Workers Paid plan yet), three tries inline, then the
 * loss is reported to the error tracker, not hidden.
 *
 * What the collector's 204 means: the request was well-formed and accepted for delivery. It doesn't mean the event is
 * stored. The answer goes out first and this runs after it (`waitUntil` on the Worker; inline on the Node capture of a
 * self-host); with no queue bound it retries for about 26 seconds, then reports the loss (a log line, the error tracker
 * in the cloud, and a count the watchdog alerts on as `events_not_delivered`), and the browser never retries. Requests
 * the project doesn't store answer 204 too. To check one event is stored, use `check_event`.
 */
/** A queued batch carries its region; a bare array (queued before regions) is the EU's. */
export type QueuedBatch = Row[] | { region: Region; rows: Row[] };
export type QueueLike = { send(body: QueuedBatch): Promise<void> };
/** Each region's Kafka; a region without one gets nothing, never another region's ingest (data stays where it lives). */
export type Kafkas = Partial<Record<Region, Sink>>;
const unpack = (b: QueuedBatch) => (Array.isArray(b) ? { region: "eu" as Region, rows: b } : b);
export type Report = (msg: string, extra?: Record<string, string>) => void | Promise<void>;

/**
 * Waits between tries when no queue is bound: about 25 seconds in all, so a restart of the server's proxy during a
 * deploy (a few seconds) loses no batch. A Worker may keep working about 30 seconds after its answer, and a hung proxy
 * must not eat them, so each try has a limit and the whole delivery a deadline: no try starts later than
 * `LAST_START_MS`, none runs past `GIVE_UP_MS`, and the report has `REPORT_MS`. Tries and report end by 28.5 seconds.
 */
export const RETRY_WAITS_MS = [250, 1_000, 2_000, 4_000, 8_000, 10_000];
export const TRY_MS = 3_000, LAST_START_MS = 26_000, GIVE_UP_MS = 27_000, REPORT_MS = 1_500;
/** The limit of a try that starts `elapsedMs` after the first. */
export const tryLimitMs = (elapsedMs: number): number => Math.min(TRY_MS, GIVE_UP_MS - elapsedMs);
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function deliver(rows: Row[], o: { queue?: QueueLike; kafka: Sink | Kafkas; report: Report; /** told at each loss, in parallel with `report` */ lost?: () => void | Promise<void>; sleep?: (ms: number) => Promise<void>; region?: Region; now?: () => number }) {
  const region = o.region ?? "eu";
  if (o.queue) {
    try { await o.queue.send({ region, rows }); return; } catch (e) { await o.report("events not queued", { error: String((e as Error).message) }); }
  }
  const kafka = typeof o.kafka === "function" ? o.kafka : o.kafka[region];
  if (!kafka) { await Promise.all([o.report("events dropped: no ingest for the region", { region, rows: String(rows.length) }), o.lost?.()]); return; }
  const now = o.now ?? Date.now;
  const t0 = now();
  for (let i = 0; ; i++) {
    try { await kafka(rows, region, AbortSignal.timeout(tryLimitMs(now() - t0))); return; } catch (e) {
      if (i === RETRY_WAITS_MS.length || now() - t0 + RETRY_WAITS_MS[i] >= LAST_START_MS) { await Promise.all([o.report("events not delivered to Kafka", { error: String((e as Error).message), rows: String(rows.length) }), o.lost?.()]); return; }
      await (o.sleep ?? pause)(RETRY_WAITS_MS[i]);
    }
  }
}

type Message = { body: QueuedBatch; ack(): void; retry(): void };
/**
 * The queue's consumer: each message (a batch of rows) goes to its region's Kafka and is acked when Kafka took it,
 * retried by Cloudflare if not. A region with no ingest set up is retried too, then dead-lettered: never sent elsewhere.
 */
export async function consumeQueue(batch: { messages: readonly Message[] }, kafka: Sink | Kafkas, report: Report) {
  for (const m of batch.messages) {
    const { region, rows } = unpack(m.body);
    const k = typeof kafka === "function" ? kafka : kafka[region];
    if (!k) { m.retry(); await report("queue: no ingest for the region", { region }); continue; }
    try { await k(rows); m.ack(); }
    catch (e) { m.retry(); await report("queue → Kafka failed, retrying", { error: String((e as Error).message) }); }
  }
}

/** The error tracker from the edge (Sentry protocol; Sentry or GlitchTip): only with `SENTRY_DSN` set as a secret. */
export function edgeErrors(dsn: string | undefined, environment: string, f: typeof fetch = fetch): Report | null {
  if (!dsn) return null;
  let u: URL;
  try { u = new URL(dsn); } catch { return null; }
  const project = u.pathname.replace(/^\/+|\/+$/g, "");
  if (!u.username || !project) return null;
  const endpoint = `${u.protocol}//${u.host}/api/${project}/envelope/`;
  return async (msg, extra = {}) => {
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const event = { event_id: id, timestamp: Date.now() / 1000, platform: "javascript", level: "error", logger: "edge", environment, tags: { service: "edge" }, message: { formatted: msg }, extra };
    const body = [JSON.stringify({ event_id: id }), JSON.stringify({ type: "event" }), JSON.stringify(event), ""].join("\n");
    await f(endpoint, { method: "POST", headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${u.username}, sentry_client=nextanalytica-edge/1.0` }, body, signal: AbortSignal.timeout(REPORT_MS) }).catch(() => undefined);
  };
}
