/**
 * The Rollup job and the rule checks (DATA-ARCHITECTURE §7.4, §7.14; BACKLOG E10.5).
 *
 * - Every 10 minutes, each live project's today and yesterday are rebuilt from `events` when their event count changed
 *   since their last build (late events, erasures); a day whose count hasn't moved is left as it is.
 * - Three hours after the project's midnight, yesterday is closed and its rules run, once.
 * - On the closed day the project's rules run: the check rules of skills some member has on. A rule that fires writes
 *   or refreshes an open signal; an open signal of a rule that ran and no longer fires is resolved; a signal not seen
 *   for 14 days expires.
 * - A time zone change, or conversions set, rebuilds every kept day (`rebuild_project`).
 * - Each pass records its start, end and failed projects in `rollup_pass` (the watchdog's `rollup_pass_slow`, `rollups_failing`).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import { checkRules, rebuildDay, sinceOf, type ConversionDef, type Signal } from "@nextanalytica/data";
import { uuidv7 } from "@nextanalytica/db/ids";
import { scrubText } from "@nextanalytica/platform/logger";

const parts = (tz: string, now: Date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false })
  .formatToParts(now).map(x => [x.type, x.value]));
export const todayIn = (tz: string, now: Date) => { const p = parts(tz, now); return `${p.year}-${p.month}-${p.day}`; };
const hourIn = (tz: string, now: Date) => Number(parts(tz, now).hour) % 24;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const CLOSE_AT_HOUR = 3;

type Project = { id: string; tz: string; retention_days: number; created_at: Date; data_from: string | null };

async function defsOf(db: pg.Pool, projectId: string): Promise<ConversionDef[]> {
  return (await db.query<{ key: string; rule: ConversionDef["rule"]; value: ConversionDef["value"] | null; created_at: Date }>("SELECT key, rule, value, created_at FROM conversion_def WHERE project_id = $1 ORDER BY key", [projectId]))
    .rows.map(({ created_at, ...r }) => ({ ...r, value: r.value ?? undefined, since: created_at.toISOString() }));
}

/** The check rules of the skills someone on the project has on (§7.14: the union). */
async function activeRules(db: pg.Pool, projectId: string) {
  return (await db.query<{ rule: string }>(
    `SELECT DISTINCT s.check_rule AS rule FROM skill_on o JOIN skill s ON s.id = o.skill_id WHERE o.project_id = $1 AND s.check_rule IS NOT NULL`, [projectId])).rows.map(r => r.rule);
}

/** Signals in, the rules' other open signals resolved, stale ones expired. */
export async function writeSignals(db: pg.Pool, projectId: string, ran: string[], signals: Signal[], now = new Date()) {
  for (const s of signals) await db.query(
    `INSERT INTO insight (id, project_id, kind, rule, subject, title, summary, numbers, evidence, first_seen_at, last_seen_at, expires_at)
     VALUES ($1, $2, 'signal', $3, $4, $5, $6, $7, $8, $9, $9, $9::timestamptz + interval '14 days')
     ON CONFLICT (project_id, kind, (coalesce(rule, skill_id::text)), subject) WHERE status = 'open'
     DO UPDATE SET title = EXCLUDED.title, summary = EXCLUDED.summary, numbers = EXCLUDED.numbers, evidence = EXCLUDED.evidence,
       last_seen_at = EXCLUDED.last_seen_at, occurrences = insight.occurrences + 1, expires_at = EXCLUDED.expires_at`,
    [uuidv7(), projectId, s.rule, s.subject, s.title.slice(0, 120), s.summary.slice(0, 600), JSON.stringify(s.numbers), JSON.stringify(s.evidence), now]);
  const resolved = ran.length ? (await db.query(
    `UPDATE insight SET status = 'resolved' WHERE project_id = $1 AND kind = 'signal' AND status = 'open' AND rule = ANY($2)
       AND NOT (rule || '|' || subject = ANY($3))`, [projectId, ran, signals.map(s => `${s.rule}|${s.subject}`)])).rowCount ?? 0 : 0;
  const expired = (await db.query("UPDATE insight SET status = 'expired' WHERE project_id = $1 AND kind = 'signal' AND status = 'open' AND expires_at < $2", [projectId, now])).rowCount ?? 0;
  return { written: signals.length, resolved, expired };
}

/** One pass over every live project: today and yesterday rebuilt when their event count moved, yesterday closed and checked once its time has come. */
export async function buildRollups(db: pg.Pool, ch: ClickHouseClient, now = new Date()) {
  await db.query("INSERT INTO rollup_pass (started_at) VALUES (clock_timestamp()) ON CONFLICT (one) DO UPDATE SET started_at = EXCLUDED.started_at, finished_at = NULL");
  const projects = (await db.query<Project>("SELECT id, tz, retention_days FROM project WHERE deleted_at IS NULL ORDER BY id")).rows;
  const out = { projects: projects.length, today: 0, yesterday: 0, closed: 0, ruled: 0, signals: 0, failed: 0 };
  for (const p of projects) {
    try {
      const today = todayIn(p.tz, now), yesterday = addDays(today, -1);
      // read before the builds: events that land during a build move the count, so the next pass rebuilds
      const counts = new Map((await (await ch.query({
        query: "SELECT toString(day) AS d, count() AS n FROM events WHERE project_id = {p:String} AND day IN ({t:Date}, {y:Date}) GROUP BY day",
        query_params: { p: p.id, t: today, y: yesterday }, format: "JSONEachRow" })).json<{ d: string; n: string }>()).map(r => [r.d, Number(r.n)]));
      const st = new Map((await db.query<{ day: string; built_events: string | null; closed_at: Date | null; rules_at: Date | null }>(
        "SELECT to_char(day, 'YYYY-MM-DD') AS day, built_events, closed_at, rules_at FROM rollup_day WHERE project_id = $1 AND day IN ($2, $3)", [p.id, today, yesterday])).rows.map(r => [r.day, r]));
      let defs: ConversionDef[] | undefined;
      // a day is rebuilt when its event count moved since its last build: new events, late ones, or rows an erasure took
      const fresh = async (day: string) => {
        const n = counts.get(day) ?? 0;
        if (n === Number(st.get(day)?.built_events ?? 0)) return false;
        await rebuildDay(ch, p.id, day, defs ??= await defsOf(db, p.id));
        await db.query(`INSERT INTO rollup_day (project_id, day, built_events, built_at) VALUES ($1, $2, $3, $4)
          ON CONFLICT (project_id, day) DO UPDATE SET built_events = EXCLUDED.built_events, built_at = EXCLUDED.built_at`, [p.id, day, n, now]);
        return true;
      };
      if (await fresh(today)) out.today++;
      if (await fresh(yesterday)) out.yesterday++;
      if (hourIn(p.tz, now) < CLOSE_AT_HOUR) continue;
      const y = st.get(yesterday);
      if (!y?.closed_at) {
        await db.query("INSERT INTO rollup_day (project_id, day, closed_at) VALUES ($1, $2, $3) ON CONFLICT (project_id, day) DO UPDATE SET closed_at = EXCLUDED.closed_at", [p.id, yesterday, now]);
        out.closed++;
      }
      if (!y?.rules_at) {
        const rules = await activeRules(db, p.id);
        if (rules.length) {
          const r = await checkRules(ch, { projectId: p.id, day: yesterday, keepDays: p.retention_days, today }, rules);
          out.signals += (await writeSignals(db, p.id, r.ran, r.signals, now)).written;
          out.ruled++;
        }
        await db.query("UPDATE rollup_day SET rules_at = $3 WHERE project_id = $1 AND day = $2", [p.id, yesterday, now]);
      }
    } catch (e) {
      out.failed++;
      console.warn(JSON.stringify({ level: "warn", msg: "rollup failed", project: p.id, error: scrubText((e as Error).message) }));
    }
  }
  await db.query("UPDATE rollup_pass SET finished_at = clock_timestamp(), projects = $1, failed = $2", [out.projects, out.failed]);
  return out;
}

/** One day of one project again: after an erasure took events from a closed day. A deleted project's day is skipped. */
export async function rebuildOneDay(db: pg.Pool, ch: ClickHouseClient, projectId: string, day: string,
  build: (ch: ClickHouseClient, projectId: string, day: string, defs: ConversionDef[]) => Promise<unknown> = rebuildDay) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`rebuild_day: day must be YYYY-MM-DD, got ${day}`);
  const p = (await db.query<{ id: string }>("SELECT id FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0];
  if (!p) return { days: 0 };
  await build(ch, p.id, day, await defsOf(db, p.id));
  return { days: 1 };
}

export const REBUILD_ROUNDS = 3;

/**
 * Every kept day of one project, again: after its time zone changed, days are cut at a different hour; after its
 * conversions changed, they are counted differently. One job per project is open at a time, so a change made while it
 * runs queues nothing: the pass reads the project again at its end and goes round again while it changed, at most
 * three rounds (the next change after that queues its own job).
 */
export async function rebuildProject(db: pg.Pool, ch: ClickHouseClient, projectId: string, now = new Date(), day: (ch: ClickHouseClient, projectId: string, day: string, defs: ConversionDef[]) => Promise<unknown> = rebuildDay) {
  const read = async () => {
    const p = (await db.query<Project>("SELECT id, tz, retention_days, created_at, to_char(data_from, 'YYYY-MM-DD') AS data_from FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0];
    return p && { p, defs: await defsOf(db, p.id) };
  };
  let at = await read(), rounds = 0;
  if (!at) return { days: 0 };
  for (;;) {
    const { p, defs } = at, today = todayIn(p.tz, now);
    // only days that can have data: from the project's since (its data_from, else its creation day minus 30) to today
    const span = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${sinceOf(p.tz, p.created_at, p.data_from)}T00:00:00Z`)) / 86_400_000) + 1;
    const count = Math.max(1, Math.min(p.retention_days, span));
    for (let i = 0; i < count; i++) await day(ch, p.id, addDays(today, -i), defs);
    rounds++;
    const next = await read();
    if (!next || rounds >= REBUILD_ROUNDS || JSON.stringify(next) === JSON.stringify(at)) return { days: count, rounds };
    at = next;
  }
}
