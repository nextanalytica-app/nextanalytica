/**
 * The weekly email's numbers (owner decision 2026-11-30): when a project's week is due, what is asked of `query` for
 * it, and the "what changed" lines our rules pick. The answers here are canned; every spec is checked against the
 * catalog as `query` checks it, so the email can only ask what an agent could.
 */
import { describe, expect, it } from "vitest";
import { checkSpec, type Answer, type ProjectContext, type SpecInput } from "@nextanalytica/data";
import { gatherWeek, weekDue, whatChanged, type WeekFacts } from "../src/weekly/facts.ts";
import { sampleAsk } from "../src/weekly/sample.ts";

const ctx: ProjectContext = { projectId: "p1", today: "2026-11-30", keepDays: 400, conversions: ["purchase", "signup"], currency: "EUR" };
const WEEK = { from: "2026-11-23", to: "2026-11-29" };

describe("when a week is due", () => {
  it("from Monday 08:00 in the project's own time zone, for the Monday to Sunday before", () => {
    // 06:30 UTC on Monday is 08:30 in Kyiv and 01:30 in New York
    expect(weekDue("Europe/Kyiv", new Date("2026-11-30T06:30:00Z"))).toEqual(WEEK);
    expect(weekDue("America/New_York", new Date("2026-11-30T06:30:00Z"))).toBeNull();
    expect(weekDue("America/New_York", new Date("2026-11-30T13:00:00Z"))).toEqual(WEEK);
    expect(weekDue("Europe/Kyiv", new Date("2026-11-30T05:59:00Z"))).toBeNull(); // 07:59 in Kyiv
    expect(weekDue("Europe/Kyiv", new Date("2026-11-30T21:59:00Z"))).toEqual(WEEK); // 23:59, still Monday
    expect(weekDue("Europe/Kyiv", new Date("2026-12-01T06:30:00Z"))).toBeNull(); // Tuesday: that week was Monday's
    expect(weekDue("Europe/Kyiv", new Date("2026-11-29T06:30:00Z"))).toBeNull(); // Sunday
  });
});

describe("the week's facts", () => {
  it("asks query only what its catalog answers", async () => {
    const asked: SpecInput[] = [];
    await gatherWeek(async s => { asked.push(s); return sampleAsk(s); }, { week: WEEK, conversions: [{ key: "purchase", label: "Purchase" }, { key: "signup", label: "Sign-up" }], revenue: true, ads: true, crawlers: true });
    // ROAS by campaign is answered by roas.ts, which checks its own spec; the rest go through the catalog's checks
    for (const s of asked.filter(x => !x.attribution)) expect(() => checkSpec(s, ctx), JSON.stringify(s)).not.toThrow();
    expect(asked.find(x => x.attribution)).toMatchObject({ metrics: ["spend", "roas", "orders"], dimensions: ["ad_campaign"], attribution: { model: "last_click", window_days: 28 } });
    expect(asked.every(x => JSON.stringify(x.period) === JSON.stringify(WEEK))).toBe(true);
  });

  it("gathers traffic, channels, AI, money and ads, with the week before", async () => {
    const f = await gatherWeek(async s => sampleAsk(s), { week: WEEK, conversions: [{ key: "purchase", label: "Purchase" }], revenue: true, ads: true, crawlers: true });
    expect(f.empty).toBe(false);
    expect(f.visitors).toEqual({ value: 1240, previous: 1107 });
    expect(f.visits).toEqual({ value: 1580, previous: 1295 });
    expect(f.channels.map(c => c.name)).toEqual(["Organic search", "Direct", "AI assistants"]);
    expect(f.ai).toEqual({ visits: { value: 90, previous: 60 }, crawls: { value: 1204, previous: 980 } });
    expect(f.conversions[0]).toEqual({ key: "purchase", label: "Purchase", count: { value: 24, previous: 12 },
      byChannel: [{ name: "Organic search", count: 10 }, { name: "Paid search", count: 8 }, { name: "Direct", count: 6 }] });
    expect(f.revenue!.total).toEqual({ value: 3420, previous: 2970 });
    expect(f.ads).toMatchObject({ spend: 800, roas: 2.4, best: { name: "Spring sale", roas: 4.1, orders: 12 }, worst: { name: "Brand search", roas: 0.6, orders: 5 } });
    // a campaign under three attributed orders is too early to call good or bad
    expect(f.ads!.early.map(a => a.name)).toEqual(["Retargeting"]);
  });

  it("the survey's answers, when the project asks how people heard of it: the three most given", async () => {
    const heard = async () => ({ rows: [
      { answer: "friend", people: 1, conversions: 1 }, { answer: "google", people: 6, conversions: 6 }, { answer: "ai", people: 4, conversions: 3 },
      { answer: "meta", people: 2, conversions: 2 }, { answer: "other", people: 0, conversions: 0 },
    ] });
    const f = await gatherWeek(async s => sampleAsk(s), { week: WEEK, conversions: [], revenue: false, ads: false, crawlers: false, heard });
    expect(f.heard).toEqual([{ answer: "google", people: 6 }, { answer: "ai", people: 4 }, { answer: "meta", people: 2 }]);
    expect((await gatherWeek(async s => sampleAsk(s), { week: WEEK, conversions: [], revenue: false, ads: false, crawlers: false })).heard).toEqual([]);
  });

  it("without revenue, ads are spend and the cost per conversion; nothing measured stays unmeasured", async () => {
    const asked: SpecInput[] = [];
    const f = await gatherWeek(async s => { asked.push(s); return sampleAsk(s); }, { week: WEEK, conversions: [{ key: "purchase", label: "Purchase" }], revenue: false, ads: true, crawlers: false });
    expect(f.revenue).toBeNull();
    expect(f.ai.crawls).toBeNull();
    expect(asked.some(s => s.metrics.includes("crawl_hits") || s.metrics.includes("revenue") || !!s.attribution)).toBe(false);
    expect(f.ads).toEqual({ spend: 800, roas: null, costPer: { label: "Purchase", value: 33.33 }, best: null, worst: null, early: [] });
  });

  it("is empty when neither week had a visit, and asks nothing more", async () => {
    const asked: SpecInput[] = [];
    const none: Answer = { period: WEEK, rows: [], totals: { visitors: { value: 0, previous: 0 }, visits: { value: 0, previous: 0 } }, more: false, notes: [] };
    const f = await gatherWeek(async s => { asked.push(s); return none; }, { week: WEEK, conversions: [], revenue: true, ads: true, crawlers: true });
    expect(f.empty).toBe(true);
    expect(asked).toHaveLength(1);
  });
});

describe("what changed", () => {
  const base = (o: Partial<WeekFacts> = {}): WeekFacts => ({
    week: WEEK, empty: false, visitors: { value: 500, previous: 480 }, visits: { value: 600, previous: 590 }, channels: [], allChannels: [],
    ai: { visits: { value: 0, previous: 0 }, crawls: null }, conversions: [], revenue: null, ads: null, heard: [], ...o,
  });

  it("money first, then conversions, then visits, then the channel that moved most; three at most", () => {
    const f = base({
      revenue: { total: { value: 3420, previous: 2970 }, byChannel: [] },
      conversions: [{ key: "purchase", label: "Purchase", count: { value: 24, previous: 12 }, byChannel: [] }],
      visits: { value: 1580, previous: 1295 },
      allChannels: [{ name: "Organic search", visits: { value: 440, previous: 310 } }, { name: "Email", visits: { value: 45, previous: 0 } }, { name: "Paid search", visits: { value: 60, previous: 200 } }],
    });
    expect(whatChanged(f)).toEqual([
      { kind: "conversion", name: "Purchase", value: 24, previous: 12 },
      { kind: "visits", value: 1580, previous: 1295 },
      { kind: "channel", name: "Paid search", value: 60, previous: 200 },
    ]);
  });

  it("revenue leads when it moved a fifth or more", () => {
    const f = base({ revenue: { total: { value: 2000, previous: 3000 }, byChannel: [] }, allChannels: [{ name: "Direct", visits: { value: 400, previous: 100 } }] });
    expect(whatChanged(f)).toEqual([{ kind: "revenue", value: 2000, previous: 3000 }, { kind: "channel", name: "Direct", value: 400, previous: 100 }]);
  });

  it("small numbers don't make a line: too early to say", () => {
    const f = base({
      visits: { value: 30, previous: 12 },
      conversions: [{ key: "purchase", label: "Purchase", count: { value: 2, previous: 0 }, byChannel: [] }],
      allChannels: [{ name: "Email", visits: { value: 9, previous: 1 } }],
    });
    expect(whatChanged(f)).toEqual([]);
  });
});
