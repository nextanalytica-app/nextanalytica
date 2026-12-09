/**
 * Region and city in `query`: visits, page views, bounce rate and conversions by place, read from raw events grouped by
 * visit (the rollups don't carry places). Needs the local stack.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { clickEvent, findChanges, getDashboard, rebuildDay, ROLLUP_TABLES, runQuery, SpecError, type ConversionDef, type ProjectContext } from "../src/index.ts";

const run = `${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const project = `pl_${run}`, empty = `pl0_${run}`, portland = `pl2_${run}`;
const day = "2026-11-16", before = "2026-11-15";
const lead: ConversionDef = { key: "lead", rule: { event: "lead" }, value: { from: "event" } };
// the second of Kyiv's two clicks is after the conversion was set
const demo: ConversionDef = { key: "demo", rule: { click: ".book-demo" }, since: `${day}T10:00:20.000Z` };
// a purchase in a currency of our own (XPL, 0.5 EUR on the day), and the same purchase at a fixed value in one with no rate (XPN)
const buy: ConversionDef = { key: "buy", rule: { event: "buy" }, value: { from: "event" } };
const buyfix: ConversionDef = { key: "buyfix", rule: { event: "buy" }, value: { fixed: { amount_micros: 3_000_000, currency: "xpn" } } };
const ctx: ProjectContext = { projectId: project, today: day, keepDays: 30, conversions: ["buy", "buyfix", "demo", "lead"], conversionDefs: [buy, buyfix, demo, lead] };
const today = { from: day, to: day };
let ch: ClickHouseClient;

const LVIV = { country: "UA", region: "Lviv", region_code: "UA-46", city: "Lviv" };
const KYIV = { country: "UA", region: "Kyiv City", region_code: "UA-30", city: "Kyiv" };
const PARIS_FR = { country: "FR", region: "Ile-de-France", region_code: "FR-IDF", city: "Paris" };
const PARIS_US = { country: "US", region: "Texas", region_code: "US-TX", city: "Paris" };
const NOWHERE = { country: "DE" };
// two Portlands in one country; Warsaw then Lviv in one visit (the first place is the visit's)
const PORTLAND_OR = { country: "US", region: "Oregon", region_code: "US-OR", city: "Portland" };
const PORTLAND_ME = { country: "US", region: "Maine", region_code: "US-ME", city: "Portland" };
const WARSAW = { country: "PL", region: "Masovian", region_code: "PL-14", city: "Warsaw" };

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const base = { project_id: project, day, consented: 0, hostname: "example.com", channel: "Direct", device: "desktop", retention_days: 36500, sample_rate: 1, path: "/", route: "/" };
  let n = 0;
  const ev = (session: number, place: object, type: string, extra: Record<string, unknown> = {}) =>
    ({ ...base, ...place, event_id: randomUUID(), ts: `${day} 10:00:${String(n++).padStart(2, "0")}`, session_id: session, visitor_id: session, type, ...extra });
  const views = (session: number, place: object, k: number) => Array.from({ length: k }, () => ev(session, place, "pageview"));
  await ch.insert({ table: "events", format: "JSONEachRow", values: [
    ...views(1, LVIV, 1), ev(1, LVIV, "custom", { name: "lead", value_micros: 2_000_000, currency: "EUR" }), // one page, converts
    ...views(2, LVIV, 2),
    ...views(3, LVIV, 3),
    ...views(4, KYIV, 1),
    { ...ev(4, KYIV, "custom", { name: clickEvent("demo") }), ts: `${day} 10:00:10` }, // before the conversion was set
    { ...ev(4, KYIV, "custom", { name: clickEvent("demo") }), ts: `${day} 10:00:30` },
    ...views(5, PARIS_FR, 2), ev(5, PARIS_FR, "custom", { name: "buy", value_micros: 10_000_000, currency: "XPL" }),
    ...views(6, PARIS_US, 1),
    ...views(7, NOWHERE, 1),
    { ...ev(8, LVIV, "pageview"), day: before, ts: `${before} 12:00:00` }, // the day before: the comparison
    { ...ev(9, LVIV, "identify"), session_id: 9 }, // not a visit
    { ...ev(10, KYIV, "pageview"), is_bot: 1 }, // a bot
    { ...ev(1, NOWHERE, "pageview"), project_id: empty }, // a project with no place yet
    // conversions a server sent (WooCommerce, the CDP): no visit, no place; a CDP page call is no page view
    { ...ev(50, {}, "custom", { name: "lead", value_micros: 4_000_000, currency: "EUR" }), is_bot: 1, bot_name: "Server", channel: "Server", hostname: "" },
    { ...ev(51, {}, "pageview"), is_bot: 1, bot_name: "Server", channel: "Server", hostname: "" },
    { ...ev(1, PORTLAND_OR, "pageview"), project_id: portland },
    { ...ev(2, PORTLAND_ME, "pageview"), project_id: portland },
    { ...ev(3, WARSAW, "pageview"), project_id: portland },
    { ...ev(3, LVIV, "pageview"), project_id: portland },
  ] });
  await ch.command({ query: "ALTER TABLE fx_daily DELETE WHERE currency IN ('XPL', 'XPN')", clickhouse_settings: { mutations_sync: "1" } });
  await ch.insert({ table: "fx_daily", format: "JSONEachRow", values: [{ currency: "XPL", day, rate_to_eur: 0.5, fetched_at: `${day} 16:00:00` }] });
});
afterAll(async () => {
  for (const t of ["events", "sessions", ...ROLLUP_TABLES])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id IN ({p:String}, {q:String}, {r:String})`, query_params: { p: project, q: empty, r: portland } });
  await ch.command({ query: "ALTER TABLE fx_daily DELETE WHERE currency IN ('XPL', 'XPN')", clickhouse_settings: { mutations_sync: "1" } });
  await ch.close();
});

const by = (a: Awaited<ReturnType<typeof runQuery>>, dim: string, metric: string) =>
  Object.fromEntries(a.rows.map(r => [String(r.dims[dim]), r.values[metric]!.value]));

describe("query by region and city", () => {
  it("lists every city as \"<city>, <region>, <country>\" (\"<city>, <country>\" when the region is the city's name), a visit with none as (not set)", async () => {
    const a = await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: today, compare: "none", show_sql: true }, ctx);
    expect(by(a, "city", "visits")).toEqual({ "Lviv, UA": 3, "Kyiv, Kyiv City, UA": 1, "Paris, Ile-de-France, FR": 1, "Paris, Texas, US": 1, "(not set)": 1 });
    expect(a.totals.visits!.value).toBe(7);
    // visits by place read the visits table, not raw events
    expect(a.sql![0]!.sql).toMatch(/FROM sessions\b/);
    expect(a.sql![0]!.sql).not.toMatch(/FROM events/);
  });

  it("keeps two cities of one name in one country apart, and a bare or \"<city>, <country>\" filter takes both", async () => {
    const pctx = { ...ctx, projectId: portland };
    const a = await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: today, compare: "none" }, pctx);
    // (the Warsaw-then-Lviv visit is left out here: the visits table keeps each place column's own max, like browser and os)
    expect(by(a, "city", "visits")).toMatchObject({ "Portland, Oregon, US": 1, "Portland, Maine, US": 1 });
    const visits = async (city: string) => (await runQuery(ch, { metrics: ["visits"], filters: { city } as never, period: today, compare: "none" }, pctx)).totals.visits!.value;
    expect(await visits("Portland")).toBe(2);
    expect(await visits("portland, us")).toBe(2);
    expect(await visits("Portland, Oregon, US")).toBe(1);
    expect(await visits("portland, maine, us")).toBe(1);
    // the same from raw events
    const pv = async (city: string) => (await runQuery(ch, { metrics: ["pageviews"], filters: { city } as never, period: today, compare: "none" }, pctx)).totals.pageviews!.value;
    expect(await pv("PORTLAND, US")).toBe(2);
    expect(await pv("Portland, Maine, US")).toBe(1);
  });

  it("takes a visit's place from one event, so a label never mixes two places", async () => {
    const pctx = { ...ctx, projectId: portland };
    const a = await runQuery(ch, { metrics: ["pageviews"], dimensions: ["city"], period: today, compare: "none" }, pctx);
    expect(by(a, "city", "pageviews")).toEqual({ "Portland, Oregon, US": 1, "Portland, Maine, US": 1, "Warsaw, Masovian, PL": 2 });
    const c = await runQuery(ch, { metrics: ["pageviews"], dimensions: ["country"], filters: { city: "warsaw" } as never, period: today, compare: "none" }, pctx);
    expect(by(c, "country", "pageviews")).toEqual({ PL: 2 });
  });

  it("filters a city by its label or bare name, a region by its label, name or code in any case", async () => {
    const visits = async (filters: Record<string, string>) =>
      (await runQuery(ch, { metrics: ["visits"], filters: filters as never, period: today, compare: "none" }, ctx)).totals.visits!.value;
    expect(await visits({ city: "Paris" })).toBe(2);
    expect(await visits({ city: "paris" })).toBe(2);
    expect(await visits({ city: "lviv" })).toBe(3);
    expect(await visits({ city: "lviv, ua" })).toBe(3);
    expect(await visits({ city: "kyiv, kyiv city, ua" })).toBe(1);
    expect(await visits({ region: "lviv" })).toBe(3);
    expect(await visits({ region: "LVIV, UA" })).toBe(3);
    expect(await visits({ city: "Paris, FR" })).toBe(1);
    expect(await visits({ region: "UA-46" })).toBe(3);
    expect(await visits({ region: "ua-46" })).toBe(3);
    expect(await visits({ region: "Lviv, UA" })).toBe(3);
    expect(await visits({ region: "Lviv" })).toBe(3);
    const notLviv = await runQuery(ch, { metrics: ["visits"], filters: [{ dimension: "region", op: "not_in", value: ["ua-46", "Texas"] }], period: today, compare: "none" }, ctx);
    expect(notLviv.totals.visits!.value).toBe(3);
    const contains = await runQuery(ch, { metrics: ["visits"], filters: [{ dimension: "city", op: "contains", value: ", us" }], period: today, compare: "none" }, ctx);
    expect(contains.totals.visits!.value).toBe(1);
  });

  it("answers visits, conversions and the conversion rate by city in one answer", async () => {
    const a = await runQuery(ch, { metrics: ["visits", "conversions[lead]", "conversion_rate[lead]", "conversion_value[lead]"], dimensions: ["city"], period: today, compare: "none" }, ctx);
    const lviv = a.rows.find(r => r.dims.city === "Lviv, UA")!.values;
    expect(lviv.visits!.value).toBe(3);
    expect(lviv["conversions[lead]"]!.value).toBe(1);
    expect(lviv["conversion_rate[lead]"]!.value).toBeCloseTo(1 / 3, 5);
    expect(lviv["conversion_value[lead]"]!.value).toBe(2);
    // the server's lead counts under (not set), in the totals too, and no visit comes with it
    expect(a.rows.find(r => r.dims.city === "(not set)")!.values["conversions[lead]"]!.value).toBe(1);
    expect(a.rows.find(r => r.dims.city === "(not set)")!.values.visits!.value).toBe(1);
    expect(a.totals["conversions[lead]"]!.value).toBe(2);
    expect(a.totals["conversion_value[lead]"]!.value).toBe(6);
    expect(a.totals.visits!.value).toBe(7);
    expect(a.totals["conversion_rate[lead]"]!.value).toBeCloseTo(1 / 7, 5);
    const eur = await runQuery(ch, { metrics: ["conversion_value[lead]"], dimensions: ["city"], in_project_currency: true, period: today, compare: "none" }, { ...ctx, currency: "EUR" });
    expect(eur.rows.find(r => r.dims.city === "Lviv, UA")!.values["conversion_value[lead]"]!.value).toBe(2);
    // visits that didn't convert carry no money, so no row "had no currency"
    expect(eur.notes.filter(n => /had no (currency|exchange rate)/.test(n))).toEqual([]);
  });

  it("converts a conversion's value to the project's currency at the day's rate, by city", async () => {
    const eur = { ...ctx, currency: "EUR" };
    const a = await runQuery(ch, { metrics: ["conversion_value[buy]"], dimensions: ["city"], in_project_currency: true, period: today, compare: "none" }, eur);
    expect(a.rows.find(r => r.dims.city === "Paris, Ile-de-France, FR")!.values["conversion_value[buy]"]!.value).toBe(5);
    expect(a.totals["conversion_value[buy]"]!.value).toBe(5);
    expect(a.notes.filter(n => /had no (currency|exchange rate)/.test(n))).toEqual([]);
    // a fixed value in a currency without a rate: the one visit that converted is left out, not every visit
    const fixed = await runQuery(ch, { metrics: ["conversion_value[buyfix]"], dimensions: ["city"], in_project_currency: true, period: today, compare: "none" }, eur);
    expect(fixed.totals["conversion_value[buyfix]"]!.value).toBe(0);
    expect(fixed.notes.filter(n => /had no (currency|exchange rate)/.test(n))).toEqual(["1 rows had no exchange rate for their day and are left out of the money."]);
  });

  it("adds up by place to the same conversions as without a place, server-sent ones included", async () => {
    await rebuildDay(ch, project, day, ctx.conversionDefs!);
    const metrics = ["conversions[lead]", "conversion_value[lead]"];
    const whole = await runQuery(ch, { metrics, period: today, compare: "none" }, ctx);
    const placed = await runQuery(ch, { metrics, dimensions: ["region"], period: today, compare: "none" }, ctx);
    for (const m of metrics) expect(placed.totals[m]!.value, m).toBe(whole.totals[m]!.value);
    expect(whole.totals["conversions[lead]"]!.value).toBe(2);
    const rate = await runQuery(ch, { metrics: ["conversion_rate[lead]"], period: today, compare: "none" }, ctx);
    const rateByCity = await runQuery(ch, { metrics: ["conversion_rate[lead]"], dimensions: ["city"], period: today, compare: "none" }, ctx);
    expect(rateByCity.totals["conversion_rate[lead]"]!.value).toBeCloseTo(rate.totals["conversion_rate[lead]"]!.value!, 5);
    // with a conversion asked, page views, bounces, visitors still leave the server's rows out
    const pv = await runQuery(ch, { metrics: ["pageviews", "bounce_rate", "visitors", "conversions[lead]"], dimensions: ["city"], period: today, compare: "none" }, ctx);
    expect(pv.totals.pageviews!.value).toBe(11);
    expect(pv.totals.bounce_rate!.value).toBeCloseTo(4 / 7, 5);
    expect(pv.totals.visitors!.value).toBe(7);
  });

  it("counts a click conversion from when it was set", async () => {
    const kyiv = async (c: ProjectContext) => (await runQuery(ch, { metrics: ["conversions[demo]"], dimensions: ["city"], period: today, compare: "none" }, c))
      .rows.find(r => r.dims.city === "Kyiv, Kyiv City, UA")?.values["conversions[demo]"]!.value ?? 0;
    expect(await kyiv(ctx)).toBe(1);
    expect(await kyiv({ ...ctx, conversionDefs: [{ ...demo, since: `${day}T11:00:00.000Z` }, lead] })).toBe(0);
  });

  it("answers page views and bounce rate by region; a one-page visit bounces", async () => {
    const a = await runQuery(ch, { metrics: ["pageviews", "bounce_rate"], dimensions: ["region"], period: today, compare: "none" }, ctx);
    expect(by(a, "region", "pageviews")).toEqual({ "Lviv, UA": 6, "Kyiv City, UA": 1, "Ile-de-France, FR": 2, "Texas, US": 1, "(not set)": 1 });
    expect(by(a, "region", "bounce_rate")["Lviv, UA"]).toBeCloseTo(1 / 3, 5);
    expect(by(a, "region", "bounce_rate")["Ile-de-France, FR"]).toBe(0);
    expect(a.totals.pageviews!.value).toBe(11);
    expect(a.totals.bounce_rate!.value).toBeCloseTo(4 / 7, 5);
  });

  it("refuses other metrics by region or city, naming those that work", async () => {
    const e = await runQuery(ch, { metrics: ["avg_engaged_time"], dimensions: ["city"], period: today }, ctx).catch(x => x);
    expect(e).toBeInstanceOf(SpecError);
    expect(e.message).toContain("visits, visitors, pageviews, bounce_rate, conversions[conversion], conversion_rate[conversion], conversion_value[conversion]");
  });

  it("says from when places are recorded, when the period starts before", async () => {
    const note = (a: { notes: string[] }) => a.notes.find(n => n.startsWith("Region and city are recorded"));
    const week = await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: "last_7_days", compare: "none" }, ctx);
    expect(note(week)).toBe(`Region and city are recorded from ${before}; earlier visits show "(not set)".`);
    expect(note(await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: today, compare: "previous_period" }, ctx))).toBeUndefined();
    expect(note(await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: { from: before, to: day }, compare: "previous_period" }, ctx))).toBe(`Region and city are recorded from ${before}; earlier visits show "(not set)".`);
    expect(note(await runQuery(ch, { metrics: ["visits"], period: "last_7_days", compare: "none" }, ctx))).toBeUndefined();
    const none = await runQuery(ch, { metrics: ["visits"], dimensions: ["region"], period: today, compare: "none" }, { ...ctx, projectId: empty });
    expect(note(none)).toBe("Region and city are recorded from now on; no visit has them yet.");
    expect(by(none, "region", "visits")).toEqual({ "(not set)": 1 });
  });

  it("compares with the previous period by city", async () => {
    const a = await runQuery(ch, { metrics: ["visits"], dimensions: ["city"], period: today, compare: "previous_period" }, ctx);
    const lviv = a.rows.find(r => r.dims.city === "Lviv, UA")!.values.visits!;
    expect(lviv).toEqual({ value: 3, previous: 1, change: 2 });
    expect(a.rows.find(r => r.dims.city === "Kyiv, Kyiv City, UA")!.values.visits!.previous).toBe(0);
    expect(a.totals.visits).toEqual({ value: 7, previous: 1, change: 6 });
  });
});

describe("find_changes by region and city", () => {
  const dimsOf = (c: Awaited<ReturnType<typeof findChanges>>) => c.by_dimension.map(b => b.dimension);

  it("splits visits by region and city, with the labels, whichever dimensions come first", async () => {
    const c = await findChanges(ch, { metric: "visits", period: today }, ctx);
    expect(dimsOf(c)).toEqual(expect.arrayContaining(["country", "region", "city"]));
    // the six dimensions visits had before are all still there, with region and city in addition
    expect(dimsOf(c).filter(d => d !== "region" && d !== "city")).toHaveLength(6);
    const city = c.by_dimension.find(b => b.dimension === "city")!;
    expect(city.top[0]).toMatchObject({ value: "Lviv, UA", current: 3, previous: 1, delta: 2 });
    expect(c.by_dimension.find(b => b.dimension === "region")!.top[0].value).toBe("Lviv, UA");
  });

  it("reads a conversion by place, only when the conversion's rules are loaded", async () => {
    const c = await findChanges(ch, { metric: "conversions[lead]", period: today }, ctx);
    expect(dimsOf(c)).toContain("city");
    const bare = await findChanges(ch, { metric: "conversions[lead]", period: today }, { ...ctx, conversionDefs: undefined });
    expect(dimsOf(bare)).not.toContain("city");
    const rate = await findChanges(ch, { metric: "conversion_rate[lead]", period: today, dimensions: ["city"] }, ctx);
    expect(dimsOf(rate)).toEqual(["city"]);
  });

  it("leaves region and city out for a metric that can't be read by place, or when a filter can't be", async () => {
    expect(dimsOf(await findChanges(ch, { metric: "avg_engaged_time", period: today }, ctx))).not.toContain("city");
    const f = await findChanges(ch, { metric: "pageviews", period: today, filters: { route: "/" } }, ctx);
    expect(dimsOf(f)).not.toContain("city");
  });

  it("with a region or city filter, tries the dimensions the place's table has", async () => {
    const visits = await findChanges(ch, { metric: "visits", period: today, filters: { city: "Lviv" } }, ctx);
    expect(dimsOf(visits)).toEqual(expect.arrayContaining(["channel", "device", "country", "region"]));
    expect(dimsOf(visits)).not.toContain("city");
    expect(visits.total.current).toBe(3);
    const pv = await findChanges(ch, { metric: "pageviews", period: today, filters: { city: "Lviv" } }, ctx);
    expect(dimsOf(pv)).toEqual(expect.arrayContaining(["channel", "device", "country", "region"]));
    expect(dimsOf(pv)).not.toContain("route");
    expect(pv.total.current).toBe(6);
    const e = await findChanges(ch, { metric: "avg_engaged_time", period: today, filters: { city: "Lviv" } }, ctx).catch(x => x);
    expect(e).toBeInstanceOf(SpecError);
    expect(e.message).toMatch(/can't be read by region or city; these can: visits/);
  });
});

describe("the dashboard by city", () => {
  it("has cities next to countries, and the device filter reaches them", async () => {
    const d = await getDashboard(ch, ctx, { period: today }, ctx.conversionDefs!);
    const cities = d.blocks.countries.cities as Awaited<ReturnType<typeof runQuery>>;
    expect(cities.rows[0]).toMatchObject({ dims: { city: "Lviv, UA" } });
    expect(cities.rows[0].values.visits!.value).toBe(3);
    const mobile = await getDashboard(ch, ctx, { period: today, device: "mobile" }, ctx.conversionDefs!);
    expect((mobile.blocks.countries.cities as { rows: unknown[] }).rows).toEqual([]);
  });
});
