/**
 * LTV and repeat purchase (spec 2026-11-30-shopify-pixel "LTV and repeat purchase", plan 3 Task 4): the customers
 * whose first paid order falls in the period, by the channel (or ad network, or campaign) that first order is credited
 * to, with how many bought again within a year and what each spent by 30, 60, 90, 180 and 365 days after it.
 *
 * A customer is a Shopify customer (`customer_ref`), else a guest by their email hash. Their first order is their
 * earliest paid one (`min(at)`, so it can't go stale). A horizon is counted over the customers who reached it; with none
 * reached yet it is null, never 0. Money is in the project's currency.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { z } from "zod";
import { attributedFrom, type Attribution } from "./attribution.ts";
import { PAID, withFx } from "./compile.ts";
import { PERIOD_PRESETS, resolvePeriod, SpecError, type ProjectContext } from "./spec.ts";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const LtvSpec = z.object({
  kind: z.literal("ltv"),
  period: z.union([z.enum(PERIOD_PRESETS), z.object({ from: day, to: day }), z.object({ last_days: z.number().int().min(1).max(3650) })]),
  by: z.enum(["channel", "ad_source", "ad_campaign"]).default("channel"),
  // the first order's credit: one visit (last or first click); linear would split a customer
  attribution: z.object({ model: z.enum(["last_click", "first_click"]).default("last_click"), window_days: z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(28), z.literal(90)]).default(28) }).default({ model: "last_click", window_days: 28 }),
});
export const LTV_HORIZONS = [30, 60, 90, 180, 365] as const;

export async function runLtv(ch: ClickHouseClient, input: z.input<typeof LtvSpec>, ctx: ProjectContext) {
  const parsed = LtvSpec.safeParse(input);
  if (!parsed.success) throw new SpecError(`Bad ltv spec: ${parsed.error.issues[0]!.path.join(".")} ${parsed.error.issues[0]!.message}`, "kind ltv takes period, by (channel, ad_source or ad_campaign) and attribution { model: last_click | first_click, window_days }.");
  const spec = parsed.data, period = resolvePeriod(spec.period, ctx.today);
  if (!ctx.currency) throw new SpecError("This project has no currency set.", "Set it in Tracking: LTV adds up money in one currency.");
  const a = spec.attribution as Attribution;
  const grp = spec.by === "channel" ? "attributed_channel" : spec.by === "ad_source" ? "if(ad_source = '', '(no ad)', ad_source)" : "if(ad_campaign = '', '(no campaign)', ad_campaign)";
  const reached = (h: number) => `first_at + toIntervalDay(${h}) <= now64(3)`;
  const params = { project: ctx.projectId, from: period.from, to: period.to, pcur: ctx.currency.toUpperCase(), window: a.window_days,
    sfrom: new Date(Date.parse(period.from + "T00:00:00Z") - a.window_days * 86_400_000).toISOString().slice(0, 10) };
  const sql = `
WITH
  paid AS (SELECT if(customer_ref != '', customer_ref, if(email_hash != '', concat('email:', email_hash), '')) AS cust, ref_id, source, at, amount_micros * __fx / 1e6 AS amount
    FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM src_revenue FINAL WHERE project_id = {project:String} AND ${PAID}`)} WHERE cust != ''),
  firsts AS (SELECT cust, min(at) AS first_at, argMin(ref_id, at) AS first_ref, argMin(source, at) AS first_source FROM paid GROUP BY cust
    HAVING toDate(first_at) BETWEEN {from:Date} AND {to:Date}),
  att AS (SELECT ref_id, source, any(${grp}) AS g FROM ${attributedFrom(a)} WHERE project_id = {project:String} GROUP BY ref_id, source),
  per AS (SELECT f.cust AS cust, f.first_at AS first_at, if(att.g = '', 'Unattributed', att.g) AS g,
      countIf(p.at > f.first_at AND p.at <= f.first_at + toIntervalDay(365)) > 0 AS repeat,
      ${LTV_HORIZONS.map(h => `sumIf(p.amount, p.at <= f.first_at + toIntervalDay(${h})) AS r${h}`).join(", ")}
    FROM firsts AS f INNER JOIN paid AS p ON p.cust = f.cust LEFT JOIN att ON att.ref_id = f.first_ref AND att.source = f.first_source
    GROUP BY cust, first_at, g)
SELECT g, count() AS customers, avg(repeat) AS repeat_rate,
  ${LTV_HORIZONS.map(h => `if(countIf(${reached(h)}) = 0, NULL, sumIf(r${h}, ${reached(h)}) / countIf(${reached(h)})) AS ltv_${h}`).join(",\n  ")}
FROM per GROUP BY g ORDER BY customers DESC, g`;
  const res = await ch.query({ query: sql, query_params: params, format: "JSON" });
  const data = ((await res.json()) as { data: Record<string, unknown>[] }).data;
  const n = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);
  const model = a.model === "last_click" ? "last click (the last visit that isn't Direct, else Direct)" : "first click";
  return {
    period,
    rows: data.map(r => ({ dims: { [spec.by]: String(r.g) }, values: { customers: Number(r.customers), repeat_rate: Math.round(Number(r.repeat_rate) * 1000) / 1000,
      ...Object.fromEntries(LTV_HORIZONS.map(h => [`ltv_${h}`, n(r[`ltv_${h}`])])) } })),
    notes: [
      `Customers whose first paid order is from ${period.from} to ${period.to}: Shopify customers, else guests by their email's hash. Money in ${params.pcur}, at the European Central Bank's rate of each day.`,
      `Each first order is credited by ${model}, over the ${a.window_days} days before it; Unattributed when no visit of the buyer is known.`,
      "repeat_rate: the share who paid again within 365 days. ltv_N: revenue per customer by N days after the first order, over the customers who reached it; null when none has yet.",
    ],
  };
}
