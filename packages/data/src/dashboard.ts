/**
 * `get_dashboard` (DATA-ARCHITECTURE §7.17): the nine fixed blocks of the basic dashboard (conversions
 * among them), each built from `query`
 * over the same catalog, so a number on the dashboard is the same number an agent gets when it asks directly. Every
 * block has the period, the comparison and the change; top rows only (10), with a note when there are more. An empty
 * block says so in words. A period with no visits also gets a `status` (collecting, or waiting for the tag), and once
 * the tag is live the visits by day are 0 on every day since, so an agent draws a flat line and not a blank block.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { aiChain, chainIsEmpty, checkChainDefs, type AiChain } from "./chain.ts";
import { crawlSenders } from "./crawls.ts";
import { experienceScore, band } from "./experience.ts";
import { runQuery, type Answer } from "./query.ts";
import { surveyAnswers, type SurveyAnswers } from "./survey.ts";
import { liveBuild, type ConversionDef } from "./rollup.ts";
import { checkPeriod, filterList, SpecError, type ProjectContext, type SpecInput } from "./spec.ts";

export type DashboardBlock = "overview" | "pages" | "referrers" | "countries" | "devices" | "os" | "events" | "speed" | "ai_traffic" | "ai_chain" | "conversions" | "heard_from";
export interface DashboardInput { period?: SpecInput["period"]; device?: string }
/** A part with nothing in the period: said in words (the visits by day excepted once the tag is live: 0 a day). */
export type Empty = { rows: []; note: string; state?: "not_connected" | "unavailable" | "on_request" };
/** The blocks the first answer leaves out, each read alone with `getDashboardDetail`. */
export const ON_REQUEST = ["ai_chain"] as const;
export type OnRequest = (typeof ON_REQUEST)[number];
/** What the first answer holds in place of the AI chain: not empty and not zero, only not read. */
export const AI_CHAIN_ON_REQUEST: Empty = { rows: [], state: "on_request", note: "Not read in this answer, to keep the dashboard quick: call get_dashboard with detail \"ai_chain\" for it (alone, all devices). This is not zero." };
/** A part whose read failed (its query errored or ran out of time): not "no data", and never a 0. */
export const UNAVAILABLE: Empty = { rows: [], state: "unavailable", note: "This part couldn't be read this time (its query failed or ran out of time); the other parts are complete. Ask again later: this is not zero." };
/** Told of each part that couldn't be read (its name, like "overview.totals", and the error); the data package has no logger. */
export type PartError = (part: string, error: unknown) => void;

/** The AI crawler parts, which only a sender on the site's own server or CDN fills: the tag never sees a crawler. */
const CRAWLER_PARTS = ["crawlers", "crawled_routes", "crawl_status"] as const;
const NOT_CONNECTED: Empty = { rows: [], state: "not_connected", note: "Not counted: no AI crawler sender has sent hits in the last 7 days, so AI crawlers aren't measured at all (this is not zero). get_tag's crawlers section says how to add one." };

/** When the project's tag was first seen, as a day in the project's time zone; null while it hasn't been. */
export interface TagState { liveDay: string | null }
/** What a period with no counted visits is: collecting (the tag is live) or waiting for the tag, in one line to show. */
export interface DashboardStatus {
  state: "collecting" | "waiting_for_tag" | "before_tag";
  tag: string;
  /** 0 once the tag is live; null before, when there is nothing to count yet (a 0 would say the site had no one). */
  counted_visits: 0 | null;
  /** Hits that arrived and aren't visits: automated browsers (an agent checking the tag) and bots. */
  uncounted_hits: number;
  says: string;
}
type Val = { value: number | null; previous: number | null; change: number | null };
type DayRow = { dims: { day: string }; values: Record<string, Val> };
/** What the chart by day can switch between: the overview's cards (visitors, page views, bounce rate) and visits. */
const DAY_METRICS = ["visitors", "visits", "pageviews", "bounce_rate"] as const;

const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const nextDay = (d: string) => shift(d, 1);
const gap = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * The chart by day, ready to draw: every day of the period in order, each metric with the same weekday of the period
 * before as `previous`. The query keys the period before by its own dates (the 18th carries what the 18th had, in
 * `previous`), so a week's comparison sits on rows outside the week; here it moves onto the day it compares with.
 * Since the tag went live a day without visits is 0 (a rate is empty); before it nothing was measured, so it's empty.
 * With no tag seen, nothing to draw.
 */
export function daySeries(rows: DayRow[], period: { from: string; to: string }, compare: { from: string; to: string } | undefined, liveDay: string | null): DayRow[] {
  if (!liveDay) return [];
  const at = new Map(rows.map(r => [r.dims.day, r]));
  const back = compare ? gap(compare.from, period.from) : 0;
  const measured = (d: string) => d >= liveDay;
  const out: DayRow[] = [];
  for (let d = period.from; d <= period.to; d = nextDay(d)) {
    const cur = at.get(d), before = compare ? shift(d, -back) : null, prev = before ? at.get(before) : undefined;
    const values: Record<string, Val> = {};
    for (const m of DAY_METRICS) {
      const empty = m === "bounce_rate" ? null : 0;
      const value = cur?.values[m] ? cur.values[m]!.value : measured(d) ? empty : null;
      const previous = prev?.values[m] ? prev.values[m]!.previous : before && measured(before) ? empty : null;
      values[m] = { value, previous, change: value !== null && previous ? (value - previous) / previous : null };
    }
    out.push({ dims: { day: d }, values });
  }
  return out;
}

/** The status line of a period with no counted visits. */
export function emptyStatus(tag: TagState, uncounted: number, period?: { from: string; to: string }): DashboardStatus {
  // a period that ended before the tag went live: nothing was measured then, so neither collecting nor a 0
  if (tag.liveDay && period && period.to < tag.liveDay) return { state: "before_tag", tag: `live since ${tag.liveDay}`, counted_visits: null, uncounted_hits: uncounted,
    says: `Nothing measured. The tag went live on ${tag.liveDay}, after this period, so there is nothing to count here; choose a period from ${tag.liveDay} on.` };
  if (!tag.liveDay) return { state: "waiting_for_tag", tag: "not seen yet", counted_visits: null, uncounted_hits: uncounted,
    says: "Waiting for the tag. It hasn't been seen on the site yet, so there is nothing to count; the first page view with the tag starts the numbers." };
  const left = uncounted ? ` ${uncounted} ${uncounted === 1 ? "hit" : "hits"} from automated browsers or bots arrived and aren't counted as visits.` : "";
  return { state: "collecting", tag: `live since ${tag.liveDay}`, counted_visits: 0, uncounted_hits: uncounted,
    says: `Collecting. The tag is live since ${tag.liveDay}; no visits are counted in this period yet. A visit shows here within minutes of arriving.${left}` };
}

/** Rows shown per part, and how far a cursor can page (the query's own limit). */
const PAGE = 10, MAX_ROWS = 50;

/**
 * The period before's days of the chart by day, when the period and its comparison don't fit in one answer: the query
 * keys the comparison by its own dates, so 30 days come back as 60 rows, cut at 50, and the last days before would read
 * 0. From 26 to 50 days the period before is asked on its own (it fits) and its rows go in by their own dates, the way
 * `daySeries` reads them. A shorter period fits, a longer one is cut anyway, and without a comparison there is none.
 */
export async function fullDays(ch: ClickHouseClient, ctx: ProjectContext, ask: SpecInput, answer: Answer): Promise<Answer> {
  const days = gap(answer.period.from, answer.period.to) + 1;
  if (!answer.compare || days * 2 <= MAX_ROWS || days > MAX_ROWS) return answer;
  const before = await runQuery(ch, { ...ask, period: answer.compare, compare: "none", limit: MAX_ROWS }, ctx);
  const inPeriod = answer.rows.filter(r => String(r.dims.day) >= answer.period.from && String(r.dims.day) <= answer.period.to);
  const prev = before.rows.map(r => ({ dims: { day: String(r.dims.day) }, values: Object.fromEntries(ask.metrics.map(m => [m, { value: null, previous: r.values[m]?.value ?? null, change: null }])) }));
  return { ...answer, rows: [...inPeriod, ...prev] };
}

type Ask = Omit<SpecInput, "period">;
const BLOCKS: Record<DashboardBlock, Record<string, Ask>> = {
  overview: {
    totals: { metrics: ["visitors", "visits"] },
    pages: { metrics: ["pageviews", "bounce_rate"] },
    by_day: { metrics: ["visitors", "visits", "pageviews", "bounce_rate"], dimensions: ["day"], limit: 50, order: { metric: "visits", dir: "desc" } },
  },
  pages: {
    pages: { metrics: ["pageviews", "entries", "exit_rate"], dimensions: ["route"], limit: 10 },
    hostnames: { metrics: ["pageviews"], dimensions: ["hostname"], limit: 10 },
  },
  referrers: {
    channels: { metrics: ["acq_visits", "acq_bounce_rate"], dimensions: ["channel"], limit: 11 },
    referrers: { metrics: ["acq_visits"], dimensions: ["referrer_host"], filters: [{ dimension: "referrer_host", op: "neq", value: "" }], limit: 10 },
    utm: { metrics: ["acq_visits"], dimensions: ["utm_source", "utm_medium", "utm_campaign"], filters: [{ dimension: "utm_source", op: "neq", value: "" }], limit: 10 },
  },
  countries: {
    countries: { metrics: ["acq_visits"], dimensions: ["country"], limit: 10 },
    cities: { metrics: ["visits"], dimensions: ["city"], limit: 10 },
  },
  devices: {
    devices: { metrics: ["acq_visits"], dimensions: ["device"], limit: 5 },
    browsers: { metrics: ["visits"], dimensions: ["browser"], limit: 10 },
  },
  os: { os: { metrics: ["visits"], dimensions: ["os"], limit: 10 } },
  events: { events: { metrics: ["event_count"], dimensions: ["event_type", "event_name"], filters: [{ dimension: "event_type", op: "in", value: ["custom", "click", "order"] }], limit: 10 } },
  speed: {
    overall: { metrics: ["lcp_p75", "inp_p75", "cls_p75", "fcp_p75", "ttfb_p75"], dimensions: ["device"], limit: 5 },
    slowest_routes: { metrics: ["lcp_p75", "vital_samples"], dimensions: ["route"], limit: 10, order: { metric: "lcp_p75", dir: "desc" } },
  },
  ai_traffic: {
    assistants: { metrics: ["acq_visits"], dimensions: ["ai_source", "landing_route"], filters: [{ dimension: "channel", value: "AI assistants" }], limit: 10 },
    crawlers: { metrics: ["crawl_hits", "crawl_routes"], dimensions: ["bot_name", "bot_purpose", "bot_verified"], limit: 10 },
    // what assistants fetched for a person: a borrowed name (unverified) is shown with the crawlers, never here
    crawled_routes: { metrics: ["crawl_hits"], dimensions: ["route"], filters: [{ dimension: "bot_purpose", value: "user_fetch" }, { dimension: "bot_verified", op: "neq", value: "unverified" }], limit: 10 },
    // the responses crawlers got (2xx…5xx): their hits are kept apart from the site's own error rates
    crawl_status: { metrics: ["crawl_hits"], dimensions: ["status_class"], limit: 5 },
  },
  // the AI chain's levels (chain.ts), not query parts; it reads every device
  ai_chain: {},
  conversions: {},
  // what people said when the survey asked how they heard of the site (survey.ts), not query parts
  heard_from: {},
};

/** The device filter applies to blocks whose data has a device dimension. */
const DEVICE_OK = new Set(["overview.pages", "pages.pages", "pages.hostnames", "referrers.channels", "referrers.utm", "countries.countries", "countries.cities", "events.events", "speed.slowest_routes", "ai_traffic.assistants"]);

/** One part's page of rows: `limit` past `offset`, asking one row more to know whether there are more still. */
async function part(ch: ClickHouseClient, ctx: ProjectContext, ask: Ask, period: SpecInput["period"], filters: SpecInput["filters"], name: string, offset: number) {
  // visits by day are a series: every day of the period comes back (a month fits), not the ten busiest
  const per = Math.min(ask.limit ?? PAGE, name === "overview.by_day" ? MAX_ROWS : PAGE);
  const want = Math.min(offset + per + 1, MAX_ROWS);
  const a = await runQuery(ch, { ...ask, filters, period, limit: want }, ctx);
  const rows = a.rows.slice(offset, offset + per);
  // by day the comparison's days are rows too (30 days are 60 rows): more only when the period's own days don't fit
  const more = name === "overview.by_day" ? a.more && gap(a.period.from, a.period.to) + 1 > MAX_ROWS
    : a.rows.length > offset + per || (a.more && offset + per < MAX_ROWS);
  if (!rows.length && Object.values(a.totals).every(v => !v.value)) return { rows: [], note: "No data yet for this period." } as Empty;
  return { ...a, rows, more, ...(more && offset + per < MAX_ROWS ? { cursor: `${name}:${offset + per}` } : {}) };
}

const blocksFor = (ctx: ProjectContext): Record<DashboardBlock, Record<string, Ask>> => ({
  ...BLOCKS,
  conversions: Object.fromEntries(ctx.conversions.map(c => [c, { metrics: [`conversions[${c}]`], dimensions: ["channel"], limit: 10 } as Ask])),
});
const filtersFor = (input: DashboardInput, block: string, name: string, ask: Ask) => {
  const filters = [...filterList(ask.filters)];
  if (input.device && DEVICE_OK.has(`${block}.${name}`)) filters.push({ dimension: "device", value: input.device });
  return filters;
};

/**
 * The AI chain block, read on request (detail "ai_chain"): the chain, or in words when there is nothing to show or its
 * queries failed (a failing chain gives its note, never an error).
 */
async function chainBlock(ch: ClickHouseClient, ctx: ProjectContext, period: SpecInput["period"], defs: ConversionDef[], onError?: PartError): Promise<AiChain | Empty> {
  try {
    const c = await aiChain(ch, ctx, period, defs);
    return chainIsEmpty(c) ? { rows: [], note: "No AI assistant visits, live AI fetches or self-reported AI answers in this period." } : c;
  } catch (e) {
    onError?.("ai_chain", e);
    return { rows: [], note: "The AI chain couldn't be read this time (its query failed or ran out of time); the other blocks are complete. Ask again later." };
  }
}

/** What nobody answering says, when a build says nothing of its own (getDashboard's `says`). */
const NO_ANSWERS = "No answers to \"How did you hear about us?\" in this period. Answers a site sends itself as heard_from count here.";

/**
 * The survey block: conversions and revenue by what people said, or in words when nobody answered or its queries
 * failed (like the chain, it never fails the dashboard).
 */
async function surveyBlock(ch: ClickHouseClient, ctx: ProjectContext, period: SpecInput["period"], defs: ConversionDef[], says: { noAnswers?: string } = {}): Promise<SurveyAnswers | Empty> {
  try {
    const s = await surveyAnswers(ch, ctx, period, defs);
    return s.rows.length ? s : { rows: [], note: says.noAnswers ?? NO_ANSWERS };
  } catch {
    return { rows: [], note: "The survey's answers couldn't be read this time (their query failed or ran out of time); the other blocks are complete. Ask again later." };
  }
}

/** `defs` are the project's conversion definitions, which the AI chain counts conversions with (Postgres `conversion_def`); `says`, a build's own words (absent, the dashboard's). */
export async function getDashboard(ch: ClickHouseClient, ctx: ProjectContext, input: DashboardInput, defs: ConversionDef[], tag?: TagState, says?: { noAnswers?: string }, onError?: PartError) {
  checkChainDefs(ctx, defs);
  const period = input.period ?? "last_7_days";
  const out: Record<string, Record<string, Answer | Empty>> = {};
  // a part that fails is its own "unavailable" block; the person's wrong period or filter (SpecError) still fails the call
  let ran = 0, failed = 0, first: unknown;
  const guard = async <T>(name: string, fn: () => Promise<T>, down: T): Promise<T> => {
    ran++;
    try { return await fn(); } catch (e) {
      if (e instanceof SpecError) throw e;
      if (!failed++) first = e;
      onError?.(name, e);
      return down;
    }
  };
  for (const [block, parts] of Object.entries(blocksFor(ctx))) {
    out[block] = {};
    for (const [name, ask] of Object.entries(parts)) out[block][name] = await guard(`${block}.${name}`, () => part(ch, ctx, ask, period, filtersFor(input, block, name, ask), `${block}.${name}`, 0), UNAVAILABLE);
  }
  Object.assign(out.speed, await guard("speed.experience", () => experience(ch, ctx, period, input.device), { score: UNAVAILABLE, routes_by_band: UNAVAILABLE }));
  // every part failed: the database is down or refused, and a dashboard of notes would hide it
  if (ran && failed === ran) throw first;
  if (!ctx.conversions.length) out.conversions = { note: { rows: [], note: "No conversions are set yet; set them with set_conversions." } };
  const blocks = Object.assign(out, { ai_chain: AI_CHAIN_ON_REQUEST, heard_from: await surveyBlock(ch, ctx, period, defs, says) });
  const senders = await crawlSenders(ch, ctx.projectId);
  // no sender: an empty crawler part means "not measured", never "no crawlers came"; a part with older rows keeps them
  if (!senders.length) for (const name of CRAWLER_PARTS) if (!out.ai_traffic![name]?.rows.length) out.ai_traffic![name] = NOT_CONNECTED;
  const notes = ["Every number here comes from the same catalog as query. A part with more rows has a cursor: call get_dashboard with it for the next 10.",
    "ai_chain isn't in this answer: get_dashboard with detail \"ai_chain\" gives it alone.",
    senders.length ? `AI crawler hits come from: ${senders.map(s => s.sender).join(", ")}.` : "No AI crawler sender yet, so the AI crawler parts aren't counted: get_tag's crawlers section says how to add one (https://nextanalytica.app/docs/tracking/ai-crawlers)."];
  if (!tag) return { period, device: input.device ?? "all", blocks, notes };
  // the chart by day: every day in order, each metric beside the same weekday before, 0 since the tag went live
  const totals = out.overview!.totals as Answer | Empty;
  const span = "period" in totals ? totals.period : undefined;
  const compare = "compare" in totals ? totals.compare : undefined;
  let byDay = out.overview!.by_day as Answer | Empty;
  if ("period" in byDay) byDay = await fullDays(ch, ctx, { ...BLOCKS.overview.by_day!, period }, byDay);
  // a period longer than the rows that come back (over 50 days with visits) is left as it is: a missing day there isn't a 0
  // a by_day that couldn't be read is not a run of days with no visits: no 0 is filled in
  if (span && !("state" in byDay && byDay.state === "unavailable") && !("more" in byDay && byDay.more)) {
    const days = daySeries(byDay.rows as unknown as DayRow[], span, compare, tag.liveDay);
    if (days.some(r => r.values.visits!.value !== null)) out.overview!.by_day = { ...byDay, rows: days as never,
      ...("note" in byDay ? { note: "No visits on these days: 0 on each day since the tag was live." } : {}) } as never;
  }
  const counted = "totals" in totals ? Number(totals.totals.visits?.value ?? 0) : 0;
  // one device with no visits isn't an empty site: the status is for the whole site only
  if (counted > 0 || !span || input.device) return { period, device: input.device ?? "all", blocks, notes };
  const uncounted = await botHits(ch, ctx.projectId, span);
  const status = emptyStatus(tag, uncounted, span);
  notes.push(status.state === "collecting"
    ? "Nothing is counted in this period yet: show the totals as 0 and overview.by_day as a flat line at 0, with status.says under them, never blank blocks."
    : "Nothing was measured in this period (status.state says why): show status.says in place of numbers; zeros would say the site had no visitors.");
  return { period, device: input.device ?? "all", status, blocks, notes };
}

/**
 * One block the first answer leaves out, alone (it reads every device). The person's wrong period and a missing
 * conversion definition refuse the call here, before the chain's own `try` could turn them into a note.
 */
export async function getDashboardDetail(ch: ClickHouseClient, ctx: ProjectContext, name: OnRequest, input: DashboardInput, defs: ConversionDef[], onError?: PartError) {
  checkChainDefs(ctx, defs);
  const period = input.period ?? "last_7_days";
  checkPeriod(period as never, ctx);
  const blocks: Record<OnRequest, AiChain | Empty> = { [name]: await chainBlock(ch, ctx, period, defs, onError) } as never;
  return { period, device: "all" as const, detail: name, blocks, notes: ["The AI chain reads every device; device doesn't narrow it."] };
}

/** The period's hits that aren't visits (automated browsers and bots): the status line and the report's data note. */
export async function botHits(ch: ClickHouseClient, projectId: string, period: { from: string; to: string }) {
  const r = await (await ch.query({ query: "SELECT count() AS n FROM events WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND is_bot = 1",
    query_params: { p: projectId, from: period.from, to: period.to }, format: "JSONEachRow" })).json<{ n: string }>();
  return Number(r[0]?.n ?? 0);
}

/** The next rows of one part, from the `cursor` that part gave ("pages.pages:10"), with the same period and device. */
export async function getDashboardPage(ch: ClickHouseClient, ctx: ProjectContext, cursor: string, input: DashboardInput = {}) {
  const period = input.period ?? "last_7_days";
  const m = /^([a-z_]+)\.([a-z_0-9-]+):(\d+)$/.exec(cursor);
  const ask = m ? blocksFor(ctx)[m[1] as DashboardBlock]?.[m[2]!] : undefined;
  if (!m || !ask || Number(m[3]) >= MAX_ROWS) throw new SpecError(`"${cursor}" isn't a cursor this dashboard gave.`, "Use the cursor from a block's part, like \"pages.pages:10\".");
  return { period, device: input.device ?? "all", part: `${m[1]}.${m[2]}`, ...(await part(ch, ctx, ask, period, filtersFor(input, m[1]!, m[2]!, ask), `${m[1]}.${m[2]}`, Number(m[3]))) };
}

const QS = ["p50", "p75", "p90", "p95", "p99"] as const;
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

/**
 * The speed block's scores (§7.17): the Real Experience Score per device at p75, p90, p95 and p99, and every route's
 * p75 score in its band (Poor, Needs improvement, Great), the worst first. Routes are scored on the phone curve unless
 * one device is asked for, since a mix of devices is held to the stricter times.
 */
async function experience(ch: ClickHouseClient, ctx: ProjectContext, periodIn: SpecInput["period"], device?: string) {
  const period = checkPeriod(periodIn as never, ctx);
  const q = async <T>(query: string, params: Record<string, unknown>) => (await (await ch.query({ query, query_params: { p: ctx.projectId, from: period.from, to: period.to, ...params }, format: "JSONEachRow" })).json()) as T[];
  const merge = (v: string) => `quantilesTDigestMerge(0.5, 0.75, 0.9, 0.95, 0.99)(${v}) AS ${v}`;
  const dev = device ? "AND device = {device:String}" : "";
  type Row = { device?: string; route?: string; samples: string; lcp: number[]; inp: number[]; cls: number[]; fcp: number[]; ttfb: number[] };
  const byDevice = await q<Row>(`SELECT device, sum(samples) AS samples, ${["lcp", "inp", "cls", "fcp", "ttfb"].map(merge).join(", ")} FROM r_vitals_daily
    WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} ${dev} GROUP BY device HAVING samples > 0 ORDER BY samples DESC`, { device: device ?? "" });
  const at = (r: Row, i: number) => ({ fcp: num(r.fcp[i]), lcp: num(r.lcp[i]), inp: num(r.inp[i]), cls: num(r.cls[i]) });
  const score = byDevice.length
    ? { rows: byDevice.map(r => ({ device: r.device, samples: Number(r.samples), ...Object.fromEntries(QS.slice(1).map(k => [`score_${k}`, experienceScore(at(r, QS.indexOf(k)), r.device ?? "mobile")])),
        lcp_p75: num(r.lcp[1]), inp_p75: num(r.inp[1]), cls_p75: num(r.cls[1]), fcp_p75: num(r.fcp[1]), ttfb_p75: num(r.ttfb[1]) })),
        note: "Scored 0 to 100 from real page views with Lighthouse's curves and weights (INP in place of TBT). Over 90 is Great, 50 to 90 Needs improvement, under 50 Poor." }
    : ({ rows: [], note: "No data yet for this period." } as Empty);
  const routes = await q<Row>(`SELECT route, sum(samples) AS samples, ${["lcp", "inp", "cls", "fcp"].map(merge).join(", ")} FROM r_vitals_daily
    WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} ${dev} GROUP BY route HAVING samples >= 5`, { device: device ?? "" });
  const scored = routes.map(r => ({ route: r.route, samples: Number(r.samples), score: experienceScore({ fcp: num(r.fcp[1]), lcp: num(r.lcp[1]), inp: num(r.inp[1]), cls: num(r.cls[1]) }, device ?? "mobile") }))
    .filter((r): r is { route: string | undefined; samples: number; score: number } => r.score !== null).map(r => ({ ...r, band: band(r.score) })).sort((a, b) => a.score - b.score);
  const bands = { Poor: 0, "Needs improvement": 0, Great: 0 } as Record<string, number>;
  for (const r of scored) bands[r.band]!++;
  return {
    score,
    routes_by_band: scored.length ? { bands, rows: scored.slice(0, PAGE), note: "Each route's p75 score, the worst first; routes with fewer than 5 samples are left out." } : ({ rows: [], note: "No data yet for this period." } as Empty),
  };
}
