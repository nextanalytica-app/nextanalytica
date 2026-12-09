import { describe, expect, it } from "vitest";
import { ADAPTERS, adaptersOf, tablesOf, type Adapter } from "../src/sources/sync.ts";

describe("the adapters of a sync", () => {
  const mine: Adapter = { table: "src_revenue", pull: async () => [] };
  it("the open ones when the build adds none: the same map", () => expect(adaptersOf({})).toBe(ADAPTERS));
  it("an empty map adds none: the same open map", () => expect(adaptersOf({ adapters: {} })).toBe(ADAPTERS));
  it("the open build syncs Search Console, GA4 and Bing, and nothing else", () => {
    for (const kind of ["gads", "meta", "chatgpt-ads", "stripe", "odoo", "shopify"]) { expect(ADAPTERS[kind]).toBeUndefined(); expect(tablesOf(kind)).toEqual([]); }
    expect(Object.keys(ADAPTERS).sort()).toEqual(["bing-webmaster", "ga4", "gsc"]);
  });
  it("the build's own are added after the open ones", () => {
    const all = adaptersOf({ adapters: { extra: mine } });
    expect(all.extra).toBe(mine);
    expect(Object.keys(all)).toEqual([...Object.keys(ADAPTERS), "extra"]);
    expect(ADAPTERS).not.toHaveProperty("extra");
  });
  it("a kind's tables are asked of the adapters given", () => {
    expect(tablesOf("extra")).toEqual([]);
    expect(tablesOf("extra", { extra: mine })).toEqual(["src_revenue"]);
    expect(tablesOf("extra", { extra: { ...mine, tables: ["src_revenue", "src_ads_daily"] } })).toEqual(["src_revenue", "src_ads_daily"]);
    expect(tablesOf("gsc")).toEqual(tablesOf("gsc", ADAPTERS));
  });
});
