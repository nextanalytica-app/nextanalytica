import { describe, expect, it } from "vitest";
import { resolveAd, type AdRow, type GclidRow } from "../src/roas.ts";

/** A visit's ad (spec 2026-11-30-ad-level-roas "The visit's ad"): Meta's from utm_content, Google's from the gclid. */
describe("resolveAd", () => {
  const ad = (source: string, ad_id: string, name: string, o: Partial<AdRow> = {}): AdRow =>
    ({ source, account: "act_1", campaign_id: "c1", campaign: "Spring", ad_set_id: "s1", ad_set: "Broad", ad_id, name, ...o });
  const A = ad("meta", "120210000000000001", "Video A"), B = ad("meta", "120210000000000002", "Static B");
  const G = ad("gads", "555", "", { account: "Northwind", campaign_id: "9", campaign: "Brand", ad_set_id: "44", ad_set: "Brand terms" });
  const none = new Map<string, GclidRow>();

  it("Meta: ad_<id> in utm_content is that ad; an id we don't have is no ad", () => {
    expect(resolveAd("ad_120210000000000001", "", "meta", [A, B], none)).toBe(A);
    expect(resolveAd("ad_999999999999", "", "meta", [A, B], none)).toBeNull();
  });
  it("Meta: a utm_content naming exactly one ad (in any case) is that ad; two ads with that name are no ad", () => {
    expect(resolveAd("static b", "", "meta", [A, B], none)).toBe(B);
    expect(resolveAd("Static B", "", "meta", [A, B, ad("meta", "120210000000000003", "Static B")], none)).toBeNull();
  });
  it("Google: the gclid's ad from src_gclid_ads; a gclid we don't know is no ad", () => {
    const gclids = new Map<string, GclidRow>([["G-AD", { account: "Northwind", campaign_id: "9", ad_set_id: "44", ad_id: "555" }]]);
    expect(resolveAd("", "G-AD", "gads", [A, G], gclids)).toBe(G);
    expect(resolveAd("", "G-OTHER", "gads", [A, G], gclids)).toBeNull();
  });
  it("another network, or no hint, is no ad", () => {
    expect(resolveAd("ad_120210000000000001", "", "tt", [A], none)).toBeNull();
    expect(resolveAd("", "", "meta", [A], none)).toBeNull();
  });
});
