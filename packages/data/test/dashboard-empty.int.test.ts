/**
 * get_dashboard on a period with no visits: a project whose tag is live but only an automated browser came (an agent
 * checking the tag), and one whose tag hasn't been seen. Raw rows in, the Rollup job, then the dashboard.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { getDashboard, rebuildDay, runQuery, type Answer, type ProjectContext } from "../src/index.ts";

const run = `${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const collecting = `it_empty_live_${run}`, waiting = `it_empty_wait_${run}`, busy = `it_busy_${run}`, long = `it_long_${run}`;
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const ctx = (projectId: string): ProjectContext => ({ projectId, today: TODAY, keepDays: 30, conversions: [] });
const at = new Date().toISOString().replace("T", " ").replace("Z", "");
// an agent's headless browser opening the page to check the tag: a bot, never a visit
const botView = () => ({ project_id: collecting, event_id: randomUUID(), day: TODAY, ts: at, received_at: at, type: "pageview", is_bot: 1,
  bot_name: "Headless Chrome", hostname: "clinic.example", path: "/", route: "/", session_id: 7, visitor_id: 7, pageview_id: 7, retention_days: 36500, sample_rate: 1 });
// a person's page view on each of the last twelve days, for the visits by day of a busy month
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const personView = (n: number) => ({ ...botView(), project_id: busy, day: ago(n), ts: `${ago(n)} 12:00:00`, received_at: `${ago(n)} 12:00:00`,
  is_bot: 0, bot_name: "", session_id: 100 + n, visitor_id: 100 + n, pageview_id: 100 + n });
// sixty days with visits, (n % 4) + 1 on the day n days ago: every day of 30 days and of the 30 before has some
const longViews = Array.from({ length: 60 }, (_, n) => Array.from({ length: (n % 4) + 1 }, (_, k) => {
  const id = 10_000 + n * 10 + k;
  return { ...personView(n), project_id: long, session_id: id, visitor_id: id, pageview_id: id };
})).flat();
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: [botView(), botView()], format: "JSONEachRow" });
  await rebuildDay(ch, collecting, TODAY, []);
  await ch.insert({ table: "events", values: Array.from({ length: 12 }, (_, n) => personView(n)), format: "JSONEachRow" });
  for (let n = 0; n < 12; n++) await rebuildDay(ch, busy, ago(n), []);
  await ch.insert({ table: "events", values: longViews, format: "JSONEachRow" });
  for (let n = 0; n < 60; n++) await rebuildDay(ch, long, ago(n), []);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id IN ({a:String}, {b:String}, {c:String}, {d:String})`, query_params: { a: collecting, b: waiting, c: busy, d: long } });
  await ch.close();
});

describe("get_dashboard: a period with no visits", () => {
  it("tag live, only an automated browser: collecting, 0 visits, a flat line from the tag's first day, the bot hits named", async () => {
    const d = await getDashboard(ch, ctx(collecting), {}, [], { liveDay: YESTERDAY });
    expect(d.status).toMatchObject({ state: "collecting", tag: `live since ${YESTERDAY}`, counted_visits: 0, uncounted_hits: 2 });
    expect(d.status!.says).toContain("2 hits from automated browsers or bots");
    const days = d.blocks.overview!.by_day!.rows as unknown as { dims: { day: string }; values: { visits: { value: number | null } } }[];
    // every day of the week; before the tag nothing was measured (empty), since then 0
    expect(days).toHaveLength(7);
    expect(days.filter(r => r.values.visits.value !== null).map(r => [r.dims.day, r.values.visits.value])).toEqual([[YESTERDAY, 0], [TODAY, 0]]);
    expect(d.notes.join(" ")).toContain("flat line at 0");
  });

  it("tag not seen: waiting for the tag, no zeros by day", async () => {
    const d = await getDashboard(ch, ctx(waiting), {}, [], { liveDay: null });
    expect(d.status).toMatchObject({ state: "waiting_for_tag", counted_visits: null });
    expect(d.blocks.overview!.by_day).toEqual({ rows: [], note: "No data yet for this period." });
  });

  it("a busy month: every day with visits comes back by day, not the ten busiest, and none is filled as 0", async () => {
    const d = await getDashboard(ch, { ...ctx(busy), keepDays: 400 }, { period: "last_30_days" }, [], { liveDay: ago(40) });
    const days = d.blocks.overview!.by_day!.rows as unknown as { dims: { day: string }; values: { visits: { value: number } } }[];
    expect(days.filter(r => r.values.visits.value > 0)).toHaveLength(12);
    expect(days.length).toBeGreaterThanOrEqual(30);
  });

  it("30 days with visits in both periods: every day's previous is that weekday's visits in the period before", async () => {
    const d = await getDashboard(ch, { ...ctx(long), keepDays: 400 }, { period: "last_30_days" }, [], { liveDay: ago(70) });
    const compare = (d.blocks.overview!.totals as Answer).compare!;
    const prev = await runQuery(ch, { metrics: ["visits"], dimensions: ["day"], period: compare, compare: "none", limit: 50 }, { ...ctx(long), keepDays: 400 });
    const before = new Map(prev.rows.map(r => [r.dims.day, r.values.visits!.value]));
    const days = d.blocks.overview!.by_day!.rows as unknown as { dims: { day: string }; values: { visits: { previous: number | null } } }[];
    expect(days).toHaveLength(30);
    const shift = (n: number) => new Date(Date.parse(`${compare.from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    expect(days.map(r => r.values.visits.previous)).toEqual(days.map((_, i) => before.get(shift(i))));
    expect(days.every(r => (r.values.visits.previous ?? 0) > 0)).toBe(true);
  });

  it("60 days with visits: by_day says more and is left raw, no day filled as 0", async () => {
    const d = await getDashboard(ch, { ...ctx(long), keepDays: 400 }, { period: { last_days: 60 } }, [], { liveDay: ago(70) });
    const byDay = d.blocks.overview!.by_day as Answer;
    expect(byDay.more).toBe(true);
    expect(byDay.rows.length).toBeLessThanOrEqual(50);
    // none filled by the series: every row is a day the query counted visits on
    expect(byDay.rows.filter(r => (r.values.visits!.value ?? 0) > 0)).toHaveLength(byDay.rows.length);
  });

  it("one device with no visits: no status (the site may have visits on the others)", async () => {
    const d = await getDashboard(ch, ctx(collecting), { device: "mobile" }, [], { liveDay: YESTERDAY });
    expect("status" in d).toBe(false);
  });

  it("without the tag's state (an older caller): no status, as before", async () => {
    const d = await getDashboard(ch, ctx(waiting), {}, []);
    expect("status" in d).toBe(false);
  });
});
