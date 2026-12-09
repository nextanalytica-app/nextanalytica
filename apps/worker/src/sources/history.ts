/**
 * History import (GA4 and Search Console): a connected source's past, read newest first in small steps apart from the
 * normal sync, which keeps owning the last 30 days. GA4 goes back to the property's start a calendar month a step,
 * Search Console 16 months 7 days a step. A chunk too big for one step (rows or time) is read again smaller, a month
 * by weeks, a week by days, until the month is in (`history_span`). Rows are written like the sync's (kept while the
 * project exists), and `history_reached` moves only after a chunk is in, so a step killed midway is read again whole
 * (ReplacingMergeTree keeps one row per key).
 *
 * State on `source`: `history_status` (NULL: never started, read as pending), `history_target` (the oldest day to
 * reach), `history_reached` (the oldest day in), `history_next_at` (after a quota stop or a failure), `history_choice`
 * (the property the history is from: another one chosen purges the source's tables and starts over; the API's choose
 * sets it to the property left, so a switch before any step purges too) and `history_error`, written `n/3: reason`:
 * `n` failures in a row, retried an hour after the first and 6 hours after the second; the third makes it `failed`,
 * tried again a day later (a success clears it).
 *
 * The tables are the project's, not the connection's: with two connections of a kind in a project (two Google
 * accounts), only the first (the lowest id: ids are time-ordered) imports history; the other is `skipped` and never
 * purges, and takes over, from a clean slate, once the first is disconnected.
 */
import type pg from "pg";
import { scoped } from "@nextanalytica/db/scope";
import { scrubText } from "@nextanalytica/platform/logger";
import { contextFor, HISTORY_TABLES, sourceRow, syncLimit, syncSource, tablesOf, writeRows, type SyncDeps } from "./sync.ts";
import { ga4Range, ga4Start } from "./ga4.ts";
import { gscRange, gscStart } from "./gsc.ts";

/** The kinds with a history: every table they write is kept while the project exists. */
const KINDS = new Set(["ga4", "gsc"].filter(k => tablesOf(k).every(t => HISTORY_TABLES.has(t))));
const FAILURES = 3, HOUR = 3_600_000;
/** A failed step is tried again an hour later, then 6 hours later: `failed` means three failures over hours, tried again a day later. */
const RETRY_MS = [HOUR, 6 * HOUR], FAILED_MS = 24 * HOUR;
/**
 * GA4's `propertyQuota` gives what one request cost (`consumed`) and what is left (`remaining`), not the period's size:
 * the left tokens are compared with a standard property's limits (40,000 an hour, 200,000 a day, and 14,000 an hour
 * for one app, ours, which the hourly sync shares). A step stops under half the hour's, a third of the day's or half
 * our app's hour.
 */
const LOW = { hour: 40_000 / 2, day: Math.floor(200_000 / 3), projectHour: 14_000 / 2 };
/**
 * The region's jobs run one after another in one loop, so a pass is short: no step starts after 60 seconds of it, and
 * a step gives up after 90 seconds (then its chunk is read smaller) or 200,000 rows (with the sync's 30 days, the
 * worker's memory holds that).
 */
const PASS_MS = 60_000;
export const HISTORY_LIMITS = { ms: 90_000, rows: 200_000 };
/** What a chunk too big for one step is read as next: a month by weeks, a week by days. */
const SMALLER: Record<string, Span | undefined> = { month: "week", week: "day" };
type Span = "month" | "week" | "day";

export type HistoryStatus = "pending" | "running" | "done" | "failed" | "waiting" | "skipped";

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const pacific = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });

/** GA4's daily quota starts again at midnight, Pacific time. */
export function nextPacificMidnight(now: Date): Date {
  const parts = (t: Date) => Object.fromEntries(pacific.formatToParts(t).map(x => [x.type, x.value]));
  const today = parts(now), next = addDays(`${today.year}-${today.month}-${today.day}`, 1);
  // 00:00 Pacific is 07:00 UTC in summer time, 08:00 in winter
  for (const h of ["07", "08"]) { const t = new Date(`${next}T${h}:00:00Z`), x = parts(t); if (`${x.year}-${x.month}-${x.day}` === next && Number(x.hour) === 0) return t; }
  return new Date(`${next}T08:00:00Z`);
}
const nextHour = (now: Date) => new Date(Math.floor(now.getTime() / HOUR) * HOUR + HOUR);

/**
 * One step of one source's backfill: at most one chunk read and written. `waiting` is a quota stop (or not due yet),
 * `skipped` a source that isn't connected, has nothing chosen yet or isn't GA4 or Search Console.
 */
export async function historyStep(d: SyncDeps, projectId: string, sourceId: string): Promise<{ status: HistoryStatus; reached: string | null }> {
  const db = scoped(d.sync, projectId), now = d.now ?? new Date();
  const s = await sourceRow(db, projectId, sourceId);
  const tables = s && KINDS.has(s.kind) ? tablesOf(s.kind) : null;
  if (!s || !tables || s.status !== "connected" || !s.secret_ref || !s.choice) return { status: "skipped", reached: null };
  const h = (await db.query<{ status: string | null; target: string | null; reached: string | null; error: string | null; next_at: Date | null; choice: string | null; span: Span | null }>(
    `SELECT history_status AS status, history_target::text AS target, history_reached::text AS reached, history_error AS error, history_next_at AS next_at, history_choice AS choice, history_span AS span
     FROM source WHERE project_id = $1 AND id = $2`, [projectId, sourceId])).rows[0]!;
  const purge = async () => { for (const t of tables) await d.ch.command({ query: `ALTER TABLE ${t} DELETE WHERE project_id = {p:String}`, query_params: { p: projectId }, clickhouse_settings: { mutations_sync: "1" } }); };
  const set = (cols: Record<string, unknown>) => db.query(`UPDATE source SET ${Object.keys(cols).map((k, i) => `${k} = $${i + 3}`).join(", ")} WHERE project_id = $1 AND id = $2`, [projectId, sourceId, ...Object.values(cols)]);
  // another connection of this kind came first: its history is the project's, and this one's purges would delete it
  const first = (await db.query("SELECT 1 FROM source WHERE project_id = $1 AND kind = $2 AND id < $3 AND status <> 'disconnected' LIMIT 1", [projectId, s.kind, sourceId])).rowCount;
  if (first) {
    if (h.status !== "skipped") await set({ history_status: "skipped", history_next_at: null });
    return { status: "skipped", reached: h.reached };
  }
  if (h.status === "done") return { status: h.status, reached: h.reached };
  if (h.next_at && h.next_at > now) return { status: h.status === "failed" ? "failed" : "waiting", reached: h.reached };
  if (h.status === "failed" && !h.next_at) return { status: "failed", reached: h.reached };

  // another property or site chosen, or this connection takes over from a first one disconnected: the rows there
  // (history and recent) go before any of this one's history, and the recent days are read again at once (the sync
  // queued by the choice may have run before this purge)
  if (h.choice !== s.choice || h.status === "skipped") {
    if (h.choice !== null || h.status === "skipped") {
      await purge();
      await set({ history_choice: s.choice, history_target: null, history_reached: null, history_error: null, history_next_at: null, history_span: null, history_status: "pending" });
      await syncSource(d, projectId, sourceId).catch(() => {}); // a failed sync is in source_sync; the hourly one reads them again
      return { status: "pending", reached: null };
    }
    await set({ history_choice: s.choice });
  }
  if (h.target && h.reached && h.reached <= h.target) {
    await set({ history_status: "done", history_next_at: null });
    return { status: "done", reached: h.reached };
  }

  const limit = syncLimit(HISTORY_LIMITS);
  const span: Span = h.span ?? (s.kind === "ga4" ? "month" : "week");
  try {
    const { ctx } = await contextFor(d, db, projectId, s, limit);
    ctx.target = s.choice;
    const today = ctx.day(now);
    let target = h.target;
    if (!target) await set({ history_target: target = s.kind === "ga4" ? await ga4Start(ctx) : gscStart(today) });
    // the normal sync owns the last 30 days; each chunk ends the day before the oldest one in
    const end = h.reached ? addDays(h.reached, -1) : addDays(today, -30);
    if (end < target) {
      await set({ history_status: "done", history_reached: h.reached ?? target, history_error: null, history_next_at: null });
      return { status: "done", reached: h.reached ?? target };
    }
    // a month, or 7 days (Search Console); read smaller, a week or a day, never across the month's start
    const month = `${end.slice(0, 8)}01`, week = addDays(end, -6);
    const start = span === "month" ? month : span === "day" ? end : s.kind === "ga4" && week < month ? month : week;
    const from = start < target ? target : start;
    let quota: Awaited<ReturnType<typeof ga4Range>>["quota"];
    const tagged = await limit.within(s.kind === "ga4"
      ? ga4Range(ctx, from, end).then(r => { quota = r.quota; return r.tables.flatMap(t => t.rows.map(row => ({ table: t.table, row }))); })
      : gscRange(ctx, from, end).then(rows => rows.map(row => ({ table: "src_search_daily", row }))));
    // disconnected or another property chosen while Google answered: nothing written after the purge; and when that
    // lands while the rows go in (another worker's purge), what went in is deleted again
    const same = async () => { const x = await sourceRow(db, projectId, sourceId); return x?.status === "connected" && x.choice === s.choice; };
    if (!(await same())) return { status: "skipped", reached: h.reached };
    await writeRows(d.ch, { projectId, kind: s.kind, now, retentionDays: s.retention_days }, tagged);
    if (!(await same())) { await purge(); return { status: "skipped", reached: h.reached }; }
    const done = from <= target;
    const wait = done || !quota ? null : quota.dayLeft < LOW.day ? nextPacificMidnight(now)
      : quota.hourLeft < LOW.hour || (quota.projectHourLeft ?? Infinity) < LOW.projectHour ? nextHour(now) : null;
    // read smaller until the month's first day is in; then the next month is asked whole again
    await set({ history_reached: from, history_status: done ? "done" : "running", history_error: null, history_next_at: wait, history_span: from.endsWith("-01") ? null : h.span });
    return { status: done ? "done" : wait ? "waiting" : "running", reached: from };
  } catch (e) {
    const q = (e as { quota?: "hour" | "day" }).quota;
    if (q) {
      await set({ history_status: "running", history_next_at: q === "day" ? nextPacificMidnight(now) : nextHour(now) });
      return { status: "waiting", reached: h.reached };
    }
    // too many rows, or too slow: the same days again, smaller, in the next step (a day too big is a failure)
    const smaller = (e as { size?: boolean; deadline?: boolean }).size || (e as { deadline?: boolean }).deadline ? SMALLER[span] : undefined;
    if (smaller) {
      await set({ history_status: "running", history_span: smaller, history_next_at: null });
      return { status: "running", reached: h.reached };
    }
    const n = Math.min(FAILURES, Number(/^(\d+)\/\d+: /.exec(h.error ?? "")?.[1] ?? 0) + 1);
    const status = n >= FAILURES ? "failed" : "running";
    await set({ history_status: status, history_error: `${n}/${FAILURES}: ${scrubText((e as Error).message).slice(0, 300)}`,
      history_next_at: new Date(now.getTime() + (status === "failed" ? FAILED_MS : RETRY_MS[n - 1]!)) });
    return { status, reached: h.reached };
  } finally { limit.stop(); }
}

/**
 * The 5-minute pass: one step for each due backfill, one after another; one failing doesn't stop the rest. No step
 * starts after `PASS_MS` (`clock` for tests); `left` is how many due ones wait for the next pass. A failed one is due
 * again a day later; a skipped one is looked at each pass (one query), to take over once the first is gone.
 */
export async function historySources(d: SyncDeps & { scheduler: pg.Pool }, o: { clock?: () => number } = {}): Promise<{ stepped: number; left: number }> {
  const clock = o.clock ?? Date.now, start = clock();
  const now = d.now ?? new Date();
  const due = (await d.scheduler.query<{ id: string; project_id: string }>(
    `SELECT s.id, s.project_id FROM source s JOIN project p ON p.id = s.project_id
     WHERE s.kind IN ('ga4', 'gsc') AND s.status = 'connected' AND p.deleted_at IS NULL
       AND ((s.history_status IS NULL OR s.history_status IN ('pending', 'running', 'skipped')) AND (s.history_next_at IS NULL OR s.history_next_at <= $1)
         OR s.history_status = 'failed' AND s.history_next_at <= $1)
     ORDER BY s.connected_at`, [now])).rows;
  let stepped = 0, i = 0;
  for (; i < due.length && clock() - start < PASS_MS; i++) {
    const s = due[i]!;
    try { if ((await historyStep(d, s.project_id, s.id)).status !== "skipped") stepped++; }
    catch (e) { console.warn(JSON.stringify({ level: "warn", msg: "history step failed", projectId: s.project_id, sourceId: s.id, error: scrubText((e as Error).message) })); }
  }
  return { stepped, left: due.length - i };
}
