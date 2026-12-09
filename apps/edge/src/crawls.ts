/**
 * AI crawler hits (the read-visit-money chain): a site's own server, CDN or plugin sends the requests whose user agent
 * is an AI bot's to `POST /b`, with the project's server key as a bearer (the key list and bearer are those of `/s`).
 *
 *   POST https://t.nextanalytica.app/b
 *   Authorization: Bearer nask_…
 *   { "sender": "cloudflare", "hits": [{ "ts": 1700000000000, "host": "example.com", "path": "/pricing", "status": 200, "ua": "…ChatGPT-User/1.0…", "ip": "203.0.113.7", "bytes": 2048 }] }
 *
 * The edge keeps only hits whose user agent is on the AI list (`aiBotOf`); the rest count as `skipped`. A kept hit's IP is
 * checked against the bot owner's published ranges (`verify`) and then dropped: it is used here, in memory, and never
 * written to a row, a log or a queue. A hit belongs to no visit or person (`session_id` 0, no `visitor_id`, not consented).
 */
import { aiBotOf, type BotOwner } from "./bots";
import { projectRetention, projectTz, type Limit, type ProjectEntry, type Row, type Seen, type Sink } from "./collect";
import { scrubPath } from "./guard";
import { serverDoor } from "./server";
import { verify, type Verified } from "./ranges";

export type CrawlHit = { ts: number; host: string; path: string; status?: number; ua: string; ip?: string; bytes?: number };
export type CrawlBatch = { sender: "cloudflare" | "wordpress" | "next" | "other"; version?: string; hits: CrawlHit[] };

const MAX = 50, DAY = 86_400_000, SENDERS = ["cloudflare", "wordpress", "next", "other"];
const text = (v: unknown, max: number, min = 1) => typeof v === "string" && v.length >= min && v.length <= max;
const whole = (v: unknown, max: number) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;

/** The body's hits, checked field by field; null when anything is off (the whole batch is refused, nothing half-kept). */
export function checkCrawlBatch(body: unknown): CrawlBatch | null {
  const b = body as { sender?: unknown; version?: unknown; hits?: unknown } | null;
  if (!b || typeof b !== "object" || !SENDERS.includes(b.sender as string) || (b.version !== undefined && !text(b.version, 40))) return null;
  if (!Array.isArray(b.hits) || !b.hits.length || b.hits.length > MAX) return null;
  for (const h of b.hits as Record<string, unknown>[]) {
    if (!h || typeof h !== "object" || typeof h.ts !== "number" || !Number.isFinite(h.ts)) return null;
    if (!text(h.host, 253) || !text(h.path, 2048) || !text(h.ua, 512, 0)) return null;
    if (h.status !== undefined && !whole(h.status, 599)) return null;
    if (h.bytes !== undefined && !whole(h.bytes, 4e9)) return null;
    if (h.ip !== undefined && !text(h.ip, 64)) return null;
  }
  return b as unknown as CrawlBatch;
}

export async function crawlHits(req: Request, d: {
  /** The project's key for a server key's hash (`srv:<hash>`), then the project's entry. */
  keyFor: (hash: string) => Promise<string | null>; lookup: (key: string) => Promise<ProjectEntry | null>;
  sink: Sink; limit?: Limit; now?: number; seen?: Seen;
  /** The operator's block list, by the project's key. */
  blocked?: (projectKey: string) => boolean;
  /** The bot owner's published address ranges, or null without a list. */
  ranges: (o: BotOwner) => Promise<string[] | null>;
}): Promise<{ status: number; accepted: number; skipped: number }> {
  const no = (status: number) => ({ status, accepted: 0, skipped: 0 });
  const door = await serverDoor(req, d, "crawl");
  if ("status" in door) return no(door.status);
  const { key, project } = door;
  const batch = checkCrawlBatch(door.body);
  if (!batch) return no(400);
  // A project that isn't live yet is noted, never stored: 202, nothing kept.
  if (project.live === false) { d.seen?.(key, "server", "server", ["crawl"]); return { status: 202, accepted: 0, skipped: 0 }; }
  const now = d.now ?? Date.now(), at = new Date(now).toISOString();
  const rs: Row[] = [];
  // one read of an owner's list per batch, however many hits name it
  const lists = new Map<BotOwner, Promise<string[] | null>>();
  const ranges = (o: BotOwner) => lists.get(o) ?? (lists.set(o, d.ranges(o)), lists.get(o)!);
  for (const h of batch.hits) {
    const bot = aiBotOf(h.ua);
    if (!bot) continue;
    // The address is read here and goes no further; a failing range list leaves the hit unknown, never refused.
    let verified: Verified = "unknown";
    try { verified = await verify(bot, h.ip, ranges); } catch { /* no usable list: unknown */ }
    const ts = Math.abs(h.ts - now) > DAY ? now : h.ts; // a wrong clock is clamped, never trusted
    rs.push({
      project_id: project.projectId, received_at: at, ts: new Date(ts).toISOString(), type: "crawl",
      tz: projectTz(project), retention_days: projectRetention(project),
      session_id: 0, consented: 0, is_bot: 1, bot_name: bot.name, bot_owner: bot.owner, bot_purpose: bot.purpose, bot_verified: verified, bot_sender: batch.sender,
      ai_source: bot.ai_source, hostname: h.host.toLowerCase(), path: scrubPath(h.path.split(/[?#]/)[0]!).slice(0, 512) || "/",
      status: h.status, bytes: h.bytes,
    });
  }
  const skipped = batch.hits.length - rs.length;
  if (rs.length) await d.sink(rs, project.region === "us" ? "us" : "eu");
  return { status: 202, accepted: rs.length, skipped };
}
