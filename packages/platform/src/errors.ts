import { redact } from "./index";

/**
 * The error tracker: Sentry's protocol, so the DSN can point at Sentry or a self-hosted GlitchTip; without
 * `SENTRY_DSN` nothing is sent. What goes: the message or exception with its stack, the service, a few tags and the
 * log line's extra fields, all redacted like our logs — never an operation's arguments, a page, a message or a
 * key. The same message twice within a minute is sent once (a failing loop shouldn't flood the tracker or the bill).
 */
export function parseDsn(dsn: string | undefined): { endpoint: string; key: string } | null {
  if (!dsn?.trim()) return null;
  let u: URL;
  try { u = new URL(dsn); } catch { throw new Error("SENTRY_DSN isn't a DSN like https://KEY@HOST/PROJECT"); }
  const project = u.pathname.replace(/^\/+|\/+$/g, "");
  if (!u.username || !project) throw new Error("SENTRY_DSN isn't a DSN like https://KEY@HOST/PROJECT");
  return { endpoint: `${u.protocol}//${u.host}/api/${project}/envelope/`, key: u.username };
}

/** A message of our own rather than an error: an alert (apps/worker/src/watchdog.ts), with a stable fingerprint so each alert is one issue. */
export type MessageOptions = { level?: "fatal" | "error" | "warning" | "info"; fingerprint?: string[]; tags?: Record<string, string>; extra?: Record<string, unknown> };
export type ErrorReporter = { capture(e: unknown, extra?: Record<string, unknown>): void; message(text: string, o?: MessageOptions): void; flush(ms?: number): Promise<void> };

const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const credentials = (s: string) => redact(s).replace(/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://[redacted]@");

function frames(stack: string | undefined) {
  return (stack ?? "").split("\n").slice(1).map((l) => l.trim().match(/^at (?:(.+?) )?\(?(.+?):(\d+):(\d+)\)?$/)).filter(Boolean)
    .map((m) => ({ function: m![1] ?? "?", filename: m![2]!, lineno: Number(m![3]), colno: Number(m![4]) })).reverse();
}

export function errorReporter(o: { dsn: string | undefined; service: string; environment: string; release?: string; fetch?: typeof fetch }): ErrorReporter | null {
  const d = parseDsn(o.dsn);
  if (!d) return null;
  const f = o.fetch ?? fetch;
  const last = new Map<string, number>();
  const inflight = new Set<Promise<unknown>>();
  const scrub = (extra: Record<string, unknown>) => Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, credentials(typeof v === "string" ? v : JSON.stringify(v) ?? "")]));
  const send = (event: Record<string, unknown>) => {
    const now = Date.now(), id = hex();
    const full = { event_id: id, timestamp: now / 1000, platform: "node", logger: o.service, environment: o.environment, release: o.release, ...event };
    const body = [JSON.stringify({ event_id: id, sent_at: new Date(now).toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(full), ""].join("\n");
    const p = f(d.endpoint, { method: "POST", headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${d.key}, sentry_client=nextanalytica-node/1.0` }, body, signal: AbortSignal.timeout(5000) })
      .catch(() => undefined).finally(() => inflight.delete(p));
    inflight.add(p);
  };
  return {
    capture(e, extra = {}) {
      const err = e instanceof Error ? e : null;
      const msg = err ? `${err.name}: ${err.message}` : String(e);
      const now = Date.now();
      if ((last.get(msg) ?? 0) > now - 60_000) return;
      last.set(msg, now);
      if (last.size > 500) last.clear();
      send({
        level: "error", tags: { service: o.service }, extra: scrub(extra),
        ...(err ? { exception: { values: [{ type: err.name, value: credentials(err.message), stacktrace: { frames: frames(err.stack) } }] } } : { message: { formatted: credentials(msg) } }),
      });
    },
    // not deduplicated here: the caller decides how often (the watchdog sends an alert at most once an hour)
    message(text, m = {}) {
      send({ level: m.level ?? "error", tags: { ...m.tags, service: o.service }, extra: scrub(m.extra ?? {}), message: { formatted: credentials(text) }, ...(m.fingerprint ? { fingerprint: m.fingerprint } : {}) });
    },
    async flush(ms = 3000) { await Promise.race([Promise.all([...inflight]), new Promise((r) => setTimeout(r, ms))]); },
  };
}

let current: ErrorReporter | null = null;
/** The process's reporter, from the environment (SENTRY_DSN, SENTRY_ENVIRONMENT, RELEASE). */
export function initErrors(service: string, env: Record<string, string | undefined> = process.env): ErrorReporter | null {
  try { current = errorReporter({ dsn: env.SENTRY_DSN, service, environment: env.SENTRY_ENVIRONMENT ?? "development", release: env.RELEASE }); }
  catch (e) { console.error(JSON.stringify({ level: "warn", msg: "error tracker off", error: (e as Error).message })); current = null; }
  return current;
}
export const captureError = (e: unknown, extra?: Record<string, unknown>) => current?.capture(e, extra);
export const captureMessage = (text: string, o?: MessageOptions) => current?.message(text, o);
export const flushErrors = (ms?: number) => current?.flush(ms) ?? Promise.resolve();
