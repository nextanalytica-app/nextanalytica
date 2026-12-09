/**
 * The data lifecycle jobs of one region (BACKLOG E13): a deleted project's data, store by store; the people erased
 * on request; logs past their year; saved cohorts counted again.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import { computeCohort, purgeErasures, type ConversionDef } from "@nextanalytica/data";
import { syncBuiltinSkills } from "@nextanalytica/db/skills";
import { saveCheck } from "@nextanalytica/db/health";
import { checkSite, type Page, type SiteCheck } from "@nextanalytica/platform/sitecheck";
import { deleteSecret, openSecret } from "@nextanalytica/db/secrets";
import { publicFetch, revoke, type Clients, type Kept } from "@nextanalytica/platform/mcpclient";
import { scrubText } from "@nextanalytica/platform/logger";

const json = async <T>(ch: ClickHouseClient, query: string, query_params: Record<string, unknown> = {}) =>
  (await (await ch.query({ query, query_params, format: "JSONEachRow" })).json()) as T[];

/** ClickHouse tables that hold rows of a project: real tables with a `project_id` column (views fill them). */
export const projectTables = async (ch: ClickHouseClient) => (await json<{ name: string }>(ch,
  `SELECT t.name FROM system.tables t JOIN system.columns c ON c.database = t.database AND c.table = t.name
   WHERE t.database = currentDatabase() AND c.name = 'project_id' AND t.engine NOT IN ('MaterializedView', 'View')
     AND t.name NOT LIKE '.inner%' ORDER BY t.name`)).map(r => r.name);

/** Postgres tables of the region with a `project_id`, other than the project row and the ledger itself. */
const pgTables = async (db: pg.Pool) => (await db.query<{ table_name: string }>(
  `SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'project_id'
     AND table_name NOT IN ('project', 'deletion_ledger') ORDER BY table_name`)).rows.map(r => r.table_name);

/**
 * Every deleted project not yet purged (E13.2): its rows go from each ClickHouse table, then from each Postgres
 * table (a table another one points at waits for it), each step in `deletion_ledger`; the project row stays as the
 * record, with `purged_at`. A step that fails leaves the project for the next run, which starts again where it stopped.
 */
export async function purgeDeletedProjects(db: pg.Pool, ch: ClickHouseClient) {
  const todo = (await db.query<{ id: string }>("SELECT id FROM project WHERE deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at")).rows;
  const tables = todo.length ? await projectTables(ch) : [];
  for (const { id } of todo) {
    const done = new Set((await db.query<{ store: string }>("SELECT store FROM deletion_ledger WHERE project_id = $1", [id])).rows.map(r => r.store));
    const ledger = (store: string, rows: number) => db.query(
      "INSERT INTO deletion_ledger (project_id, store, rows) VALUES ($1, $2, $3) ON CONFLICT (project_id, store) DO UPDATE SET rows = EXCLUDED.rows, done_at = now()", [id, store, rows]);
    for (const t of tables) {
      if (done.has(`clickhouse:${t}`)) continue;
      const n = Number((await json<{ n: string }>(ch, `SELECT count() AS n FROM ${t} WHERE project_id = {p:String}`, { p: id }))[0]?.n ?? 0);
      if (n) await ch.command({ query: `ALTER TABLE ${t} DELETE WHERE project_id = {p:String}`, query_params: { p: id }, clickhouse_settings: { mutations_sync: "1" } });
      await ledger(`clickhouse:${t}`, n);
    }
    let left = (await pgTables(db)).filter(t => !done.has(`postgres:${t}`));
    while (left.length) {
      const blocked: string[] = [];
      for (const t of left) {
        try { const r = await db.query(`DELETE FROM ${t} WHERE project_id = $1`, [id]); await ledger(`postgres:${t}`, r.rowCount ?? 0); }
        catch (e) { if ((e as { code?: string }).code === "23503") blocked.push(t); else throw e; }
      }
      if (blocked.length === left.length) throw new Error(`can't delete ${blocked.join(", ")} for project ${id}: still referenced`);
      left = blocked;
    }
    await db.query("UPDATE project SET purged_at = now() WHERE id = $1", [id]);
  }
  return { purged: todo.length };
}

/** Logs and findings past their 12 months, and insights past their own end (§6 retention, E13.1). */
export async function purgeOld(db: pg.Pool) {
  const n = async (q: string) => (await db.query(q)).rowCount ?? 0;
  return {
    mcp_call_log: await n("DELETE FROM mcp_call_log WHERE at < now() - interval '12 months'"),
    connector_activity: await n("DELETE FROM connector_activity WHERE at < now() - interval '12 months'"),
    insight: await n("DELETE FROM insight WHERE expires_at < now()"),
    dev_signal: await n("DELETE FROM dev_signal WHERE last_seen_at < now() - interval '48 hours'"), // a development host's signals: 48 hours
    idea: await n("DELETE FROM idea WHERE created_at < now() - interval '14 days' OR copied_at < now() - interval '1 day'"), // an agent's ideas go after 14 days or once copied (A38)
    weekly_email_sent: await n("DELETE FROM weekly_email_sent WHERE week < now() - interval '13 months'"), // which weeks the weekly email went out

  };
}

const todayIn = (tz: string, now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/** Saved cohorts counted more than `freshMs` ago are counted again (E7.10), so a read rarely waits for it. */
export async function recountCohorts(db: pg.Pool, ch: ClickHouseClient, now = new Date(), freshMs = 60 * 60_000) {
  const stale = (await db.query<{ project_id: string; key: string; definition: unknown; tz: string; retention_days: number }>(
    `SELECT c.project_id, c.key, c.definition, p.tz, p.retention_days FROM cohort c JOIN project p ON p.id = c.project_id
     WHERE p.deleted_at IS NULL AND (c.computed_at IS NULL OR c.computed_at::timestamp < ($1::timestamptz AT TIME ZONE 'UTC') - ($2 || ' milliseconds')::interval)`,
    [now, String(freshMs)])).rows;
  let counted = 0, failed = 0;
  const defsOf = new Map<string, ConversionDef[]>();
  for (const c of stale) {
    if (!defsOf.has(c.project_id)) defsOf.set(c.project_id, (await db.query<ConversionDef & { value: ConversionDef["value"] | null; created_at: Date }>(
      "SELECT key, label, kind, rule, value, created_at FROM conversion_def WHERE project_id = $1 ORDER BY key", [c.project_id])).rows.map(({ created_at, ...r }) => ({ ...r, value: r.value ?? undefined, since: created_at.toISOString() })));
    const defs = defsOf.get(c.project_id)!;
    const ctx = { projectId: c.project_id, today: todayIn(c.tz, now), keepDays: c.retention_days, conversions: defs.map(d => d.key), conversionDefs: defs };
    try {
      const fresh = await computeCohort(ch, ctx, c.key, c.definition as never, defs, now);
      await db.query("UPDATE cohort SET computed_at = $3, size = $4 WHERE project_id = $1 AND key = $2", [c.project_id, c.key, fresh.computed_at, fresh.size]);
      counted++;
    } catch (e) { failed++; console.warn(JSON.stringify({ level: "warn", msg: "cohort recount failed", project: c.project_id, cohort: c.key, error: scrubText((e as Error).message) })); }
  }
  return { counted, failed };
}

export const purgePeople = (ch: ClickHouseClient, now = new Date()) => purgeErasures(ch, now);

/** Every live project's built-in skills, in step with our code: a new built-in skill, or a newer text (E9.3). */
export async function syncSkills(db: pg.Pool) {
  const ids = (await db.query<{ id: string }>("SELECT id FROM project WHERE deleted_at IS NULL")).rows;
  let changed = 0;
  for (const { id } of ids) changed += await syncBuiltinSkills(db, id);
  return { projects: ids.length, changed };
}

/** The tag check (E4.2, A21): each live project's main domain, read for our tag line and the site's CSP; daily, and at verification. A project with no address yet has nothing to read. */
export async function tagChecks(db: pg.Pool, o: { projectId?: string; check?: (domain: string, key: string) => Promise<SiteCheck>; tagHost?: string; get?: (u: URL) => Promise<Page> } = {}) {
  const ps = (await db.query<{ id: string; domain: string; pixel_key: string }>(
    `SELECT id, domain, pixel_key FROM project WHERE deleted_at IS NULL AND domain IS NOT NULL AND ($1::uuid IS NULL OR id = $1) ORDER BY id`, [o.projectId ?? null])).rows;
  let blocked = 0, unreachable = 0;
  for (const p of ps) {
    const c = await (o.check ?? ((d, k) => checkSite(d, k, { tagHost: o.tagHost, get: o.get })))(p.domain, p.pixel_key);
    await saveCheck(db, p.id, p.domain, c);
    if (!c.reachable) unreachable++; else if (c.cspFixes.length) blocked++;
  }
  return { checked: ps.length, blocked, unreachable };
}

/** A disconnected connector's sealed sign-in (E11.2): its tokens taken back at the tool where it allows, then deleted. */
export async function connectorRevoke(db: pg.Pool, global: pg.Pool, master: Buffer, p: { projectId: string; secretRef: string; oauth: boolean }, http = publicFetch()) {
  let revoked = "not-offered";
  try {
    if (p.oauth) {
      const kept = JSON.parse(await openSecret(db, p.projectId, p.secretRef, master)) as Kept;
      const clients: Clients = { get: async as => (await global.query<{ client: never }>("SELECT client FROM mcp_client WHERE auth_server = $1", [as])).rows[0]?.client ?? null, set: async () => {} };
      revoked = await revoke({ kept, clients, http });
    }
  } finally { await deleteSecret(db, p.projectId, p.secretRef); }
  return { revoked };
}
