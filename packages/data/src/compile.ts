/**
 * The builder (DATA-ARCHITECTURE §7.7): a checked spec becomes one ClickHouse query with bound parameters. Every
 * aggregate is computed twice, once per period (current and comparison), with -If combinators, so the change comes
 * back from the same scan. The project is always the first filter; nothing from the spec is ever pasted into SQL
 * except catalog names, which are fixed strings.
 */
import { attributedFrom } from "./attribution.ts";
import { IN_COHORT, isPlace, TABLES, type Agg, type DimKey } from "./catalog.ts";
import { conversionCondition, liveBuild, ROLLUP_TABLES, valueExpr } from "./rollup.ts";
import { SpecError, type Resolved } from "./spec.ts";

export interface Compiled {
  sql: string;
  params: Record<string, unknown>;
  /** Output column for each dimension and metric, in spec order. */
  dims: { key: DimKey; col: string }[];
  metrics: { name: string; cur: string; prev?: string }[];
  limit: number;
}

/** Money received, as the `revenue` metric counts it: payments, orders and won deals; never failed, canceled, open, lost or refunded. */
export const PAID = "kind IN ('payment', 'order', 'deal') AND status NOT IN ('failed', 'canceled', 'open', 'lost', 'refunded')";

/** Money columns, multiplied by the row's exchange factor when money is asked in one currency. */
const MONEY = /\b(value_micros|spend_micros|amount_micros)\b/g;
/** The ECB's rate per currency and day, the newest fetch of each (fx_daily is ReplacingMergeTree). */
const rates = (x: string) => `SELECT currency AS ${x}_cur, day AS ${x}_day, argMax(rate_to_eur, fetched_at) AS ${x}_rate FROM fx_daily GROUP BY currency, day`;
/**
 * The rows of `inner` (a query with `day`, `currency` and `__pc`, the currency asked for) with `__fx`, each row's factor
 * to that currency from the ECB's rates as of its day (ASOF), via EUR: 1 for the same currency or none (taken as the
 * asked one), 0 when either side has no rate on or before the day. The joined columns have names of their own, so every
 * column of `inner` keeps its plain name outside; EUR is 1.
 */
export const withFx = (inner: string) => `(SELECT t.*, if(t.currency = 'EUR', 1, f_rate) AS __f, if(t.__pc = 'EUR', 1, p_rate) AS __p,
    if(t.currency = '' OR t.currency = t.__pc, 1, if(__f > 0 AND __p > 0, __f / __p, 0)) AS __fx
  FROM (${inner}) AS t
  ASOF LEFT JOIN (${rates("f")}) AS f ON f_cur = t.currency AND t.day >= f_day
  ASOF LEFT JOIN (${rates("p")}) AS p ON p_cur = t.__pc AND t.day >= p_day)`;

function aggExpr([fn, rawArg]: Agg, cond: string, fx = false): string {
  const arg = fx ? rawArg.replace(MONEY, "($1 * __fx)") : rawArg;
  if (fn === "sum") return `sumIf(${arg}, ${cond})`;
  if (fn === "uniqExact") return `uniqExactIf(${arg}, ${cond})`;
  // by region and city: visits only, not the conversions a server sent (`places`, srv = 1)
  if (fn === "uniqExactVisits") return `uniqExactIf(${arg}, ${cond} AND srv = 0)`;
  if (fn === "sumVisits") return `sumIf(${arg}, ${cond} AND srv = 0)`;
  if (fn === "sumIfConv") return `sumIf(${arg}, ${cond} AND conversion = {conv:String})`;
  if (fn === "sumMap") return `sumIf(${arg.replace("{conv}", "{conv:String}")}, ${cond})`;
  if (fn === "sumIfPaid") return `sumIf(${arg}, ${cond} AND ${PAID})`;
  if (fn === "sumIfRefund") return `sumIf(abs(${arg}), ${cond} AND kind = 'refund')`;
  if (fn.startsWith("sumIfDeal:")) return `sumIf(${arg}, ${cond} AND kind = 'deal' AND status = '${fn.slice(10).replace(/[^a-z_]/g, "")}')`;
  if (fn.startsWith("sumIfKind:")) return `sumIf(${arg}, ${cond} AND kind = '${fn.slice(10).replace(/[^a-z_]/g, "")}')`;
  if (fn === "quantile75Raw") return `quantileIf(0.75)(${arg}, ${cond})`;
  if (fn === "quantile75") return `arrayElement(quantilesTDigestMergeIf(0.5, 0.75, 0.9, 0.95, 0.99)(${arg}, ${cond}), 2)`;
  throw new Error(`unknown aggregate ${fn}`);
}

function formulaExpr(formula: string, aggs: Record<string, Agg>, cond: string, fx = false): string {
  return formula.replace(/\b([a-z])\b/g, (whole, name: string) => (aggs[name] ? `(${aggExpr(aggs[name], cond, fx)})` : whole));
}

/**
 * Visits by region and city (`places`): one row per visit and day from raw events, the visits `sessions_mv` makes, with
 * the place, page views and bounces weighted by `sample_rate` as the rollups weigh them, and the asked conversion as
 * the rollups count it (once per visit). The place is one event's (the first with one), so a label never mixes two.
 * With a conversion, the conversions a server sent (WooCommerce, the CDP) are rows of their own (`srv` = 1), as the
 * rollups count them: no place ("(not set)"), and no visit, visitor, page view or bounce. Only the asked days are read.
 */
function placesFrom(r: Resolved, days: string, params: Record<string, unknown>): string {
  const def = r.conversionDef;
  const cond = def ? conversionCondition(def, 0, params) : undefined;
  let conv = "0 AS converted, toInt64(0) AS value_micros, '' AS currency";
  if (def && cond) {
    const fixed = def.value && "fixed" in def.value ? def.value.fixed : undefined;
    if (fixed) params.pvc = fixed.currency.toUpperCase();
    conv = `if(countIf(${cond}) > 0, w, 0) AS converted, toInt64(${valueExpr(def, cond, 0, params)}) * w AS value_micros,
    ${fixed ? "{pvc:String}" : `anyIf(currency, ${cond})`} AS currency`;
  }
  const server = def ? " OR (is_bot = 1 AND bot_name = 'Server')" : "";
  return `(SELECT project_id, day, session_id, is_bot AS srv, max(person_id) AS person_id, max(visitor_id) AS visitor_id,
    argMinIf((events.region, events.region_code, events.city, events.country), ts, events.region != '' OR events.city != '') AS __place,
    __place.1 AS region, __place.2 AS region_code, __place.3 AS city,
    if(__place.1 = '' AND __place.3 = '', max(events.country), __place.4) AS country,
    max(device) AS device, max(channel) AS channel, toInt64(max(sample_rate)) AS w,
    sumIf(sample_rate, type = 'pageview' AND is_bot = 0) AS pageviews,
    if(is_bot = 0 AND countIf(type = 'pageview') = 1, w, 0) AS bounced, if(is_bot = 0 AND countIf(type = 'pageview') > 0, w, 0) AS viewed,
    ${conv}
  FROM events
  WHERE project_id = {project:String} AND (${days}) AND ((is_bot = 0 AND type NOT IN ('identify', 'group', 'set'))${server})
  GROUP BY project_id, day, session_id, is_bot)`;
}

/**
 * A region or city filter, in any case: its label ("Lviv, UA", "Portland, Oregon, US"), the bare name, for a city
 * "<city>, <country>" ("Portland, US": every Portland of the country), for a region its ISO code (UA-46).
 */
function placeMatch(key: DimKey, label: string, p: string, list: boolean): string {
  const v = list ? `{${p}:Array(String)}` : `{${p}:String}`;
  const is = (x: string) => (list ? `has(arrayMap(x -> lower(x), ${v}), lower(${x}))` : `lower(${x}) = lower(${v})`);
  const or = [is(label), is(key)];
  if (key === "city") or.push(is("concat(city, ', ', country)"));
  if (key === "region") or.push(list ? `has(arrayMap(x -> upper(x), ${v}), region_code)` : `region_code = upper(${v})`);
  return `(${or.join(" OR ")})`;
}

/** A saved cohort as the builder needs it: its key and when its membership was last computed. */
export interface CohortAt { key: string; computed_at: string }

export function compile(r: Resolved, projectId: string, cohort?: CohortAt): Compiled {
  const t = TABLES[r.table];
  const params: Record<string, unknown> = { project: projectId, from: r.period.from, to: r.period.to };
  const conv = r.metrics.find(x => x.conversion)?.conversion;
  const other = r.metrics.find(x => x.conversion && x.conversion !== conv)?.conversion;
  if (other) throw new SpecError(`One conversion per query: ${conv} and ${other} were asked together.`,
    `Ask for each conversion in its own query; for the share that goes from one to the next, use kind "funnel" with them as steps.`);
  const places = r.table === "places";
  if (conv && !places) params.conv = conv;

  let curCond = "day BETWEEN {from:Date} AND {to:Date}";
  let prevCond: string | undefined;
  if (r.previous) { params.pfrom = r.previous.from; params.pto = r.previous.to; prevCond = "day BETWEEN {pfrom:Date} AND {pto:Date}"; }

  // the same period last year by date: last year's rows take this year's date, so both meet in one row
  const byWeek = r.spec.dimensions.includes("week");
  const shift: Partial<Record<DimKey, string>> = byWeek ? { day: "day + 364", week: "toMonday(day) + 364", month: "toStartOfMonth(day + 364)" }
    : { day: "addYears(day, 1)", week: "toMonday(addYears(day, 1))", month: "addYears(toStartOfMonth(day), 1)" };
  const byDate = r.spec.compare === "same_period_last_year" && !!prevCond;
  // a period over a year overlaps the one before: a day in both is read twice (ARRAY JOIN), once as this period's on
  // its own date and once as last year's, moved a year on
  const twice = byDate && r.previous!.to >= r.period.from;
  let moved = prevCond;
  if (twice) { curCond = `__ly = 0 AND ${curCond}`; prevCond = `__ly = 1 AND ${prevCond}`; moved = "__ly = 1"; }
  const expr = (key: DimKey) => (byDate && shift[key] ? `if(${moved}, ${shift[key]}, ${t.dims[key]})` : t.dims[key]!);
  const dims = r.spec.dimensions.map((key, i) => ({ key, col: `d${i}`, expr: expr(key) }));
  const metrics = r.metrics.map((x, i) => {
    const { formula, aggs } = places ? x.metric.place! : x.metric;
    return {
      name: x.name, cur: `m${i}_cur`, prev: prevCond ? `m${i}_prev` : undefined,
      curExpr: formulaExpr(formula, aggs, curCond, !!r.currency),
      prevExpr: prevCond ? formulaExpr(formula, aggs, prevCond, !!r.currency) : undefined,
    };
  });

  // the two periods only: a comparison a year before doesn't read the year between
  const where = ["project_id = {project:String}", prevCond ? `(${curCond} OR ${prevCond})` : curCond];
  if (r.spec.cohort) {
    if (!cohort || cohort.key !== r.spec.cohort) throw new Error(`cohort ${r.spec.cohort} not resolved`);
    Object.assign(params, { ck: cohort.key, cat: cohort.computed_at });
    // a filter unless the cohort is a dimension (then both sides are shown)
    if (!r.spec.dimensions.includes("in_cohort")) where.push(`person_id IN ${IN_COHORT}`);
  }
  // a rollup table keeps only each day's live build (rollup.ts)
  if (!r.attribution && !places && (ROLLUP_TABLES as readonly string[]).includes(t.from)) where.push(liveBuild());
  r.spec.filters.forEach((f, i) => {
    const col = `toString(${expr(f.dimension)})`, p = `f${i}`;
    const negate = f.op === "neq" || f.op === "not_in";
    if (isPlace(f.dimension) && f.op !== "contains") {
      const list = f.op === "in" || f.op === "not_in" || Array.isArray(f.value);
      params[p] = list ? (Array.isArray(f.value) ? f.value : [f.value]) : f.value;
      where.push(`${negate ? "NOT " : ""}${placeMatch(f.dimension, col, p, list)}`);
    } else if (f.op === "contains") {
      params[p] = Array.isArray(f.value) ? f.value[0] ?? "" : f.value;
      where.push(`positionCaseInsensitive(${col}, {${p}:String}) > 0`);
    } else if (f.op === "in" || f.op === "not_in" || Array.isArray(f.value)) {
      params[p] = Array.isArray(f.value) ? f.value : [f.value];
      where.push(`${col} ${negate ? "NOT IN" : "IN"} {${p}:Array(String)}`);
    } else {
      params[p] = f.value;
      where.push(`${col} ${negate ? "!=" : "="} {${p}:String}`);
    }
  });

  const money = places ? "value_micros != 0 AND " : "";
  const order = r.spec.order ? metrics[r.metrics.findIndex(x => x.name === r.spec.order!.metric)] : metrics[0];
  const select = [
    ...dims.map(d => `${d.expr} AS ${d.col}`),
    ...metrics.flatMap(x => [`${x.curExpr} AS ${x.cur}`, ...(x.prevExpr ? [`${x.prevExpr} AS ${x.prev}`] : [])]),
    // with conversion: rows with no rate on or before their day, and amounts sent without a currency (taken as the project's);
    // by region and city a row is a visit, so only the visits with money count
    ...(r.currency ? [`countIf(__fx = 0 AND ${money}${curCond}) AS __nofx`, `countIf(currency = '' AND ${money}${curCond}) AS __nocur`] : []),
  ];
  // money in one currency: each row gets its factor from the ECB's rates as of its day (ASOF), via EUR
  // by region and city the table is the asked days' visits, made here
  // with attribution: each revenue row credited to the visits before it (attribution.ts), read like any revenue row
  if (r.attribution) {
    const afrom = r.previous && r.previous.from < r.period.from ? r.previous.from : r.period.from;
    Object.assign(params, { sfrom: new Date(Date.parse(afrom + "T00:00:00Z") - r.attribution.window_days * 86_400_000).toISOString().slice(0, 10), window: r.attribution.window_days });
    select.push(`${aggExpr(["sumIfPaid", "amount_micros"], `${curCond} AND attributed_channel != 'Unattributed'`, !!r.currency)} AS __att`, `${aggExpr(["sumIfPaid", "amount_micros"], curCond, !!r.currency)} AS __all`);
  }
  const base = r.attribution ? attributedFrom(r.attribution, { previous: !!r.previous }) : places ? placesFrom(r, ["day BETWEEN {from:Date} AND {to:Date}", ...(r.previous ? ["day BETWEEN {pfrom:Date} AND {pto:Date}"] : [])].join(" OR "), params) : t.from;
  let from = base;
  if (r.currency) {
    params.pcur = r.currency;
    from = withFx(`SELECT *, {pcur:String} AS __pc FROM ${base} WHERE project_id = {project:String}`);
  }
  const sql = [
    `SELECT ${select.join(",\n  ")}`,
    `FROM ${from}${twice ? " ARRAY JOIN [0, 1] AS __ly" : ""}`,
    `WHERE ${where.join(" AND ")}`,
    dims.length ? `GROUP BY ${dims.map(d => d.col).join(", ")} WITH TOTALS` : "",
    dims.length ? `ORDER BY ${order.cur} ${r.spec.order?.dir === "asc" ? "ASC" : "DESC"}, ${dims.map(d => d.col).join(", ")}` : "",
    dims.length ? `LIMIT ${r.spec.limit + 1}` : "",
  ].filter(Boolean).join("\n");

  return { sql, params, dims: dims.map(({ key, col }) => ({ key, col })), metrics: metrics.map(({ name, cur, prev }) => ({ name, cur, prev })), limit: r.spec.limit };
}
