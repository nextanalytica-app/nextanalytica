/**
 * The data core end to end on the local ClickHouse (pnpm stack:up): raw events in, the Rollup job, then `query`, and
 * every number checked against the same visits counted in plain TypeScript.
 */
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { AI_CHAIN_ON_REQUEST, AI_UNDERCOUNTED, describeData, findChanges, getDashboard, getDashboardDetail, getDashboardPage, rebuildDay, runQuery, type AiChain, type ConversionDef, type ProjectContext } from "../src/index.ts";
import { makeVisits, toEvents } from "./seed.ts";

const project = `it_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const DAYS = ["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09",
  "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16"];
const today = "2026-11-16";
const conversions: ConversionDef[] = [
  { key: "demo", rule: { form: "demo", step: "submit" } },
  { key: "purchase", rule: { order: true }, value: { from: "event" } },
];
const ctx: ProjectContext = { projectId: project, today, keepDays: 30, conversions: conversions.map(c => c.key) };
const visits = makeVisits(DAYS, 120);
const week = (from: string, to: string) => visits.filter(v => v.day >= from && v.day <= to);
const cur = week("2026-11-10", "2026-11-16"), prev = week("2026-11-03", "2026-11-09");
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: toEvents(project, visits), format: "JSONEachRow" });
  for (const d of DAYS) await rebuildDay(ch, project, d, conversions);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

const count = <T>(xs: T[], key: (x: T) => string) => xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());

describe("query over the rollups", () => {
  it("shows its compiled, read-only SQL when asked: scoped to the project, a LIMIT on grouped rows", async () => {
    const a = await runQuery(ch, { metrics: ["acq_visits", "pageviews"], period: "last_7_days", show_sql: true }, ctx);
    expect(a.sql!.length).toBe(2); // one statement per table asked
    for (const q of a.sql!) {
      expect(q.sql).toMatch(/project_id = \{project:String\}/);
      if (/GROUP BY/.test(q.sql.replace(/\(day, build\) IN \(SELECT .* GROUP BY day\)/, ""))) expect(q.sql).toMatch(/LIMIT/); // one total row needs none
      expect(q.sql).not.toMatch(/\b(INSERT|ALTER|DROP|DELETE)\b/i);
      expect(Object.values(q.params)).toContain(ctx.projectId);
    }
    expect(a.notes).not.toContain(AI_UNDERCOUNTED);
  });

  it("visits by channel this week against last, with the change", async () => {
    const a = await runQuery(ch, { metrics: ["acq_visits"], dimensions: ["channel"], period: "last_7_days", limit: 50 }, ctx);
    const want = count(cur, v => v.channel), was = count(prev, v => v.channel);
    expect(a.rows.length).toBe(want.size);
    expect(a.notes).toContain(AI_UNDERCOUNTED);
    expect(a.sql).toBeUndefined();
    for (const r of a.rows) {
      const c = String(r.dims.channel);
      expect(r.values.acq_visits.value).toBe(want.get(c));
      expect(r.values.acq_visits.previous).toBe(was.get(c));
    }
    expect(a.totals.acq_visits.value).toBe(cur.length);
    expect(a.rows[0].values.acq_visits.value).toBe(Math.max(...want.values())); // ranked
  });

  it("visitors and visits from the sessions table", async () => {
    const a = await runQuery(ch, { metrics: ["visits", "visitors"], period: "last_7_days" }, ctx);
    expect(a.totals.visits.value).toBe(cur.length);
    expect(a.totals.visitors.value).toBe(cur.length);
    expect(a.notes.join(" ")).toMatch(/counted per day/);
  });

  it("page views, entries, bounces by route", async () => {
    const a = await runQuery(ch, { metrics: ["pageviews", "entries", "bounce_rate"], dimensions: ["route"], period: "last_7_days", compare: "none", limit: 50 }, ctx);
    expect(a.rows.length).toBe(4);
    const route = (p: string) => (p.startsWith("/blog/") ? "/blog/:slug" : p);
    for (const r of a.rows) {
      const rt = String(r.dims.route);
      const pv = cur.flatMap(v => v.pages).filter(p => route(p) === rt).length;
      const entries = cur.filter(v => route(v.pages[0]) === rt);
      const bounces = entries.filter(v => v.pages.length === 1).length;
      expect(r.values.pageviews.value).toBe(pv);
      expect(r.values.entries.value).toBe(entries.length);
      expect(r.values.bounce_rate.value).toBeCloseTo(entries.length ? bounces / entries.length : 0, 6);
    }
  });

  it("conversions once per visit, by channel, and the conversion rate", async () => {
    const a = await runQuery(ch, { metrics: ["conversions[demo]"], dimensions: ["channel"], period: "last_7_days", limit: 50 }, ctx);
    const want = count(cur.filter(v => v.demo), v => v.channel);
    expect(a.rows.length).toBe(want.size);
    expect(want.size).toBeGreaterThan(2);
    for (const r of a.rows) expect(r.values["conversions[demo]"].value).toBe(want.get(String(r.dims.channel)));
    const rate = await runQuery(ch, { metrics: ["conversion_rate[demo]"], period: "last_7_days" }, ctx);
    expect(rate.totals["conversion_rate[demo]"].value).toBeCloseTo(cur.filter(v => v.demo).length / cur.length, 6);
  });

  it("order value counts as purchase value", async () => {
    const a = await runQuery(ch, { metrics: ["conversion_value[purchase]"], period: "last_7_days", compare: "none" }, ctx);
    expect(cur.some(v => v.order)).toBe(true);
    expect(a.totals["conversion_value[purchase]"].value).toBeCloseTo(cur.reduce((s, v) => s + v.order, 0) / 1e6, 6);
  });

  it("server events (E4.1): an order from the site's servers counts as a conversion under Server, and makes no visit", async () => {
    const q = (spec: object) => runQuery(ch, { period: { from: today, to: today }, compare: "none", ...spec } as never, ctx);
    const visits = (await q({ metrics: ["acq_visits"] })).totals.acq_visits!.value, sessions = (await q({ metrics: ["visits"] })).totals.visits!.value;
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: project, event_id: "0b5e7a1c-0000-8000-8000-000000000001", day: today, ts: `${today} 12:00:00`, received_at: `${today} 12:00:00`,
      session_id: 777001, visitor_id: 777001, type: "order", path: "/", route: "/", value_micros: 49_000_000, currency: "EUR", order_ref: "srv-1", distinct_id: "u_42", consented: 1,
      is_bot: 1, bot_name: "Server", channel: "Server", retention_days: 36500, sample_rate: 1 }] });
    try {
      await rebuildDay(ch, project, today, conversions);
      const by = await q({ metrics: ["conversions[purchase]"], dimensions: ["channel"] });
      expect(by.rows.find(r => r.dims.channel === "Server")?.values["conversions[purchase]"]!.value).toBe(1);
      expect((await q({ metrics: ["acq_visits"] })).totals.acq_visits!.value).toBe(visits);
      expect((await q({ metrics: ["visits"] })).totals.visits!.value).toBe(sessions);
    } finally {
      await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String} AND bot_name = 'Server'", query_params: { p: project } });
      await rebuildDay(ch, project, today, conversions);
    }
  });

  it("ROAS and cost per conversion: computed from their parts in the project's currency (E8.8)", async () => {
    const at = `${today} 09:00:00`, eur = { ...ctx, currency: "EUR" };
    await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [{ project_id: project, source: "gads", account_id: "1", day: today, campaign_id: "9", campaign_name: "Brand", ad_group_id: "", ad_group_name: "", keyword_id: "", keyword_text: "", match_type: "",
      spend_micros: 100e6, currency: "EUR", impressions: 1000, clicks: 40, platform_conversions: 0, platform_conversion_value_micros: 0, synced_at: at, retention_days: 36500 }] });
    await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [{ project_id: project, source: "stripe", ref_id: "ch_x", at, day: today, kind: "payment", status: "succeeded", amount_micros: 250e6, currency: "EUR", product: "", session_id: 0, distinct_id: "", landing_route: "", utm_source: "", utm_campaign: "", synced_at: at, retention_days: 36500 }] });
    try {
      const purchases = (await runQuery(ch, { metrics: ["conversions[purchase]"], period: "last_7_days", compare: "none" }, eur)).totals["conversions[purchase]"]!.value!;
      const a = await runQuery(ch, { metrics: ["roas", "cost_per_conversion[purchase]"], period: "last_7_days", compare: "none" }, eur);
      expect(a.totals.roas!.value).toBe(2.5);
      expect(a.totals["cost_per_conversion[purchase]"]!.value).toBeCloseTo(100 / purchases, 3);
      expect(Object.keys(a.totals).sort()).toEqual(["cost_per_conversion[purchase]", "roas"]); // the parts stay out
      expect(a.notes.some(n => /computed from revenue, spend, conversions\[purchase\]/.test(n))).toBe(true);
      await expect(runQuery(ch, { metrics: ["roas"], dimensions: ["channel"], period: "last_7_days" }, eur)).rejects.toThrow(/by day, week, month or weekday only/);
      await expect(runQuery(ch, { metrics: ["cost_per_conversion"], period: "last_7_days" }, eur)).rejects.toThrow(/needs a conversion/);
    } finally { for (const t of ["src_ads_daily", "src_revenue"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } }); }
  });

  it("money in the project's currency: each day's ECB rate, as of the day; a missing rate is said, not guessed (E8.2)", async () => {
    // XBA, an ISO code no shop uses: 1 XBA = 0.5 EUR from well before the period
    const clean = () => ch.command({ query: "ALTER TABLE fx_daily DELETE WHERE currency = 'XBA'", clickhouse_settings: { mutations_sync: "1" } });
    await clean();
    try {
      const raw = cur.reduce((s, v) => s + v.order, 0) / 1e6, spec = { metrics: ["conversion_value[purchase]"], period: "last_7_days" as const, compare: "none" as const, in_project_currency: true };
      const none = await runQuery(ch, spec, { ...ctx, currency: "XBA" });
      expect(none.totals["conversion_value[purchase]"].value).toBe(0);
      expect(none.notes.some(n => /no exchange rate/.test(n))).toBe(true);
      await ch.insert({ table: "fx_daily", format: "JSONEachRow", values: [{ currency: "XBA", day: "2026-01-02", rate_to_eur: 0.5, fetched_at: "2026-01-02 16:00:00" }] });
      const xba = await runQuery(ch, spec, { ...ctx, currency: "XBA" });
      expect(xba.totals["conversion_value[purchase]"].value).toBeCloseTo(raw * 2, 6);
      expect(xba.notes.some(n => /in XBA, converted at the European Central Bank's rate/.test(n))).toBe(true);
      expect(xba.notes.some(n => /no exchange rate/.test(n))).toBe(false);
      const eur = await runQuery(ch, spec, { ...ctx, currency: "EUR" });
      expect(eur.totals["conversion_value[purchase]"].value).toBeCloseTo(raw, 6); // its own currency: as stored
      await expect(runQuery(ch, { metrics: ["visits"], period: "last_7_days", in_project_currency: true }, { ...ctx, currency: "EUR" })).rejects.toThrow(/no money to convert/);
      await expect(runQuery(ch, spec, ctx)).rejects.toThrow(/no currency set/);
    } finally { await clean(); }
  });

  it("where people give up on the form", async () => {
    const a = await runQuery(ch, { metrics: ["field_drop_off"], dimensions: ["field"], filters: [{ dimension: "form", value: "demo" }], period: "last_7_days", compare: "none", limit: 50 }, ctx);
    const want = count(cur.filter(v => v.abandonedAt), v => v.abandonedAt!);
    const got = new Map(a.rows.filter(r => r.dims.field).map(r => [String(r.dims.field), r.values.field_drop_off.value]));
    expect(want.size).toBe(3);
    for (const [f, n] of want) expect(got.get(f)).toBe(n);
    const completion = await runQuery(ch, { metrics: ["form_completion"], period: "last_7_days", compare: "none" }, ctx);
    expect(completion.totals.form_completion.value).toBeCloseTo(cur.filter(v => v.demo).length / cur.filter(v => v.formStarted).length, 6);
  });

  it("speed: LCP p75 by device comes from quantile states", async () => {
    const a = await runQuery(ch, { metrics: ["lcp_p75", "vital_samples"], dimensions: ["device"], period: "last_7_days", compare: "none" }, ctx);
    expect(a.rows.length).toBeGreaterThan(0);
    for (const r of a.rows) {
      const lcp = cur.filter(v => v.device === r.dims.device).map(v => 1000 + v.session % 2000).sort((x, y) => x - y);
      expect(r.values.vital_samples.value).toBe(lcp.length);
      const p75 = lcp[Math.floor(0.75 * (lcp.length - 1))];
      expect(Math.abs(r.values.lcp_p75.value! - p75)).toBeLessThan(80); // a digest, not exact
    }
  });

  it("filters and the paid campaigns", async () => {
    const a = await runQuery(ch, { metrics: ["acq_visits"], dimensions: ["utm_campaign"], filters: [{ dimension: "channel", value: "Paid search" }], period: "last_7_days", compare: "none" }, ctx);
    const want = count(cur.filter(v => v.channel === "Paid search"), v => v.campaign);
    expect(a.rows.length).toBe(2);
    for (const r of a.rows) expect(r.values.acq_visits.value).toBe(want.get(String(r.dims.utm_campaign)));
  });

  it("rebuilding a day gives the same numbers", async () => {
    const before = await runQuery(ch, { metrics: ["acq_visits"], period: "last_7_days" }, ctx);
    await rebuildDay(ch, project, "2026-11-12", conversions);
    const after = await runQuery(ch, { metrics: ["acq_visits"], period: "last_7_days" }, ctx);
    expect(after.totals).toEqual(before.totals);
  });

  it("find_changes splits a change by channel, and the shares add up to the whole", async () => {
    const c = await findChanges(ch, { metric: "acq_visits", period: "last_7_days", dimensions: ["channel", "device"] }, ctx);
    expect(c.total.delta).toBe(cur.length - prev.length);
    const byChannel = c.by_dimension.find(b => b.dimension === "channel")!;
    const want = count(cur, v => v.channel), was = count(prev, v => v.channel);
    for (const x of byChannel.top) expect(x.delta).toBe((want.get(x.value) ?? 0) - (was.get(x.value) ?? 0));
    const deltas = [...new Set([...want.keys(), ...was.keys()])].map(k => (want.get(k) ?? 0) - (was.get(k) ?? 0));
    expect(Math.abs(byChannel.top[0].delta)).toBe(Math.max(...deltas.map(Math.abs)));
    if (c.total.delta) expect(byChannel.top.reduce((s, x) => s + (x.share ?? 0), 0)).toBeCloseTo(1, 6);
  });

  it("find_changes ranks a ratio by impact, not by share", async () => {
    const c = await findChanges(ch, { metric: "acq_bounce_rate", period: "last_7_days", dimensions: ["channel"] }, ctx);
    expect(c.by_dimension[0].top.every(x => x.share === null)).toBe(true);
    expect(c.notes.join(" ")).toMatch(/impact/);
  });

  it("describe_data lists the events the project really sends, and its conversions", async () => {
    const d = await describeData(ch, ctx, { conversions, sources: [] });
    expect(d.events.map(e => e.type)).toEqual(expect.arrayContaining(["pageview", "form", "vital", "order", "leave"]));
    expect(d.events.find(e => e.type === "pageview")!.count).toBe(visits.reduce((n, v) => n + v.pages.length, 0));
    expect(d.conversions.map(c => c.key)).toEqual(["demo", "purchase"]);
    expect(d.metrics.length).toBeGreaterThan(30);
    expect(d.project.kept_from).toBe("2026-10-18");
    // a project whose data starts later than the kept window: kept from where the data starts
    expect((await describeData(ch, { ...ctx, since: "2026-11-05" }, { conversions, sources: [] })).project.kept_from).toBe("2026-11-05");
    expect((await describeData(ch, { ...ctx, since: "2026-01-01" }, { conversions, sources: [] })).project.kept_from).toBe("2026-10-18");
  });

  it("query says where the data starts, for the period or for its comparison", async () => {
    const spec = { metrics: ["acq_visits"], period: "last_7_days" as const };
    const notes = async (since: string) => (await runQuery(ch, spec, { ...ctx, since })).notes;
    expect(await notes("2026-11-12")).toContain("Data starts on 2026-11-12: days before it are empty, not zero.");
    expect(await notes("2026-11-05")).toContain("Data starts on 2026-11-05: the comparison period has days before it, which are empty, not zero.");
    expect((await notes("2026-11-03")).some(n => n.startsWith("Data starts on"))).toBe(false);
  });

  it("get_dashboard: every block answers, from the same numbers as query", async () => {
    const d = await getDashboard(ch, ctx, { period: "last_7_days" }, conversions);
    const visits = d.blocks.referrers.channels as Awaited<ReturnType<typeof runQuery>>;
    expect(visits.totals.acq_visits.value).toBe(cur.length);
    expect(Object.keys(d.blocks)).toEqual(["overview", "pages", "referrers", "countries", "devices", "os", "events", "speed", "ai_traffic", "ai_chain", "conversions", "heard_from"]);
    expect(Object.keys(d.blocks.conversions)).toEqual(["demo", "purchase"]);
    expect(d.blocks.ai_traffic.crawlers).toEqual({ rows: [], state: "not_connected", note: "Not counted: no AI crawler sender has sent hits in the last 7 days, so AI crawlers aren't measured at all (this is not zero). get_tag's crawlers section says how to add one." });
    expect(d.notes).toContain("No AI crawler sender yet, so the AI crawler parts aren't counted: get_tag's crawlers section says how to add one (https://nextanalytica.app/docs/tracking/ai-crawlers).");
    // no crawl rows: every AI visit is ai_referred, with the seed's own conversions and orders
    const ai = cur.filter(v => v.channel === "AI assistants");
    expect(d.blocks.ai_chain).toEqual(AI_CHAIN_ON_REQUEST);
    expect(((await getDashboardDetail(ch, ctx, "ai_chain", { period: "last_7_days" }, conversions)).blocks.ai_chain as AiChain).levels).toEqual([
      { level: "fetched_page", sessions: 0, conversions: 0, revenue: 0 },
      { level: "fetched_site", sessions: 0, conversions: 0, revenue: 0 },
      { level: "ai_referred", sessions: ai.length, conversions: ai.filter(v => v.demo).length + ai.filter(v => v.order).length, revenue: ai.reduce((s, v) => s + v.order, 0) / 1e6 },
    ]);
    const mobile = await getDashboard(ch, ctx, { period: "last_7_days", device: "mobile" }, conversions);
    expect((mobile.blocks.referrers.channels as typeof visits).totals.acq_visits.value).toBe(cur.filter(v => v.device === "mobile").length);

    // ten rows a part, a cursor for the next ten: the same rows query gives, in order
    const pages = d.blocks.pages.pages as typeof visits & { cursor?: string };
    const all = await runQuery(ch, { metrics: ["pageviews", "entries", "exit_rate"], dimensions: ["route"], period: "last_7_days", limit: 50 }, ctx);
    expect(pages.rows.map(r => r.dims.route)).toEqual(all.rows.slice(0, 10).map(r => r.dims.route));
    if (all.rows.length > 10) {
      expect(pages.cursor).toBe("pages.pages:10");
      const next = await getDashboardPage(ch, ctx, pages.cursor!, { period: "last_7_days" });
      expect(next.part).toBe("pages.pages");
      expect((next as { rows: typeof all.rows }).rows.map(r => r.dims.route)).toEqual(all.rows.slice(10, 20).map(r => r.dims.route));
    } else expect(pages.cursor).toBeUndefined();
    await expect(getDashboardPage(ch, ctx, "pages.nope:10")).rejects.toThrow(/isn't a cursor this dashboard gave/);

    // speed: the Real Experience Score per device at p75 to p99, and routes in bands (§7.17)
    const sc = d.blocks.speed.score as unknown as { rows: { device: string; samples: number; score_p75: number; score_p99: number; lcp_p75: number }[] };
    expect(sc.rows.length).toBeGreaterThan(0);
    for (const r of sc.rows) { expect(r.score_p75).toBeGreaterThanOrEqual(0); expect(r.score_p75).toBeLessThanOrEqual(100); expect(r.score_p99).toBeLessThanOrEqual(r.score_p75); }
    const rb = d.blocks.speed.routes_by_band as unknown as { bands: Record<string, number>; rows: { route: string; score: number; band: string }[] };
    expect(Object.keys(rb.bands)).toEqual(["Poor", "Needs improvement", "Great"]);
    expect(rb.rows.map(r => r.score)).toEqual([...rb.rows.map(r => r.score)].sort((a, b) => a - b)); // the worst first

    // a period with nothing in it: every part says so in words
    const none = await getDashboard(ch, ctx, { period: { from: "2026-10-20", to: "2026-10-20" } }, conversions);
    expect(none.blocks.countries.countries).toEqual({ rows: [], note: "No data yet for this period." });
    expect((await getDashboardDetail(ch, ctx, "ai_chain", { period: { from: "2026-10-20", to: "2026-10-20" } }, conversions)).blocks.ai_chain).toEqual({ rows: [], note: "No AI assistant visits, live AI fetches or self-reported AI answers in this period." });
  });

  it("metrics from different tables in one ask are joined on their dimensions", async () => {
    const a = await runQuery(ch, { metrics: ["acq_visits", "conversions[demo]"], dimensions: ["channel"], period: "last_7_days", limit: 50, order: [{ metric: "conversions[demo]" }] as never }, ctx);
    const visitsBy = count(cur, v => v.channel), demosBy = count(cur.filter(v => v.demo), v => v.channel);
    for (const r of a.rows) {
      expect(r.values.acq_visits.value).toBe(visitsBy.get(String(r.dims.channel)));
      expect(r.values["conversions[demo]"]?.value ?? 0).toBe(demosBy.get(String(r.dims.channel)) ?? 0);
    }
    expect(a.totals.acq_visits.value).toBe(cur.length);
    expect(a.rows[0].values["conversions[demo]"].value).toBe(Math.max(...demosBy.values())); // ordered by the asked metric
    const t = await runQuery(ch, { metrics: ["visits", "pageviews"], period: "last_7_days" }, ctx);
    expect(t.totals.visits.value).toBe(cur.length);
    expect(t.totals.pageviews.value).toBe(cur.reduce((n, v) => n + v.pages.length, 0));
  });
});
