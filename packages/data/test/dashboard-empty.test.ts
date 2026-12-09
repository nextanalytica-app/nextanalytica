import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import { daySeries, emptyStatus, fullDays } from "../src/dashboard.ts";
import type { Answer } from "../src/query.ts";
import type { SpecInput } from "../src/spec.ts";

type V = { value: number | null; previous: number | null; change: number | null };
const val = (value: number | null, previous: number | null = null, change: number | null = null): V => ({ value, previous, change });
// a row as the query gives it: a day, and the value and the same date's value in the period before
const row = (day: string, x: Partial<Record<"visitors" | "visits" | "pageviews" | "bounce_rate", V>>) => ({ dims: { day }, values: x });
const week = { from: "2026-11-20", to: "2026-11-26" }, before = { from: "2026-11-13", to: "2026-11-19" };
const day = (s: ReturnType<typeof daySeries>, d: string) => s.find(r => r.dims.day === d)!.values;

describe("visits by day: every day of the period, each metric beside the same weekday before", () => {
  // the query keys the period before by its own dates: the 18th carries what the 18th had, in `previous`
  const rows = [
    row("2026-11-20", { visitors: val(19, 0), visits: val(22, 0), pageviews: val(48, 0), bounce_rate: val(0.67) }),
    row("2026-11-25", { visitors: val(9, 0), visits: val(12, 0), pageviews: val(18, 0), bounce_rate: val(0.56) }),
    row("2026-11-18", { visitors: val(0, 22), visits: val(0, 31), pageviews: val(0, 51), bounce_rate: val(null, 0.56) }),
  ];
  const s = daySeries(rows, week, before, "2026-11-17");

  it("has the seven days of the period in order, none from the period before", () => {
    expect(s.map(r => r.dims.day)).toEqual(["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]);
  });

  it("puts the same weekday a week before as previous, with the change", () => {
    expect(day(s, "2026-11-25")).toMatchObject({ visits: val(12, 31, (12 - 31) / 31), pageviews: val(18, 51, (18 - 51) / 51), visitors: val(9, 22, (9 - 22) / 22) });
  });

  it("a day without visits since the tag went live is 0 (a rate is empty), and so is the day a week before", () => {
    expect(day(s, "2026-11-24")).toEqual({ visitors: val(0, 0), visits: val(0, 0), pageviews: val(0, 0), bounce_rate: val(null, null) });
    // the 14th, a week before the 21st, came before the tag: nothing to compare with
    expect(day(s, "2026-11-21").visits).toEqual(val(0, null));
  });

  it("before the tag went live nothing was measured: empty, not 0", () => {
    const early = daySeries([], week, before, "2026-11-24");
    expect(day(early, "2026-11-22").visits).toEqual(val(null, null));
    expect(day(early, "2026-11-24").visits).toEqual(val(0, null));
  });

  it("with no tag seen there is no series to draw", () => {
    expect(daySeries([], week, before, null)).toEqual([]);
  });
});

describe("fullDays: the period before's days when 30 days and their comparison don't fit in one answer", () => {
  const never = { query: () => { throw new Error("must not run"); } } as unknown as ClickHouseClient;
  const ctx = { projectId: "p", today: "2026-11-26", keepDays: 400, conversions: [] };
  const ask: SpecInput = { metrics: ["visits"], dimensions: ["day"], period: "last_30_days" };
  const answer = (period: { from: string; to: string }, compare?: { from: string; to: string }): Answer =>
    ({ period, ...(compare ? { compare } : {}), rows: [], totals: {}, more: true, notes: [] });

  it("fullDays asks nothing for 7 days, more than 50 days or no comparison", async () => {
    const seven = answer(week, before);
    const sixty = answer({ from: "2026-09-28", to: "2026-11-26" }, { from: "2026-07-30", to: "2026-09-27" });
    const alone = answer({ from: "2026-10-28", to: "2026-11-26" });
    for (const a of [seven, sixty, alone]) expect(await fullDays(never, ctx, ask, a)).toBe(a);
  });
});

describe("the status line of a period with no visits", () => {
  it("says collecting when the tag is live, and counts the hits from automated browsers it left out", () => {
    const s = emptyStatus({ liveDay: "2026-11-26" }, 6);
    expect(s).toMatchObject({ state: "collecting", tag: "live since 2026-11-26", counted_visits: 0, uncounted_hits: 6 });
    expect(s.says).toMatch(/^Collecting\./);
    expect(s.says).toContain("6 hits from automated browsers or bots");
    expect(emptyStatus({ liveDay: "2026-11-26" }, 0).says).not.toMatch(/automated/);
  });

  it("a period that ended before the tag went live: nothing was measured then, so no zero and no collecting", () => {
    const s = emptyStatus({ liveDay: "2026-11-26" }, 0, { from: "2026-11-25", to: "2026-11-25" });
    expect(s).toMatchObject({ state: "before_tag", tag: "live since 2026-11-26", counted_visits: null });
    expect(s.says).toMatch(/^Nothing measured\. The tag went live on 2026-11-26, after this period/);
  });

  it("says it waits for the tag when the tag hasn't been seen, and never offers a zero", () => {
    const s = emptyStatus({ liveDay: null }, 0);
    expect(s).toMatchObject({ state: "waiting_for_tag", tag: "not seen yet", counted_visits: null });
    expect(s.says).toMatch(/^Waiting for the tag\./);
  });
});
