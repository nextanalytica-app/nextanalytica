/**
 * The query spec (DATA-ARCHITECTURE §7.7): what an agent may ask `query` for. Names come from the catalog only; the
 * builder never takes SQL. `checkSpec` resolves a spec against the catalog and the project, or explains in plain words
 * what is wrong and what to ask instead.
 */
import { ATTRIBUTION_DIMS, type Attribution } from "./attribution.ts";
import { z } from "zod";
import { AD_METRICS, DIMENSION_KEYS, HISTORY_SOURCES, isPlace, METRIC_BY_KEY, placeMetrics, TABLES, type DimKey, type HistorySource, type Metric, type TableKey } from "./catalog.ts";
import type { ConversionDef } from "./rollup.ts";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const PERIOD_PRESETS = ["today", "yesterday", "last_7_days", "last_14_days", "last_28_days", "last_30_days", "this_week", "last_week", "this_month", "last_month"] as const;

/** {device: "mobile", country: ["DE", "PL"]} → [{dimension: "device", value: "mobile"}, {dimension: "country", op: "in", value: [...]}] */
export function filtersFromObject(v: unknown): unknown {
  if (!v || Array.isArray(v) || typeof v !== "object") return v;
  return Object.entries(v as Record<string, unknown>).map(([dimension, value]) => Array.isArray(value) ? { dimension, op: "in", value } : { dimension, value });
}

export const Spec = z.object({
  kind: z.literal("trends").default("trends"),
  metrics: z.array(z.string()).min(1).max(6),
  dimensions: z.array(z.enum(DIMENSION_KEYS)).max(3).default([]),
  // a list of {dimension, op, value}; a plain {dimension: value} object is accepted too (agents often write that)
  filters: z.preprocess(filtersFromObject, z.array(z.object({
    dimension: z.enum(DIMENSION_KEYS),
    op: z.enum(["eq", "neq", "in", "not_in", "contains"]).default("eq"),
    value: z.union([z.string(), z.array(z.string()).max(50)]),
  })).max(10).default([])),
  period: z.union([z.enum(PERIOD_PRESETS), z.object({ from: day, to: day }), z.object({ last_days: z.number().int().min(1).max(3650) })]),
  // same_period_last_year: the same days a year before, for source metrics with imported history (GA4, Search Console)
  compare: z.enum(["previous_period", "same_period_last_year", "none"]).default("previous_period"),
  // one ordering; a list of them (agents write that too) uses its first
  order: z.preprocess(v => (Array.isArray(v) ? v[0] : v), z.object({ metric: z.string(), dir: z.enum(["desc", "asc"]).default("desc") }).optional()),
  limit: z.number().int().min(1).max(50).default(20),
  // the compiled, read-only SQL with its parameters, for an agent checking how a number was counted (E4.7)
  show_sql: z.boolean().default(false),
  // a saved cohort (save_cohort): only its people's visits; with dimension in_cohort, a split instead (E7.10)
  cohort: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  // money in the project's currency, at the ECB's rate of each row's day (E8.2); otherwise each amount's own
  in_project_currency: z.boolean().default(false),
  // revenue credited to the visits before it (attribution.ts): the model and the days before each order that count
  attribution: z.object({
    model: z.enum(["last_click", "first_click", "linear"]),
    window_days: z.union([z.literal(1), z.literal(7), z.literal(14), z.literal(28), z.literal(90)]).default(28),
  }).optional(),
});
export interface FilterInput { dimension: DimKey; op?: "eq" | "neq" | "in" | "not_in" | "contains"; value: string | string[] }
export type SpecInput = Omit<z.input<typeof Spec>, "filters"> & { filters?: FilterInput[] | Partial<Record<DimKey, string | string[]>> };
/** Filters as a list, whichever way they were written. */
export const filterList = (f: SpecInput["filters"]): FilterInput[] => (filtersFromObject(f) ?? []) as FilterInput[];
export type SpecParsed = z.output<typeof Spec>;

/** What the builder needs to know about the project. */
export interface ProjectContext {
  /** link_campaign's links (Postgres campaign_link): a visit's utm_campaign to an ad campaign, for ROAS by campaign. */
  campaignLinks?: { source: string; campaign_id: string; utm_campaign: string }[];
  projectId: string;
  /** Today in the project's time zone, YYYY-MM-DD. */
  today: string;
  /** How many days the project keeps (its `retention_days`; 400 by default). */
  keepDays: number;
  /** The project's conversion keys (conversion_def). */
  conversions: string[];
  /** Their rules, for conversions read from raw events (by region and city); absent where they aren't loaded. */
  conversionDefs?: ConversionDef[];
  /** The project's own currency (ISO 4217), for money asked in one currency. */
  currency?: string;
  /**
   * The earliest day the project's own data can have (see `sinceOf`); absent when unknown. A source table with
   * imported history can reach further back (`sourceReach`, `sinceFor`).
   */
  since?: string;
  /**
   * How far back each source table's imported history reaches (GA4, Search Console): its oldest day imported, and
   * whether more is still arriving. Only `query`, `find_changes` and the Search Console tools pass a table and reach
   * back; everything else keeps `keepDays`.
   */
  sourceReach?: Partial<Record<TableKey, Reach>>;
}
/** `stopped`: the import failed; from `from` to today is still whole. */
export interface Reach { from: string; importing: boolean; stopped?: boolean }

export interface ResolvedMetric { name: string; metric: Metric; conversion?: string }
export interface Period { from: string; to: string }
export interface Resolved {
  spec: SpecParsed;
  table: TableKey;
  metrics: ResolvedMetric[];
  period: Period;
  previous?: Period;
  /** With `in_project_currency`: the currency money is converted to. */
  currency?: string;
  /** By region and city (`places`): the asked conversion's rule. */
  conversionDef?: ConversionDef;
  /** Revenue credited to the visits before it (attribution.ts). */
  attribution?: Attribution;
}

export class SpecError extends Error {
  constructor(message: string, readonly hint?: string) { super(message); }
}

const addDays = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
const monday = (d: string) => { const t = new Date(d + "T00:00:00Z"); return addDays(d, -((t.getUTCDay() + 6) % 7)); };

/** The project's calendar day (YYYY-MM-DD) at an instant, in its time zone. */
const dayIn = (tz: string, at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/**
 * The earliest day a project can have data: its `data_from` when it has one (set when it moved to a longer history,
 * so the days it kept before the move are where its data starts), else its creation day in its time zone minus 30 days
 * (sources copy 30 days back).
 */
export const sinceOf = (tz: string, createdAt: Date, dataFrom?: string | null): string => dataFrom || addDays(dayIn(tz, createdAt), -30);

/**
 * Where a table's data starts: the project's `since`, or, for a source table whose imported history (GA4, Search
 * Console) reaches further back, the oldest day imported. Absent when the project's start is unknown.
 */
export function sinceFor(ctx: ProjectContext, table?: TableKey): string | undefined {
  const reach = table ? ctx.sourceReach?.[table]?.from : undefined;
  return ctx.since && reach && reach < ctx.since ? reach : ctx.since;
}

/**
 * A note for a period, or its comparison, that begins before the data of the table asked does (`sinceFor`), so empty
 * days are not read as zeros. One note: the period's own when both begin before it.
 */
export function sinceNote(period: { from: string }, ctx: ProjectContext, previous?: { from: string }, table?: TableKey): string | undefined {
  const since = sinceFor(ctx, table);
  if (!since) return undefined;
  if (period.from < since) return `Data starts on ${since}: days before it are empty, not zero.`;
  if (previous && previous.from < since) return `Data starts on ${since}: the comparison period has days before it, which are empty, not zero.`;
  return undefined;
}

export function resolvePeriod(p: SpecParsed["period"], today: string): Period {
  if (typeof p === "object" && "from" in p) return { from: p.from, to: p.to };
  if (typeof p === "object") return { from: addDays(today, -(p.last_days - 1)), to: today };
  switch (p) {
    case "today": return { from: today, to: today };
    case "yesterday": return { from: addDays(today, -1), to: addDays(today, -1) };
    case "last_7_days": return { from: addDays(today, -6), to: today };
    case "last_14_days": return { from: addDays(today, -13), to: today };
    case "last_28_days": return { from: addDays(today, -27), to: today };
    case "last_30_days": return { from: addDays(today, -29), to: today };
    case "this_week": return { from: monday(today), to: today };
    case "last_week": { const m = addDays(monday(today), -7); return { from: m, to: addDays(m, 6) }; }
    case "this_month": return { from: today.slice(0, 8) + "01", to: today };
    case "last_month": { const first = today.slice(0, 8) + "01"; const prevLast = addDays(first, -1); return { from: prevLast.slice(0, 8) + "01", to: prevLast }; }
  }
}

/** The same number of days right before the period. */
export const previousOf = (p: Period): Period => { const n = daysBetween(p.from, p.to) + 1; return { from: addDays(p.from, -n), to: addDays(p.from, -1) }; };

/** The same day a year before (02-29 → 02-28); with `keepLast`, a month's last day stays its month's last (2025-02-28 → 2024-02-29). */
function yearBefore(d: string, keepLast = false): string {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  const last = (yy: number) => new Date(Date.UTC(yy, m, 0)).getUTCDate();
  return `${y - 1}-${String(m).padStart(2, "0")}-${String(keepLast && day === last(y) ? last(y - 1) : Math.min(day, last(y - 1))).padStart(2, "0")}`;
}
/**
 * The period a comparison reads, if any. The same period last year: whole months (from the 1st) are the same months;
 * any other period is as long, from the same date. By week, 52 weeks before, so weeks start on the same weekday.
 */
export function comparisonOf(p: Period, compare: SpecParsed["compare"], byWeek = false): Period | undefined {
  if (compare === "previous_period") return previousOf(p);
  if (compare !== "same_period_last_year") return undefined;
  if (byWeek) return { from: addDays(p.from, -364), to: addDays(p.to, -364) };
  const from = yearBefore(p.from);
  return { from, to: p.from.endsWith("-01") ? yearBefore(p.to, true) : addDays(from, daysBetween(p.from, p.to)) };
}

const keptFrom = (ctx: ProjectContext) => addDays(ctx.today, -(ctx.keepDays - 1));
/** The oldest day a table answers for: its source's imported history when that reaches further, else the kept days. */
export function oldestFor(ctx: ProjectContext, table?: TableKey): string {
  const kept = keptFrom(ctx), reach = table ? ctx.sourceReach?.[table] : undefined;
  return reach && reach.from < kept ? reach.from : kept;
}
/** The note an answer from a table carries while its source's history is still being imported, or after it stopped. */
export function historyNote(ctx: ProjectContext, table: TableKey): string | undefined {
  const reach = ctx.sourceReach?.[table];
  return reach?.importing ? `History still arriving: imported back to ${reach.from} so far.`
    : reach?.stopped ? `History import stopped at ${reach.from}; older days aren't here.` : undefined;
}
/** A period that needs data from before a table's oldest day, explained: the source's history, or the kept days. */
function tooOld(ctx: ProjectContext, table: TableKey | undefined, needFrom: string, what: string, hint: string): SpecError {
  const oldest = oldestFor(ctx, table), src = table && TABLES[table].history;
  if (src && ctx.sourceReach?.[table] && oldest < keptFrom(ctx)) {
    const note = historyNote(ctx, table);
    return new SpecError(`${HISTORY_SOURCES[src]}'s history here starts on ${oldest}; the ${what} data from ${needFrom}.`, `${note ? note + " " : ""}Ask for a period from ${oldest} on.`);
  }
  return new SpecError(`This project keeps ${ctx.keepDays} days (from ${oldest}); the ${what} data from ${needFrom}.`, hint);
}

/** A source's history state as `source` holds it (GA4 and Search Console). */
export interface HistoryRow { kind: string; history_status: string | null; history_reached: string | null; choice?: string | null; history_choice?: string | null }
/**
 * Each table's reach from the project's sources: GA4's for its three tables, Search Console's for its one. A source
 * with nothing imported yet reaches nothing past the kept days; pending or running is still importing; failed keeps
 * what it reached. History of another property than the one chosen (a switch waiting for its purge) reaches nothing.
 */
export function sourceReachOf(rows: HistoryRow[]): NonNullable<ProjectContext["sourceReach"]> {
  const out: NonNullable<ProjectContext["sourceReach"]> = {};
  for (const r of rows) {
    // a second connection of the kind imports nothing (`skipped`): the first one's history is the project's
    if (!r.history_reached || !(r.kind in HISTORY_SOURCES) || r.history_status === "skipped" || (r.choice !== undefined && r.history_choice !== r.choice)) continue;
    const reach: Reach = { from: r.history_reached, importing: r.history_status === null || r.history_status === "pending" || r.history_status === "running" };
    if (r.history_status === "failed") reach.stopped = true;
    for (const t of Object.values(TABLES)) if (t.history === (r.kind as HistorySource)) {
      const had = out[t.key]; // two sources of a kind: the shorter reach, importing if either is
      out[t.key] = had ? { ...(had.from > reach.from ? had : reach), importing: had.importing || reach.importing } : { ...reach };
    }
  }
  return out;
}

/** Our own tables (visits, pages, events...), as against a source's copy. */
const own = (t: TableKey) => !TABLES[t].from.startsWith("src_");
/**
 * Metrics from our own tables and from a source with history, over a period past the kept days: each is asked on
 * its own, or the answer would be half empty.
 */
export function checkMixed(input: SpecInput, tables: TableKey[], ctx: ProjectContext): void {
  if (!tables.some(own) || !tables.some(t => ctx.sourceReach?.[t])) return;
  const p = Spec.shape.period.safeParse(input.period), c = Spec.shape.compare.safeParse(input.compare);
  if (!p.success || !c.success) return; // checkSpec explains
  const period = resolvePeriod(p.data, ctx.today), needFrom = comparisonOf(period, c.data)?.from ?? period.from;
  if (needFrom < keptFrom(ctx)) throw new SpecError(`Your own visits and events are kept ${ctx.keepDays} days; ask for the source's numbers separately for older periods.`,
    "Ask once per group: " + [tables.filter(own), tables.filter(t => !own(t))].map(g => (input.metrics ?? []).filter(n => g.includes(METRIC_BY_KEY.get(n.replace(/\[.*$/, ""))?.table as TableKey)).join(", ")).join(" | "));
}

/** Edit distance between two names, for "did you mean". */
function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]!; d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length]!;
}

/** Up to three known names closest to one that isn't: by shared words first, then by spelling. */
export function closest(name: string, known: readonly string[], n = 3): string[] {
  const words = (x: string) => new Set(x.toLowerCase().split(/[_\s\-[\]]+/).filter(Boolean));
  const w = words(name);
  return known
    .map(k => ({ k, shared: [...words(k)].filter(x => w.has(x) || [...w].some(y => y.length > 3 && (x.startsWith(y) || y.startsWith(x)))).length, d: distance(name.toLowerCase(), k) }))
    .filter(x => x.shared > 0 || x.d <= Math.max(2, Math.floor(name.length / 3)))
    .sort((a, b) => b.shared - a.shared || a.d - b.d)
    .slice(0, n).map(x => x.k);
}
/** Words other analytics tools use for ours (GA4, Plausible, PostHog), checked before the spelling. */
const ALIASES: Record<string, string> = {
  session: "visits", sessions: "visits", sesions: "visits", users: "visitors", user: "visitors", unique_visitors: "visitors", uniques: "visitors",
  page_views: "pageviews", views: "pageviews", pageview: "pageviews", bounces: "bounce_rate", bounce: "bounce_rate",
  engagement_time: "avg_engaged_time", time_on_page: "avg_engaged_time", duration: "avg_engaged_time", events: "event_count",
  source: "channel", referrer: "referrer_host", page: "route", path: "route", url: "route", landing_page: "landing_route",
  device_type: "device", operating_system: "os", browser_name: "browser",
};
const didYouMean = (name: string, known: readonly string[], all: string) => {
  const alias = ALIASES[name.toLowerCase()];
  const c = [...new Set([...(alias && known.includes(alias) ? [alias] : []), ...closest(name, known)])].slice(0, 3);
  return c.length ? `Closest: ${c.join(", ")}. ${all}` : all;
};

const metricsOf = (t: TableKey) => [...METRIC_BY_KEY.values()].filter(m => m.table === t).map(m => m.key).join(", ");
/** Where a dimension a table lacks is: the same source's other table (GA4 pages, GA4 country × device), else the visits. */
function otherTable(table: TableKey, d: DimKey): string {
  const src = TABLES[table].history, asked = d === "route" || d === "path" || d === "landing_route" ? "ga4_page" : d;
  const sib = src && Object.values(TABLES).find(t => t.history === src && t.key !== table && t.dims[asked]);
  if (sib) return `${HISTORY_SOURCES[src]} has "${asked}" with ${metricsOf(sib.key)}. `;
  return TABLES.sessions.dims[d] ? `"${d}" is a visit dimension: ask it with visit metrics (${metricsOf("sessions")}). ` : "";
}

export function checkSpec(input: SpecInput, ctx: ProjectContext): Resolved {
  // A wrong dimension name gets the closest ones, not the whole list zod would give.
  const raw = input as { dimensions?: unknown; filters?: unknown };
  for (const d of [...(Array.isArray(raw.dimensions) ? raw.dimensions : []), ...filterList(raw.filters as never).map(f => f.dimension)])
    if (typeof d === "string" && !(DIMENSION_KEYS as readonly string[]).includes(d)) throw new SpecError(`Unknown dimension "${d}".`, didYouMean(d, DIMENSION_KEYS, "describe_data lists every dimension."));
  const parsed = Spec.safeParse(input);
  if (!parsed.success) throw new SpecError("The spec is not valid: " + parsed.error.issues.map(i => `${i.path.join(".") || "spec"}: ${i.message}`).join("; "));
  const spec = parsed.data;
  // an ad set and an ad exist only in ROAS's campaign join (roas.ts), as its own metrics do
  const adOnly = [...spec.dimensions, ...spec.filters.map(f => f.dimension)].find(d => d === "ad_set" || d === "ad");
  if (adOnly) throw new SpecError(`"${adOnly}" comes with roas, revenue, spend and orders by ad, under attribution.`, `Ask { metrics: ["roas", "revenue", "spend", "orders"], dimensions: ["ad_campaign", "${adOnly}"], attribution: { model: "last_click" } }, without filters.`);

  const metrics = spec.metrics.map(name => {
    const mm = /^([a-z0-9_]+)(?:\[([a-z0-9_-]+)\])?$/.exec(name);
    if (mm && Object.hasOwn(AD_METRICS, mm[1]!)) throw new SpecError(`"${name}" comes with ROAS by ad_source, ad_account, ad_campaign, ad_set or ad, under attribution.`, `Ask { metrics: ["roas", "${name}"], dimensions: ["ad_campaign"], attribution: { model: "last_click" } }.`);
    const metric = mm && METRIC_BY_KEY.get(mm[1]);
    if (!mm || !metric) throw new SpecError(`Unknown metric "${name}".`, didYouMean(name, [...METRIC_BY_KEY.keys()], "describe_data lists every metric."));
    if (metric.perConversion && !mm[2]) throw new SpecError(`"${metric.key}" needs a conversion: ${metric.key}[${ctx.conversions[0] ?? "signup"}].`, ctx.conversions.length ? `This project's conversions: ${ctx.conversions.join(", ")}.` : "This project has no conversions yet; set them with set_conversions.");
    if (!metric.perConversion && mm[2]) throw new SpecError(`"${metric.key}" doesn't take a conversion.`);
    if (mm[2] && !ctx.conversions.includes(mm[2])) throw new SpecError(`Unknown conversion "${mm[2]}".`, ctx.conversions.length ? `This project's conversions: ${ctx.conversions.join(", ")}.` : "This project has no conversions yet.");
    return { name, metric, conversion: mm[2] };
  });

  const asked = [...spec.dimensions, ...spec.filters.map(f => f.dimension)] as DimKey[];
  let table: TableKey, conversionDef: ConversionDef | undefined;
  // by region or city: visits and visitors read the visits table, which has the places; any other metric reads visits
  // grouped from raw events (`places`), whichever table it has otherwise
  if (asked.some(isPlace) && !metrics.every(x => x.metric.table === "sessions")) {
    const off = metrics.filter(x => !x.metric.place).map(x => x.name);
    if (off.length) throw new SpecError(`${off.join(", ")} can't be read by region or city; these can: ${placeMetrics().join(", ")}.`, "Ask the others without region and city, or by country.");
    const conv = metrics.find(x => x.conversion)?.conversion;
    if (conv) {
      conversionDef = ctx.conversionDefs?.find(d => d.key === conv);
      if (!conversionDef) throw new SpecError("The conversion rules aren't loaded here, so conversions can't be read by region or city.", "Ask by country instead.");
    }
    table = "places";
    for (const d of asked) if (!TABLES.places.dims[d]) throw new SpecError(`"${d}" can't be used with region or city.`, `With ${metrics.map(x => x.name).join(", ")}, region and city combine with: ${Object.keys(TABLES.places.dims).join(", ")}. Visits and visitors by region or city combine with every visit dimension.`);
  } else {
    const tables = [...new Set(metrics.map(x => x.metric.table))];
    checkMixed(input, tables, ctx);
    if (tables.length > 1) throw new SpecError(`These metrics come from different data (${tables.join(", ")}) and can't be in one query.`, "Ask once per group: " + tables.map(t => metrics.filter(x => x.metric.table === t).map(x => x.name).join(", ")).join(" | "));
    table = tables[0];
    const dims = TABLES[table].dims;
    for (const d of asked)
      if (!dims[d]) throw new SpecError(`"${d}" can't be used with ${metrics.map(x => x.name).join(", ")}.`, `${otherTable(table, d)}Available here: ${Object.keys(dims).join(", ")}.`);
  }
  const split = spec.dimensions.includes("in_cohort") || spec.filters.some(f => f.dimension === "in_cohort");
  if (split && !spec.cohort) throw new SpecError("in_cohort needs a cohort in the spec.", "Add cohort: the key of a saved cohort (list_cohorts).");
  if (spec.cohort && table === "places") throw new SpecError(`By region or city, a cohort works with visits and visitors only, not ${metrics.map(x => x.name).join(", ")}.`, "Ask the cohort's visits or visitors by region or city, and the other metrics by country.");
  if (spec.cohort && table !== "sessions") throw new SpecError(`A cohort works with visit metrics only (${metricsOf("sessions")}), not ${metrics.map(x => x.name).join(", ")}.`, "People are known per visit; page, conversion and source numbers are kept without them.");
  if (spec.order && !metrics.some(x => x.name === spec.order!.metric)) throw new SpecError(`order.metric "${spec.order.metric}" must be one of the metrics asked for.`);

  const period = resolvePeriod(spec.period, ctx.today);
  if (period.from > period.to) throw new SpecError("The period ends before it starts.");
  if (period.to > ctx.today) throw new SpecError(`The period ends after today (${ctx.today}, the project's time zone).`);
  const oldest = oldestFor(ctx, table);
  const previous = comparisonOf(period, spec.compare, spec.dimensions.includes("week"));
  const needFrom = previous ? previous.from : period.from;
  if (needFrom < oldest) {
    const span = daysBetween(period.from, period.to) + 1;
    throw tooOld(ctx, table, needFrom, previous ? "period and its comparison need" : "period needs",
      spec.compare === "same_period_last_year" ? `A year ago is before what this project keeps; ask with compare "previous_period" or "none".`
        : previous && span * 2 > ctx.keepDays ? `Ask with compare "none", or for ${Math.floor(ctx.keepDays / 2)} days against the ${Math.floor(ctx.keepDays / 2)} before.` : `Ask for a period from ${oldest} on.`);
  }
  let currency: string | undefined;
  if (spec.in_project_currency) {
    if (table === "places" ? !metrics.some(x => x.metric.unit === "money") : !TABLES[table].dims.currency) throw new SpecError(`${metrics.map(x => x.name).join(", ")} ${metrics.length > 1 ? "have" : "has"} no money to convert.`, "in_project_currency works with conversion value, ad spend, revenue and refunds.");
    if (!ctx.currency) throw new SpecError("This project has no currency set.", "Set it in Tracking.");
    currency = ctx.currency.toUpperCase();
  }
  const attributed = [...spec.dimensions, ...spec.filters.map(f => f.dimension)].filter(d => table === "revenue" && (ATTRIBUTION_DIMS as readonly string[]).includes(d));
  if (spec.attribution && table === "revenue" && metrics.some(x => x.metric.unit !== "money")) throw new SpecError(`attribution credits money: ${metrics.filter(x => x.metric.unit !== "money").map(x => x.name).join(", ")} can't be credited.`, "Ask revenue (or roas) with attribution.");
  if (spec.attribution && table !== "revenue") throw new SpecError(`attribution works with revenue only, not ${metrics.map(x => x.name).join(", ")}.`, "Ask revenue (or roas) with attribution: { model, window_days }.");
  // an ad account is ROAS's campaign join (roas.ts): with roas, revenue and spend by ad account only
  if (attributed.includes("ad_account")) throw new SpecError(`"ad_account" comes with roas, revenue and spend by ad account.`, `Ask { metrics: ["roas", "revenue", "spend"], dimensions: ["ad_account"], attribution: { model: "last_click" } }.`);
  if (attributed.length && !spec.attribution) throw new SpecError(`"${attributed[0]}" needs attribution.`, `Add attribution: { model: "last_click" | "first_click" | "linear", window_days: 1 | 7 | 14 | 28 | 90 }.`);
  return { spec, table, metrics, period, previous, currency, ...(conversionDef ? { conversionDef } : {}), ...(spec.attribution ? { attribution: spec.attribution as Attribution } : {}) };
}

/**
 * Resolve a period and check it is inside what the project keeps (for kinds without a comparison). With a source's
 * table (Search Console's for seo_queries), inside that source's imported history instead.
 */
export function checkPeriod(p: SpecParsed["period"], ctx: ProjectContext, table?: TableKey): Period {
  const period = resolvePeriod(p, ctx.today);
  if (period.from > period.to) throw new SpecError("The period ends before it starts.");
  if (period.to > ctx.today) throw new SpecError(`The period ends after today (${ctx.today}, the project's time zone).`);
  const oldest = oldestFor(ctx, table);
  if (period.from < oldest) throw tooOld(ctx, table, period.from, "period needs", `Ask for a period from ${oldest} on.`);
  return period;
}
