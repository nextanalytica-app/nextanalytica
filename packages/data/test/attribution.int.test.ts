/**
 * Attribution (plan 2026-11-30-shopify-pixel-3, Task 2): paid revenue credited to the visits before it, by model and
 * window, with what couldn't be attributed counted. Visits as the edge writes them, people as the ingest links them,
 * orders as the Shopify pull copies them.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { describeData, runQuery, type ProjectContext } from "../src/index.ts";
import { attributedFrom } from "../src/attribution.ts";

const project = `it_attr_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = new Date().toISOString().slice(0, 10), day = (k: number) => addDays(TODAY, -k);
const ctx: ProjectContext = { projectId: project, today: TODAY, keepDays: 400, conversions: [], currency: "EUR" };
const at = (d: string, hms: string) => `${d} ${hms}.000`;
let sid = 0;
/** One visit of a device: a page view at noon of the day, with its channel and UTM. */
const visit = (d: string, distinct: string, channel: string, o: { hms?: string; utm_source?: string; utm_campaign?: string; click?: string } = {}) => {
  const session = 900_000 + ++sid;
  return { project_id: project, event_id: randomUUID(), day: d, ts: at(d, o.hms ?? "12:00:00"), type: "pageview", session_id: session, visitor_id: session, consented: 1, distinct_id: distinct,
    hostname: "shop.io", channel, ai_source: "", utm_source: o.utm_source ?? "", utm_campaign: o.utm_campaign ?? "", click_id_kind: o.click ?? "", path: "/", route: "/", retention_days: 36500, sample_rate: 1 };
};
const order = (d: string, amount: number, o: { distinct?: string; customer?: string; email?: string; status?: string; hms?: string } = {}) => ({
  project_id: project, source: "shopify", ref_id: `order:s:${randomUUID()}`, at: at(d, o.hms ?? "18:00:00"), day: d, kind: "order", status: o.status ?? "paid", amount_micros: amount,
  currency: "EUR", product: "#1", session_id: 0, distinct_id: o.distinct ?? "", landing_route: "", utm_source: "", utm_campaign: "", channel: "",
  customer_ref: o.customer ?? "", email_hash: o.email ?? "", synced_at: `${d} 20:00:00`, retention_days: 36500,
});
const P1 = randomUUID(), P4 = randomUUID(), P7 = randomUUID();
const ids = [["dev-1", P1], ["dev-4", P4], ["dev-7", P7]].map(([distinct_id, person_id]) => ({ project_id: project, distinct_id, person_id, version: 1, is_deleted: 0 }));
const events = [
  // dev-1: Meta 10 days before the order, Organic 5 days before, Direct the day before; a visit after the order never counts
  visit(day(11), "dev-1", "Paid social", { utm_source: "facebook", utm_campaign: "bf", click: "fbclid" }), visit(day(6), "dev-1", "Organic search"), visit(day(2), "dev-1", "Direct"),
  visit(day(1), "dev-1", "Email", { hms: "21:00:00" }),
  // dev-4: Direct only
  visit(day(3), "dev-4", "Direct"),
  // dev-7: an email visit
  visit(day(5), "dev-7", "Email"),
];
const orders = [
  order(day(1), 100_000_000, { distinct: "dev-1" }),                       // O1
  order(day(1), 60_000_000),                                                 // O2: nothing known
  order(day(1), 40_000_000, { distinct: "dev-1", status: "refunded" }),      // O3: not revenue
  order(day(1), 10_000_000, { distinct: "dev-4" }),                         // O4: Direct only
  order(day(1), 20_000_000, { distinct: "dev-1", customer: "shopify:s:2" }), // O5: a second customer on dev-1's laptop
  order(day(3), 5_000_000, { distinct: "dev-7", email: "h1" }),             // O7
  order(day(1), 5_000_000, { email: "h1" }),                                 // O6: a guest, known by the same email hash
];

let ch: ClickHouseClient;
beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const stmt of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n").map(s => s.trim()).filter(Boolean)) await ch.command({ query: stmt });
  await ch.insert({ table: "events", values: events, format: "JSONEachRow" });
  await ch.insert({ table: "person_distinct_id", values: ids, format: "JSONEachRow" });
  await ch.insert({ table: "src_revenue", values: orders, format: "JSONEachRow" });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "person_distinct_id", "src_revenue"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

const byChannel = async (model: "last_click" | "first_click" | "linear", window_days: 1 | 7 | 14 | 28 | 90 = 28) => {
  const a = await runQuery(ch, { metrics: ["revenue"], dimensions: ["attributed_channel"], period: { from: day(30), to: day(0) }, compare: "none", attribution: { model, window_days } }, ctx);
  const got = Object.fromEntries(a.rows.map(r => [r.dims.attributed_channel, r.values.revenue!.value]));
  return { got, total: a.totals.revenue!.value, answer: a };
};

describe("attribution", () => {
  it("last click: the last visit that isn't Direct, else Direct; nothing known is Unattributed; coverage", async () => {
    const { got, total, answer } = await byChannel("last_click");
    expect(got).toEqual({ "Organic search": 120, Direct: 10, Email: 10, Unattributed: 60 });
    expect(total).toBe(200);
    expect(answer.attribution).toEqual({ model: "last_click", window_days: 28, coverage: 0.7 });
    expect(answer.notes.join(" ")).toMatch(/last click.*28 days/i);
  });
  it("first click", async () => {
    expect((await byChannel("first_click")).got).toEqual({ "Paid social": 120, Direct: 10, Email: 10, Unattributed: 60 });
  });
  it("linear: equal shares that add up to each order to the micro", async () => {
    const { got, total } = await byChannel("linear");
    expect(got["Paid social"]).toBeCloseTo(39.999999, 6);
    expect(got["Organic search"]).toBeCloseTo(39.999999, 6);
    expect(got.Direct).toBeCloseTo(50.000002, 6);
    expect(total).toBe(200);
  });
  it("a 7-day window leaves the Meta visit out", async () => {
    expect((await byChannel("last_click", 7)).got["Organic search"]).toBe(120);
    expect((await byChannel("first_click", 7)).got).toEqual({ "Organic search": 120, Direct: 10, Email: 10, Unattributed: 60 });
  });
  it("without attribution, revenue answers as before", async () => {
    const a = await runQuery(ch, { metrics: ["revenue"], period: { from: day(30), to: day(0) }, compare: "none" }, ctx);
    expect(a.totals.revenue!.value).toBe(200);
    expect(a.attribution).toBeUndefined();
  });
});

describe("ROAS by ad network, account and campaign (attributed)", () => {
  const rp = `${project}_roas`, rctx: ProjectContext = { ...ctx, projectId: rp };
  const R1 = randomUUID(), R2 = randomUUID();
  const ad = (source: string, account_id: string, campaign_id: string, campaign_name: string, spend: number) => ({ project_id: rp, source, account_id, day: day(2), campaign_id, campaign_name,
    ad_group_id: "", ad_group_name: "", keyword_id: "", keyword_text: "", match_type: "", spend_micros: spend, currency: "EUR", impressions: 100, clicks: 10,
    platform_conversions: 0, platform_conversion_value_micros: 0, synced_at: `${day(2)} 12:00:00`, retention_days: 36500 });
  beforeAll(async () => {
    const v = (distinct: string, o: Parameters<typeof visit>[3], channel: string) => ({ ...visit(day(3), distinct, channel, o), project_id: rp });
    await ch.insert({ table: "events", format: "JSONEachRow", values: [v("dev-r1", { utm_source: "facebook", utm_campaign: "bf", click: "fbclid" }, "Paid social"), v("dev-r2", { utm_source: "meta", utm_campaign: "unknown-camp" }, "Paid social")] });
    await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: [{ project_id: rp, distinct_id: "dev-r1", person_id: R1, version: 1, is_deleted: 0 }, { project_id: rp, distinct_id: "dev-r2", person_id: R2, version: 1, is_deleted: 0 }] });
    await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [{ ...order(day(2), 100_000_000, { distinct: "dev-r1" }), project_id: rp }, { ...order(day(2), 30_000_000, { distinct: "dev-r2" }), project_id: rp }] });
    await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [ad("meta", "act_1", "c_bf", "BF", 50_000_000), ad("gads", "123", "c_brand", "Brand", 20_000_000)] });
  });
  afterAll(async () => { for (const t of ["events", "sessions", "person_distinct_id", "src_revenue", "src_ads_daily"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: rp } }); });
  const ask = (c: ProjectContext) => runQuery(ch, { metrics: ["roas", "revenue", "spend"], dimensions: ["ad_account"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "last_click", window_days: 28 } }, c);
  const rows = (a: Awaited<ReturnType<typeof ask>>) => Object.fromEntries(a.rows.map(r => [r.dims.ad_account, { roas: r.values.roas!.value, revenue: r.values.revenue!.value, spend: r.values.spend!.value }]));

  it("each ad account's spend against the revenue credited to its campaigns; spend with no revenue is 0; revenue whose campaign matches none is its network's, account unknown", async () => {
    expect(rows(await ask(rctx))).toEqual({ act_1: { roas: 2, revenue: 100, spend: 50 }, "123": { roas: 0, revenue: 0, spend: 20 }, "meta, account unknown": { roas: null, revenue: 30, spend: 0 } });
  });
  it("a campaign linked with link_campaign joins its account", async () => {
    expect(rows(await ask({ ...rctx, campaignLinks: [{ source: "meta", campaign_id: "c_bf", utm_campaign: "unknown-camp" }] })).act_1).toEqual({ roas: 2.6, revenue: 130, spend: 50 });
  });
  it("describe_data's campaign gaps leave out a campaign linked with link_campaign", async () => {
    const gaps = async (c: ProjectContext) => ((await describeData(ch, c, { sources: [], conversions: [] } as never)).campaign_gaps?.campaigns ?? []).map((x: { campaign_name: string }) => x.campaign_name).sort();
    expect(await gaps(rctx)).toEqual(["BF", "Brand"]);
    expect(await gaps({ ...rctx, campaignLinks: [{ source: "meta", campaign_id: "c_bf", utm_campaign: "unknown-camp" }] })).toEqual(["Brand"]);
  });
  it("without attribution, ROAS by account is refused as before", async () => {
    await expect(runQuery(ch, { metrics: ["roas"], dimensions: ["ad_account"], period: { from: day(10), to: day(0) } }, rctx)).rejects.toThrow();
  });

  describe("by ad set and ad: a known ad decides the campaign", () => {
    // XRA and XRP stand in for USD and UAH (1 XRA = 40 XRP), so the real rates in the shared fx_daily don't move the numbers
    const ap = `${project}_ads`, actx: ProjectContext = { ...ctx, projectId: ap, currency: "XRP" };
    const A = "120210000000000001", B = "120210000000000002", C = "120210000000000003", D = "120210000000000004";
    const camp = (source: string, account_id: string, d: number, campaign_id: string, campaign_name: string, spend: number, currency: string, conversions = 0) => ({ project_id: ap, source, account_id, day: day(d), campaign_id, campaign_name,
      ad_group_id: "", ad_group_name: "", keyword_id: "", keyword_text: "", match_type: "", spend_micros: Math.round(spend * 1e6), currency, impressions: 300, clicks: 30,
      platform_conversions: conversions, platform_conversion_value_micros: 0, synced_at: `${day(d)} 12:00:00`, retention_days: 36500 });
    const adDay = (source: string, account_id: string, d: number, c: [string, string], set: [string, string], ad: [string, string], spend: number, currency: string, purchases = 0, value = 0) => ({ project_id: ap, source, account_id, day: day(d),
      campaign_id: c[0], campaign_name: c[1], ad_set_id: set[0], ad_set_name: set[1], ad_id: ad[0], ad_name: ad[1], spend_micros: spend * 1e6, currency, impressions: 100, clicks: 10,
      platform_purchases: purchases, platform_purchase_value_micros: value * 1e6, synced_at: `${day(d)} 12:00:00`, retention_days: 36500 });
    const v = (distinct: string, d: number, o: { utm_campaign?: string; content?: string; gclid?: string; hms?: string } = {}) => ({
      ...visit(day(d), distinct, o.gclid ? "Paid search" : "Paid social", { utm_source: o.gclid ? "" : "facebook", utm_campaign: o.utm_campaign, click: o.gclid ? "gclid" : "fbclid", hms: o.hms }),
      project_id: ap, utm_content: o.content ?? "", click_id: o.gclid ?? "" });
    const o = (distinct: string, amount: number) => ({ ...order(day(1), amount, { distinct }), project_id: ap, currency: "XRP" });
    const spring: [string, string] = ["c1", "Spring"], autumn: [string, string] = ["c2", "Autumn"], broad: [string, string] = ["s1", "Broad"];
    const fx = (q: string) => ch.command({ query: q, clickhouse_settings: { mutations_sync: "1" } });
    beforeAll(async () => {
      await fx("ALTER TABLE fx_daily DELETE WHERE currency IN ('XRA', 'XRP')");
      await ch.insert({ table: "fx_daily", format: "JSONEachRow", values: [{ currency: "XRA", day: day(60), rate_to_eur: 0.8, fetched_at: `${day(60)} 16:00:00` }, { currency: "XRP", day: day(60), rate_to_eur: 0.02, fetched_at: `${day(60)} 16:00:00` }] });
      await ch.insert({ table: "events", format: "JSONEachRow", values: [
        v("a", 3, { utm_campaign: "something-else", content: `ad_${A}` }), // A's ad, another campaign's name: A wins
        v("b", 3, { utm_campaign: "spring", content: "Static B" }),       // one ad named so: B
        v("u", 3, { utm_campaign: "Spring" }),                            // no ad: Spring, ad unknown
        v("x", 3, { utm_campaign: "spring", content: "ad_999999999999" }), // an ad we don't have: Spring by name
        v("c", 3, { utm_campaign: "spring", content: "Carousel" }),       // two ads named so: Spring by name
        v("l", 4, { utm_campaign: "something-else", content: `ad_${A}` }), v("l", 3, { utm_campaign: "spring", hms: "13:00:00" }), // A, then no ad
        v("g", 3, { gclid: "G-AD" }),                                     // a gclid only: Google's ad 555
        v("g2", 3, { gclid: "G-NOAD" }), v("g3", 3, { gclid: "G-GONE" }),  // Brand's clicks with no ad of ours: Brand, ad unknown
        v("t", 3, { utm_campaign: "fall-promo", content: `ad_${C}` }),    // no order: Autumn's visits name its ads
      ] });
      await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [o("a", 4000_000_000), o("b", 600_000_000), o("u", 1000_000_000), o("x", 200_000_000), o("c", 100_000_000), o("l", 300_000_001), o("g", 500_000_000), o("g2", 50_000_000), o("g3", 25_000_000)] });
      await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [
        camp("meta", "act_1", 3, "c1", "Spring", 20, "XRA"), camp("meta", "act_1", 2, "c1", "Spring", 70, "XRA"), // 90: 10 more than its ads
        camp("meta", "act_1", 2, "c2", "Autumn", 10.001, "XRA"), // 0.04 more than its ads: a remainder too small for a row
        camp("meta", "act_1", 2, "c3", "Winter", 1, "XRA"), camp("gads", "Northwind", 2, "9", "Brand", 10, "XRP", 2),
      ] });
      await ch.insert({ table: "src_ads_ad_daily", format: "JSONEachRow", values: [
        adDay("meta", "act_1", 3, spring, broad, [A, "Video A"], 20, "XRA"), adDay("meta", "act_1", 2, spring, broad, [A, "Video A2"], 30, "XRA", 3, 240), // renamed on its last day
        adDay("meta", "act_1", 2, spring, broad, [B, "Static B"], 30, "XRA"),
        adDay("meta", "act_1", 2, autumn, ["s2", "Lookalike"], [C, "Carousel"], 5, "XRA"), adDay("meta", "act_1", 2, autumn, ["s2", "Lookalike"], [D, "Carousel"], 5, "XRA"),
        adDay("gads", "Northwind", 2, ["9", "Brand"], ["44", "Brand terms"], ["555", ""], 10, "XRP", 2),
      ] });
      // G-NOAD: a click_view with no ad_group_ad (the worker writes ""); G-GONE: an ad with no src_ads_ad_daily row
      const click = (gclid: string, ad_set_id: string, ad_id: string) => ({ project_id: ap, account_id: "Northwind", day: day(3), gclid, campaign_id: "9", ad_set_id, ad_id, synced_at: `${day(2)} 12:00:00`, retention_days: 36500 });
      await ch.insert({ table: "src_gclid_ads", format: "JSONEachRow", values: [click("G-AD", "44", "555"), click("G-NOAD", "", ""), click("G-GONE", "44", "556")] });
    });
    afterAll(async () => {
      for (const t of ["events", "sessions", "src_revenue", "src_ads_daily", "src_ads_ad_daily", "src_gclid_ads"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: ap } });
      await fx("ALTER TABLE fx_daily DELETE WHERE currency IN ('XRA', 'XRP')");
    });
    const ask = (metrics: string[], dimensions: string[], model: "last_click" | "linear" = "last_click") =>
      runQuery(ch, { metrics, dimensions: dimensions as never, period: { from: day(10), to: day(0) }, compare: "none", attribution: { model, window_days: 28 } }, actx);
    const table = (a: Awaited<ReturnType<typeof ask>>, dim: string) => Object.fromEntries(a.rows.map(r => [r.dims[dim], Object.fromEntries(Object.entries(r.values).map(([k, x]) => [k, x.value]))]));
    const totals = (a: Awaited<ReturnType<typeof ask>>) => Object.fromEntries(Object.entries(a.totals).map(([k, x]) => [k, x.value]));

    it("by ad: each ad's spend in the project's currency against its revenue; the ad decides the campaign; no ad is '<campaign>, ad unknown'; spend no ad carries is '<campaign>, no ads'; a Google ad without a name is its id", async () => {
      const a = await ask(["roas", "revenue", "spend"], ["ad"]);
      expect(table(a, "ad")).toEqual({
        "Video A2": { roas: 2, revenue: 4000, spend: 2000 },
        "Static B": { roas: 0.5, revenue: 600, spend: 1200 },
        "Spring, ad unknown": { roas: null, revenue: 1600, spend: 0 },
        "555": { roas: 50, revenue: 500, spend: 10 },
        "Brand, ad unknown": { roas: null, revenue: 75, spend: 0 },
        "Spring, no ads": { roas: 0, revenue: 0, spend: 400 },
        [`Carousel (${C})`]: { roas: 0, revenue: 0, spend: 200 },
        [`Carousel (${D})`]: { roas: 0, revenue: 0, spend: 200 },
        "Winter, no ads": { roas: 0, revenue: 0, spend: 40 },
      });
      const c = await ask(["roas", "revenue", "spend"], ["ad_campaign"]);
      expect(totals(a)).toEqual(totals(c)); // Autumn's 0.04 is in the totals, not a row
      expect(a.notes.join(" ")).toMatch(/An ad's spend may differ from its campaign's by under 0\.5% \(and under 1 XRP\)/);
      // each campaign with ads: the share of its revenue that reached one (Spring 4600 of 6200, Brand 500 of 575); Autumn earned nothing
      expect(a.notes.join(" ")).toMatch(/revenue that reached a known ad: Spring 74%, Brand 87%\./);
    });
    it("by campaign: spend unchanged from src_ads_daily, revenue the sum of its ads' rows; the gclid's campaign and account, never 'account unknown'", async () => {
      const c = await ask(["revenue", "spend", "platform_purchases"], ["ad_campaign"]);
      expect(table(c, "ad_campaign")).toEqual({
        Spring: { revenue: 6200, spend: 3600, platform_purchases: 3 }, Brand: { revenue: 575, spend: 10, platform_purchases: 2 },
        Autumn: { revenue: 0, spend: 400.04, platform_purchases: 0 }, Winter: { revenue: 0, spend: 40, platform_purchases: 0 },
      });
      const byAd = (await ask(["revenue", "spend"], ["ad_campaign", "ad"])).rows.filter(r => r.dims.ad_campaign === "Spring");
      expect(byAd.map(r => r.dims.ad).sort()).toEqual(["Spring, ad unknown", "Spring, no ads", "Static B", "Video A2"]);
      expect(byAd.reduce((s, r) => s + r.values.spend!.value!, 0)).toBe(3600);
      expect(byAd.reduce((s, r) => s + r.values.revenue!.value!, 0)).toBe(6200);
      expect(Object.keys(table(await ask(["revenue", "spend"], ["ad_account"]), "ad_account")).sort()).toEqual(["Northwind", "act_1"]);
      const g = await ask(["revenue"], ["ad_source", "ad_account", "ad_campaign", "ad"]);
      expect(g.rows.find(r => r.dims.ad === "555")?.dims).toEqual({ ad_source: "gads", ad_account: "Northwind", ad_campaign: "Brand", ad: "555" });
    });
    it("a gclid whose campaign Google names but whose ad we don't have (none on the click, or not synced) is its campaign's, ad unknown, not 'account unknown'", async () => {
      const a = await ask(["revenue", "orders"], ["ad_account", "ad_campaign", "ad"]);
      expect(a.rows.filter(r => r.dims.ad_campaign === "Brand").map(r => [r.dims, r.values.revenue!.value, r.values.orders!.value])).toEqual([
        [{ ad_account: "Northwind", ad_campaign: "Brand", ad: "555" }, 500, 1],
        [{ ad_account: "Northwind", ad_campaign: "Brand", ad: "Brand, ad unknown" }, 75, 2],
      ]);
      expect(a.rows.some(r => String(r.dims.ad_account).endsWith("account unknown"))).toBe(false);
    });
    it("a Meta and a Google campaign with one name keep their own '<campaign>, no ads' rows by ad alone", async () => {
      await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [camp("gads", "Northwind", 2, "10", "Winter", 5, "XRP")] });
      try {
        const a = await ask(["spend"], ["ad"]);
        expect(a.rows.filter(r => r.dims.ad === "Winter, no ads").map(r => r.values.spend!.value)).toEqual([40, 5]);
      } finally { await ch.command({ query: "DELETE FROM src_ads_daily WHERE project_id = {p:String} AND campaign_id = '10'", query_params: { p: ap } }); }
    });
    it("a campaign whose ads sum to more than it (days synced apart) keeps its negative '<campaign>, no ads' row, with a note", async () => {
      const E = "120210000000000005", summer: [string, string] = ["c5", "Summer"];
      await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [camp("meta", "act_1", 2, "c5", "Summer", 1, "XRA")] });
      await ch.insert({ table: "src_ads_ad_daily", format: "JSONEachRow", values: [adDay("meta", "act_1", 2, summer, ["s5", "Hot"], [E, "Sun"], 2, "XRA")] });
      try {
        const a = await ask(["spend"], ["ad"]);
        expect(table(a, "ad")["Summer, no ads"]).toEqual({ spend: -40 });
        expect(a.notes.join(" ")).toMatch(/Summer's ads add up to 40 XRP more than the campaign as synced/);
      } finally { for (const t of ["src_ads_daily", "src_ads_ad_daily"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String} AND campaign_id = 'c5'`, query_params: { p: ap } }); }
    });
    it("by ad: the Meta ads in the answer whose link lacks ad_{{ad.id}} (latest sync, delivering or not) are named; no snapshot, no note", async () => {
      const tag = (ad_id: string, ad_name: string, tagged: number, synced_at: string, delivering = 0) => ({ project_id: ap, account_id: "act_1", ad_id, ad_name, campaign_id: "c1", campaign_name: "Spring", delivering, tagged, synced_at, retention_days: 36500 });
      await ch.insert({ table: "src_ads_meta_tags", format: "JSONEachRow", values: [
        tag(A, "Video A2", 1, "2026-11-30 08:00:00"), tag(B, "Static B", 0, "2026-11-30 08:00:00"),
        tag(C, "Carousel", 0, "2026-11-29 08:00:00"), // gone from the latest sync
        tag("120210000000000009", "Not in the answer", 0, "2026-11-30 08:00:00", 1),
      ] });
      try {
        const notes = (await ask(["roas"], ["ad"])).notes.join(" ");
        expect(notes).toMatch(/don't carry utm_content=ad_\{\{ad\.id\}\}[^.]*: Static B\./);
        expect(notes).not.toMatch(/Carousel|Not in the answer|Video A2/);
        expect((await ask(["roas"], ["ad_set"])).notes.join(" ")).not.toMatch(/Static B/);
        const failing = { query: (o: { query: string }) => (o.query.includes("src_ads_meta_tags") ? Promise.reject(new Error("UNKNOWN_TABLE")) : ch.query(o as never)) } as unknown as ClickHouseClient;
        const a = await runQuery(failing, { metrics: ["roas"], dimensions: ["ad"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "last_click", window_days: 28 } }, actx);
        expect(a.notes.join(" ")).not.toMatch(/Static B/);
      } finally { await ch.command({ query: "DELETE FROM src_ads_meta_tags WHERE project_id = {p:String}", query_params: { p: ap } }); }
    });
    it("orders, cost per order, impressions, platform purchases and ROAS, days with spend and since", async () => {
      const a = table(await ask(["orders", "cost_per_order", "impressions", "platform_purchases", "platform_roas", "days_with_spend"], ["ad"]), "ad");
      expect(a["Video A2"]).toEqual({ orders: 1, cost_per_order: 2000, impressions: 200, platform_purchases: 3, platform_roas: 4.8, days_with_spend: 2 });
      expect(a["Spring, ad unknown"]).toEqual({ orders: 4, cost_per_order: null, impressions: 0, platform_purchases: 0, platform_roas: null, days_with_spend: 0 }); // no spend: no cost per order
      const s = table(await ask(["days_since_spend", "days_with_spend", "orders"], ["ad"]), "ad");
      expect(s["Video A2"]).toEqual({ days_since_spend: 2, days_with_spend: 2, orders: 1 });
      expect(s["Spring, no ads"]).toEqual({ days_since_spend: 2, days_with_spend: 1, orders: 0 });
      expect(s["Spring, ad unknown"]!.days_since_spend).toBeNull();
    });
    it("the ads that spent most come first (a big spender with no revenue is the one to see); order is honored", async () => {
      const top = (o: Record<string, unknown>) => runQuery(ch, { metrics: ["roas", "spend"], dimensions: ["ad"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "last_click", window_days: 28 }, ...o }, actx);
      const a = await top({ limit: 3 });
      expect(a.rows.map(r => r.dims.ad)).toEqual(["Video A2", "Static B", "Spring, no ads"]);
      expect(a.more).toBe(true);
      expect((await top({ limit: 2, order: { metric: "roas", dir: "desc" } })).rows.map(r => r.dims.ad)).toEqual(["555", "Video A2"]);
    });
    it("linear: an order split between A and a visit with no ad adds up to the order; orders count each order once", async () => {
      const a = await ask(["revenue", "orders"], ["ad"], "linear");
      expect(table(a, "ad")["Video A2"]).toEqual({ revenue: 4150, orders: 2 });
      expect(table(a, "ad")["Spring, ad unknown"]).toEqual({ revenue: 1450, orders: 4 });
      expect(totals(a)).toEqual({ revenue: 6775, orders: 9 });
    });
    it("ad set and ad come with ROAS only; ROAS's own metrics too", async () => {
      await expect(runQuery(ch, { metrics: ["revenue"], dimensions: ["ad"], period: { from: day(10), to: day(0) } }, actx)).rejects.toThrow(/roas/);
      await expect(runQuery(ch, { metrics: ["visits"], dimensions: ["ad_set"], period: { from: day(10), to: day(0) } }, actx)).rejects.toThrow(/roas/);
      await expect(runQuery(ch, { metrics: ["orders"], dimensions: ["channel"], period: { from: day(10), to: day(0) } }, actx)).rejects.toThrow(/ad_campaign/);
    });
    it("describe_data's campaign gaps leave out a Google campaign its gclids reach and a Meta campaign whose visits carry its ads' ad_<id>", async () => {
      const gaps = ((await describeData(ch, actx, { sources: [], conversions: [] } as never)).campaign_gaps?.campaigns ?? []).map((x: { campaign_name: string }) => x.campaign_name);
      expect(gaps).toEqual(["Winter"]);
    });
  });
});

describe("attribution: the buyer's own visits only", () => {
  const sp = `${project}_shared`, sctx: ProjectContext = { ...ctx, projectId: sp };
  const A = randomUUID(), E = randomUUID();
  const at2 = (o: object) => ({ ...o, project_id: sp });
  beforeAll(async () => {
    await ch.insert({ table: "events", format: "JSONEachRow", values: [
      // customer A: their phone (an ad) and the shared laptop; an erased buyer's device
      at2(visit(day(3), "phone-a", "Paid search", { click: "gclid" })), at2(visit(day(2), "laptop", "Organic search")),
      { ...at2(visit(day(2), "dev-e", "Paid social")), person_id: E },
    ] });
    await ch.insert({ table: "person_distinct_id", format: "JSONEachRow", values: ["phone-a", "laptop", "shopify:s:A"].map(distinct_id => ({ project_id: sp, distinct_id, person_id: A, version: 1, is_deleted: 0 }))
      .concat([{ project_id: sp, distinct_id: "dev-e", person_id: E, version: 1, is_deleted: 0 }]) });
    await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: sp, kind: "person", subject: E, requested_at: `${day(1)} 00:00:00.000`, done: 0, updated: `${day(1)} 00:00:00.000` }] });
    await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [
      at2(order(day(1), 30_000_000, { distinct: "laptop", customer: "shopify:s:A" })), // A on the laptop: A's phone counts
      at2(order(day(1), 20_000_000, { distinct: "laptop", customer: "shopify:s:B" })), // B on A's laptop: the laptop only
      at2(order(day(1), 7_000_000, { distinct: "dev-e" })),                            // an erased buyer: no credit
    ] });
  });
  afterAll(async () => { for (const t of ["events", "sessions", "person_distinct_id", "src_revenue", "erasures"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: sp } }); });
  const by = async (model: "first_click" | "last_click") => Object.fromEntries((await runQuery(ch, { metrics: ["revenue"], dimensions: ["attributed_channel"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model } }, sctx)).rows
    .map(r => [r.dims.attributed_channel, r.values.revenue!.value]));
  it("a second customer on a shared laptop gets the laptop's visits, never the first customer's phone; an erased buyer's visits give no credit", async () => {
    expect(await by("first_click")).toEqual({ "Paid search": 30, "Organic search": 20, Unattributed: 7 });
  });
  it("roas without ad dimensions: the total and by week, under a model", async () => {
    await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [{ project_id: sp, source: "gads", account_id: "1", day: day(2), campaign_id: "c", campaign_name: "C", ad_group_id: "", ad_group_name: "", keyword_id: "", keyword_text: "", match_type: "",
      spend_micros: 10_000_000, currency: "EUR", impressions: 1, clicks: 1, platform_conversions: 0, platform_conversion_value_micros: 0, synced_at: `${day(2)} 12:00:00`, retention_days: 36500 }] });
    const a = await runQuery(ch, { metrics: ["roas"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "linear" } }, sctx);
    expect(a.totals.roas!.value).toBe(5.7);
    expect((await runQuery(ch, { metrics: ["roas"], dimensions: ["week"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "linear" } }, sctx)).rows.length).toBeGreaterThan(0);
    const accounts = await runQuery(ch, { metrics: ["revenue"], dimensions: ["ad_account"], period: { from: day(10), to: day(0) }, compare: "none", attribution: { model: "first_click" } }, sctx);
    expect(accounts.rows.map(r => r.dims.ad_account)).toContain("gads, account unknown");
    await expect(runQuery(ch, { metrics: ["roas"], dimensions: ["ad_account"], filters: { ad_source: "gads" }, period: { from: day(10), to: day(0) }, attribution: { model: "last_click" } }, sctx)).rejects.toThrow(/filters/);
  });
});

describe("attribution: the credited visit's ad hints", () => {
  const hp = `${project}_hint`;
  const hv = (distinct: string, d: number, o: { content?: string; gclid?: string; hms?: string } = {}) => ({ ...visit(day(d), distinct, "Paid search", { hms: o.hms, click: o.gclid ? "gclid" : "" }), project_id: hp, utm_content: o.content ?? "", click_id: o.gclid ?? "" });
  const ho = (distinct: string, amount: number) => ({ ...order(day(1), amount, { distinct }), project_id: hp });
  beforeAll(async () => {
    await ch.insert({ table: "events", format: "JSONEachRow", values: [
      hv("h-utm", 3, { content: "ad_120210000000000001" }), hv("h-gclid", 3, { gclid: "G-OURS" }),
      hv("h-lin", 4, { content: "ad_120210000000000002" }), hv("h-lin", 3, { hms: "13:00:00" }),
    ] });
    await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [ho("h-utm", 10_000_000), ho("h-gclid", 20_000_000), ho("h-lin", 7_000_001), ho("h-none", 5_000_000)] });
  });
  afterAll(async () => { for (const t of ["events", "sessions", "src_revenue"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: hp } }); });
  const rowsOf = async (model: "last_click" | "linear") => (await (await ch.query({ query: `SELECT distinct_id, amount_micros, ad_hint, ad_gclid FROM ${attributedFrom({ model, window_days: 28 })} ORDER BY distinct_id, amount_micros`, format: "JSONEachRow",
    query_params: { project: hp, from: day(10), to: day(0), sfrom: day(40), window: 28 } })).json()) as { distinct_id: string; amount_micros: string; ad_hint: string; ad_gclid: string }[];
  it("the visit's utm_content is the hint, its first page view's gclid the click id; nothing known is ''", async () => {
    const r = Object.fromEntries((await rowsOf("last_click")).map(x => [x.distinct_id, [x.ad_hint, x.ad_gclid]]));
    expect(r["h-utm"]).toEqual(["ad_120210000000000001", ""]);
    expect(r["h-gclid"]).toEqual(["", "G-OURS"]);
    expect(r["h-none"]).toEqual(["", ""]);
  });
  it("linear over a visit with a hint and one without: two rows adding up to the order, one hint each", async () => {
    const r = (await rowsOf("linear")).filter(x => x.distinct_id === "h-lin");
    expect(r.length).toBe(2);
    expect(r.reduce((n, x) => n + Number(x.amount_micros), 0)).toBe(7_000_001);
    expect(r.map(x => x.ad_hint).sort()).toEqual(["", "ad_120210000000000002"]);
  });
});
