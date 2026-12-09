/**
 * Server events (BACKLOG E4.1): a site's own servers send what only they know (a payment confirmed, a signup approved)
 * to `POST /s` with the project's server key as a bearer. The key is found by its SHA-256 in the key list (`srv:<hash>`),
 * which names the project's key; the project's entry then gives its time zone, retention and region, as for a page.
 *
 *   POST https://t.nextanalytica.app/s
 *   Authorization: Bearer nask_…
 *   { "events": [{ "type": "order", "user_id": "u_42", "value": 49, "currency": "EUR", "ref": "A-1001" },
 *                { "type": "custom", "user_id": "u_42", "name": "signup_approved", "props": { "plan": "pro" } }] }
 *
 * A server event belongs to no visit: it's stored as from a "Server" sender (`is_bot`, `bot_name = 'Server'`), so it never
 * makes a visit or a visitor; the rollups count it in events and, for a conversion, under the channel "Server". The
 * person is the site's own user id, as `identify` gives it (the site vouches for consent on its own servers). With its own
 * ts an event's session comes from that ts, so a retry of the same body makes the same rows and the ingest drops the copy;
 * without it, from the arrival time.
 *
 * A `heard_from` custom event (`props: { answer }`, an answer a server received, as from a CRM form) gets the assistant
 * it names in `props.heard_ai`, as a page's does (collect.ts); it ties to the person, which is why the chain counts
 * `self_reported` by person (spec §6).
 */
import type { WireBatch } from "@nextanalytica/tracker";
import { RELEASE_LABEL } from "@nextanalytica/tracker/wire-check";
import { readCapped } from "./guard";
import { rowsPerRelease, type Limit, type Seen, type ProjectEntry, type Row, type Sink } from "./collect";

/** SHA-256 in hex, as the App API keeps a server key (`sha256` in @nextanalytica/auth). */
export const sha256hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, "0")).join("");

const MAX = 50;
type ServerEvent = { type: "custom" | "order"; user_id: string; ts?: number; name?: string; props?: Record<string, string>; value?: number; currency?: string; ref?: string; release?: string };

const str = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max;
/**
 * The body's events, checked field by field; null when anything is off (the whole batch is refused, nothing half-kept).
 * A release that isn't a label is the one exception: it is dropped and the event kept, as on /cdp, so no order is lost.
 */
export function checkServerBatch(body: unknown): ServerEvent[] | null {
  const ev = (body as { events?: unknown })?.events;
  if (!Array.isArray(ev) || !ev.length || ev.length > MAX) return null;
  for (const e of ev as Record<string, unknown>[]) {
    if (!e || typeof e !== "object" || (e.type !== "custom" && e.type !== "order") || !str(e.user_id, 200)) return null;
    if (e.type === "custom" && !str(e.name, 100)) return null;
    if (e.ts !== undefined && (typeof e.ts !== "number" || !Number.isFinite(e.ts))) return null;
    if (e.value !== undefined && (typeof e.value !== "number" || !Number.isFinite(e.value) || Math.abs(e.value) > 1e12)) return null;
    if (e.currency !== undefined && !(typeof e.currency === "string" && /^[A-Za-z]{3}$/.test(e.currency))) return null;
    if (e.ref !== undefined && !str(e.ref, 100)) return null;
    if (e.props !== undefined) {
      const p = e.props as Record<string, unknown>;
      if (!p || typeof p !== "object" || Array.isArray(p) || Object.keys(p).length > 10 || Object.entries(p).some(([k, v]) => !str(k, 40) || typeof v !== "string" || v.length > 200)) return null;
    }
  }
  return (ev as Record<string, unknown>[]).map(({ release, ...e }) => (typeof release === "string" && RELEASE_LABEL.test(release) ? { ...e, release } : e)) as ServerEvent[];
}

/**
 * The door `/s`, `/b` and `/m` share: the server key as a bearer (its hash names the project's key), the operator's block list,
 * the key's own bucket, and the body read under a 65,536-byte cap, parsed as JSON. A refusal is `{ status }`. `bucket`
 * names the bucket's prefix: `srv` for `/s`, `crawl` for `/b`, `mcp` for `/m`, so a crawl or tool-call burst never refuses a server-sent order.
 */
export async function serverDoor(req: Request, d: {
  keyFor: (hash: string) => Promise<string | null>; lookup: (key: string) => Promise<ProjectEntry | null>;
  limit?: Limit; blocked?: (projectKey: string) => boolean;
}, bucket: "srv" | "crawl" | "mcp" = "srv"): Promise<{ key: string; project: ProjectEntry; body: unknown } | { status: number }> {
  const bearer = /^Bearer\s+(nask_[A-Za-z0-9_-]{20,64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!bearer) return { status: 401 };
  const key = await d.keyFor(await sha256hex(bearer));
  const project = key ? await d.lookup(key) : null;
  if (!key || !project) return { status: 401 };
  if (d.blocked?.(key)) return { status: 403 };
  if (d.limit && !(await d.limit(`${bucket}:${key}`))) return { status: 429 };
  const read = await readCapped(req, 65_536);
  if (!read.ok) return { status: read.status };
  try { return { key, project, body: JSON.parse(read.text) }; } catch { return { status: 400 }; }
}

/**
 * An event's own one-event "session". With a ts: that ts, the index, the user and a hash of the checked event, so a retry
 * makes the same id while two different events never share one. Without: the arrival time, as before.
 */
const sessionOf = async (e: ServerEvent, i: number, now: number): Promise<string> =>
  e.ts === undefined ? `srv:${now}:${i}:${e.user_id}` : `srv:${e.ts}:${i}:${e.user_id}:${(await sha256hex(JSON.stringify(e))).slice(0, 16)}`;

export async function serverEvents(req: Request, d: {
  /** The project's key for a server key's hash (`srv:<hash>`), then the project's entry. */
  keyFor: (hash: string) => Promise<string | null>; lookup: (key: string) => Promise<ProjectEntry | null>;
  sink: Sink; limit?: Limit; now?: number; seen?: Seen;
  /** The operator's block list, by the project's key. */
  blocked?: (projectKey: string) => boolean;
}): Promise<{ status: number; rows: number }> {
  const door = await serverDoor(req, d);
  if ("status" in door) return { status: door.status, rows: 0 };
  const { key, project } = door;
  const events = checkServerBatch(door.body);
  if (!events) return { status: 400, rows: 0 };
  // A project that isn't live yet is noted, never stored: 202, no rows.
  if (project.live === false) { d.seen?.(key, "server", "server", [...new Set(events.map(e => e.type))]); return { status: 202, rows: 0 }; }
  const now = d.now ?? Date.now();
  const sids = await Promise.all(events.map((e, i) => sessionOf(e, i, now)));
  // in the wire format, each event its own "session", so a server event never joins or makes a browser's visit
  const b: WireBatch = { k: key, c: { cs: "granted", v: "server" }, e: events.map((e, i) => ({
    t: e.type, ts: e.ts ?? now, sid: sids[i]!, vid: e.user_id, di: e.user_id, p: "/",
    n: e.type === "custom" ? e.name : undefined, pr: e.props, gv: e.value, cu: e.currency?.toUpperCase(), rf: e.ref,
  })) };
  const rs: Row[] = (await rowsPerRelease(b, events.map(e => e.release), project, {}, now)).map(r => ({ ...r, is_bot: 1, bot_name: "Server", channel: "Server", hostname: undefined, path: "/" }));
  await d.sink(rs, project.region === "us" ? "us" : "eu");
  return { status: 202, rows: rs.length };
}
