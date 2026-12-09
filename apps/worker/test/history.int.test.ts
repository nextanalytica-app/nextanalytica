/**
 * The history backfill (GA4 and Search Console) against a faked Google, the real Postgres and ClickHouse: newest
 * first in month (GA4) or 7-day (Search Console) chunks, resumable, quota-aware, and never mixing two properties.
 */
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { putSecret } from "@nextanalytica/db/secrets";
import { scoped } from "@nextanalytica/db/scope";
import { DevMailer } from "@nextanalytica/auth";
import { HISTORY_LIMITS, historySources, historyStep } from "../src/sources/history.ts";
import { handlers, SCHEDULES } from "../src/schedule.ts";
import type { JobQueue } from "@nextanalytica/db/jobs";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_history_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let db: pg.Pool, sync: pg.Pool, api: pg.Pool, scheduler: pg.Pool, ch: ClickHouseClient;
const master = Buffer.alloc(32, 7), base = "https://vendor.example", now = new Date("2026-11-20T12:00:00Z");

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "regional");
  db = new pg.Pool({ connectionString: url });
  sync = new pg.Pool({ connectionString: url, options: "-c role=sync" });
  api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
  scheduler = new pg.Pool({ connectionString: url, options: "-c role=scheduler" });
  // the teardown drops the database WITH (FORCE): an idle client a pool still holds (a step cut at 90 seconds can still be
  // finishing) is terminated then, and a pool with no error listener turns that into an unhandled error that fails the run
  for (const p of [db, sync, api, scheduler]) p.on("error", () => {});
  ch = createClient({ url: STACK.clickhouse.replace("//na:", "//na_worker:") });
});
afterAll(async () => {
  await db?.end(); await sync?.end(); await api?.end(); await scheduler?.end(); await ch?.close();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await dropDatabase(admin, DB); await admin.end();
});

const project = async () => {
  const id = randomUUID();
  await db.query("INSERT INTO project (id, name, domain, tz, currency, pixel_key) VALUES ($1, $2, $2, 'Europe/Kyiv', 'EUR', $3)", [id, `${id.slice(0, 8)}.io`, `na_${id.slice(0, 12)}`]);
  return id;
};
const source = async (p: string, kind: "ga4" | "gsc", choice: string | null, history: Record<string, unknown> = { history_status: "pending" }, id = randomUUID()) => {
  const ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
  await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by, choice) VALUES ($1, $2, $3, $7, 'connected', $4, $5, $6)", [id, p, kind, ref, randomUUID(), choice, `google-${id.slice(0, 8)}`]);
  const keys = Object.keys(history);
  if (keys.length) await db.query(`UPDATE source SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...Object.values(history)]);
  return id;
};
const state = async (id: string) => (await db.query(
  "SELECT history_status AS status, history_target::text AS target, history_reached::text AS reached, history_error AS error, history_next_at AS next_at, history_choice AS choice FROM source WHERE id = $1", [id])).rows[0];
const dayList = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

type Report = { property: string; from: string; to: string; dims: string[] };
/**
 * A faked Google: GA4 answers one row a day for each report (marked with the property's number), Search Console one
 * row a day; `on` may answer a request first (an error, a quota) or do something meanwhile. GA4's `propertyQuota` is
 * as Google gives it: `consumed` is what this one request cost, `remaining` what the property has left in the hour and
 * the day (from `tokens`, by default a fresh standard property: 40,000 an hour, 200,000 a day, 10 a request) and, with
 * `project`, what our app has left of its own hourly share of the property (tokens per project per property per hour).
 */
const google = (p: string, o: { created?: Record<string, string>; tokens?: { hour: number; day: number; cost: number; project?: number }; on?: (r: Report, init: RequestInit) => Response | undefined | Promise<Response | undefined> } = {}) => {
  const reports: Report[] = [], searched: string[] = [];
  const left = { ...(o.tokens ?? { hour: 40_000, day: 200_000, cost: 10 }) };
  const domain = `${p.slice(0, 8)}.io`;
  const http = (async (u: string, init: RequestInit = {}) => {
    const { pathname } = new URL(u);
    if (pathname === "/token") return Response.json({ access_token: "ya29.x", expires_in: 3600 });
    if (pathname === "/v1beta/accountSummaries") return Response.json({ accountSummaries: [{ propertySummaries: [{ property: "properties/1", displayName: "Old" }, { property: "properties/2", displayName: "New" }] }] });
    if (pathname.endsWith("/dataStreams")) return Response.json({ dataStreams: [{ webStreamData: { defaultUri: `https://${domain}` } }] });
    const prop = /^\/v1beta\/(properties\/\d+)(:runReport)?$/.exec(pathname);
    if (prop && !prop[2]) return Response.json({ createTime: o.created?.[prop[1]!] ?? "2026-07-10T09:00:00Z" });
    if (prop) {
      const b = JSON.parse(String(init.body));
      const to = b.dateRanges[0].endDate === "today" ? "2026-11-20" : b.dateRanges[0].endDate;
      const r: Report = { property: prop[1]!, from: b.dateRanges[0].startDate, to, dims: b.dimensions.map((d: { name: string }) => d.name) };
      reports.push(r);
      const early = await o.on?.(r, init);
      if (early) return early;
      const n = r.property.split("/")[1]!, dims = r.dims.slice(1).join(",");
      const rows = dayList(r.from, r.to).map(d => {
        const ymd = d.replace(/-/g, "");
        if (dims === "pagePath") return { dimensionValues: [{ value: ymd }, { value: `/p${n}` }], metricValues: [{ value: "3" }] };
        if (dims === "landingPage") return { dimensionValues: [{ value: ymd }, { value: `/p${n}` }], metricValues: [{ value: "1" }] };
        if (dims === "countryId,deviceCategory") return { dimensionValues: [{ value: ymd }, { value: "US" }, { value: `d${n}` }], metricValues: [{ value: "2" }, { value: "1" }] };
        return { dimensionValues: [{ value: ymd }, { value: `p${n} / organic` }, { value: "(not set)" }], metricValues: [{ value: "5" }, { value: "1" }] };
      });
      left.hour -= left.cost; left.day -= left.cost;
      if (left.project !== undefined) left.project -= left.cost;
      return Response.json({ rowCount: rows.length, rows, propertyQuota: { tokensPerHour: { consumed: left.cost, remaining: left.hour }, tokensPerDay: { consumed: left.cost, remaining: left.day },
        ...(left.project !== undefined ? { tokensPerProjectPerHour: { consumed: left.cost, remaining: left.project } } : {}) } });
    }
    if (pathname.endsWith("/searchAnalytics/query")) {
      const b = JSON.parse(String(init.body));
      searched.push(b.startDate);
      const early = await o.on?.({ property: "gsc", from: b.startDate, to: b.endDate, dims: b.dimensions }, init);
      if (early) return early;
      return Response.json({ rows: [{ keys: [b.startDate, `https://${domain}/`, "q", "MOBILE", "usa"], clicks: 1, impressions: 10, position: 3 }] });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return { http, reports, searched, deps: { sync, ch, master, http, now, bases: { ga4: base, gsc: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } } };
};
/** The daily report's ranges asked, one per step. */
const chunks = (reports: Report[]) => reports.filter(r => r.dims.includes("sessionSourceMedium")).map(r => [r.from, r.to]);
const counts = async (table: string, p: string) => (await (await ch.query({
  query: `SELECT count() AS rows, uniqExact(day) AS days, toString(min(day)) AS first, toString(max(day)) AS last, groupUniqArray(retention_days) AS kept FROM ${table} FINAL WHERE project_id = {p:String}`,
  query_params: { p }, format: "JSONEachRow" })).json<{ rows: number; days: number; first: string; last: string; kept: number[] }>())[0]!;
const raw = async (table: string, p: string) => Number((await (await ch.query({ query: `SELECT count() AS n FROM ${table} WHERE project_id = {p:String}`, query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
const GA4 = ["src_analytics_daily", "src_analytics_pages_daily", "src_analytics_geo_daily"];
/** Steps until done or failed; a step that waits moves the clock to when it may go on (`deps.now`). */
const steps = async (deps: Parameters<typeof historyStep>[0], p: string, id: string, max = 100) => {
  const out: { status: string; reached: string | null }[] = [];
  for (let i = 0; i < max; i++) {
    const r = await historyStep(deps, p, id); out.push(r);
    if (r.status === "done" || r.status === "failed") break;
    const at = (await state(id)).next_at as Date | null;
    if (at && at > deps.now!) deps.now = at;
  }
  return out;
};

describe("the GA4 backfill", () => {
  it("walks a calendar month at a time, newest first, from 30 days ago to the property's start, then is done", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2"), g = google(p);
    const out = await steps(g.deps, p, id);
    expect(out).toEqual([{ status: "running", reached: "2026-10-01" }, { status: "running", reached: "2026-09-01" }, { status: "running", reached: "2026-08-01" }, { status: "done", reached: "2026-07-10" }]);
    expect(chunks(g.reports)).toEqual([["2026-10-01", "2026-10-21"], ["2026-09-01", "2026-09-30"], ["2026-08-01", "2026-08-31"], ["2026-07-10", "2026-07-31"]]);
    expect(await state(id)).toEqual({ status: "done", target: "2026-07-10", reached: "2026-07-10", error: null, next_at: null, choice: "properties/2" });
    for (const t of GA4) expect({ t, ...(await counts(t, p)) }).toEqual({ t, rows: 104, days: 104, first: "2026-07-10", last: "2026-10-21", kept: [36500] });
    // done is done: no more requests
    const asked = g.reports.length;
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "done", reached: "2026-07-10" });
    expect(g.reports.length).toBe(asked);
  });

  it("a Google 500 midway writes nothing for that chunk; the next step retries it, with no gap and nothing counted twice", async () => {
    let failed = false;
    const p = await project(), id = await source(p, "ga4", "properties/2");
    // the pages report of the second month fails once, after its daily report was read
    const g = google(p, { on: r => (r.from === "2026-09-01" && r.dims.includes("pagePath") && !failed ? (failed = true, new Response(null, { status: 500 })) : undefined) });
    const out = await steps(g.deps, p, id);
    expect(out.map(o => o.status)).toEqual(["running", "running", "running", "running", "done"]);
    expect(g.deps.now).toEqual(new Date("2026-11-20T13:00:00Z")); // the retry waited an hour
    expect(out[1]).toEqual({ status: "running", reached: "2026-10-01" }); // the failed step kept where it was
    expect(chunks(g.reports)).toEqual([["2026-10-01", "2026-10-21"], ["2026-09-01", "2026-09-30"], ["2026-09-01", "2026-09-30"], ["2026-08-01", "2026-08-31"], ["2026-07-10", "2026-07-31"]]);
    for (const t of GA4) {
      expect({ t, ...(await counts(t, p)) }).toEqual({ t, rows: 104, days: 104, first: "2026-07-10", last: "2026-10-21", kept: [36500] });
      expect({ t, n: await raw(t, p) }).toEqual({ t, n: 104 }); // not even an unmerged duplicate
    }
    expect((await state(id)).error).toBeNull();
  });

  it("three failures in a row: failed, with the reason kept; tried again a day later", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2");
    let broken = true;
    const g = google(p, { on: () => (broken ? new Response(null, { status: 500 }) : undefined) });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: null });
    expect(await state(id)).toMatchObject({ status: "running", error: "1/3: Google Analytics answered 500", next_at: new Date("2026-11-20T13:00:00Z") });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "waiting", reached: null }); // not before the hour
    g.deps.now = new Date("2026-11-20T13:00:00Z");
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: null });
    expect(await state(id)).toMatchObject({ error: "2/3: Google Analytics answered 500", next_at: new Date("2026-11-20T19:00:00Z") }); // the last try 6 hours on
    g.deps.now = new Date("2026-11-20T19:00:00Z");
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "failed", reached: null });
    expect(await state(id)).toMatchObject({ status: "failed", reached: null, error: "3/3: Google Analytics answered 500", next_at: new Date("2026-11-21T19:00:00Z") });
    for (const t of GA4) expect(await raw(t, p)).toBe(0);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "failed", reached: null }); // not before the day
    // a day on: still failing, it waits another day; once Google answers, it goes on as before
    g.deps.now = new Date("2026-11-21T19:00:00Z");
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "failed", reached: null });
    expect(await state(id)).toMatchObject({ status: "failed", error: "3/3: Google Analytics answered 500", next_at: new Date("2026-11-22T19:00:00Z") });
    broken = false;
    g.deps.now = new Date("2026-11-22T19:00:00Z");
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-01" });
    expect(await state(id)).toMatchObject({ status: "running", error: null, next_at: null });
  });

  it("a daily quota answer waits until the next Pacific midnight and writes nothing; an hourly one, the next hour", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2");
    const day = google(p, { on: () => Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Exhausted property tokens per day for a property" } }, { status: 429 }) });
    expect(await historyStep(day.deps, p, id)).toEqual({ status: "waiting", reached: null });
    expect(await state(id)).toMatchObject({ status: "running", reached: null, error: null, next_at: new Date("2026-11-21T08:00:00Z") });
    for (const t of GA4) expect(await raw(t, p)).toBe(0);
    // not due yet: nothing asked
    const asked = day.reports.length;
    expect(await historyStep(day.deps, p, id)).toEqual({ status: "waiting", reached: null });
    expect(day.reports.length).toBe(asked);

    const p2 = await project(), id2 = await source(p2, "ga4", "properties/2");
    const hour = google(p2, { on: () => Response.json({ error: { code: 429, message: "Exhausted property tokens per hour for a property" } }, { status: 429 }) });
    expect(await historyStep(hour.deps, p2, id2)).toEqual({ status: "waiting", reached: null });
    expect((await state(id2)).next_at).toEqual(new Date("2026-11-20T13:00:00Z"));
  });

  it("low remaining quota: the chunk is kept, then the backfill waits (under 20,000 of the hour's tokens, 66,666 of the day's)", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2");
    // each request costs 1,000 of the 22,000 left this hour: 19,000 after the chunk's three reports
    const hour = google(p, { tokens: { hour: 22_000, day: 150_000, cost: 1_000 } });
    expect(await historyStep(hour.deps, p, id)).toEqual({ status: "waiting", reached: "2026-10-01" });
    expect(await state(id)).toMatchObject({ status: "running", reached: "2026-10-01", next_at: new Date("2026-11-20T13:00:00Z") });
    expect((await counts("src_analytics_daily", p)).days).toBe(21);

    const p2 = await project(), id2 = await source(p2, "ga4", "properties/2");
    const day = google(p2, { tokens: { hour: 40_000, day: 70_000, cost: 2_000 } }); // 64,000 of the day's left
    expect(await historyStep(day.deps, p2, id2)).toEqual({ status: "waiting", reached: "2026-10-01" });
    expect((await state(id2)).next_at).toEqual(new Date("2026-11-21T08:00:00Z"));

    const p3 = await project(), id3 = await source(p3, "ga4", "properties/2");
    const plenty = google(p3, { tokens: { hour: 25_000, day: 80_000, cost: 1_000 } }); // 22,000 and 77,000 left: on
    expect(await historyStep(plenty.deps, p3, id3)).toEqual({ status: "running", reached: "2026-10-01" });
    expect((await state(id3)).next_at).toBeNull();
  });

  it("our app's own share of the property's hour (tokens per project per property per hour) under 7,000: the chunk is kept, then the backfill waits for the next hour", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2");
    // the property has plenty; our app has 9,000 of its 14,000 left, 1,000 a request: 5,000 after the chunk's four reports (pages are two)
    const low = google(p, { tokens: { hour: 40_000, day: 200_000, cost: 1_000, project: 9_000 } });
    expect(await historyStep(low.deps, p, id)).toEqual({ status: "waiting", reached: "2026-10-01" });
    expect(await state(id)).toMatchObject({ status: "running", reached: "2026-10-01", next_at: new Date("2026-11-20T13:00:00Z") });

    const p2 = await project(), id2 = await source(p2, "ga4", "properties/2");
    const ok = google(p2, { tokens: { hour: 40_000, day: 200_000, cost: 1_000, project: 11_000 } }); // 7,000 left after four reports: on
    expect(await historyStep(ok.deps, p2, id2)).toEqual({ status: "running", reached: "2026-10-01" });
    expect((await state(id2)).next_at).toBeNull();
  });

  it("another property chosen: the old one's rows leave all three tables first, the recent days are read again, then the new history", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/1");
    const g = google(p, { created: { "properties/1": "2025-01-01T00:00:00Z", "properties/2": "2026-07-10T00:00:00Z" } });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-01" });
    expect(await state(id)).toMatchObject({ target: "2025-01-01", choice: "properties/1" });
    // the person picks another property (the API sets the choice and makes the backfill pending)
    await db.query("UPDATE source SET choice = 'properties/2', history_status = 'pending' WHERE id = $1", [id]);
    const old = async (t: string, col: string, v: string) => Number((await (await ch.query({ query: `SELECT count() AS n FROM ${t} WHERE project_id = {p:String} AND ${col} = {v:String}`, query_params: { p, v }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    expect(await old("src_analytics_daily", "source_medium", "p1 / organic")).toBe(21);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "pending", reached: null });
    expect(await old("src_analytics_daily", "source_medium", "p1 / organic")).toBe(0);
    expect(await old("src_analytics_pages_daily", "page_path", "/p1")).toBe(0);
    expect(await old("src_analytics_geo_daily", "device", "d1")).toBe(0);
    expect(await state(id)).toMatchObject({ status: "pending", target: null, reached: null, choice: "properties/2" });
    // the last 30 days are the new property's at once (the normal sync's window), not empty until the next hourly sync
    expect(await old("src_analytics_daily", "source_medium", "p2 / organic")).toBe(31);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-01" });
    expect(await state(id)).toMatchObject({ status: "running", target: "2026-07-10", reached: "2026-10-01", choice: "properties/2" });
    expect(await old("src_analytics_daily", "source_medium", "p1 / organic")).toBe(0);
  });

  it("another property chosen before any history step: the old one's rows (from the normal sync) still go", async () => {
    const { syncSource } = await import("../src/sources/sync.ts");
    const p = await project(), id = await source(p, "ga4", "properties/1", {}), g = google(p);
    expect(await syncSource(g.deps, p, id)).toBe(93); // the last 31 days of three tables, from properties/1
    // what the API's choose leaves: the old choice kept as the history's, the new one chosen (apps/api/src/sources.ts)
    await db.query("UPDATE source SET history_choice = CASE WHEN choice IS NOT NULL AND choice <> 'properties/2' THEN choice ELSE history_choice END, choice = 'properties/2', history_status = 'pending' WHERE id = $1", [id]);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "pending", reached: null });
    for (const t of GA4) expect({ t, n: await (async () => Number((await (await ch.query({ query: `SELECT count() AS n FROM ${t} WHERE project_id = {p:String} AND (${t === "src_analytics_daily" ? "source_medium = 'p1 / organic'" : t === "src_analytics_pages_daily" ? "page_path = '/p1'" : "device = 'd1'"})`, query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n))() }).toEqual({ t, n: 0 });
    expect(await state(id)).toMatchObject({ choice: "properties/2" });
  });

  it("disconnected after the check and before the rows land (another worker's purge): what the step wrote is deleted again", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2"), g = google(p);
    // the disconnect (and its purge) lands while the step inserts
    const racing = Object.assign(Object.create(ch) as ClickHouseClient, {
      insert: async (a: Parameters<ClickHouseClient["insert"]>[0]) => { await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [id]); return ch.insert(a); } });
    expect(await historyStep({ ...g.deps, ch: racing }, p, id)).toEqual({ status: "skipped", reached: null });
    for (const t of GA4) expect({ t, n: await raw(t, p) }).toEqual({ t, n: 0 });
    expect(await state(id)).toMatchObject({ reached: null });
  });

  it("a disconnected source writes nothing, also when it's disconnected while a step reads Google", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2"), g = google(p);
    await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [id]);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "skipped", reached: null });
    expect(g.reports).toEqual([]);

    const p2 = await project(), id2 = await source(p2, "ga4", "properties/2");
    const mid = google(p2, { on: async () => { await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [id2]); return undefined; } });
    expect(await historyStep(mid.deps, p2, id2)).toEqual({ status: "skipped", reached: null });
    expect(mid.reports.length).toBeGreaterThan(0);
    for (const t of GA4) expect(await raw(t, p2)).toBe(0);
    expect(await state(id2)).toMatchObject({ reached: null });
  });
});

describe("the Search Console backfill", () => {
  it("walks 7 days at a time, a day per request, back 16 months, then is done", async () => {
    const p = await project(), id = await source(p, "gsc", `sc-domain:${p.slice(0, 8)}.io`), g = google(p);
    const first = await historyStep(g.deps, p, id);
    expect(first).toEqual({ status: "running", reached: "2026-10-15" });
    expect(g.searched).toEqual(dayList("2026-10-15", "2026-10-21"));
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-08" });
    const out = await steps(g.deps, p, id);
    expect(out.at(-1)).toEqual({ status: "done", reached: "2025-07-20" });
    expect(out.length + 2).toBe(66); // 459 days, 7 at a time
    expect(await state(id)).toMatchObject({ status: "done", target: "2025-07-20", reached: "2025-07-20" });
    expect(await counts("src_search_daily", p)).toEqual({ rows: 459, days: 459, first: "2025-07-20", last: "2026-10-21", kept: [36500] });
  });
});

describe("a chunk too big for one step", () => {
  const was = { ...HISTORY_LIMITS };
  afterEach(() => { Object.assign(HISTORY_LIMITS, was); vi.useRealTimers(); });

  it("a step reads at most 200,000 rows and gives up after 90 seconds", () => {
    expect(HISTORY_LIMITS).toEqual({ ms: 90_000, rows: 200_000 });
  });

  it("a month over the step's rows goes by weeks, then the next month whole again; nothing counts as a failure", async () => {
    HISTORY_LIMITS.rows = 40; // a month's three reports are about 90 rows, a week's 21
    const p = await project(), id = await source(p, "ga4", "properties/2"), g = google(p);
    const out = await steps(g.deps, p, id);
    expect(out.at(-1)).toEqual({ status: "done", reached: "2026-07-10" });
    expect(out[0]).toEqual({ status: "running", reached: null }); // the month: too big, nothing written
    expect(chunks(g.reports).slice(0, 6)).toEqual([["2026-10-01", "2026-10-21"], ["2026-10-15", "2026-10-21"], ["2026-10-08", "2026-10-14"], ["2026-10-01", "2026-10-07"],
      ["2026-09-01", "2026-09-30"], ["2026-09-24", "2026-09-30"]]);
    expect(g.deps.now).toEqual(now); // no step waited
    for (const t of GA4) expect({ t, ...(await counts(t, p)) }).toEqual({ t, rows: 104, days: 104, first: "2026-07-10", last: "2026-10-21", kept: [36500] });
    expect((await state(id)).error).toBeNull();
  });

  it("a week still too big goes by days; a day too big is a failure", async () => {
    HISTORY_LIMITS.rows = 10; // a week's 21 rows, a day's 3
    const p = await project(), id = await source(p, "ga4", "properties/2"), g = google(p);
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: null });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: null });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-21" });
    expect(chunks(g.reports)).toEqual([["2026-10-01", "2026-10-21"], ["2026-10-15", "2026-10-21"], ["2026-10-21", "2026-10-21"]]);
    expect(await state(id)).toMatchObject({ status: "running", error: null, next_at: null });
    HISTORY_LIMITS.rows = 2;
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-21" });
    expect(await state(id)).toMatchObject({ error: expect.stringMatching(/^1\/3: It sent more than 2 rows/), next_at: new Date("2026-11-20T13:00:00Z") });
  });

  it("a step still waiting on Google after 90 seconds is cut, and the next one asks for a week: not a failure", async () => {
    const p = await project(), id = await source(p, "ga4", "properties/2");
    let arrived!: () => void, stalled = false;
    const there = new Promise<void>(r => { arrived = r; });
    // the first month's daily report never answers until it's cut
    const g = google(p, { on: (r, init) => {
      if (stalled || !r.dims.includes("sessionSourceMedium")) return undefined;
      stalled = true; arrived();
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const step = historyStep(g.deps, p, id).finally(() => { settled = true; });
    await there;
    await vi.advanceTimersByTimeAsync(89_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await step).toEqual({ status: "running", reached: null });
    vi.useRealTimers();
    expect(await state(id)).toMatchObject({ status: "running", reached: null, error: null, next_at: null });
    expect(await historyStep(g.deps, p, id)).toEqual({ status: "running", reached: "2026-10-15" });
  });
});

describe("two connections of one kind in a project", () => {
  it("only the first connected imports the history; the other is skipped, never purges, and takes over once the first is gone", async () => {
    const p = await project(), [a, b] = [randomUUID(), randomUUID()].sort(); // ids are time-ordered in the app: the lower came first
    const first = await source(p, "ga4", "properties/2", undefined, a), second = await source(p, "ga4", "properties/1", undefined, b), g = google(p);
    expect(await historyStep(g.deps, p, second)).toEqual({ status: "skipped", reached: null });
    expect(await state(second)).toMatchObject({ status: "skipped", reached: null, target: null });
    expect(await historyStep(g.deps, p, first)).toEqual({ status: "running", reached: "2026-10-01" });
    // another property chosen on the second one: still skipped, and the first one's history stays
    await db.query("UPDATE source SET history_choice = 'properties/9', history_status = 'pending' WHERE id = $1", [second]);
    expect(await historyStep(g.deps, p, second)).toEqual({ status: "skipped", reached: null });
    for (const t of GA4) expect({ t, n: await raw(t, p) }).toEqual({ t, n: 21 });
    // the first one disconnected (its purge leaves the rows to the one still connected): the second starts clean
    await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [first]);
    expect(await historyStep(g.deps, p, second)).toEqual({ status: "pending", reached: null });
    const of = async (sm: string) => Number((await (await ch.query({ query: "SELECT count() AS n FROM src_analytics_daily WHERE project_id = {p:String} AND source_medium = {sm:String}", query_params: { p, sm }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    expect(await of("p2 / organic")).toBe(0);
    expect(await of("p1 / organic")).toBe(31); // its last 30 days, read again
    expect(await historyStep(g.deps, p, second)).toEqual({ status: "running", reached: "2026-10-01" });
  });
});

describe("the job", () => {
  it("steps only the due sources, one step each", async () => {
    await db.query("UPDATE source SET history_status = 'done'"); // the other tests' sources
    // one project each: a second GA4 connection in a project is skipped (below)
    const g = google(await project()), one = async (kind: "ga4" | "gsc", choice: string, h?: Record<string, unknown>) => source(await project(), kind, choice, h);
    const due = await one("ga4", "properties/2");
    const never = await one("ga4", "properties/2", {}); // connected before the backfill knew it: due too
    const later = await one("ga4", "properties/2", { history_status: "running", history_next_at: new Date("2026-11-20T13:00:00Z") });
    const past = await one("ga4", "properties/2", { history_status: "running", history_next_at: new Date("2026-11-20T11:00:00Z"), history_target: "2026-07-10", history_reached: "2026-08-01", history_choice: "properties/2" });
    const done = await one("ga4", "properties/2", { history_status: "done" });
    const failed = await one("ga4", "properties/2", { history_status: "failed", history_next_at: new Date("2026-11-21T11:00:00Z") });
    const retry = await one("ga4", "properties/2", { history_status: "failed", history_next_at: new Date("2026-11-20T11:00:00Z"), history_error: "3/3: Google Analytics answered 500" }); // its day is up
    const gone = await one("gsc", "sc-domain:x.io");
    await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [gone]);
    expect(await historySources({ ...g.deps, scheduler })).toEqual({ stepped: 4, left: 0 });
    expect((await state(due)).reached).toBe("2026-10-01");
    expect((await state(never)).reached).toBe("2026-10-01");
    expect(await state(past)).toMatchObject({ status: "done", reached: "2026-07-10" });
    expect(await state(retry)).toMatchObject({ status: "running", reached: "2026-10-01", error: null });
    for (const id of [later, done, failed, gone]) expect((await state(id)).reached).toBeNull();
  });

  it("starts no step after 60 seconds of a pass: the rest go in the next one", async () => {
    await db.query("UPDATE source SET history_status = 'done'");
    const g = google(await project());
    const ids = [await source(await project(), "ga4", "properties/2"), await source(await project(), "ga4", "properties/2"), await source(await project(), "ga4", "properties/2")];
    const reads = [0, 0, 40, 70].map(s => s * 1000); // the pass starts; the first step starts at once, takes 40 seconds, the second 30 more
    const clock = () => reads.shift() ?? 9 * 60_000;
    expect(await historySources({ ...g.deps, scheduler }, { clock })).toEqual({ stepped: 2, left: 1 });
    expect((await Promise.all(ids.map(state))).map(s => s.reached)).toEqual(["2026-10-01", "2026-10-01", null]);
    expect(await historySources({ ...g.deps, scheduler })).toEqual({ stepped: 3, left: 0 }); // the third, and the next months of the first two
  });

  it("a step that throws is logged with its project and source; the others still step", async () => {
    await db.query("UPDATE source SET history_status = 'done'");
    const p = await project(), p2 = await project(), g = google(p);
    const broken = await source(p, "ga4", "properties/2", { history_status: "pending", history_choice: "properties/1" }); // its purge throws
    const fine = await source(p2, "ga4", "properties/2");
    const failing = Object.assign(Object.create(ch) as ClickHouseClient, { command: async () => { throw new Error("ClickHouse is away"); } });
    const warned: string[] = [], warn = console.warn;
    console.warn = (m: string) => { warned.push(m); };
    try { expect(await historySources({ ...g.deps, ch: failing, scheduler })).toEqual({ stepped: 1, left: 0 }); }
    finally { console.warn = warn; }
    expect(warned.map(m => JSON.parse(m))).toEqual([{ level: "warn", msg: "history step failed", projectId: p, sourceId: broken, error: "ClickHouse is away" }]);
    expect((await state(fine)).reached).toBe("2026-10-01");
  });

  it("runs every 5 minutes", () => {
    expect(SCHEDULES.find(s => s.kind === "source_history")).toEqual({ name: "source_history", kind: "source_history", everyMs: 5 * 60_000 });
    const h = handlers({ scheduler, retention: scheduler, global: db, master, mailer: new DevMailer(true), appUrl: "http://localhost:5173" }, ch, {} as JobQueue);
    expect(typeof h.source_history).toBe("function");
  });
});
