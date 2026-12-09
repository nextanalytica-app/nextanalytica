import { describe, expect, it } from "vitest";
import { band, experienceScore, logNormalScore } from "../src/experience.ts";

describe("the Real Experience Score", () => {
  it("follows Lighthouse's curve: 0.9 at p10, 0.5 at the median", () => {
    expect(logNormalScore(2500, 2500, 4000)).toBeCloseTo(0.9, 3);
    expect(logNormalScore(4000, 2500, 4000)).toBeCloseTo(0.5, 3);
    expect(logNormalScore(0, 2500, 4000)).toBe(1);
    expect(logNormalScore(60_000, 2500, 4000)).toBeLessThan(0.01);
  });
  it("weights the vitals, scores a fast site Great and a slow one Poor, and skips a vital with no samples", () => {
    const fast = experienceScore({ fcp: 900, lcp: 1500, inp: 80, cls: 0.02 }, "mobile")!;
    const slow = experienceScore({ fcp: 5000, lcp: 9000, inp: 900, cls: 0.5 }, "mobile")!;
    expect(fast).toBeGreaterThan(90); expect(band(fast)).toBe("Great");
    expect(slow).toBeLessThan(50); expect(band(slow)).toBe("Poor");
    expect(experienceScore({ lcp: 4000 }, "mobile")).toBe(50);
    expect(experienceScore({}, "mobile")).toBeNull();
    // desktop is held to tighter times
    expect(experienceScore({ lcp: 2400 }, "desktop")).toBe(50);
  });
  it("bands at 50 and 90", () => {
    expect([band(49), band(50), band(90), band(91)]).toEqual(["Poor", "Needs improvement", "Needs improvement", "Great"]);
  });
});
