/**
 * The rule checks (§7.14, E10.5) over hand-made rollup rows: each rule fires where it should, stays quiet under its
 * thresholds, never compares past the kept window, and hands back a spec `query` can run again.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { checkRules, runQuery } from "../src/index.ts";

let ch: ClickHouseClient;
const P = randomUUID();
const DAY = "2026-11-17"; // a Tuesday, the closed day
const ctx = { projectId: P, day: DAY, keepDays: 30, today: "2026-11-18" };
const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const now = "2026-11-18 03:00:00";

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const acq = (day: string, visits: number) => ({ project_id: P, day, channel: "Direct", ai_source: "", referrer_host: "", utm_source: "", utm_medium: "", utm_campaign: "", utm_term: "",
    landing_route: "/", device: "desktop", country: "DE", visits, bounces: 0, pageviews: visits, engaged_ms: 0, conversions: {}, conversion_value_micros: {}, built_at: now, retention_days: 36500 });
  // four Tuesdays before at about 200 visits; the closed Tuesday at 120 (−40%)
  await ch.insert({ table: "r_acquisition_daily", format: "JSONEachRow", values: [acq(DAY, 120), acq(add(DAY, -7), 210), acq(add(DAY, -14), 190), acq(add(DAY, -21), 200), acq(add(DAY, -28), 200), acq(add(DAY, -1), 500)] });
  // every fixture day is a whole build (build 0, as a day stored before builds)
  await ch.insert({ table: "r_builds", format: "JSONEachRow", values: Array.from({ length: 31 }, (_, i) => ({ project_id: P, day: add(DAY, -i), build: 0, retention_days: 36500 })) });
  const page = (route: string, views: number, depth: number, device = "mobile") => ({ project_id: P, day: add(DAY, -2), hostname: "a.io", route, path: route, device, channel: "Direct", country: "DE",
    pageviews: views, visits: views, entries: views, exits: 0, bounces: 0, scroll_sum: depth * views, scroll_n: views, engaged_ms: 0, built_at: now, retention_days: 36500 });
  // phones: most routes reach ~70%; /pricing only 20% with 150 views; /tiny 10% but only 30 views
  await ch.insert({ table: "r_pages_daily", format: "JSONEachRow", values: [page("/", 400, 72), page("/blog/:slug", 300, 68), page("/about", 120, 75), page("/pricing", 150, 20), page("/tiny", 30, 10), page("/pricing", 500, 15, "desktop")] });
  const form = (form_id: string, field: string, starts: number, abandoned: number) => ({ project_id: P, day: add(DAY, -3), form_id, field, route: "/demo", device: "desktop", starts, reached: 0, abandoned, submits: 0, built_at: now, retention_days: 36500 });
  // the demo form: 60 starts, 30 stop at phone (50%), 6 at email (10%); the tiny form: 10 starts, 8 stop (too few starts)
  await ch.insert({ table: "r_forms_daily", format: "JSONEachRow", values: [form("demo", "", 60, 0), form("demo", "phone", 0, 30), form("demo", "email", 0, 6), form("tiny", "", 10, 0), form("tiny", "x", 0, 8)] });
});
afterAll(async () => {
  for (const t of ["r_builds", "r_acquisition_daily", "r_pages_daily", "r_forms_daily", "r_conversions_daily"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: P } });
  await ch.close();
});

describe("the rule checks", () => {
  it("visits more than 20% below the same weekday of the 4 weeks before", async () => {
    const { ran, signals } = await checkRules(ch, ctx, ["traffic_drop_weekday"]);
    expect(ran).toEqual(["traffic_drop_weekday"]);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ rule: "traffic_drop_weekday", subject: `visits|day=${DAY}`, title: "Visits fell 40% on Tuesday, 17 Nov",
      numbers: { metric: "acq_visits", value: 120, baseline: 200, change_pct: -40 } });
    // the proof runs as a query and shows the same days
    const q = await runQuery(ch, signals[0]!.evidence.spec as never, { projectId: P, today: ctx.today, keepDays: 30, conversions: [] });
    expect(JSON.stringify(q)).toContain("120");
  });

  it("never compares past the kept window, and stays quiet under the floor", async () => {
    expect((await checkRules(ch, { ...ctx, keepDays: 3 }, ["traffic_drop_weekday"])).signals).toEqual([]); // no Tuesday before is kept
    expect((await checkRules(ch, { ...ctx, day: add(DAY, -1), today: DAY }, ["traffic_drop_weekday"])).signals).toEqual([]); // no Monday before
  });

  it("phone visitors on a route scrolling under half the site's usual, with at least 100 phone page views", async () => {
    const { signals } = await checkRules(ch, ctx, ["phone_no_scroll"]);
    await runQuery(ch, signals[0]!.evidence.spec as never, { projectId: P, today: ctx.today, keepDays: 30, conversions: [] }); // the proof runs
    expect(signals.map(s => s.subject)).toEqual(["scroll_depth|route=/pricing|device=mobile"]);
    expect(signals[0]).toMatchObject({ title: "Phone visitors leave /pricing without scrolling", numbers: { metric: "scroll_depth", value: 0.2, baseline: 0.68 } });
  });

  it("a form field where more than 40% of 30 or more starts stop", async () => {
    const { signals } = await checkRules(ch, ctx, ["form_field_drop"]);
    expect(signals.map(s => s.subject)).toEqual(["field_drop_off|form=demo|field=phone"]);
    expect(signals[0]!.title).toBe("50% of people give up the demo form at \"phone\"");
    await runQuery(ch, signals[0]!.evidence.spec as never, { projectId: P, today: ctx.today, keepDays: 30, conversions: [] });
  });

  it("with no source connected, the source rules find nothing", async () => {
    expect(await checkRules(ch, ctx, ["spend_no_conversions_7d", "search_near_page_one"])).toEqual({ ran: ["spend_no_conversions_7d", "search_near_page_one"], signals: [] });
  });

  it("ad spend with no conversion, and queries almost on page one, from the sources' copies (E10.5)", async () => {
    const ad = (campaign_id: string, name: string, spend: number, platform = 0) => ({ project_id: P, source: "gads", account_id: "1", day: add(DAY, -1), campaign_id, campaign_name: name, ad_group_id: "", ad_group_name: "", keyword_id: "", keyword_text: "", match_type: "",
      spend_micros: spend * 1e6, currency: "USD", impressions: 1000, clicks: 50, platform_conversions: platform, platform_conversion_value_micros: 0, synced_at: now, retention_days: 36500 });
    await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [ad("1", "Brand", 300), ad("2", "Spring", 400), ad("3", "Cheap", 40), ad("4", "Platform", 500, 3)] });
    // the site saw a conversion from visits tagged "spring" (any case)
    await ch.insert({ table: "r_conversions_daily", format: "JSONEachRow", values: [{ project_id: P, day: add(DAY, -2), conversion: "demo", channel: "Paid search", ai_source: "", referrer_host: "", utm_source: "google", utm_medium: "cpc", utm_campaign: "SPRING", utm_term: "", click_id_kind: "", landing_route: "/", device: "desktop", country: "DE", currency: "", conversions: 1, value_micros: 0, built_at: now, retention_days: 36500 }] });
    const q = (query: string, imp: number, pos: number) => ({ project_id: P, day: add(DAY, -3), page: "https://a.io/x", query, device: "mobile", country: "DE", clicks: 3, impressions: imp, position_weighted: pos * imp, synced_at: now, retention_days: 36500 });
    await ch.insert({ table: "src_search_daily", format: "JSONEachRow", values: [q("near one", 400, 9.2), q("top one", 900, 2), q("far one", 500, 30), q("too few", 20, 9)] });
    const { signals } = await checkRules(ch, ctx, ["spend_no_conversions_7d", "search_near_page_one"]);
    expect(signals.map(x => x.subject)).toEqual(["spend|source=gads|campaign=1", "search_position|query=near one"]);
    expect(signals[0]!.title).toBe("Brand spent 300 USD in 7 days with no conversion");
    expect(signals[1]!.numbers).toMatchObject({ metric: "search_position", value: 9.2 });
    for (const s of signals) await runQuery(ch, s.evidence.spec as never, { projectId: P, today: ctx.today, keepDays: 30, conversions: [] }); // the evidence runs
    for (const t of ["src_ads_daily", "src_search_daily", "r_conversions_daily"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: P } });
  });

  it("a build without its marker changes no signal", async () => {
    const rules = ["traffic_drop_weekday", "phone_no_scroll", "form_field_drop"] as const;
    const before = (await checkRules(ch, ctx, [...rules])).signals;
    expect(before.length).toBeGreaterThan(0);
    for (const t of ["r_acquisition_daily", "r_pages_daily", "r_forms_daily"])
      await ch.command({ query: `INSERT INTO ${t} SELECT * REPLACE (build + 1 AS build) FROM ${t} WHERE project_id = {p:String}`, query_params: { p: P } });
    expect((await checkRules(ch, ctx, [...rules])).signals).toEqual(before);
  });
});
