import { describe, expect, it } from "vitest";
import { billingEnforced, FEATURES, OPEN, sourceFeature } from "../src/features.ts";
import { AD_ACCOUNT_NOTE } from "../src/meters.ts";

describe("the feature names", () => {
  it("names every money feature", () => expect([...FEATURES].sort()).toEqual(
    ["ad_sources", "conversion_survey", "revenue_sources", "scheduled_skills", "stack_connectors"]));
});

describe("which feature a source is", () => {
  it("ad and revenue sources are money; search and analytics are free", () => {
    expect(sourceFeature("ads")).toBe("ad_sources");
    expect(sourceFeature("revenue")).toBe("revenue_sources");
    expect(sourceFeature("search")).toBeNull();
    expect(sourceFeature("analytics")).toBeNull();
  });
});

describe("the enforcement switch (BILLING_ENFORCE)", () => {
  it("is off unless it says on", () => {
    expect(billingEnforced({})).toBe(false);
    expect(billingEnforced({ BILLING_ENFORCE: "off" })).toBe(false);
    expect(billingEnforced({ BILLING_ENFORCE: "yes" })).toBe(false);
    expect(billingEnforced({ BILLING_ENFORCE: "on" })).toBe(true);
  });
});

describe("the open check", () => {
  it("is not enforced and allows every feature, reading nothing", async () => {
    expect(OPEN.enforced).toBe(false);
    for (const f of FEATURES) expect(await OPEN.check("any", f, { adding: 5, usage: { orders: 1e9 } })).toEqual({ ok: true });
  });
  it("the ad account note is core's, word for word", () => {
    expect(AD_ACCOUNT_NOTE.startsWith("An ad account is one connection to an ad platform")).toBe(true);
  });
});
