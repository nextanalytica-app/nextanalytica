/**
 * get_dashboard's `report` (spec 2026-11-26 dashboard retrospective): what an agent needs to draw the dashboard as a
 * retrospective, sense first: where the numbers come from, the big facts, the goal, the latest weekly look, what to
 * ask and what to set up next, and the order of the blocks. The agent writes the words; this only gathers the facts.
 */
import type { SourceFact } from "@nextanalytica/data";

type Value = { value: number | null };
type Part = { period?: { from: string; to: string }; more?: boolean; rows: { dims: Record<string, string | number>; values: Record<string, Value> }[]; totals?: Record<string, Value> };
type Goal = { goal: string; by: string | null; set: string };

export interface ReportInput {
  dashboard: { blocks: Record<string, Record<string, unknown>> };
  /** The day the tag was first seen, in the project's zone; null while it hasn't been. */
  tag: { liveDay: string | null };
  /** The period's hits that aren't visits: bots and automated browsers. */
  botHits: number;
  today: string;
  sources: SourceFact[];
  conversions: { key: string; label: string }[];
  goal: Goal | null;
  /** How many notes the team's memory has about the business. */
  businessNotes: number;
  /** Whether this member has the weekly check-up on. */
  weeklyOn: boolean;
  retrospective: { title: string; summary: string; at: string } | null;
  /** The project, for the buttons' links into the dashboard and their messages to the agent. */
  project: { id: string; domain: string };
  /** The web app's origin, for the buttons' links; absent, ours. A self-host names its own. */
  appUrl?: string;
}

/** Where a button opens: the project's page in the dashboard (a window by `?w=`), and the docs. */
const APP_URL = "https://dash.nextanalytica.app", SITE_URL = "https://nextanalytica.app";

/**
 * Where the report's blocks go: the dashboard stays exactly as it is on top (cards that switch the chart, the chart by
 * day against the period before, the cards with tabs), and the retrospective's blocks are added below it, never in its
 * place (the owner, 2026-11-26).
 */
const HOW_TO_SHOW = [
  "Keep the dashboard on top exactly as you'd draw it: the metric cards with their change (a click on one switches the chart to that metric: overview.by_day has visitors, page views and bounce rate for every day, with the same weekday before as previous), the chart by day (today, while it runs, marked as not over), then the cards with tabs (pages, referrers and UTM, countries, devices, OS, events, conversions). Color a change by what it means (fewer bounces is good), not by its sign. Change nothing in it; add the blocks below under it.",
  "An empty period: the cards show 0 and the chart a flat line at 0, with status.says.",
  "Below the dashboard, the week in review: retrospective.title as its heading (or one sentence you write from the numbers), what works (two or three things, each with its number) and next week's goals (one to three steps toward the goal, each with the number it should move).",
  "Then the goal: the goal, then the steps that lead to it (visits, the share who reach the form, the share who send it), the weakest step marked. No goal: ask the first question there.",
  "Then a minute to reflect: each question with a field and a button; the button copies its message with {answer} replaced by what was typed, then says to paste it into this chat.",
  "Then set up more: next_steps as cards, each with a button that does something: open its url in a new tab, or copy its message and say to paste it into this chat; with both, two buttons.",
  "On every refresh, write the week in review and the goal's steps again from the new numbers; on a phone, cards and panels go one under another.",
  "Last, small: where the numbers come from (coverage: the tag since when, the bot hits left out, each source and how far back it reaches), and one line on privacy: cookieless until a visitor agrees, kept in the project's region.",
];

const n = (v: Value | undefined) => Number(v?.value ?? 0);
const part = (x: unknown): Part | undefined => (x && typeof x === "object" && "rows" in x ? (x as Part) : undefined);
// a part that couldn't be read (state "unavailable") is unknown, never 0
const down = (x: unknown) => !!x && typeof x === "object" && (x as { state?: string }).state === "unavailable";
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => { let k = 0; for (let d = from; d <= to; d = nextDay(d)) k++; return k; };

export function buildReport(i: ReportInput) {
  const b = i.dashboard.blocks;
  const out = { totals: down(b.overview?.totals), pages: down(b.overview?.pages), byDay: down(b.overview?.by_day), channels: down(b.referrers?.channels) };
  const totals = part(b.overview?.totals), pages = part(b.overview?.pages), byDay = part(b.overview?.by_day), channels = part(b.referrers?.channels);
  const period = totals?.period;
  const days = (byDay?.rows ?? []).map(r => ({ day: String(r.dims.day), visits: n(r.values.visits) }));
  const best = days.reduce<{ day: string; visits: number } | null>((m, d) => (d.visits > 0 && (!m || d.visits > m.visits) ? d : m), null);
  const from = period && i.tag.liveDay ? (i.tag.liveDay > period.from ? i.tag.liveDay : period.from) : null;
  const to = period ? (period.to < i.today ? period.to : i.today) : null;
  const all = n(channels?.totals?.acq_visits);
  const connected = i.sources.filter(s => s.status === "connected");
  const has = (kind: string) => connected.some(s => s.kind === kind);

  // a question's answer goes back to the agent as a message; {answer} is where the page puts what the person typed
  const site = i.project.domain, back = (what: string) => `For ${site} in nextanalytica, ${what}: {answer}`;
  const questions = [
    ...(!i.goal ? [{ ask: "What do you want from the site, and by when? (more bookings, more sales, more sign-ups)", save_with: "set_goal", message: back("save this as the goal with set_goal") }] : []),
    ...(!i.conversions.length ? [{ ask: "What counts as a win on the site: a booking, a call, a purchase, a sign-up?", save_with: "set_conversions", message: back("set these as the conversions with set_conversions, after you show me what you'll set") }] : []),
    ...(!i.businessNotes ? [{ ask: "Who are your customers, and what do you sell them?", save_with: "remember", message: back("save this to the project's knowledge with remember") }] : []),
  ].slice(0, 3);
  // each step does something: a url opens a page (the project's window, or the docs), a message goes to the agent
  const page = (w: string) => `${i.appUrl ?? APP_URL}/projects/${i.project.id}?w=${w}`;
  const crawlers = b.ai_traffic?.crawlers as { state?: string } | undefined;
  const next_steps: { step: string; why: string; url?: string; message?: string }[] = [
    ...(!i.conversions.length ? [{ step: "Set the conversions", why: "Bookings, calls or sales counted as wins, so the dashboard and the goal can count them.",
      message: `For ${site} in nextanalytica, suggest the conversions from get_dashboard's events (a booking, a call, a sign-up) and set them with set_conversions once I agree.` }] : []),
    ...(!has("gsc") ? [{ step: "Connect Search Console", why: "Which searches bring people, and the clicks Google sends.", url: page("connections/tool:gsc") }] : []),
    ...(!has("ga4") ? [{ step: "Connect Google Analytics 4", why: "The months before the tag, and Google's own counts beside ours.", url: page("connections/tool:ga4") }] : []),
    ...(!i.weeklyOn ? [{ step: "Turn on the weekly check-up", why: "Each Monday: the week against the goal, what worked, next week's goals.", url: page("agent") }] : []),
    ...(crawlers?.state === "not_connected" ? [{ step: "Count AI crawlers", why: "How often ChatGPT, Claude and Perplexity read the site; not counted at all now.",
      url: `${SITE_URL}/docs/tracking/ai-crawlers`, message: `For ${site} in nextanalytica, set up the AI crawler sender as get_tag's crawlers section says, and ask me before you deploy.` }] : []),
  ].slice(0, 3);

  return {
    coverage: {
      tag: i.tag.liveDay ? `live since ${i.tag.liveDay}` : "not seen yet",
      bots_not_counted: out.totals ? null : i.botHits,
      sources: connected.map(s => ({ source: s.kind, from: s.history?.from ?? null, complete_to: s.last_complete_day })),
    },
    facts: {
      visitors: out.totals ? null : n(totals?.totals?.visitors), visits: out.totals ? null : n(totals?.totals?.visits), pageviews: out.pages ? null : n(pages?.totals?.pageviews),
      conversions: i.conversions.map(c => ({ key: c.key, label: c.label, count: down(b.conversions?.[c.key]) ? null : n(part(b.conversions?.[c.key])?.totals?.[`conversions[${c.key}]`]) })),
      best_day: out.byDay ? null : best,
      // over 50 days with visits the by-day rows stop short: the count would be wrong, so there is none
      days_with_visits: out.byDay || byDay?.more ? null : days.filter(d => d.visits > 0).length,
      days_measured: out.totals ? null : from && to && from <= to ? daysBetween(from, to) : 0,
      channels: (out.channels ? [] : channels?.rows ?? []).map(r => ({ channel: String(r.dims.channel), visits: n(r.values.acq_visits) }))
        .filter(c => c.visits > 0).sort((x, y) => y.visits - x.visits)
        .map(c => ({ ...c, share: all ? Math.round((c.visits / all) * 100) : 0 })),
    },
    goal: i.goal,
    retrospective: i.retrospective,
    questions,
    next_steps,
    how_to_show: HOW_TO_SHOW,
  };
}
