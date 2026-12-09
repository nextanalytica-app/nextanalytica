import { describe, expect, it } from "vitest";
import { checkSpec, closest, DIMENSION_KEYS, METRIC_BY_KEY } from "../src/index.ts";

const ctx = { projectId: "p", today: "2026-11-17", keepDays: 30, conversions: ["demo"] };
const hint = (spec: object) => { try { checkSpec(spec as never, ctx); return ""; } catch (e) { return `${(e as Error).message} ${(e as { hint?: string }).hint ?? ""}`; } };

describe("a wrong name gets the closest right ones", () => {
  it("metrics: a typo, a singular, another tool's word", () => {
    const metrics = [...METRIC_BY_KEY.keys()];
    expect(closest("visitor", metrics)[0]).toBe("visitors");
    expect(closest("pageview", metrics)[0]).toBe("pageviews");
    expect(closest("bounce", metrics)).toContain("bounce_rate");
    expect(hint({ metrics: ["sesions"], period: "last_7_days" })).toMatch(/Unknown metric "sesions"\. Closest: .*describe_data lists every metric/);
  });
  it("dimensions, in dimensions and in filters", () => {
    expect(closest("countrys", DIMENSION_KEYS)[0]).toBe("country");
    expect(hint({ metrics: ["visits"], dimensions: ["browsr"] })).toMatch(/Unknown dimension "browsr"\. Closest: browser/);
    expect(hint({ metrics: ["visits"], filters: { devise: "mobile" } })).toMatch(/Unknown dimension "devise"\. Closest: device/);
  });
  it("nothing close: just where to look", () => {
    expect(hint({ metrics: ["zzzzzzzz"], period: "last_7_days" })).toMatch(/Unknown metric "zzzzzzzz"\. describe_data lists every metric/);
  });
});
