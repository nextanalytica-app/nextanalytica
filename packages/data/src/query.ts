/**
 * `query` (DATA-ARCHITECTURE §7.7): check the spec, build one query, run it, and hand back a small answer: rows ranked,
 * each metric with its comparison and change already computed, totals, whether there are more rows, and the notes an
 * agent must read before it uses the numbers (the period, attribution, what a table can't see).
 */
import { AD_DIMS, runAdRoas } from "./roas.ts";
import type { ClickHouseClient } from "@clickhouse/client";
import { AD_ROAS_METRICS, DERIVED, isPlace, METRIC_BY_KEY, TABLES, type TableKey } from "./catalog.ts";
import { compile, type CohortAt } from "./compile.ts";
import { checkMixed, checkSpec, filterList, historyNote, sinceNote, SpecError, type Period, type ProjectContext, type SpecInput } from "./spec.ts";

export interface Value { value: number | null; previous?: number | null; change?: number | null }
export interface Answer {
  period: { from: string; to: string };
  compare?: { from: string; to: string };
  rows: { dims: Record<string, string | number>; values: Record<string, Value> }[];
  totals: Record<string, Value>;
  /** With `show_sql`: each statement run, with its parameters. */
  sql?: { sql: string; params: Record<string, unknown> }[];
  more: boolean;
  notes: string[];
  /** With attribution: the model, the window and the share of revenue with a known journey (0 to 1). */
  attribution?: { model: string; window_days: number; coverage: number | null };
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Change as a fraction (0.12 is +12%); null when there is nothing to compare with. */
export const change = (cur: number | null, prev: number | null | undefined) =>
  cur === null || prev === null || prev === undefined || prev === 0 ? null : (cur - prev) / Math.abs(prev);

/**
 * Metrics from different tables (visits from sessions, page views from pages, conversions from conversions) are asked
 * once per table with the same dimensions and filters, and the rows are joined on their dimension values. Every
 * dimension and filter must exist in every table asked; if not, the answer says which.
 */
/** A derived metric's name: `roas`, or `cost_per_conversion[demo]`. */
const derivedOf = (name: string) => { const m = /^([a-z_]+)(?:\[([a-z0-9_-]+)\])?$/.exec(name); return m && DERIVED[m[1]!] ? { key: m[1]!, conv: m[2] } : null; };
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? null : Math.round((a / b) * 10_000) / 10_000);

/**
 * Ratios across sources (E8.8): the parts are asked in the project's currency on the same date dimensions, then each
 * row and the totals get the ratio, with its comparison. The parts stay out of the answer unless asked for too.
 */
async function runDerived(ch: ClickHouseClient, input: SpecInput, ctx: ProjectContext, cohort?: CohortAt): Promise<Answer> {
  const asked = input.metrics ?? [], derived = asked.map(n => ({ name: n, d: derivedOf(n) })).filter(x => x.d) as { name: string; d: { key: string; conv?: string } }[];
  for (const x of derived) if (x.d.key === "cost_per_conversion" && !x.d.conv) throw new SpecError(`"cost_per_conversion" needs a conversion: cost_per_conversion[${ctx.conversions[0] ?? "signup"}].`);
  const dims = (input.dimensions ?? []) as string[];
  if (dims.some(d => !["day", "week", "month", "weekday"].includes(d))) throw new SpecError(`${derived.map(x => x.name).join(", ")} can be split by day, week, month or weekday only.`, "Ads, revenue and the site's conversions share only their days.");
  const parts = [...new Set([...asked.filter(n => !derivedOf(n)), ...derived.flatMap(x => DERIVED[x.d.key]!.parts(x.d.conv))])];
  const a = await runQuery(ch, { ...input, metrics: parts, in_project_currency: true } as SpecInput, ctx, cohort);
  // each part keeps its own top rows: past that, the parts' rows wouldn't be the same days, and a ratio would be wrong
  if (a.more && dims.length) throw new SpecError(`Too many ${dims[0]}s for ${derived.map(x => x.name).join(", ")} in one answer.`, "Ask by week or month, or for a shorter period.");
  const add = (values: Record<string, Value>) => {
    const out: Record<string, Value> = {};
    for (const n of asked) {
      const d = derivedOf(n);
      if (!d) { if (values[n]) out[n] = values[n]!; continue; }
      const [p, q] = DERIVED[d.key]!.parts(d.conv), cur = ratio(values[p]?.value, values[q]?.value);
      out[n] = a.compare ? { value: cur, previous: ratio(values[p]?.previous, values[q]?.previous), change: change(cur, ratio(values[p]?.previous, values[q]?.previous)) } : { value: cur };
    }
    return out;
  };
  return { ...a, rows: a.rows.map(r => ({ dims: r.dims, values: add(r.values) })), totals: add(a.totals),
    notes: [...a.notes, `${derived.map(x => x.name).join(", ")}: computed from ${[...new Set(derived.flatMap(x => DERIVED[x.d.key]!.parts(x.d.conv)))].join(", ")}; empty where a part has nothing.`] };
}

/**
 * By ad network, account, campaign, ad set or ad under an attribution model: ROAS's metrics come from roas.ts. Revenue
 * alone by network or campaign stays the visit's own (its utm_campaign), as before.
 */
const adRoas = (input: SpecInput) => !!input.attribution && !!input.dimensions?.length && (input.dimensions as string[]).every(d => (AD_DIMS as readonly string[]).includes(d))
  && (input.metrics ?? []).every(m => AD_ROAS_METRICS.includes(m)) && ((input.metrics ?? []).some(m => m !== "revenue") || (input.dimensions as string[]).some(d => ["ad_account", "ad_set", "ad"].includes(d)));

export async function runQuery(ch: ClickHouseClient, input: SpecInput, ctx: ProjectContext, cohort?: CohortAt): Promise<Answer> {
  if (adRoas(input)) return runAdRoas(ch, input, ctx);
  if ((input.metrics ?? []).some(n => derivedOf(n))) return runDerived(ch, input, ctx, cohort);
  const tableOf = (name: string) => METRIC_BY_KEY.get(name.replace(/\[.*$/, ""))?.table;
  const groups = new Map<TableKey | undefined, string[]>();
  for (const name of input.metrics ?? []) groups.set(tableOf(name), [...(groups.get(tableOf(name)) ?? []), name]);
  // by region or city every metric reads the visits of the asked days at once (`places`)
  const placed = [...((input.dimensions ?? []) as string[]), ...filterList(input.filters).map(f => f.dimension)].some(isPlace);
  if (groups.size <= 1 || groups.has(undefined) || placed) return runOne(ch, input, ctx, cohort);
  checkMixed(input, [...groups.keys()] as TableKey[], ctx);
  const orderBy = (Array.isArray(input.order) ? input.order[0] : input.order) as { metric: string; dir?: string } | undefined;

  const parts: Answer[] = [];
  for (const [table, metrics] of groups.entries()) {
    const order = orderBy && metrics.includes(orderBy.metric) ? orderBy : undefined;
    // attribution credits revenue; the other parts (spend for roas) are read as they are
    const a = await runOne(ch, { ...input, metrics, order: order as SpecInput["order"], limit: 50, attribution: table === "revenue" ? input.attribution : undefined }, ctx, cohort);
    // where data starts differs by table (a source's imported history reaches further back): say whose it is
    parts.push({ ...a, notes: a.notes.map(n => n.startsWith("Data starts on ") ? `${metrics.join(", ")}: ${n}` : n) });
  }
  const key = (d: Record<string, string | number>) => JSON.stringify(d);
  const rows = new Map<string, Answer["rows"][number]>();
  for (const a of parts) for (const r of a.rows) {
    const k = key(r.dims), cur = rows.get(k) ?? { dims: r.dims, values: {} };
    Object.assign(cur.values, r.values); rows.set(k, cur);
  }
  const om = orderBy?.metric ?? input.metrics[0], dir = orderBy?.dir === "asc" ? 1 : -1;
  const merged = [...rows.values()].sort((a, b) => dir * ((a.values[om]?.value ?? -Infinity) - (b.values[om]?.value ?? -Infinity)));
  const limit = input.limit ?? 20;
  const attribution = parts.find(p => p.attribution)?.attribution;
  return {
    ...(attribution ? { attribution } : {}),
    period: parts[0].period, compare: parts[0].compare,
    rows: merged.slice(0, limit),
    totals: Object.assign({}, ...parts.map(a => a.totals)),
    more: merged.length > limit || parts.some(a => a.more),
    notes: [...new Set(parts.flatMap(a => a.notes))],
    ...(input.show_sql ? { sql: parts.flatMap(a => a.sql ?? []) } : {}),
  };
}

/** The AI assistants channel counts only visits that say where they came from (§16 item 7, DATA-ARCHITECTURE B). */
export const AI_UNDERCOUNTED = "AI assistants is undercounted: apps that strip the referrer and add no UTM land in Direct.";

/** How many days before an answer's start a visit with a place still says places were recorded then. */
const PLACES_LOOKBACK = 31;
/**
 * The first day with a region or city from a bounded range (the answer's start, less a month, to today), read in the
 * table's order and stopped at the first row: once places are recorded, that is the range's first granules.
 */
export const placesNoteQuery = (projectId: string, from: string, today: string) => ({
  query: `SELECT toString(day) AS first FROM sessions
WHERE project_id = {p:String} AND day BETWEEN {from:Date} - ${PLACES_LOOKBACK} AND {today:Date} AND (region != '' OR city != '')
ORDER BY project_id, day LIMIT 1`,
  query_params: { p: projectId, from, today },
});

/**
 * Visits before the release that kept region and city have none: an answer by them over a period (or comparison) that
 * starts before the project's first visit with one says so.
 */
async function placesNote(ch: ClickHouseClient, projectId: string, today: string, period: Period, previous?: Period): Promise<string | undefined> {
  const from = previous?.from ?? period.from;
  const res = await ch.query({ ...placesNoteQuery(projectId, from, today), format: "JSON" });
  const first = ((await res.json()) as { data: { first: string }[] }).data[0]?.first;
  if (!first) return "Region and city are recorded from now on; no visit has them yet.";
  if (from < first) return `Region and city are recorded from ${first}; earlier visits show "(not set)".`;
  return undefined;
}

async function runOne(ch: ClickHouseClient, input: SpecInput, ctx: ProjectContext, cohort?: CohortAt): Promise<Answer> {
  const r = checkSpec(input, ctx);
  const c = compile(r, ctx.projectId, cohort);
  const res = await ch.query({ query: c.sql, query_params: c.params, format: "JSON" });
  const json = (await res.json()) as { data: Record<string, unknown>[]; totals?: Record<string, unknown> };

  const values = (row: Record<string, unknown>) => Object.fromEntries(c.metrics.map(mm => {
    const value = num(row[mm.cur]);
    if (!mm.prev) return [mm.name, { value }];
    const previous = num(row[mm.prev]);
    return [mm.name, { value, previous, change: change(value, previous) }];
  }));

  // the same period last year by date: a comparison day with no date this year (02-29) or a partial edge stays in the
  // totals, not as a row of its own
  const monday = (d: string) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const bucket: Partial<Record<string, (d: string) => string>> = { day: d => d, week: monday, month: d => d.slice(0, 8) + "01" };
  const inPeriod = (row: Record<string, unknown>) => c.dims.every(d => { const b = bucket[d.key]; return !b || (String(row[d.col]) >= b(r.period.from) && String(row[d.col]) <= b(r.period.to)); });
  const data = r.spec.compare === "same_period_last_year" ? json.data.filter(inPeriod) : json.data;
  const rows = data.slice(0, c.limit).map(row => ({
    dims: Object.fromEntries(c.dims.map(d => [d.key, row[d.col] as string | number])),
    values: values(row),
  }));
  const totals = c.dims.length ? values(json.totals ?? {}) : (data[0] ? values(data[0]) : {});

  const notes = [
    `Period ${r.period.from} to ${r.period.to}${r.previous ? `, compared with ${r.previous.from} to ${r.previous.to}` : ""}, in the project's time zone.`,
  ];
  if (TABLES[r.table].note) notes.push(TABLES[r.table].note!);
  const arriving = historyNote(ctx, r.table);
  if (arriving) notes.push(arriving);
  if (r.currency) {
    const t = (json.totals && c.dims.length ? json.totals : data[0]) ?? {};
    notes.push(`Money is in ${r.currency}, converted at the European Central Bank's rate of each day (the last one before a weekend or holiday).`);
    if ((num(t.__nocur) ?? 0) > 0) notes.push(`${num(t.__nocur)} rows had no currency and are taken as ${r.currency}.`);
    if ((num(t.__nofx) ?? 0) > 0) notes.push(`${num(t.__nofx)} rows had no exchange rate for their day and are left out of the money.`);
  } else if (r.metrics.some(x => x.metric.unit === "money")) notes.push("Money is in each source's own currency; break down by currency when there are several, or ask with in_project_currency.");
  if (r.period.to === ctx.today) notes.push("Today is not over yet.");
  const since = sinceNote(r.period, ctx, r.previous, r.table);
  if (since) notes.push(since);
  if ([...r.spec.dimensions, ...r.spec.filters.map(f => f.dimension)].some(isPlace)) { const n = await placesNote(ch, ctx.projectId, ctx.today, r.period, r.previous); if (n) notes.push(n); }
  if (r.spec.cohort) notes.push(`Cohort "${r.spec.cohort}" as computed at ${cohort!.computed_at} UTC: only people who consented or were identified can be in it.`);
  if ([...c.dims.map(d => d.key), ...r.spec.filters.map(f => f.dimension)].some(k => k === "channel" || k === "ai_source"))
    notes.push(AI_UNDERCOUNTED);
  let attribution: Answer["attribution"];
  if (r.attribution) {
    const t = (json.totals && c.dims.length ? json.totals : data[0]) ?? {};
    const all = num(t.__all) ?? 0, coverage = all > 0 ? Math.round(((num(t.__att) ?? 0) / all) * 1000) / 1000 : null;
    attribution = { model: r.attribution.model, window_days: r.attribution.window_days, coverage };
    const model = { last_click: "last click (the last visit that isn't Direct, else Direct)", first_click: "first click", linear: "linear (equal shares of every visit)" }[r.attribution.model];
    notes.push(`Revenue is credited by ${model}, over the ${r.attribution.window_days} days before each order. ${coverage === null ? "No paid revenue in the period." : `${Math.round(coverage * 100)}% of it has a known journey; the rest is Unattributed.`}`);
  }

  return { period: r.period, compare: r.previous, rows, totals, more: data.length > c.limit, notes, ...(attribution ? { attribution } : {}), ...(r.spec.show_sql ? { sql: [{ sql: c.sql, params: c.params }] } : {}) };
}
