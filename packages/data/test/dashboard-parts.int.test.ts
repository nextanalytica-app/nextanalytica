/**
 * get_dashboard when a part can't be read (a query that fails or runs out of memory or time): that part is its own
 * "unavailable" block and every other part answers. The person's wrong period still fails the call, and so does a
 * database that answers nothing.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { getDashboard, rebuildDay, SpecError, UNAVAILABLE, type ProjectContext } from "../src/index.ts";

const run = `${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const project = `it_parts_${run}`;
const TODAY = new Date().toISOString().slice(0, 10);
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const ctx: ProjectContext = { projectId: project, today: TODAY, keepDays: 30, conversions: [] };
// a person's page view on each of the last three days
const view = (n: number) => ({ project_id: project, event_id: randomUUID(), day: ago(n), ts: `${ago(n)} 12:00:00`, received_at: `${ago(n)} 12:00:00`, type: "pageview", is_bot: 0,
  bot_name: "", hostname: "clinic.example", path: "/", route: "/", session_id: 100 + n, visitor_id: 100 + n, pageview_id: 100 + n, retention_days: 36500, sample_rate: 1 });
const MEMORY = "Code: 241. DB::Exception: Memory limit (for query) exceeded";
const FAILED = ["overview.totals", "overview.by_day", "countries.cities", "devices.browsers", "os.os"];

let ch: ClickHouseClient;
/** The same client, with the queries `fail` matches refused. */
const spy = (fail: RegExp, message = MEMORY) => Object.assign(Object.create(ch), {
  query: (o: Parameters<ClickHouseClient["query"]>[0]) => (fail.test(o.query) ? Promise.reject(new Error(message)) : ch.query(o)),
}) as ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: [0, 1, 2].map(view), format: "JSONEachRow" });
  for (const n of [0, 1, 2]) await rebuildDay(ch, project, ago(n), []);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

describe("get_dashboard: a part that can't be read", () => {
  it("a part that fails leaves its own note and every other part answers", async () => {
    const failed: [string, unknown][] = [];
    const d = await getDashboard(spy(/FROM sessions/), ctx, {}, [], undefined, undefined, (part, e) => failed.push([part, e]));
    const b = d.blocks as Record<string, Record<string, { rows: unknown[] }>>;
    expect(b.overview!.totals).toEqual(UNAVAILABLE);
    expect(b.overview!.by_day).toEqual(UNAVAILABLE);
    expect(b.countries!.cities).toEqual(UNAVAILABLE);
    expect(b.devices!.browsers).toEqual(UNAVAILABLE);
    expect(b.os!.os).toEqual(UNAVAILABLE);
    expect(b.pages!.pages!.rows.length).toBeGreaterThan(0);
    expect(b.referrers!.channels!.rows.length).toBeGreaterThan(0);
    expect(Object.keys(d.blocks)).toEqual(["overview", "pages", "referrers", "countries", "devices", "os", "events", "speed", "ai_traffic", "ai_chain", "conversions", "heard_from"]);
    expect(failed.map(([part]) => part)).toEqual(FAILED);
    for (const [, e] of failed) expect((e as Error).message).toContain("Code: 241");
  });

  it("onError is optional", async () => {
    const d = await getDashboard(spy(/FROM sessions/), ctx, {}, []);
    expect(d.blocks.overview!.totals).toEqual(UNAVAILABLE);
    expect(d.blocks.pages!.pages!.rows.length).toBeGreaterThan(0);
  });

  it("no status when the totals can't be read", async () => {
    const d = await getDashboard(spy(/FROM sessions/), ctx, {}, [], { liveDay: ago(3) });
    expect("status" in d).toBe(false);
    expect(d.notes.join(" ")).not.toContain("Nothing is counted in this period yet");
  });

  // by_day alone asks for 50 rows (LIMIT 51 with the one more it reads to know there are more)
  it("only the visits by day fail, with the tag live in the period: no zero rows, the note says so", async () => {
    const d = await getDashboard(spy(/LIMIT 51$/m), ctx, {}, [], { liveDay: ago(3) });
    expect(d.blocks.overview!.by_day).toEqual(UNAVAILABLE);
    expect(d.blocks.overview!.totals).not.toEqual(UNAVAILABLE);
  });

  // the scores read r_vitals_daily through the merged quantiles; the speed block's query parts read it too and must still answer
  it("a failing vitals read leaves both speed parts unavailable", async () => {
    const d = await getDashboard(spy(/quantilesTDigestMerge\(0\.5, 0\.75, 0\.9, 0\.95, 0\.99\)/), ctx, {}, []);
    expect(d.blocks.speed!.score).toEqual(UNAVAILABLE);
    expect(d.blocks.speed!.routes_by_band).toEqual(UNAVAILABLE);
    // the two vitals reads of the scores only: the speed block's query parts answer
    expect(d.blocks.speed!.overall).not.toEqual(UNAVAILABLE);
  });

  it("a period outside the kept days still fails the call", async () => {
    const seen: string[] = [];
    await expect(getDashboard(ch, ctx, { period: { from: ago(400), to: ago(399) } }, [], undefined, undefined, part => seen.push(part))).rejects.toThrow(SpecError);
    await expect(getDashboard(ch, ctx, { period: { from: ago(400), to: ago(399) } }, [])).rejects.toThrow(/keeps 30 days/);
    expect(seen).toEqual([]);
  });

  it("when every part fails the call fails", async () => {
    await expect(getDashboard(spy(/./, "connect ECONNREFUSED"), ctx, {}, [])).rejects.toThrow("connect ECONNREFUSED");
  });
});
