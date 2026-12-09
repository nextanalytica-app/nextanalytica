/**
 * Search Console for your agent (BACKLOG E8.4, §7.9 `seo_queries`, `seo_pages`): the site's queries or pages with
 * clicks, impressions, click-through rate and average position over a period, and "almost there" rows: a position
 * range (8 to 15 is page one's bottom and page two's top, where a small change moves clicks most).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { z } from "zod";
import { checkPeriod, historyNote, PERIOD_PRESETS, type ProjectContext } from "./spec.ts";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const SeoSpec = z.object({
  period: z.union([z.enum(PERIOD_PRESETS), z.object({ from: day, to: day })]).default("last_28_days"),
  contains: z.string().max(200).optional().describe("Only rows whose query (or page) contains this text."),
  page: z.string().max(500).optional().describe("seo_queries: only queries that led to this page (its full address)."),
  min_position: z.number().min(1).max(100).optional(), max_position: z.number().min(1).max(100).optional(),
  min_impressions: z.number().int().min(0).default(10),
  order: z.enum(["clicks", "impressions", "position", "ctr"]).default("clicks"),
  limit: z.number().int().min(1).max(100).default(25),
});

export async function seoRows(ch: ClickHouseClient, ctx: ProjectContext, by: "query" | "page", input: z.input<typeof SeoSpec>) {
  // Search Console's imported history: up to 16 months back
  const s = SeoSpec.parse(input), period = checkPeriod(s.period, ctx, "search"), arriving = historyNote(ctx, "search");
  const where = ["project_id = {project:String}", "day BETWEEN {from:Date} AND {to:Date}"];
  const params: Record<string, unknown> = { project: ctx.projectId, from: period.from, to: period.to, minImp: s.min_impressions, lim: s.limit };
  if (s.contains) { where.push(`positionCaseInsensitive(${by}, {contains:String}) > 0`); params.contains = s.contains; }
  if (s.page && by === "query") { where.push("page = {page:String}"); params.page = s.page; }
  // aliases differ from the columns: an alias named like a column would shadow it inside the other sums
  const having = ["n_imp >= {minImp:UInt64}"];
  if (s.min_position !== undefined) { having.push("n_pos >= {minPos:Float64}"); params.minPos = s.min_position; }
  if (s.max_position !== undefined) { having.push("n_pos <= {maxPos:Float64}"); params.maxPos = s.max_position; }
  const order = { clicks: "n_clicks DESC", impressions: "n_imp DESC", position: "n_pos ASC", ctr: "n_ctr DESC" }[s.order];
  const r = await ch.query({ query: `SELECT ${by} AS key, sum(clicks) AS n_clicks, sum(impressions) AS n_imp, round(sum(clicks) / nullIf(sum(impressions), 0), 4) AS n_ctr,
      round(sum(position_weighted) / nullIf(sum(impressions), 0), 1) AS n_pos
    FROM src_search_daily FINAL WHERE ${where.join(" AND ")} GROUP BY key HAVING ${having.join(" AND ")} ORDER BY ${order}, key LIMIT {lim:UInt32}`, query_params: params, format: "JSONEachRow" });
  const rows = (await r.json<{ key: string; n_clicks: string; n_imp: string; n_ctr: number | null; n_pos: number | null }>())
    .map(x => ({ [by]: x.key, clicks: Number(x.n_clicks), impressions: Number(x.n_imp), ctr: x.n_ctr, position: x.n_pos }));
  return { period, rows, notes: ["Search Console days are Google's days (Pacific time); the newest two or three days are incomplete.", ...(arriving ? [arriving] : []), ...(rows.length ? [] : ["No Search Console rows: connect Search Console under Sources, or widen the period."])] };
}
