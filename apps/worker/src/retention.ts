/**
 * Changing how long a project's history is kept: the rows already stored carry their own `retention_days` (copied at
 * insert), and ClickHouse deletes by `day + retention_days`, so a longer window must be written into the old rows too.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import { HISTORY_TABLES } from "./sources/sync.ts";

/** Every table whose TTL reads `retention_days` (schema.sql; a test keeps the two in step). */
export const RETENTION_TABLES: readonly string[] = [
  "events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily",
  "r_errors_daily", "r_crawls_daily", "r_events_daily", "r_builds", "src_ads_daily", "src_ads_ad_daily", "src_gclid_ads", "src_gclid_asked", "src_search_daily", "src_bing_daily", "src_revenue", "src_analytics_daily",
  "src_analytics_pages_daily", "src_analytics_geo_daily", "mcp_tool_calls",
];

const validDays = (job: string, days: unknown): number => {
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 65_535) throw new Error(`${job}: days must be a whole number from 1 to 65535, got ${String(days)}`);
  return days;
};

/**
 * Sets `retention_days` on every row of a project, table by table. Each mutation is submitted and left to ClickHouse,
 * which applies a table's mutations in the order they came: waiting for one rewrote every part of the table within
 * the HTTP request's 30 s and the job's lease, and a retry after a timeout queued the same mutation again. A later
 * mutation with a newer value is queued after an earlier one, so the newest wins. Rows that already have the value are
 * left alone, so a second run rewrites nothing. `days` is a whole number from 1 to 65535 (UInt16).
 *
 * GA4's and Search Console's tables (`HISTORY_TABLES`) are only ever raised: their rows are kept while the project
 * exists (`SOURCE_KEEP_DAYS`, stamped by the sync and the history import), so a project's retention never shortens
 * them; a row an older sync stamped with the project's days is raised like any other.
 */
export async function setRetentionRows(ch: ClickHouseClient, projectId: string, days: number) {
  validDays("set_retention", days);
  if (!projectId) throw new Error("set_retention: projectId is required");
  for (const t of RETENTION_TABLES) {
    await ch.command({
      query: `ALTER TABLE ${t} UPDATE retention_days = {d:UInt16} WHERE project_id = {p:String} AND retention_days ${HISTORY_TABLES.has(t) ? "<" : "!="} {d:UInt16}`,
      query_params: { d: days, p: projectId },
      clickhouse_settings: { mutations_sync: "0" },
    });
  }
  return { tables: RETENTION_TABLES.length };
}

/**
 * The `extend_retention` job: a whole region's move to a longer history (`support retention <days> --all`), one
 * mutation a table instead of one a project and table. Every row keeping fewer than `days` is raised to them; a row
 * keeping more is never lowered. Submitted without waiting, as `setRetentionRows`; `system.mutations` shows progress.
 */
export async function extendRetentionRows(ch: ClickHouseClient, days: number) {
  validDays("extend_retention", days);
  for (const t of RETENTION_TABLES) {
    await ch.command({
      query: `ALTER TABLE ${t} UPDATE retention_days = {d:UInt16} WHERE retention_days < {d:UInt16}`,
      query_params: { d: days },
      clickhouse_settings: { mutations_sync: "0" },
    });
  }
  return { tables: RETENTION_TABLES.length, days };
}

export const RETENTION_ROUNDS = 3;

/**
 * The `set_retention` job. Its payload's `days` is only a hint: the project's own `retention_days` is the truth, read
 * here, so a change made while the job waits or runs is never lost. After each pass is submitted the value is read
 * again and, if it moved meanwhile, a pass with the new value is queued after it, so the newest wins (at most three
 * rounds; a later change queues its own job). A deleted or missing project ends the job quietly.
 */
export async function applyRetention(db: pg.Pool, ch: ClickHouseClient, projectId: string) {
  if (!projectId) throw new Error("set_retention: projectId is required");
  const read = async () => (await db.query<{ retention_days: number }>("SELECT retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0]?.retention_days;
  let days = await read();
  if (days === undefined) return { tables: 0, days: null, rounds: 0 };
  for (let rounds = 1; ; rounds++) {
    const { tables } = await setRetentionRows(ch, projectId, days);
    const next = await read();
    if (next === undefined || next === days || rounds >= RETENTION_ROUNDS) return { tables, days, rounds };
    days = next;
  }
}
