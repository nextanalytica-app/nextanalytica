import { describe, expect, it } from "vitest";
import { IN_CLOUD } from "../src/features.ts";
import { CLOUD_SOURCES, SOURCE_CATEGORIES, SOURCE_READS, SOURCE_RECOMMENDED, SOURCES, sourceByKind, sourceReads } from "../src/sources.ts";

const V1 = ["gads", "meta", "li", "tt", "msads", "chatgpt-ads", "ga4", "stripe", "hubspot-crm", "odoo", "shopify", "gsc"];

describe("source catalogue", () => {
  it("has unique kinds and names, each in a known category with a site and a sentence", () => {
    expect(new Set(SOURCES.map(s => s.kind)).size).toBe(SOURCES.length);
    expect(new Set(SOURCES.map(s => s.name)).size).toBe(SOURCES.length);
    const cats = new Set(SOURCE_CATEGORIES.map(c => c.id));
    for (const s of SOURCES) {
      expect(s.kind).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(cats.has(s.cat)).toBe(true);
      expect(s.site).toMatch(/^[a-z0-9.-]+\.[a-z]+$/);
      expect(s.desc).toMatch(/^[A-Z].*\.$/);
      expect(sourceReads(s).length).toBeGreaterThan(0);
    }
  });

  it("lists the v1 sources first, then the ones listed and not offered", () => {
    expect(SOURCES.slice(0, V1.length).map(s => s.kind)).toEqual(V1);
    expect(SOURCES.length).toBe(V1.length + 141);
    for (const k of ["github-issues", "linear", "zendesk", "sentry", "pganalyze", "snyk", "canny", "trustpilot", "ahrefs", "bing-webmaster", "semrush", "pagerduty", "monte-carlo"]) expect(sourceByKind(k)).toBeDefined();
  });

  it("offers none of the later ones, but those that connect with the person's own key: each says where to find it", () => {
    const later = SOURCES.filter(s => !V1.includes(s.kind));
    expect(later.filter(s => s.signIn === "key").map(s => s.kind)).toEqual(["bing-webmaster"]);
    for (const s of later) expect(s.signIn === "key" ? !!s.keyHelp : s.signIn === "other").toBe(true);
    // Odoo is the person's own server: its address is asked with the key, the database only where there are several
    const odoo = sourceByKind("odoo")!;
    expect([odoo.signIn, odoo.cat, odoo.keyFields?.map(f => [f.id, !!f.optional])]).toEqual(["key", "revenue", [["url", false], ["db", true]]]);
  });

  it("every category has a name, what we read, and a source in it; recommended ones exist", () => {
    for (const c of SOURCE_CATEGORIES) {
      expect(SOURCE_READS[c.id].length).toBeGreaterThan(0);
      expect(SOURCES.some(s => s.cat === c.id)).toBe(true);
    }
    for (const k of SOURCE_RECOMMENDED) expect(sourceByKind(k)).toBeDefined();
  });

  it("a source's own reads stand in for its category's", () => {
    expect(sourceReads(sourceByKind("ahrefs")!)[0]).toMatch(/site audit/);
    expect(sourceReads(sourceByKind("hubspot-crm")!)).toBe(SOURCE_READS.revenue);
  });

  it("GA4 and Search Console say their history is imported and kept; Bing keeps its 13 months", () => {
    expect(sourceReads(sourceByKind("ga4")!)).toEqual(["Sessions and key events by source, pages, countries and devices, by day", "Its history back to the property’s start, kept while the project exists"]);
    expect(sourceReads(sourceByKind("gsc")!)).toEqual(["Queries, clicks, impressions and position, by page", "Its last 16 months, kept while the project exists"]);
    for (const k of ["ga4", "gsc"]) expect(sourceReads(sourceByKind(k)!).join(" ")).not.toMatch(/30 days|13 months/);
    expect(sourceReads(sourceByKind("bing-webmaster")!)).toContain("We keep the last 13 months, like everything else");
  });

  it("Stripe connects with the customer's own restricted key: where to make it and the one permission it needs", () => {
    const x = sourceByKind("stripe")!;
    expect(x.signIn).toBe("key");
    expect(x.keyLabel).toBe("restricted key");
    expect(x.keyFields).toBeUndefined();
    expect(x.keyHelp).toMatch(/Create restricted key[\s\S]*Charges and Refunds: Read/);
    expect(x.keyHelp).toContain("/docs/sources/stripe");
    expect(sourceReads(x).join(" ")).toMatch(/[Cc]harges and refunds/);
  });

  it("Shopify connects with the shop's own app: its domain, Client ID and Client secret", () => {
    const x = sourceByKind("shopify")!;
    expect(x.signIn).toBe("key");
    expect(x.keyLabel).toBe("Client secret");
    expect(x.keyFields?.map(f => f.id)).toEqual(["shop", "client_id"]);
    expect(x.keyHelp).toContain("/docs/sources/shopify");
  });
  it("the cloud's rows are catalogue rows, and the sentence is one", () => {
    for (const k of CLOUD_SOURCES) expect(SOURCES.some(s => s.kind === k), k).toBe(true);
    expect(CLOUD_SOURCES).toEqual(["gads", "meta", "chatgpt-ads", "stripe", "odoo", "shopify"]);
    expect(IN_CLOUD).toBe("Available in nextanalytica Cloud.");
  });
});
