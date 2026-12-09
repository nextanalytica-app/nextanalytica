import { describe, expect, it } from "vitest";
import { growthWeeks } from "../src/funnel.ts";

const d = (s: string) => new Date(s);

describe("growth by week (checklist D5, H2)", () => {
  const now = d("2026-11-25T12:00:00Z"); // a Wednesday
  const weeks = growthWeeks({
    members: [
      { id: "a", since: d("2026-11-10T10:00:00Z"), projects: ["p1"] },
      { id: "b", since: d("2026-11-11T00:00:00Z"), projects: ["p2"] },
      { id: "c", since: d("2026-11-24T09:00:00Z"), projects: [] },
      { id: "old", since: d("2026-09-01T00:00:00Z"), projects: ["p1"] },
    ],
    verified: new Map([["p1", d("2026-11-11T00:00:00Z")], ["p2", d("2026-11-25T00:00:00Z")]]),
    answered: new Map([["a", d("2026-11-10T16:00:00Z")], ["b", d("2026-11-12T00:00:00Z")], ["old", d("2026-09-02T00:00:00Z")]]),
    scheduled: new Map([["a", d("2026-11-12T10:00:00Z")]]),
    active: new Map([["2026-11-23", 2], ["2026-11-09", 1]]),
  }, now);

  it("is the last 8 weeks, Monday to Sunday in UTC, newest first", () => {
    expect(weeks.map(w => w.week)).toEqual(["2026-11-23", "2026-11-16", "2026-11-09", "2026-11-02", "2026-10-26", "2026-10-19", "2026-10-12", "2026-10-05"]);
  });

  it("counts a week's new accounts and how many were activated within 7 days: the tag found and the agent's first answer", () => {
    const w = weeks.find(x => x.week === "2026-11-09")!;
    expect(w).toMatchObject({ new: 2, activated: 1, complete: true }); // b's tag was found 14 days in: not activated
    expect(weeks[0]).toMatchObject({ week: "2026-11-23", new: 1, activated: 0, complete: false }); // 7 days not over yet
    expect(weeks.find(x => x.week === "2026-11-16")).toMatchObject({ new: 0, activated: 0, complete: false });
  });

  it("times the first finding from sign-up: the agent's first answer (median, and how many within 24 hours) and the first scheduled skill", () => {
    const w = weeks.find(x => x.week === "2026-11-09")!;
    expect(w).toMatchObject({ median_hours_to_first_answer: 24, answered_in_24h: 2, median_hours_to_first_schedule: 48 });
    expect(weeks[0]).toMatchObject({ median_hours_to_first_answer: null, answered_in_24h: 0, median_hours_to_first_schedule: null });
  });

  it("counts the projects whose agent called that week, zero for a week with none", () => {
    expect(weeks.map(w => w.active_projects)).toEqual([2, 0, 1, 0, 0, 0, 0, 0]);
  });
});
