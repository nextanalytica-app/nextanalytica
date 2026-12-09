/**
 * Events from a customer's CDP (Segment, RudderStack): their destinations forward the Segment spec's calls to
 * `POST /cdp` with the project's server key, so the ids the customer already has (userId, anonymousId, an alias's
 * previousId) join our people model (DATA-ARCHITECTURE §7.18). The key is the one `POST /s` takes (server.ts), sent as a
 * bearer or, as Segment's and RudderStack's own HTTP APIs take a write key, as Basic auth's user name.
 *
 *   POST https://t.nextanalytica.app/cdp
 *   Authorization: Bearer nask_…
 *   { "type": "identify", "userId": "u_42", "anonymousId": "3f1c…", "traits": { "plan": "team" } }
 *
 * The body is one call, an array of calls (Segment's Webhooks (Actions) with batching on) or `{ "batch": [...] }`
 * (Segment's HTTP API). Each call becomes one of our wire events and goes through `rows`, as the tag's do:
 *
 *   identify  with a userId: `identify`, the anonymousId its linked id (the anonymous history merges in), traits as
 *             person properties; with an anonymousId alone: `set`
 *   track     `custom` (name, up to 10 properties, a `revenue` or `value` and its currency); "Order Completed" (the
 *             e-commerce spec) is an `order` with its `order_id`, `revenue` (or `total`) and currency
 *   page      `pageview`: the path (query dropped and scrubbed as every path), host and title
 *   alias     `identify` of the userId with the previousId as its linked id: the two people merge, the userId's surviving
 *   group     `group` of type "company", the groupId its key, traits its properties
 *
 * Like server events, a CDP event belongs to no visit: it's stored from the "Server" sender (`is_bot`, `bot_name =
 * 'Server'`, channel "Server"), with tracker version "cdp". A page call is a page view of its person, never a visit (the
 * tag counts visits; counting both would count them twice). Consent is the CDP's: every call it forwards is taken as
 * consented, as on the customer's own servers, so its consent tool must keep calls without consent from this destination.
 * Never read: `context.ip` (we store no IP), the user agent, the location; the request's own address is the CDP's.
 * A call we can't use (no id, an unknown type such as `screen`) is skipped and counted, never refused with the rest:
 * a CDP doesn't retry a 4xx, and one odd call shouldn't lose its batch.
 */
import type { WireBatch, WireEvent } from "@nextanalytica/tracker";
import { RELEASE_LABEL } from "@nextanalytica/tracker/wire-check";
import { rowsPerRelease, type Limit, type Seen, type ProjectEntry, type Row, type Sink } from "./collect";
import { readCapped } from "./guard";
import { sha256hex } from "./server";

/** Segment's Webhooks (Actions) batch 1,000 calls by default; a body is 4 MiB at most. */
export const MAX_CALLS = 1000;
export const MAX_BYTES = 4 * 1024 * 1024;
/** The group type a Segment `group` call gets: the spec has none, and B2B sites group by company. */
export const GROUP_TYPE = "company";

/** The server key from `Authorization`: a bearer, or Basic auth's user name with any password (Segment's write-key form). */
export function serverKeyOf(header: string | null): string | null {
  const h = header ?? "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(h)?.[1];
  let key = bearer;
  if (!key) {
    const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h)?.[1];
    if (basic) { try { key = atob(basic).split(":")[0]; } catch { return null; } }
  }
  return key && /^nask_[A-Za-z0-9_-]{20,64}$/.test(key) ? key : null;
}

type Call = Record<string, unknown>;
const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
/** An id as the CDP sends it: a string or a number, trimmed, 200 characters at most; else none. */
const idOf = (v: unknown) => {
  const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : "";
  return s && s.length <= 200 ? s : undefined;
};
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
/** A version that isn't a release label (prose, spaces) is left out; the call is kept. */
const label = (v: string | undefined) => (v && RELEASE_LABEL.test(v) ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e12 ? v : typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) && Math.abs(Number(v)) <= 1e12 ? Number(v) : undefined);
const currency = (v: unknown) => (typeof v === "string" && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : undefined);
/**
 * Properties or traits as our wire format keeps them: flat texts. Strings, numbers and booleans become text (500
 * characters); nested objects, arrays and nulls are left out, and only the first `max` are kept.
 */
export function flat(v: unknown, max: number): Record<string, string> | undefined {
  const o = obj(v);
  if (!o) return undefined;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(o)) {
    if (Object.keys(out).length >= max) break;
    if (!k || k.length > 100 || !(typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x)))) continue;
    out[k] = String(x).slice(0, 500);
  }
  return Object.keys(out).length ? out : undefined;
}
/** The call's time: its `timestamp` (else `originalTimestamp`, `sentAt`), else now. `rows` clamps it to now ± a day. */
const timeOf = (c: Call, now: number) => {
  for (const k of ["timestamp", "originalTimestamp", "sentAt"]) { const t = typeof c[k] === "string" ? Date.parse(c[k] as string) : NaN; if (Number.isFinite(t)) return t; }
  return now;
};
/** A URL's parts, if it is one. */
const urlOf = (v: unknown) => { try { return typeof v === "string" ? new URL(v) : undefined; } catch { return undefined; } };

/**
 * One call as our wire event, or null when it can't be used. The session is the call's own (its messageId, else its
 * place in the batch), so it never joins or makes a visit, and the same call delivered twice makes the same row: the
 * ingest's event id, a hash of the row, dedupes a CDP's retry.
 */
export function wireEvent(c: Call, i: number, now: number): WireEvent | null {
  const user = idOf(c.userId), anon = idOf(c.anonymousId), di = user ?? anon;
  const msg = text(c.messageId, 100);
  const ts = timeOf(c, now);
  const base = (who: string) => ({ ts, sid: msg ? `cdp:${msg}` : `cdp:${ts}:${i}:${who}`, vid: who, di: who, p: "/" });
  const props = obj(c.properties) ?? {};
  switch (c.type) {
    case "identify": {
      if (!di) return null;
      const pp = flat(c.traits ?? obj(c.context)?.traits, 20);
      if (user) return { ...base(user), t: "identify", ai: anon && anon !== user ? anon : undefined, pp };
      return pp ? { ...base(anon!), t: "set", pp } : null;
    }
    case "alias": {
      const prev = idOf(c.previousId);
      if (!user || !prev) return null;
      return { ...base(user), t: "identify", ai: prev !== user ? prev : undefined };
    }
    case "track": {
      const name = text(c.event, 100);
      if (!di || !name) return null;
      if (name === "Order Completed") {
        return { ...base(di), t: "order", gv: num(props.revenue) ?? num(props.total), cu: currency(props.currency), rf: idOf(props.order_id)?.slice(0, 100) };
      }
      return { ...base(di), t: "custom", n: name, pr: flat(props, 10), gv: num(props.revenue) ?? num(props.value), cu: currency(props.currency) };
    }
    case "page": {
      if (!di) return null;
      const page = obj(obj(c.context)?.page) ?? {};
      const url = urlOf(props.url) ?? urlOf(page.url);
      const path = text(props.path, 2048) ?? text(page.path, 2048) ?? url?.pathname ?? "/";
      return { ...base(di), t: "pageview", p: path, h: url?.hostname, ti: text(props.title, 200) ?? text(page.title, 200) ?? text(c.name, 200) };
    }
    case "group": {
      const key = idOf(c.groupId);
      if (!di || !key) return null;
      return { ...base(di), t: "group", gt: GROUP_TYPE, gk: key.slice(0, 100), gp: flat(c.traits, 20) };
    }
  }
  return null;
}

/** The body's calls: one call, an array of them, or Segment's `{ "batch": [...] }`; null when it's none of these. */
export function callsOf(body: unknown): Call[] | null {
  const list = Array.isArray(body) ? body : Array.isArray(obj(body)?.batch) ? (obj(body)!.batch as unknown[]) : obj(body) ? [body] : null;
  if (!list || !list.length || list.length > MAX_CALLS) return null;
  return list.map((c) => obj(c) ?? {});
}

export async function cdpEvents(req: Request, d: {
  /** The project's key for a server key's hash (`srv:<hash>`), then the project's entry. */
  keyFor: (hash: string) => Promise<string | null>; lookup: (key: string) => Promise<ProjectEntry | null>;
  sink: Sink; limit?: Limit; now?: number; seen?: Seen;
  /** The operator's block list, by the project's key. */
  blocked?: (projectKey: string) => boolean;
}): Promise<{ status: number; rows: number; skipped: number }> {
  const none = (status: number) => ({ status, rows: 0, skipped: 0 });
  const serverKey = serverKeyOf(req.headers.get("authorization"));
  if (!serverKey) return none(401);
  const key = await d.keyFor(await sha256hex(serverKey));
  const project = key ? await d.lookup(key) : null;
  if (!key || !project) return none(401);
  if (d.blocked?.(key)) return none(403);
  if (d.limit && !(await d.limit(`cdp:${key}`))) return none(429);
  const read = await readCapped(req, MAX_BYTES);
  if (!read.ok) return none(read.status);
  let body: unknown;
  try { body = JSON.parse(read.text); } catch { return none(400); }
  const calls = callsOf(body);
  if (!calls) return none(400);
  const now = d.now ?? Date.now();
  const made = calls.map((c, i) => ({ e: wireEvent(c, i, now), release: label(text(obj(obj(c.context)?.app)?.version, 80)) })).filter((x): x is { e: WireEvent; release: string | undefined } => !!x.e);
  const events = made.map((x) => x.e);
  const skipped = calls.length - events.length;
  if (!events.length) return { status: 200, rows: 0, skipped };
  // A project that isn't live yet is noted, never stored: 202, no rows.
  if (project.live === false) { d.seen?.(key, "server", "server", [...new Set(events.map((e) => e.t))]); return { status: 202, rows: 0, skipped }; }
  const b: WireBatch = { k: key, c: { cs: "granted", v: "cdp" }, e: events };
  const rs: Row[] = (await rowsPerRelease(b, made.map((x) => x.release), project, {}, now)).map((r) => ({ ...r, is_bot: 1, bot_name: "Server", channel: "Server" }));
  await d.sink(rs, project.region === "us" ? "us" : "eu");
  return { status: 200, rows: rs.length, skipped };
}
