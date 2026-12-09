/**
 * Events per project per month (billing design 2026-11-30, "Over the limit"): hourly, from ClickHouse `events`, the
 * count the `project_sends_a_lot` alert makes per day, kept in `project_usage` (regional 0040) for the Plan section.
 * A Free project over its limit is marked `free_over` for the watchdog's `free_over_limit` alert, and only while billing
 * is enforced (BILLING_ENFORCE=on): in the beta every project is counted and none is marked. Nothing is dropped or
 * sampled: ingest never stops in beta.
 *
 * Usage pricing (2026-12-05): the four meters in `project_meter` and the usage emails are billing's (ee/), which the
 * usage job hands this pass's event counts to; this file counts events only.
 *
 * The month is the project's own (`day` is in its time zone). From the month before today's day onward, so the 1st
 * still closes the month that just ended.
 */
import type pg from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import { METER_INFO } from "@nextanalytica/core/meters";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UsageDeps {
  db: Pick<pg.Pool, "query">; ch: Pick<ClickHouseClient, "query">; now?: Date;
  /** Which of these projects are on a money plan (billing's na_plans); absent, none is marked over. */
  money?: (projects: string[]) => Promise<Set<string>>;
  /** Billing is enforced (BILLING_ENFORCE=on); off or absent, none is marked over and no plan is asked. */
  enforce?: boolean;
}

/** A project's events in a month, as ClickHouse counts them. */
export type EventCount = { project_id: string; month: string; n: string };

/** The count into `project_usage`; `events` is ClickHouse's rows of real projects (a UUID), for the meters. */
export async function countUsage(d: UsageDeps): Promise<{ projects: number; freeOver: number; events: EventCount[] }> {
  const today = (d.now ?? new Date()).toISOString().slice(0, 10);
  const rows = (await (await d.ch.query({
    query: `SELECT project_id, toString(toStartOfMonth(day)) AS month, toString(count()) AS n FROM events WHERE day >= toStartOfMonth(toDate({today:String}) - 1)
            GROUP BY project_id, month ORDER BY project_id, month`,
    query_params: { today }, format: "JSONEachRow" })).json<EventCount>()).filter(r => UUID.test(r.project_id));
  const limit = METER_INFO.events.free;
  const over = [...new Set(rows.filter(r => Number(r.n) > limit).map(r => r.project_id))];
  const paid = d.enforce && d.money ? (over.length ? await d.money(over) : new Set<string>()) : new Set(over);
  const freeOver = rows.map(r => Number(r.n) > limit && !paid.has(r.project_id));
  if (rows.length) await d.db.query(
    `INSERT INTO project_usage (project_id, month, events, free_over, counted_at)
     SELECT u.p, u.m, u.n, u.o, now() FROM unnest($1::uuid[], $2::date[], $3::bigint[], $4::bool[]) AS u(p, m, n, o) JOIN project ON project.id = u.p
     ON CONFLICT (project_id, month) DO UPDATE SET events = EXCLUDED.events, free_over = EXCLUDED.free_over, counted_at = EXCLUDED.counted_at`,
    [rows.map(r => r.project_id), rows.map(r => r.month), rows.map(r => Number(r.n)), freeOver]);
  return { projects: new Set(rows.map(r => r.project_id)).size, freeOver: freeOver.filter(Boolean).length, events: rows };
}
