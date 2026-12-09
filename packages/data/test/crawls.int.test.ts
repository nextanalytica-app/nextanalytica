/**
 * AI crawler hits (`events` rows of type `crawl`) rolled up into `r_crawls_daily` and read through `query` as the
 * `crawls` table: raw rows in, the Rollup job, then the counts the seed implies.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { AI_CHAIN_ON_REQUEST, crawlSenders, describeCatalog, getDashboard, getDashboardPage, rebuildDay, runQuery, type ProjectContext } from "../src/index.ts";
import { makeVisits, toEvents } from "./seed.ts";

const project = `it_crawl_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const D1 = "2026-11-14", D2 = "2026-11-15";
const ctx: ProjectContext = { projectId: project, today: D2, keepDays: 30, conversions: [] };
let ch: ClickHouseClient;
// a project with crawl rows from the last hours (the dashboard reads "now"), and one with none
const live = `${project}_live`, quiet = `${project}_quiet`;
const NOW = new Date(), TODAY = NOW.toISOString().slice(0, 10);
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString().replace("T", " ").replace("Z", "");
const liveRow = (sender: string, min: number, bot = "GPTBot", purpose = "training", route = "/pricing") => ({
  project_id: live, event_id: randomUUID(), day: TODAY, ts: ago(min), received_at: ago(min), type: "crawl", is_bot: 1,
  bot_name: bot, bot_owner: "openai", bot_purpose: purpose, bot_verified: "verified", bot_sender: sender, ai_source: "", route, path: route, status: 200, retention_days: 36500, sample_rate: 1,
});
const liveRows = [
  ...Array.from({ length: 3 }, (_, i) => liveRow("cloudflare", 10 + i)), liveRow("wordpress", 5, "ChatGPT-User", "user_fetch", "/blog/:slug"),
  // a borrowed name: shown with the crawlers, never among the routes assistants fetched for a person
  { ...liveRow("cloudflare", 30, "ChatGPT-User", "user_fetch", "/spoofed"), bot_verified: "unverified" },
  { ...liveRow("next", 1), ts: ago(60 * 24 * 8), received_at: ago(60 * 24 * 8) },
];
const liveCtx: ProjectContext = { projectId: live, today: TODAY, keepDays: 30, conversions: [] };

const hit = (day: string, bot: string, owner: string, purpose: string, verified: string, route: string, status: number, n = 1) =>
  Array.from({ length: n }, () => ({
    project_id: project, event_id: randomUUID(), day, ts: `${day} 12:00:00`, received_at: `${day} 12:00:00`, type: "crawl", is_bot: 1,
    bot_name: bot, bot_owner: owner, bot_purpose: purpose, bot_verified: verified, bot_sender: "cloudflare", ai_source: "", route, path: route, status, retention_days: 36500, sample_rate: 1,
  }));

const crawls = [
  ...hit(D1, "GPTBot", "openai", "training", "verified", "/pricing", 200, 3),
  ...hit(D1, "GPTBot", "openai", "training", "unverified", "/pricing", 404, 2),
  ...hit(D1, "ChatGPT-User", "openai", "user_fetch", "verified", "/blog/:slug", 200, 4),
  ...hit(D2, "GPTBot", "openai", "training", "verified", "/blog/:slug", 200, 1),
  ...hit(D2, "ClaudeBot", "anthropic", "training", "unknown", "/pricing", 503, 2),
];
// one hit per status class, and the ones that read as unknown
const classes = [200, 301, 404, 500, 0, 199, 600];
const classRows = classes.flatMap(s => hit(D2, "PerplexityBot", "perplexity", "search", "verified", `/s${s}`, s));

const visits = makeVisits([D1, D2], 20);
const rollup = async () => { for (const d of [D1, D2]) await rebuildDay(ch, project, d, []); };
const q = (spec: object) => runQuery(ch, { period: { from: D1, to: D2 }, compare: "none", limit: 50, ...spec } as never, ctx);

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: [...toEvents(project, visits), ...crawls, ...classRows], format: "JSONEachRow" });
  await rollup();
  await ch.insert({ table: "events", values: liveRows, format: "JSONEachRow" });
  await rebuildDay(ch, live, TODAY, []);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id IN ({p:String}, {l:String}, {q:String})`, query_params: { p: project, l: live, q: quiet } });
  await ch.close();
});

describe("crawls", () => {
  it("hits and distinct routes by bot and verification, from the seeded crawl rows", async () => {
    const a = await q({ metrics: ["crawl_hits", "crawl_routes"], dimensions: ["bot_name", "bot_verified"], filters: [{ dimension: "bot_name", op: "in", value: ["GPTBot", "ChatGPT-User", "ClaudeBot"] }] });
    const got = Object.fromEntries(a.rows.map(r => [`${r.dims.bot_name}/${r.dims.bot_verified}`, [r.values.crawl_hits.value, r.values.crawl_routes.value]]));
    expect(got).toEqual({ "GPTBot/verified": [4, 2], "GPTBot/unverified": [2, 1], "ChatGPT-User/verified": [4, 1], "ClaudeBot/unknown": [2, 1] });
    expect(a.notes.join(" ")).toContain("verified means the IP is in the bot owner's published ranges");
  });

  it("status_class: 2xx, 3xx, 4xx, 5xx, and unknown for 0 or outside 200-599", async () => {
    const a = await q({ metrics: ["crawl_hits"], dimensions: ["status_class"], filters: [{ dimension: "bot_name", value: "PerplexityBot" }] });
    expect(Object.fromEntries(a.rows.map(r => [r.dims.status_class, r.values.crawl_hits.value]))).toEqual({ "2xx": 1, "3xx": 1, "4xx": 1, "5xx": 1, unknown: 3 });
  });

  it("owner, purpose, sender and route dimensions answer, and a day is one day", async () => {
    const a = await q({ metrics: ["crawl_hits"], dimensions: ["bot_owner", "bot_purpose", "bot_sender"], filters: [{ dimension: "bot_owner", value: "openai" }] });
    expect(a.rows.map(r => [r.dims.bot_purpose, r.values.crawl_hits.value]).sort()).toEqual([["training", 6], ["user_fetch", 4]]);
    const one = await runQuery(ch, { metrics: ["crawl_hits"], dimensions: ["route"], period: { from: D2, to: D2 }, compare: "none", filters: [{ dimension: "bot_name", value: "GPTBot" }] }, ctx);
    expect(one.rows.map(r => [r.dims.route, r.values.crawl_hits.value])).toEqual([["/blog/:slug", 1]]);
  });

  it("a second rebuild of the same days does not double the counts", async () => {
    const before = (await q({ metrics: ["crawl_hits"] })).totals.crawl_hits.value;
    expect(before).toBe(crawls.length + classRows.length);
    await rollup();
    expect((await q({ metrics: ["crawl_hits"] })).totals.crawl_hits.value).toBe(before);
  });

  it("crawl rows don't touch the page or acquisition rollups", async () => {
    const a = await q({ metrics: ["pageviews", "acq_visits"] });
    expect(a.totals.pageviews.value).toBe(visits.reduce((s, v) => s + v.pages.length, 0));
    expect(a.totals.acq_visits.value).toBe(visits.length);
  });

  it("describe_data lists the metrics and dimensions, without the backlog phrase", () => {
    const c = describeCatalog();
    const hits = c.metrics.find(m => m.key === "crawl_hits")!;
    expect(hits.definition).toBe("Requests by AI crawlers, from the sites' own servers.");
    expect(hits.dimensions).toEqual(expect.arrayContaining(["bot_name", "bot_owner", "bot_purpose", "bot_verified", "bot_sender", "status_class", "ai_source", "route", "day"]));
    expect(c.metrics.find(m => m.key === "crawl_routes")!.definition).toBe("Distinct pages AI crawlers read.");
    expect(c.dimensions.find(d => d.key === "bot_purpose")!.definition).toBe("user_fetch: a person asked the assistant a moment ago; search: indexing for answers; training: collecting data to train models.");
  });

  it("crawlSenders: one entry per sender seen in the last 7 days, with its count and latest time", async () => {
    const got = await crawlSenders(ch, live, NOW);
    expect(got).toEqual([
      { sender: "cloudflare", hits_7d: 4, last_at: new Date(NOW.getTime() - 10 * 60_000).toISOString() },
      { sender: "wordpress", hits_7d: 1, last_at: new Date(NOW.getTime() - 5 * 60_000).toISOString() },
    ]);
    expect(await crawlSenders(ch, quiet, NOW)).toEqual([]);
  });

  it("get_dashboard: the crawlers part has rows and the note names the senders", async () => {
    const d = await getDashboard(ch, liveCtx, {}, []);
    const part = d.blocks.ai_traffic!.crawlers!;
    expect(part.rows.length).toBeGreaterThan(0);
    expect(d.blocks.ai_traffic!.crawled_routes!.rows.map(r => String((r as unknown as { dims: Record<string, unknown> }).dims.route))).toEqual(["/blog/:slug"]);
    // the response classes the crawlers got: every seeded hit answered 200
    expect(d.blocks.ai_traffic!.crawl_status!.rows.map(r => String((r as unknown as { dims: Record<string, unknown> }).dims.status_class))).toEqual(["2xx"]);
    const notes = d.notes.join(" ");
    expect(notes).toMatch(/AI crawler hits come from: (cloudflare, wordpress|wordpress, cloudflare)\./);
    expect(notes).not.toContain("AI crawlers are not counted");
    expect((await getDashboardPage(ch, liveCtx, "ai_traffic.crawlers:0")).part).toBe("ai_traffic.crawlers");
  });

  it("get_dashboard: no sender marks the crawler parts not counted, never empty, and points to get_tag", async () => {
    const d = await getDashboard(ch, { ...liveCtx, projectId: quiet }, {}, []);
    for (const part of ["crawlers", "crawled_routes", "crawl_status"]) expect(d.blocks.ai_traffic![part]).toEqual({ rows: [], state: "not_connected", note: "Not counted: no AI crawler sender has sent hits in the last 7 days, so AI crawlers aren't measured at all (this is not zero). get_tag's crawlers section says how to add one." });
    expect(d.blocks.ai_chain).toEqual(AI_CHAIN_ON_REQUEST);
    expect(d.notes).toContain("No AI crawler sender yet, so the AI crawler parts aren't counted: get_tag's crawlers section says how to add one (https://nextanalytica.app/docs/tracking/ai-crawlers).");
  });
});
