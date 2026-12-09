/**
 * The three lines on a project's page (BACKLOG E7.8, prototype `usageStrip` and the live lead): visitors in the last
 * five minutes, visits today in the project's time zone (through the builder, so it agrees with what an agent gets),
 * and the events stored in the kept window.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { getLive } from "./persons.ts";
import { runQuery } from "./query.ts";
import type { ProjectContext } from "./spec.ts";

export interface Pulse { visitors_now: number; visits_today: number; events_stored: number; keep_days: number }

export async function getPulse(ch: ClickHouseClient, ctx: ProjectContext, now = new Date()): Promise<Pulse> {
  const from = new Date(ctx.today + "T00:00:00Z"); from.setUTCDate(from.getUTCDate() - (ctx.keepDays - 1));
  const [live, today, stored] = await Promise.all([
    getLive(ch, ctx, now),
    runQuery(ch, { metrics: ["visits"], period: "today" }, ctx),
    ch.query({
      query: "SELECT count() AS n FROM events WHERE project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date}",
      query_params: { project: ctx.projectId, from: from.toISOString().slice(0, 10), to: ctx.today }, format: "JSON",
    }).then(r => r.json() as Promise<{ data: { n: string }[] }>),
  ]);
  return {
    visitors_now: live.visitors_now,
    visits_today: today.totals.visits?.value ?? 0,
    events_stored: Number(stored.data[0]?.n ?? 0),
    keep_days: ctx.keepDays,
  };
}
