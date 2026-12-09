/**
 * Asking about old periods (history import): GA4 and Search Console metrics reach back as far as their imported
 * history, on the local ClickHouse; our own visits and events keep the project's kept days.
 */
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { describeData, findChanges, runQuery, seoRows, SpecError, type ProjectContext } from "../src/index.ts";

const project = `ith_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const today = "2026-11-16";
const done = { from: "2024-01-01", importing: false };
const ctx: ProjectContext = {
  projectId: project, today, keepDays: 30, conversions: [],
  sourceReach: { analytics: done, analytics_pages: done, analytics_geo: done, search: { from: "2025-07-20", importing: false } },
};
const importing: ProjectContext = { ...ctx, sourceReach: { analytics: { from: "2025-09-01", importing: true }, search: { from: "2025-09-01", importing: true } } };
const LONG = 36_500, synced_at = "2026-11-16 00:00:00";
const TABLES = ["src_analytics_daily", "src_analytics_pages_daily", "src_analytics_geo_daily", "src_search_daily"];
let ch: ClickHouseClient;

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => { const t = new Date(from + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + i); return t.toISOString().slice(0, 10); });
// October 2025: 10 sessions a day from google / organic, 5 from (direct); October 2026: 20 and 5; September 2025: 4 and 1
const ga = (day: string, source_medium: string, sessions: number) => ({ project_id: project, day, source_medium, campaign: "(not set)", sessions, key_events: 1, synced_at, retention_days: LONG });
const rows = [
  ...days("2025-09-01", 30).flatMap(d => [ga(d, "google / organic", 4), ga(d, "(direct) / (none)", 1)]),
  ...days("2025-10-01", 31).flatMap(d => [ga(d, "google / organic", 10), ga(d, "(direct) / (none)", 5)]),
  ...days("2026-10-01", 31).flatMap(d => [ga(d, "google / organic", 20), ga(d, "(direct) / (none)", 5)]),
];

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "src_analytics_daily", format: "JSONEachRow", values: rows });
  await ch.insert({ table: "src_analytics_pages_daily", format: "JSONEachRow", values: days("2025-10-01", 31).flatMap(day => [
    { project_id: project, day, page_path: "/", pageviews: 30, entries: 12, synced_at, retention_days: LONG },
    { project_id: project, day, page_path: "/pricing", pageviews: 7, entries: 2, synced_at, retention_days: LONG },
  ]) });
  await ch.insert({ table: "src_analytics_geo_daily", format: "JSONEachRow", values: days("2025-10-01", 31).flatMap(day => [
    { project_id: project, day, country: "DE", device: "desktop", sessions: 9, key_events: 1, synced_at, retention_days: LONG },
    { project_id: project, day, country: "PL", device: "mobile", sessions: 6, key_events: 0, synced_at, retention_days: LONG },
  ]) });
  const q = (day: string, query: string, clicks: number) => ({ project_id: project, day, page: "https://a.io/", query, device: "mobile", country: "DE", clicks, impressions: clicks * 10, position_weighted: clicks * 10 * 4, synced_at, retention_days: LONG });
  await ch.insert({ table: "src_search_daily", format: "JSONEachRow", values: [q("2025-12-01", "old query", 50), q("2026-11-10", "new query", 20)] });
});
afterAll(async () => {
  for (const t of TABLES) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as SpecError; } throw new Error("no error"); };
const lastOctober = { from: "2025-10-01", to: "2025-10-31" };

describe("source metrics reach their imported history", () => {
  it("ga4_sessions for last year's October", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], period: lastOctober, compare: "none" }, ctx);
    expect(a.totals.ga4_sessions.value).toBe(31 * 15);
    expect(a.notes.join(" ")).not.toMatch(/still arriving/);
  });

  it("visits for last year are refused as before", async () => {
    const e = await fails(runQuery(ch, { metrics: ["visits"], period: lastOctober, compare: "none" }, ctx));
    expect(e.message).toBe("This project keeps 30 days (from 2026-10-18); the period needs data from 2025-10-01.");
  });

  it("mixing own and source metrics over an old period is refused with its own sentence", async () => {
    const e = await fails(runQuery(ch, { metrics: ["visits", "ga4_sessions"], period: lastOctober, compare: "none" }, ctx));
    expect(e).toBeInstanceOf(SpecError);
    expect(e.message).toBe("Your own visits and events are kept 30 days; ask for the source's numbers separately for older periods.");
  });

  it("same_period_last_year compares with the year before", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["source_medium"], period: { from: "2026-10-01", to: "2026-10-31" }, compare: "same_period_last_year" }, ctx);
    expect(a.compare).toEqual(lastOctober);
    expect(a.totals.ga4_sessions).toEqual({ value: 31 * 25, previous: 31 * 15, change: (31 * 25 - 31 * 15) / (31 * 15) });
    expect(a.rows.find(r => r.dims.source_medium === "google / organic")!.values.ga4_sessions).toMatchObject({ value: 620, previous: 310 });
    // our own metrics: a year ago is past the kept days
    const e = await fails(runQuery(ch, { metrics: ["visits"], period: "last_7_days", compare: "same_period_last_year" }, ctx));
    expect(e.message).toMatch(/^This project keeps 30 days/);
  });

  it("a period before the history is refused with where the history starts", async () => {
    const e = await fails(runQuery(ch, { metrics: ["ga4_sessions"], period: { from: "2023-06-01", to: "2023-06-30" }, compare: "none" }, ctx));
    expect(e.message).toMatch(/2024-01-01/);
  });

  it("GA4 sessions by country and device, page views by page", async () => {
    const g = await runQuery(ch, { metrics: ["ga4_geo_sessions", "ga4_geo_key_events"], dimensions: ["country", "device"], period: lastOctober, compare: "none" }, ctx);
    expect(g.rows.map(r => [r.dims.country, r.dims.device, r.values.ga4_geo_sessions.value, r.values.ga4_geo_key_events.value])).toEqual([["DE", "desktop", 279, 31], ["PL", "mobile", 186, 0]]);
    const p = await runQuery(ch, { metrics: ["ga4_pageviews", "ga4_entries"], dimensions: ["ga4_page"], period: lastOctober, compare: "none" }, ctx);
    expect(p.rows.map(r => [r.dims.ga4_page, r.values.ga4_pageviews.value, r.values.ga4_entries.value])).toEqual([["/", 930, 372], ["/pricing", 217, 62]]);
  });

  it("find_changes on a source metric over an old window, against the period before or the year before", async () => {
    const c = await findChanges(ch, { metric: "ga4_sessions", period: lastOctober }, ctx);
    expect(c.total).toMatchObject({ current: 465, previous: 150 }); // 2025-08-31 has none; September 30 × 5
    expect(c.by_dimension.map(b => b.dimension)).toContain("source_medium");
    const y = await findChanges(ch, { metric: "ga4_sessions", period: { from: "2026-10-01", to: "2026-10-31" }, compare: "same_period_last_year" }, ctx);
    expect(y.compare).toEqual(lastOctober);
    expect(y.total).toMatchObject({ current: 775, previous: 465 });
    expect(y.biggest).toContainEqual(expect.objectContaining({ dimension: "source_medium", value: "google / organic", delta: 310 }));
  });

  it("seo_queries over twelve months with Search Console history; without it, the kept days", async () => {
    const a = await seoRows(ch, ctx, "query", { period: { from: "2025-11-17", to: today }, min_impressions: 0 });
    expect(a.rows.map(r => r.query)).toEqual(["old query", "new query"]);
    await expect(seoRows(ch, { ...ctx, sourceReach: {} }, "query", { period: { from: "2025-11-17", to: today } })).rejects.toThrow(/keeps 30 days/);
  });

  it("while importing, answers say history is still arriving", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], period: lastOctober, compare: "none" }, importing);
    expect(a.notes).toContain("History still arriving: imported back to 2025-09-01 so far.");
    const s = await seoRows(ch, importing, "query", { period: { from: "2025-12-01", to: "2025-12-31" }, min_impressions: 0 });
    expect(s.notes).toContain("History still arriving: imported back to 2025-09-01 so far.");
    const e = await fails(runQuery(ch, { metrics: ["ga4_sessions"], period: { from: "2025-06-01", to: "2025-06-30" }, compare: "none" }, importing));
    expect(`${e.message} ${e.hint}`).toMatch(/still arriving/);
  });

  it("describe_data lists each source's reach and state", async () => {
    const d = await describeData(ch, importing, { conversions: [], sources: [
      { kind: "ga4", status: "connected", last_success_at: null, last_complete_day: null, history: { state: "importing", from: "2025-09-01", target: "2021-03-14" } },
      { kind: "gsc", status: "connected", last_success_at: null, last_complete_day: null, history: { state: "done", from: "2025-07-20", target: "2025-07-20" } },
    ] });
    expect(d.sources[0]!.history).toEqual({ state: "importing", from: "2025-09-01", target: "2021-03-14" });
    expect(d.project.history).toMatch(/GA4 back to 2025-09-01 so far/);
    expect(d.notes.join(" ")).toMatch(/ga4_geo_sessions/);
    expect(d.metrics.find(m => m.key === "ga4_pageviews")?.dimensions).toContain("ga4_page");
  });
});

describe("same_period_last_year by date, and a stopped import", () => {
  // every day from 2023-01-01 to today: sessions = day of month + 100 × (year - 2022), so each day's value is its own
  const P2 = `${project}_y`;
  const all = days("2023-01-01", 1416).filter(d => d <= today);
  const val = (d: string) => Number(d.slice(8)) + 100 * (Number(d.slice(0, 4)) - 2022);
  const c2: ProjectContext = { projectId: P2, today, keepDays: 30, conversions: [], sourceReach: { analytics: { from: "2023-01-01", importing: false } } };
  const sum = (from: string, to: string) => all.filter(d => d >= from && d <= to).reduce((s, d) => s + val(d), 0);
  beforeAll(async () => {
    await ch.insert({ table: "src_analytics_daily", format: "JSONEachRow", values: all.map(d => ({ project_id: P2, day: d, source_medium: "google / organic", campaign: "(not set)", sessions: val(d), key_events: 0, synced_at, retention_days: LONG })) });
  });
  afterAll(async () => { await ch.command({ query: "DELETE FROM src_analytics_daily WHERE project_id = {p:String}", query_params: { p: P2 } }); });

  it("twelve months by month: one row a month, last year's same month as previous", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["month"], period: { from: "2025-11-01", to: "2026-10-31" }, compare: "same_period_last_year", order: { metric: "ga4_sessions", dir: "asc" } }, c2);
    expect(a.rows).toHaveLength(12);
    expect(a.more).toBe(false);
    for (const r of a.rows) {
      const m = String(r.dims.month), last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
      const ym = `${Number(m.slice(0, 4)) - 1}${m.slice(4, 8)}`, lastY = new Date(Date.UTC(Number(m.slice(0, 4)) - 1, Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
      expect(r.values.ga4_sessions, m).toMatchObject({ value: sum(m, last), previous: sum(`${ym}01`, lastY) });
    }
  });

  it("eighteen months by month: the two periods overlap, and each month still meets its own month a year before", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["month"], period: { from: "2025-05-01", to: "2026-10-31" }, compare: "same_period_last_year", limit: 50 }, c2);
    expect(a.compare).toEqual({ from: "2024-05-01", to: "2025-10-31" });
    expect(a.rows.map(r => String(r.dims.month)).sort()).toEqual(days("2025-05-01", 549).filter(d => d.endsWith("-01")));
    for (const r of a.rows) {
      const m = String(r.dims.month), y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
      const last = (yy: number) => new Date(Date.UTC(yy, mo, 0)).toISOString().slice(0, 10);
      expect(r.values.ga4_sessions, m).toMatchObject({ value: sum(m, last(y)), previous: sum(`${y - 1}${m.slice(4, 8)}`, last(y - 1)) });
    }
    expect(a.totals.ga4_sessions).toMatchObject({ value: sum("2025-05-01", "2026-10-31"), previous: sum("2024-05-01", "2025-10-31") });
  });

  it("by day across a leap day: each day meets the same date a year before; the leap day has none", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["day"], period: { from: "2024-02-26", to: "2024-03-03" }, compare: "same_period_last_year", limit: 50 }, c2);
    expect(a.compare).toEqual({ from: "2023-02-26", to: "2023-03-04" }); // the same seven days' length, from the same date
    const byDay = Object.fromEntries(a.rows.map(r => [String(r.dims.day), r.values.ga4_sessions]));
    expect(Object.keys(byDay).sort()).toEqual(["2024-02-26", "2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02", "2024-03-03"]);
    expect(byDay["2024-02-28"]).toMatchObject({ value: val("2024-02-28"), previous: val("2023-02-28") });
    expect(byDay["2024-02-29"]).toMatchObject({ value: val("2024-02-29"), previous: 0 });
    expect(byDay["2024-03-03"]).toMatchObject({ value: val("2024-03-03"), previous: val("2023-03-03") });
  });

  it("a whole February by day: the leap day a year before counts on the 28th", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["day"], period: { from: "2025-02-01", to: "2025-02-28" }, compare: "same_period_last_year", limit: 50 }, c2);
    expect(a.rows).toHaveLength(28);
    expect(a.rows.find(r => r.dims.day === "2025-02-28")!.values.ga4_sessions).toMatchObject({ value: val("2025-02-28"), previous: val("2024-02-28") + val("2024-02-29") });
    expect(a.totals.ga4_sessions).toMatchObject({ value: sum("2025-02-01", "2025-02-28"), previous: sum("2024-02-01", "2024-02-29") });
  });

  it("weeks by week: each week meets the week 52 weeks before", async () => {
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], dimensions: ["week"], period: { from: "2026-10-05", to: "2026-11-01" }, compare: "same_period_last_year", limit: 50 }, c2);
    expect(a.rows.map(r => String(r.dims.week)).sort()).toEqual(["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26"]);
    expect(a.rows.find(r => r.dims.week === "2026-10-12")!.values.ga4_sessions).toMatchObject({ value: sum("2026-10-12", "2026-10-18"), previous: sum("2025-10-13", "2025-10-19") });
  });

  it("a stopped import keeps what it reached and says so", async () => {
    const stopped: ProjectContext = { ...c2, sourceReach: { analytics: { from: "2024-06-01", importing: false, stopped: true } } };
    const a = await runQuery(ch, { metrics: ["ga4_sessions"], period: { from: "2024-06-01", to: "2024-06-30" }, compare: "none" }, stopped);
    expect(a.totals.ga4_sessions.value).toBe(sum("2024-06-01", "2024-06-30"));
    expect(a.notes).toContain("History import stopped at 2024-06-01; older days aren't here.");
  });
});
