/**
 * The rule checks (DATA-ARCHITECTURE §7.14, A27; BACKLOG E10.5): plain rules over the rollups, no model, once a day
 * per project on its closed day. A rule that fires gives a signal: the subject it is about, the numbers it saw and the
 * spec that proves them, which any agent can run again with `query`. Thresholds marked "proposed" in §7.14 are first
 * values, here in one place.
 *
 * `spend_no_conversions_7d` and `search_near_page_one` read sources (ad accounts, Search Console): with none connected
 * they find nothing.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { liveBuild } from "./rollup.ts";

export const RULE_KEYS = ["traffic_drop_weekday", "spend_no_conversions_7d", "phone_no_scroll", "form_field_drop", "search_near_page_one"] as const;
export type RuleKey = typeof RULE_KEYS[number];

export const THRESHOLDS = {
  drop: { fall: 0.2, minBaseline: 50, weeks: 4 },
  phone: { ratio: 0.5, minViews: 100, days: 7 },
  form: { share: 0.4, minStarts: 30, days: 7 },
  spend: { minSpend: 100, days: 7 },                         // in the account's own currency (the skill: "more than 100")
  search: { from: 8, to: 15, minImpressions: 100, days: 7, lagDays: 2 }, // Search Console's newest days are incomplete
} as const;

export interface Signal {
  rule: RuleKey;
  /** Normalised and stable across days, so a repeat updates the same open signal. */
  subject: string;
  title: string;      // ≤ 120
  summary: string;    // ≤ 600
  numbers: { metric: string; value: number; baseline: number; change_pct: number; unit: string; period: { from: string; to: string }; compare: string };
  evidence: { spec: Record<string, unknown>; period: { from: string; to: string }; compare: string };
}

export interface RuleContext { projectId: string; day: string; keepDays: number; today: string }

const DAY_MS = 86_400_000;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pretty = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const n = (x: number) => Math.round(x).toLocaleString("en");
const pct = (value: number, base: number) => Math.round(((value - base) / base) * 1000) / 10;
/** The first day still kept: a comparison never reaches past it. */
const firstKept = (c: RuleContext) => addDays(c.today, -(c.keepDays - 1));

async function rows<T>(ch: ClickHouseClient, query: string, query_params: Record<string, unknown>) {
  return (await (await ch.query({ query, query_params, format: "JSONEachRow" })).json()) as T[];
}

/** Visits on the closed day more than 20% below the same weekday of the weeks before (up to 4, inside the kept window). */
async function trafficDrop(ch: ClickHouseClient, c: RuleContext): Promise<Signal[]> {
  const days = Array.from({ length: THRESHOLDS.drop.weeks }, (_, i) => addDays(c.day, -7 * (i + 1))).filter(d => d >= firstKept(c));
  if (!days.length) return [];
  const r = await rows<{ d: string; v: string }>(ch,
    `SELECT toString(day) AS d, sum(visits) AS v FROM r_acquisition_daily WHERE project_id = {p:String} AND has({days:Array(Date)}, day) AND ${liveBuild("p")} GROUP BY day`,
    { p: c.projectId, days: [c.day, ...days] });
  const by = new Map(r.map(x => [x.d, Number(x.v)]));
  const before = days.filter(d => by.has(d)).map(d => by.get(d)!);
  if (!before.length) return [];
  const base = before.reduce((a, b) => a + b, 0) / before.length, value = by.get(c.day) ?? 0;
  if (base < THRESHOLDS.drop.minBaseline || value >= base * (1 - THRESHOLDS.drop.fall)) return [];
  const wd = WEEKDAY[new Date(`${c.day}T00:00:00Z`).getUTCDay()]!;
  const compare = `the same weekday, ${before.length} ${before.length === 1 ? "week" : "weeks"} before`;
  return [{
    rule: "traffic_drop_weekday", subject: `visits|day=${c.day}`,
    title: `Visits fell ${Math.abs(Math.round(pct(value, base)))}% on ${wd}, ${pretty(c.day)}`,
    summary: `${n(value)} visits on ${pretty(c.day)} against ${n(base)} on an average ${wd} of ${compare.replace("the same weekday, ", "the ")}. Find the channel, page or campaign behind it with find_changes.`,
    numbers: { metric: "acq_visits", value, baseline: Math.round(base), change_pct: pct(value, base), unit: "count", period: { from: c.day, to: c.day }, compare },
    evidence: { spec: { metrics: ["acq_visits"], dimensions: ["day"], period: { from: days.at(-1)!, to: c.day }, compare: "none" }, period: { from: c.day, to: c.day }, compare },
  }];
}

/** Phone visitors on a route scroll under half the site's usual (the median route on phones), over the last 7 closed days. */
async function phoneScroll(ch: ClickHouseClient, c: RuleContext): Promise<Signal[]> {
  const from = [addDays(c.day, -(THRESHOLDS.phone.days - 1)), firstKept(c)].sort().at(-1)!;
  const r = await rows<{ route: string; views: string; depth: number }>(ch,
    `SELECT route, sum(pageviews) AS views, sum(scroll_sum) / nullIf(sum(scroll_n), 0) / 100 AS depth FROM r_pages_daily
     WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} AND device = 'mobile' AND route != ''
     GROUP BY route HAVING sum(scroll_n) > 0`, { p: c.projectId, from, to: c.day });
  const depths = r.filter(x => Number(x.views) >= 20).map(x => Number(x.depth)).sort((a, b) => a - b);
  if (depths.length < 3) return []; // no usual to compare with
  const median = depths[Math.floor(depths.length / 2)]!;
  return r.filter(x => Number(x.views) >= THRESHOLDS.phone.minViews && Number(x.depth) < median * THRESHOLDS.phone.ratio)
    .sort((a, b) => Number(b.views) - Number(a.views)).slice(0, 5)
    .map(x => {
      const depth = Number(x.depth), compare = "the median route on phones";
      return {
        rule: "phone_no_scroll" as const, subject: `scroll_depth|route=${x.route}|device=mobile`,
        title: `Phone visitors leave ${x.route} without scrolling`.slice(0, 120),
        summary: `On phones, people reach ${Math.round(depth * 100)}% of ${x.route} on average, against ${Math.round(median * 100)}% on the site's usual page (${n(Number(x.views))} phone page views, ${pretty(from)} to ${pretty(c.day)}). Something near the top pushes the content down.`.slice(0, 600),
        numbers: { metric: "scroll_depth", value: Math.round(depth * 1000) / 1000, baseline: Math.round(median * 1000) / 1000, change_pct: pct(depth, median), unit: "ratio", period: { from, to: c.day }, compare },
        evidence: { spec: { metrics: ["scroll_depth", "pageviews"], dimensions: ["route"], filters: [{ dimension: "device", value: "mobile" }], period: { from, to: c.day }, compare: "none", order: { metric: "pageviews", dir: "desc" } }, period: { from, to: c.day }, compare },
      };
    });
}

/** One form field where more than 40% of the form's starts stop, over the last 7 closed days, with at least 30 starts. */
async function formField(ch: ClickHouseClient, c: RuleContext): Promise<Signal[]> {
  const from = [addDays(c.day, -(THRESHOLDS.form.days - 1)), firstKept(c)].sort().at(-1)!;
  const r = await rows<{ form: string; field: string; starts: string; left: string }>(ch,
    `SELECT form_id AS form, field, s.starts AS starts, sum(abandoned) AS left FROM r_forms_daily
     INNER JOIN (SELECT form_id, sum(starts) AS starts FROM r_forms_daily WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} AND field = '' GROUP BY form_id) AS s USING form_id
     WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} AND field != ''
     GROUP BY form_id, field, s.starts`, { p: c.projectId, from, to: c.day });
  return r.filter(x => Number(x.starts) >= THRESHOLDS.form.minStarts && Number(x.left) / Number(x.starts) > THRESHOLDS.form.share)
    .map(x => {
      const share = Number(x.left) / Number(x.starts), compare = `${n(Number(x.starts))} starts of the form`;
      return {
        rule: "form_field_drop" as const, subject: `field_drop_off|form=${x.form}|field=${x.field}`,
        title: `${Math.round(share * 100)}% of people give up the ${x.form} form at "${x.field}"`.slice(0, 120),
        summary: `${n(Number(x.left))} of ${n(Number(x.starts))} people who started the ${x.form} form stopped at the field "${x.field}" (${pretty(from)} to ${pretty(c.day)}). Making it optional or removing it usually brings more of them through.`.slice(0, 600),
        numbers: { metric: "field_drop_off", value: Number(x.left), baseline: Number(x.starts), change_pct: Math.round(share * 1000) / 10, unit: "count", period: { from, to: c.day }, compare },
        evidence: { spec: { metrics: ["field_drop_off"], dimensions: ["field"], filters: [{ dimension: "form", value: x.form }], period: { from, to: c.day }, compare: "none" }, period: { from, to: c.day }, compare },
      };
    });
}

/**
 * An ad campaign that spent more than 100 (its account's currency) over the last 7 closed days with no conversion: none
 * the platform counted, and none on the site from visits tagged with the campaign's name (utm_campaign, any case).
 */
async function spendNoConversions(ch: ClickHouseClient, c: RuleContext): Promise<Signal[]> {
  const from = [addDays(c.day, -(THRESHOLDS.spend.days - 1)), firstKept(c)].sort().at(-1)!;
  const r = await rows<{ source: string; campaign_id: string; name: string; currency: string; spend: number; clicks: string; platform: number; site: string }>(ch,
    `SELECT a.source, a.campaign_id, a.name, a.currency, a.spend, a.clicks, a.platform, coalesce(s.site, 0) AS site
     FROM (SELECT source, campaign_id, any(campaign_name) AS name, any(currency) AS currency, sum(spend_micros) / 1e6 AS spend, sum(clicks) AS clicks, sum(platform_conversions) AS platform
           FROM src_ads_daily FINAL WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date}
           GROUP BY source, campaign_id HAVING spend > {min:Float64} AND platform = 0) AS a
     LEFT JOIN (SELECT lower(utm_campaign) AS k, sum(conversions) AS site FROM r_conversions_daily
                WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND ${liveBuild("p")} AND utm_campaign != '' GROUP BY k) AS s ON s.k = lower(a.name)`, { p: c.projectId, from, to: c.day, min: THRESHOLDS.spend.minSpend });
  return r.filter(x => Number(x.site ?? 0) === 0).sort((a, b) => b.spend - a.spend).slice(0, 5).map(x => {
    const spend = Math.round(x.spend * 100) / 100, compare = "no conversion counted by the platform or on the site";
    return {
      rule: "spend_no_conversions_7d" as const, subject: `spend|source=${x.source}|campaign=${x.campaign_id}`,
      title: `${x.name || "A campaign"} spent ${spend} ${x.currency} in 7 days with no conversion`.slice(0, 120),
      summary: `${x.name || x.campaign_id} (${x.source}) spent ${spend} ${x.currency} from ${pretty(from)} to ${pretty(c.day)} for ${n(Number(x.clicks))} clicks, and no conversion came from it: none the platform counted, none on the site from visits tagged "${x.name}". Pause it or cut its budget, or check its landing page and tagging.`.slice(0, 600),
      numbers: { metric: "spend", value: spend, baseline: 0, change_pct: 0, unit: "money", period: { from, to: c.day }, compare },
      evidence: { spec: { metrics: ["spend", "clicks"], dimensions: ["campaign"], filters: [{ dimension: "ad_source", value: x.source }], period: { from, to: c.day }, compare: "none" }, period: { from, to: c.day }, compare },
    };
  });
}

/** Queries in positions 8 to 15 with at least 100 impressions over the last 7 complete Search Console days: almost on page one. */
async function searchNearPageOne(ch: ClickHouseClient, c: RuleContext): Promise<Signal[]> {
  const to = addDays(c.day, -THRESHOLDS.search.lagDays), from = [addDays(to, -(THRESHOLDS.search.days - 1)), firstKept(c)].sort().at(-1)!;
  if (from > to) return [];
  const r = await rows<{ query: string; page: string; imp: string; clicks: string; pos: number }>(ch,
    `SELECT query, argMax(page, impressions) AS page, sum(impressions) AS imp, sum(clicks) AS clicks, sum(position_weighted) / nullIf(sum(impressions), 0) AS pos
     FROM src_search_daily FINAL WHERE project_id = {p:String} AND day BETWEEN {from:Date} AND {to:Date} AND query != ''
     GROUP BY query HAVING imp >= {min:UInt64} AND pos BETWEEN {lo:Float64} AND {hi:Float64} ORDER BY imp DESC LIMIT 5`,
    { p: c.projectId, from, to, min: THRESHOLDS.search.minImpressions, lo: THRESHOLDS.search.from, hi: THRESHOLDS.search.to });
  return r.map(x => {
    const pos = Math.round(x.pos * 10) / 10, compare = "page one (positions 1 to 7)";
    return {
      rule: "search_near_page_one" as const, subject: `search_position|query=${x.query}`,
      title: `"${x.query}" is at position ${pos} in Google, almost on page one`.slice(0, 120),
      summary: `"${x.query}" showed the site ${n(Number(x.imp))} times at position ${pos} on average (${pretty(from)} to ${pretty(to)}) for ${n(Number(x.clicks))} clicks. Its page is ${x.page}. A title and first paragraph that answer the query can lift it onto page one.`.slice(0, 600),
      numbers: { metric: "search_position", value: pos, baseline: 7, change_pct: pct(pos, 7), unit: "score", period: { from, to }, compare },
      evidence: { spec: { metrics: ["search_impressions", "search_clicks", "search_position"], dimensions: ["search_query"], filters: [{ dimension: "search_query", value: x.query }], period: { from, to }, compare: "none" }, period: { from, to }, compare },
    };
  });
}

const CHECKS: Partial<Record<RuleKey, (ch: ClickHouseClient, c: RuleContext) => Promise<Signal[]>>> = {
  traffic_drop_weekday: trafficDrop,
  phone_no_scroll: phoneScroll,
  form_field_drop: formField,
  spend_no_conversions_7d: spendNoConversions,
  search_near_page_one: searchNearPageOne,
};

/** The rules that can run now; the others need a source this project doesn't have yet. */
export const runnableRules = (rules: string[]) => rules.filter((r): r is RuleKey => r in CHECKS);

/** Runs the given rules on the closed day; returns every signal and the rules that ran (to resolve the rest). */
export async function checkRules(ch: ClickHouseClient, c: RuleContext, rules: string[]) {
  const ran = runnableRules(rules), signals: Signal[] = [];
  for (const r of ran) signals.push(...await CHECKS[r]!(ch, c));
  return { ran, signals };
}
