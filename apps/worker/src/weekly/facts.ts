/**
 * The weekly email's numbers (owner decision 2026-11-30): last week, Monday to Sunday in the project's time zone,
 * against the week before. Every number is asked of `query` (`ask` is runQuery for the project), so it is the number an
 * agent gets when it asks the same; nothing is estimated and no model writes anything. "What changed" is a few rules
 * that pick the largest movers, and a number too small to judge is said to be too early, never called good or bad.
 */
import type { Answer, SpecInput, Value } from "@nextanalytica/data";

export type Ask = (spec: SpecInput) => Promise<Answer>;
/** A number and the week before's; previous is null where the answer has no comparison. */
export interface Num { value: number; previous: number | null }
export interface AdLine { name: string; spend: number; roas: number | null; orders: number }
export interface Change { kind: "revenue" | "conversion" | "visits" | "channel"; name?: string; value: number; previous: number }
export interface WeekInput {
  week: { from: string; to: string };
  /** The project's conversions (conversion_def), the first three asked. */
  conversions: { key: string; label: string }[];
  /** A revenue source (Stripe, Shopify, Odoo…) is connected. */
  revenue: boolean;
  /** An ad source is connected. */
  ads: boolean;
  /** An AI crawler sender has sent hits lately: without one, crawlers aren't measured at all (not zero). */
  crawlers: boolean;
  /** The week's answers to "How did you hear about us?" (packages/data surveyAnswers, get_dashboard's heard_from). */
  heard?: () => Promise<{ rows: { answer: string; people: number }[] }>;
}
export interface WeekFacts {
  week: { from: string; to: string };
  /** Neither week had a visit: there is nothing to send. */
  empty: boolean;
  visitors: Num;
  visits: Num;
  /** The top three channels by this week's visits. */
  channels: { name: string; visits: Num }[];
  /** Every channel, for the rules. */
  allChannels: { name: string; visits: Num }[];
  /** Visits from AI assistants; AI crawler fetches, null when no sender measures them. */
  ai: { visits: Num; crawls: Num | null };
  conversions: { key: string; label: string; count: Num; byChannel: { name: string; count: number }[] }[];
  /** In the project's currency; null without a revenue source. */
  revenue: { total: Num; byChannel: { name: string; amount: number }[] } | null;
  /** In the project's currency; null without an ad source or spend. ROAS by campaign with revenue, else the cost per conversion. */
  ads: { spend: number; roas: number | null; costPer: { label: string; value: number | null } | null; best: AdLine | null; worst: AdLine | null; early: AdLine[] } | null;
  /** The three answers most given to "How did you hear about us?" after a conversion; none without the survey. */
  heard: { answer: string; people: number }[];
}

/** Under these, a number is too early to judge: attributed orders for an ad's ROAS, and the floors of the rules below. */
export const TOO_EARLY = { orders: 3, conversions: 5, visits: 50, channelVisits: 20 } as const;

const num = (v: Value | undefined): Num => ({ value: Number(v?.value ?? 0), previous: v?.previous === undefined || v.previous === null ? null : Number(v.previous) });
const dim = (r: Answer["rows"][number], k: string) => String(r.dims[k] ?? "");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * The week a project's email reports on, when it is due: from Monday 08:00 to the end of that Monday in the project's
 * time zone, the Monday to Sunday before. Null on any other day or hour.
 */
export function weekDue(tz: string, now: Date): { from: string; to: string } | null {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map(p => [p.type, p.value]));
  if (parts.weekday !== "Mon" || Number(parts.hour) < 8) return null;
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  return { from: addDays(today, -7), to: addDays(today, -1) };
}

export async function gatherWeek(ask: Ask, i: WeekInput): Promise<WeekFacts> {
  const period = i.week;
  const totals = await ask({ metrics: ["visitors", "visits"], period });
  const visitors = num(totals.totals.visitors), visits = num(totals.totals.visits);
  const facts: WeekFacts = { week: i.week, empty: !visits.value && !visits.previous, visitors, visits, channels: [], allChannels: [],
    ai: { visits: { value: 0, previous: 0 }, crawls: null }, conversions: [], revenue: null, ads: null, heard: [] };
  if (facts.empty) return facts;

  const channels = await ask({ metrics: ["acq_visits"], dimensions: ["channel"], period, limit: 11 });
  facts.allChannels = channels.rows.map(r => ({ name: dim(r, "channel"), visits: num(r.values.acq_visits) }));
  facts.channels = facts.allChannels.filter(c => c.visits.value > 0).sort((a, b) => b.visits.value - a.visits.value).slice(0, 3);
  facts.ai.visits = facts.allChannels.find(c => c.name === "AI assistants")?.visits ?? { value: 0, previous: 0 };
  if (i.crawlers) facts.ai.crawls = num((await ask({ metrics: ["crawl_hits"], period })).totals.crawl_hits);

  for (const c of i.conversions.slice(0, 3)) {
    const m = `conversions[${c.key}]`, a = await ask({ metrics: [m], dimensions: ["channel"], period, limit: 11 });
    facts.conversions.push({ key: c.key, label: c.label, count: num(a.totals[m]),
      byChannel: a.rows.map(r => ({ name: dim(r, "channel"), count: Number(r.values[m]?.value ?? 0) })).filter(x => x.count > 0).sort((x, y) => y.count - x.count).slice(0, 3) });
  }

  if (i.revenue) {
    const a = await ask({ metrics: ["revenue"], dimensions: ["channel"], period, in_project_currency: true, limit: 11 });
    facts.revenue = { total: num(a.totals.revenue),
      byChannel: a.rows.map(r => ({ name: dim(r, "channel"), amount: Number(r.values.revenue?.value ?? 0) })).filter(x => x.amount > 0).sort((x, y) => y.amount - x.amount).slice(0, 3) };
  }

  if (i.ads) facts.ads = i.revenue ? await roasByCampaign(ask, period) : await costPer(ask, period, i.conversions[0]);
  if (i.heard) facts.heard = (await i.heard()).rows.filter(r => r.people > 0).sort((a, b) => b.people - a.people).slice(0, 3).map(r => ({ answer: r.answer, people: r.people }));
  return facts;
}

/** ROAS by campaign, last click over 28 days (the wasted-ad-spend skill's): the best and the weakest of those with enough orders. */
async function roasByCampaign(ask: Ask, period: WeekInput["week"]): Promise<WeekFacts["ads"]> {
  const a = await ask({ metrics: ["spend", "roas", "orders"], dimensions: ["ad_campaign"], period, attribution: { model: "last_click", window_days: 28 }, limit: 50 });
  const spend = Number(a.totals.spend?.value ?? 0);
  if (!spend) return null;
  const lines: AdLine[] = a.rows.map(r => ({ name: dim(r, "ad_campaign"), spend: Number(r.values.spend?.value ?? 0), roas: r.values.roas?.value ?? null, orders: Number(r.values.orders?.value ?? 0) }))
    .filter(x => x.spend > 0);
  const judged = lines.filter(x => x.orders >= TOO_EARLY.orders && x.roas !== null).sort((x, y) => y.roas! - x.roas!);
  return { spend, roas: a.totals.roas?.value ?? null, costPer: null, best: judged[0] ?? null, worst: judged.length > 1 ? judged[judged.length - 1]! : null,
    early: lines.filter(x => x.orders < TOO_EARLY.orders).sort((x, y) => y.spend - x.spend).slice(0, 3) };
}

/** Without revenue: the week's spend, and what each of the first conversion cost. */
async function costPer(ask: Ask, period: WeekInput["week"], c: WeekInput["conversions"][number] | undefined): Promise<WeekFacts["ads"]> {
  const m = c ? `cost_per_conversion[${c.key}]` : null;
  const a = await ask(m ? { metrics: ["spend", m], period, compare: "none" } : { metrics: ["spend"], period, in_project_currency: true, compare: "none" });
  const spend = Number(a.totals.spend?.value ?? 0);
  if (!spend) return null;
  return { spend, roas: null, costPer: c && m ? { label: c.label, value: a.totals[m]?.value ?? null } : null, best: null, worst: null, early: [] };
}

const pct = (v: number, p: number) => (p ? (v - p) / p : Infinity);

/**
 * The "what changed" lines, by rules: money first (revenue that moved a fifth or more), then each conversion (at least
 * 5 in one of the weeks and 3 apart), then all visits (at least 50, 15% or more), then the channels by how many visits
 * they gained or lost (at least 20 in one week, a quarter or more, 10 apart). Three at most; none when nothing moved
 * enough, or the numbers are too small to say.
 */
export function whatChanged(f: WeekFacts): Change[] {
  const out: Change[] = [];
  const r = f.revenue?.total;
  if (r && r.previous && Math.abs(pct(r.value, r.previous)) >= 0.2) out.push({ kind: "revenue", value: r.value, previous: r.previous });
  for (const c of f.conversions) {
    const p = c.count.previous;
    if (p === null) continue;
    if (Math.max(c.count.value, p) >= TOO_EARLY.conversions && Math.abs(c.count.value - p) >= 3 && Math.abs(pct(c.count.value, p)) >= 0.25)
      out.push({ kind: "conversion", name: c.label, value: c.count.value, previous: p });
  }
  const v = f.visits;
  if (v.previous && Math.max(v.value, v.previous) >= TOO_EARLY.visits && Math.abs(pct(v.value, v.previous)) >= 0.15) out.push({ kind: "visits", value: v.value, previous: v.previous });
  const moved = f.allChannels.flatMap(c => {
    const p = c.visits.previous, x = c.visits.value;
    return p !== null && Math.max(x, p) >= TOO_EARLY.channelVisits && Math.abs(x - p) >= 10 && Math.abs(pct(x, p)) >= 0.25 ? [{ kind: "channel" as const, name: c.name, value: x, previous: p }] : [];
  }).sort((a, b) => Math.abs(b.value - b.previous) - Math.abs(a.value - a.previous));
  return [...out, ...moved].slice(0, 3);
}
