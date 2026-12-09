import { describe, expect, it } from "vitest";
import { buildReport, type ReportInput } from "../src/report.ts";

const v = (value: number | null) => ({ value, previous: null, change: null });
const answer = (rows: { dims: Record<string, string>; values: Record<string, ReturnType<typeof v>> }[], totals: Record<string, ReturnType<typeof v>>) =>
  ({ period: { from: "2026-11-20", to: "2026-11-26" }, rows, totals, more: false, notes: [] });

// a clinic's first week: the tag live on the 25th, two visits on the 26th, both direct, one booking
const dashboard: ReportInput["dashboard"] = {
  blocks: {
    overview: {
      totals: answer([], { visitors: v(3), visits: v(2) }),
      pages: answer([], { pageviews: v(7), bounce_rate: v(0.5) }),
      by_day: answer([{ dims: { day: "2026-11-25" }, values: { visits: v(0) } }, { dims: { day: "2026-11-26" }, values: { visits: v(2) } }], { visits: v(2) }),
    },
    referrers: { channels: answer([{ dims: { channel: "Direct" }, values: { acq_visits: v(2) } }], { acq_visits: v(2) }) },
    conversions: { lead: answer([], { "conversions[lead]": v(1) }), call_click: { rows: [], note: "No data yet for this period." } },
  },
};
const base: ReportInput = {
  dashboard, tag: { liveDay: "2026-11-25" }, botHits: 6, today: "2026-11-26", project: { id: "p1", domain: "clinic.example" },
  sources: [
    { kind: "ga4", status: "connected", last_success_at: null, last_complete_day: "2026-11-25", history: { state: "done", from: "2026-11-02", target: "2026-11-02" } },
    { kind: "gsc", status: "disconnected", last_success_at: null, last_complete_day: null },
  ],
  conversions: [{ key: "lead", label: "Booking" }, { key: "call_click", label: "Call" }],
  goal: { goal: "More bookings for a consultation", by: "2026-12-31", set: "2026-11-26" },
  businessNotes: 4, weeklyOn: false, retrospective: null,
};

describe("get_dashboard's report: what the agent needs to draw the dashboard as a retrospective", () => {
  it("the big facts: totals, the best day, days with visits out of the days measured, conversions by name", () => {
    const r = buildReport(base);
    expect(r.facts).toMatchObject({ visitors: 3, visits: 2, pageviews: 7, best_day: { day: "2026-11-26", visits: 2 }, days_with_visits: 1, days_measured: 2 });
    expect(r.facts.conversions).toEqual([{ key: "lead", label: "Booking", count: 1 }, { key: "call_click", label: "Call", count: 0 }]);
  });

  const unread = { rows: [], state: "unavailable", note: "This part couldn't be read this time." };
  const withParts = (over: { overview?: Record<string, unknown>; conversions?: Record<string, unknown> }) => ({ blocks: { ...dashboard.blocks,
    overview: { ...dashboard.blocks.overview, ...over.overview }, conversions: { ...dashboard.blocks.conversions, ...over.conversions } } }) as ReportInput["dashboard"];

  it("facts say null, not 0, for totals that couldn't be read", () => {
    const r = buildReport({ ...base, dashboard: withParts({ overview: { totals: unread } }) });
    expect(r.facts).toMatchObject({ visitors: null, visits: null, pageviews: 7 });
  });

  it("a conversion that couldn't be read has a null count", () => {
    const r = buildReport({ ...base, dashboard: withParts({ conversions: { lead: unread } }) });
    expect(r.facts.conversions).toEqual([{ key: "lead", label: "Booking", count: null }, { key: "call_click", label: "Call", count: 0 }]);
  });

  it("no best day or days with visits when the days couldn't be read", () => {
    const r = buildReport({ ...base, dashboard: withParts({ overview: { by_day: unread } }) });
    expect(r.facts).toMatchObject({ best_day: null, days_with_visits: null });
  });

  it("coverage and days measured say null, not 0, when the totals couldn't be read", () => {
    const r = buildReport({ ...base, botHits: 0, dashboard: withParts({ overview: { totals: unread } }) });
    expect(r.coverage.bots_not_counted).toBeNull();
    expect(r.facts.days_measured).toBeNull();
  });

  it("an unread part is not a part with no data", () => {
    const r = buildReport({ ...base, dashboard: withParts({ overview: { totals: { rows: [], note: "No data yet for this period." } } }) });
    expect(r.facts).toMatchObject({ visitors: 0, visits: 0 });
  });

  it("no count of days with visits when the by-day rows stop short (over 50 days with visits)", () => {
    const long = { blocks: { ...dashboard.blocks, overview: { ...dashboard.blocks.overview, by_day: { ...(dashboard.blocks.overview!.by_day as object), more: true } } } };
    expect(buildReport({ ...base, dashboard: long }).facts.days_with_visits).toBeNull();
  });

  it("channels as shares of the visits, largest first", () => {
    expect(buildReport(base).facts.channels).toEqual([{ channel: "Direct", visits: 2, share: 100 }]);
  });

  it("where the numbers come from: the tag, the hits left out, each connected source and how far back it reaches", () => {
    expect(buildReport(base).coverage).toEqual({ tag: "live since 2026-11-25", bots_not_counted: 6, sources: [{ source: "ga4", from: "2026-11-02", complete_to: "2026-11-25" }] });
  });

  it("asks only what it doesn't know: the goal, what counts as a win, the business", () => {
    expect(buildReport(base).questions).toEqual([]);
    const blank = buildReport({ ...base, goal: null, conversions: [], businessNotes: 0 });
    expect(blank.questions.map(q => q.save_with)).toEqual(["set_goal", "set_conversions", "remember"]);
    expect(blank.questions[0]!.ask).toMatch(/want from the site/);
  });

  it("offers what to set up next: a source not connected, the weekly check-up when it's off, three at most", () => {
    const steps = buildReport(base).next_steps;
    expect(steps.map(s => s.step)).toEqual(["Connect Search Console", "Turn on the weekly check-up"]);
    expect(buildReport({ ...base, sources: [], weeklyOn: true }).next_steps.map(s => s.step)).toEqual(["Connect Search Console", "Connect Google Analytics 4"]);
  });

  it("a self-host's links open its own dashboard; the docs stay ours", () => {
    const own = buildReport({ ...base, appUrl: "https://example.com", sources: [], weeklyOn: false, conversions: [] }).next_steps;
    const urls = own.flatMap(s => (s.url ? [s.url] : []));
    expect(urls.length).toBeGreaterThan(1);
    for (const u of urls) expect(u.startsWith("https://example.com/projects/") || u.startsWith("https://nextanalytica.app/docs/")).toBe(true);
    expect(urls.some(u => u.startsWith("https://example.com/projects/p1?w="))).toBe(true);
    expect(JSON.stringify(own)).not.toContain("dash.nextanalytica.app");
    expect(buildReport({ ...base, appUrl: undefined }).next_steps).toEqual(buildReport(base).next_steps);
    expect(buildReport({ ...base, appUrl: "https://dash.nextanalytica.app" }).next_steps).toEqual(buildReport(base).next_steps);
  });

  it("every step has something a button can do: a page to open, or a message to paste into the agent's chat", () => {
    const steps = buildReport(base).next_steps;
    expect(steps[0]).toMatchObject({ step: "Connect Search Console", url: "https://dash.nextanalytica.app/projects/p1?w=connections/tool:gsc" });
    expect(steps[1]).toMatchObject({ step: "Turn on the weekly check-up", url: "https://dash.nextanalytica.app/projects/p1?w=agent" });
    // no conversions and no AI crawler sender: a message for the agent, and the docs for the sender
    const blocks = { ...dashboard.blocks, conversions: { note: { rows: [], note: "No conversions are set yet" } }, ai_traffic: { crawlers: { rows: [], state: "not_connected", note: "Not counted" } } };
    const more = buildReport({ ...base, conversions: [], weeklyOn: true, sources: base.sources.map(x => ({ ...x, status: "connected" })), dashboard: { blocks } }).next_steps;
    expect(more.map(x => x.step)).toEqual(["Set the conversions", "Count AI crawlers"]);
    expect(more[0]!.message).toMatch(/clinic\.example/);
    expect(more[0]!.url).toBeUndefined();
    expect(more[1]).toMatchObject({ url: "https://nextanalytica.app/docs/tracking/ai-crawlers" });
    expect(more[1]!.message).toMatch(/crawler/);
  });

  it("each question carries the message its answer goes back in, with the tool that saves it", () => {
    const q = buildReport({ ...base, goal: null, conversions: [], businessNotes: 0 }).questions;
    expect(q.map(x => x.message)).toEqual([
      "For clinic.example in nextanalytica, save this as the goal with set_goal: {answer}",
      "For clinic.example in nextanalytica, set these as the conversions with set_conversions, after you show me what you'll set: {answer}",
      "For clinic.example in nextanalytica, save this to the project's knowledge with remember: {answer}",
    ]);
  });

  it("carries the goal and the latest weekly look, and the order to draw the blocks in", () => {
    const r = buildReport({ ...base, retrospective: { title: "The week the site came alive", summary: "…", at: "2026-11-30" } });
    expect(r.goal).toEqual(base.goal);
    expect(r.retrospective).toMatchObject({ title: "The week the site came alive" });
    // the dashboard stays on top as it is; the retrospective's blocks are added to it (the owner, 2026-11-26)
    expect(r.how_to_show[0]).toMatch(/^Keep the dashboard on top/);
    expect(r.how_to_show[0]).toMatch(/Change nothing in it; add the blocks below under it/);
    expect(r.how_to_show.join(" ")).toMatch(/privacy/i);
  });

  it("before the tag is live: nothing measured, no best day", () => {
    const r = buildReport({ ...base, tag: { liveDay: null }, dashboard: { blocks: {} } });
    expect(r.facts).toMatchObject({ visits: 0, days_measured: 0, best_day: null, channels: [] });
    expect(r.coverage.tag).toBe("not seen yet");
  });
});
