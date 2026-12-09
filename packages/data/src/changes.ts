/**
 * `find_changes` (DATA-ARCHITECTURE §7.7): what moved a metric between two periods. For each dimension the metric's
 * data has (channel, campaign, landing page, page, device, country, ...), it compares every value's current and
 * previous number and ranks the values by their share of the total change. A count or an amount adds up, so shares
 * add up to the whole change. A ratio (bounce rate, conversion rate) doesn't, so its values are ranked by impact:
 * the rate's change times the value's current weight.
 *
 * The answer to "why did demos drop on Tuesday" is usually here, or on the timeline (`get_timeline`).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { isPlace, METRIC_BY_KEY, placeMetrics, TABLES, type DimKey, type TableKey } from "./catalog.ts";
import { runQuery, type Answer } from "./query.ts";
import { closest, filterList, SpecError, type ProjectContext, type SpecInput } from "./spec.ts";

/** The dimensions tried, in the order an analyst would look. */
const ORDER: DimKey[] = ["channel", "utm_campaign", "landing_route", "route", "device", "country", "region", "city", "ai_source", "referrer_host", "ad_source", "campaign", "keyword", "search_query", "search_page", "source_medium", "ga4_page", "form", "field", "event_name", "error_kind"];

export interface Contributor { dimension: DimKey; value: string; current: number | null; previous: number | null; delta: number; share: number | null }
export interface Changes {
  metric: string;
  period: Answer["period"]; compare: Answer["compare"];
  total: { current: number | null; previous: number | null; delta: number | null; change: number | null };
  by_dimension: { dimension: DimKey; top: Contributor[] }[];
  /** The few biggest movers across all dimensions. */
  biggest: Contributor[];
  notes: string[];
}

export async function findChanges(ch: ClickHouseClient, input: { metric: string; period: SpecInput["period"]; filters?: SpecInput["filters"]; dimensions?: DimKey[]; compare?: "previous_period" | "same_period_last_year" }, ctx: ProjectContext): Promise<Changes> {
  const key = input.metric.replace(/\[.*$/, "");
  const metric = METRIC_BY_KEY.get(key);
  if (!metric) { const c = closest(String(input.metric), [...METRIC_BY_KEY.keys()]); throw new SpecError(`Unknown metric "${input.metric}".`, (c.length ? `Closest: ${c.join(", ")}. ` : "") + "describe_data lists every metric."); }
  const additive = metric.unit === "count" || metric.unit === "money";
  const weightMetric = metric.table === "acquisition" ? "acq_visits" : metric.table === "pages" ? "pageviews" : metric.table === "ads" ? "impressions" : metric.table === "search" ? "search_impressions" : metric.table === "forms" ? "form_starts" : undefined;
  const filters = filterList(input.filters);
  // region and city: visits and visitors read the visits table, which has them; another metric with a place reading
  // reads `places` (a conversion's needs its rules loaded). With a region or city filter every breakdown reads there,
  // so only that table's dimensions are tried.
  const placeFilter = filters.some(f => isPlace(f.dimension));
  if (placeFilter && !metric.place) throw new SpecError(`${input.metric} can't be read by region or city; these can: ${placeMetrics().join(", ")}.`, "Ask it without the region or city filter, or by country.");
  const conv = /\[(.+)\]$/.exec(input.metric)?.[1];
  const rulesLoaded = !metric.perConversion || !!(conv && ctx.conversionDefs?.some(d => d.key === conv));
  const tableFor = (d: DimKey): TableKey => ((isPlace(d) || placeFilter) && metric.place && metric.table !== "sessions" ? "places" : metric.table);
  const canTry = (d: DimKey) => {
    const t = tableFor(d);
    return !!TABLES[t].dims[d] && filters.every(f => TABLES[t].dims[f.dimension]) && (t !== "places" || rulesLoaded);
  };
  const tryable = (input.dimensions ?? ORDER).filter(d => canTry(d) && !filters.some(f => f.dimension === d));
  // six dimensions, as before; region and city come on top, so they never push another one out
  const six = new Set(tryable.filter(d => !isPlace(d)).slice(0, 6));
  const dims = tryable.filter(d => isPlace(d) || six.has(d));

  const compare = input.compare ?? "previous_period";
  const total = await runQuery(ch, { metrics: [input.metric], period: input.period, filters: input.filters, compare }, ctx);
  const t = total.totals[input.metric];
  const totalDelta = t.value !== null && t.previous !== null && t.previous !== undefined ? t.value - t.previous : null;

  const byDimension: Changes["by_dimension"] = [];
  for (const d of dims) {
    // a place is read from raw events: the weight of a ratio there is the visits (page views for a bounce rate)
    const placeWeight = tableFor(d) === "places" && weightMetric === "acq_visits" ? "visits" : weightMetric;
    const metrics = !additive && placeWeight ? [input.metric, placeWeight] : [input.metric];
    const a = await runQuery(ch, { metrics, dimensions: [d], period: input.period, filters: input.filters, compare, limit: 50 }, ctx);
    const rows = a.rows.map(r => {
      const v = r.values[input.metric];
      const cur = v.value ?? 0, prev = v.previous ?? 0;
      // a ratio's impact: its change, weighted by how much of the current volume this value is
      const weight = !additive && placeWeight ? (r.values[placeWeight].value ?? 0) / Math.max(1, a.totals[placeWeight].value ?? 1) : 1;
      const delta = additive ? cur - prev : (cur - prev) * weight;
      return { dimension: d, value: String(r.dims[d]), current: v.value, previous: v.previous ?? null, delta, share: additive && totalDelta ? delta / totalDelta : null };
    });
    rows.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta));
    byDimension.push({ dimension: d, top: rows.slice(0, 5) });
  }
  const biggest = byDimension.flatMap(b => b.top.slice(0, 2)).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta)).slice(0, 5);

  return {
    metric: input.metric, period: total.period, compare: total.compare,
    total: { current: t.value, previous: t.previous ?? null, delta: totalDelta, change: t.change ?? null },
    by_dimension: byDimension, biggest,
    notes: [
      ...total.notes,
      additive ? "share is a value's part of the whole change; within one dimension the shares add up to 1." : "For a ratio, delta is the rate's change weighted by the value's share of current volume (its impact), not a share of the total.",
      "Check get_timeline for launches, campaigns or site changes on the same days.",
    ],
  };
}
