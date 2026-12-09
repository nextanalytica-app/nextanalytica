/** A rebuild switches a day to its new build only when every insert is in. Its own database; dropped after. */
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { newBuild, describeData, getDashboard, rebuildDay, ROLLUP_TABLES, runQuery, type ProjectContext } from "../src/index.ts";
import { makeVisits, toEvents } from "./seed.ts";

const DB = `it_rollup_build_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 14).toLowerCase()}`;
const P = "bld", DAY = "2026-11-16";
const ctx: ProjectContext = { projectId: P, today: DAY, keepDays: 30, conversions: [] };
let admin: ClickHouseClient, ch: ClickHouseClient;

const raw = async (query: string) => Number(Object.values((await (await ch.query({ query, query_params: { p: P }, format: "JSONEachRow" })).json<Record<string, string>>())[0] ?? { x: 0 })[0]);
/** The day's visits as a reader sees them: only the live build. */
const visits = () => raw("SELECT sum(visits) FROM r_acquisition_daily WHERE project_id = {p:String} AND (day, build) IN (SELECT day, max(build) FROM r_builds WHERE project_id = {p:String} GROUP BY day)");
/** `more` visits that no earlier visit shares a session id with. */
const addVisits = (more: number, seed: number) =>
  ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(P, makeVisits([DAY], more, seed).map(v => ({ ...v, session: v.session + seed * 1000 }))) });
/** The client, but its n-th command throws. */
const failing = (n: number): ClickHouseClient => {
  let calls = 0;
  return new Proxy(ch, { get: (t, k) => k === "command" ? async (a: Parameters<ClickHouseClient["command"]>[0]) => { if (++calls === n) throw new Error("memory"); return t.command(a); } : bind(t, k) });
};
const bind = (t: ClickHouseClient, k: string | symbol) => { const v = (t as never)[k] as unknown; return typeof v === "function" ? v.bind(t) : v; };
/** The client, but the command starting with `text` waits for `held`; `reached` settles when it got there. */
const holdBefore = (text: string, held: Promise<void>) => {
  let reach!: () => void; const reached = new Promise<void>(r => { reach = r; });
  const client = new Proxy(ch, { get: (t, k) => k === "command" ? async (a: Parameters<ClickHouseClient["command"]>[0]) => { if (a.query.startsWith(text)) { reach(); await held; } return t.command(a); } : bind(t, k) });
  return { client, reached };
};

/** The client, but `fn` runs after each command, with its query. */
const after = (fn: (query: string) => Promise<void>): ClickHouseClient =>
  new Proxy(ch, { get: (t, k) => k === "command" ? async (a: Parameters<ClickHouseClient["command"]>[0]) => { await t.command(a); await fn(a.query); } : bind(t, k) });
/** A copy of every rollup row of the project under the live build + 1, with no marker: a build that died. Returns that id. */
const ghost = async () => {
  const id = (await raw("SELECT max(build) FROM r_builds WHERE project_id = {p:String}")) + 1;
  for (const t of ROLLUP_TABLES) await ch.command({ query: `INSERT INTO ${t} SELECT * REPLACE (build + 1 AS build) FROM ${t} WHERE project_id = {p:String} AND build = {id:UInt64} - 1`, query_params: { p: P, id } });
  return id;
};
const unghost = async (id: number) => {
  for (const t of ROLLUP_TABLES) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String} AND build = {id:UInt64}`, query_params: { p: P, id }, clickhouse_settings: { lightweight_deletes_sync: "2" } });
};

beforeAll(async () => {
  admin = createClient({ url: STACK.clickhouse });
  await admin.command({ query: `CREATE DATABASE ${DB}` });
  ch = createClient({ url: STACK.clickhouse.replace(/\/[^/]+$/, `/${DB}`) }); // the URL's path names the database and wins over a database option
  const [{ db }] = await (await ch.query({ query: "SELECT currentDatabase() AS db", format: "JSONEachRow" })).json<{ db: string }>();
  if (db !== DB) throw new Error(`the test would alter ${db}, not its own database`);
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(P, makeVisits([DAY], 12, 3)) });
});
afterAll(async () => { await ch.close(); await admin.command({ query: `DROP DATABASE IF EXISTS ${DB} SYNC` }); await admin.close(); });

describe("a rebuild's builds", () => {
  it("a build that fails keeps the old numbers and removes its own rows", async () => {
    await rebuildDay(ch, P, DAY, []);
    expect(await visits()).toBe(12);
    await addVisits(3, 99);
    await expect(rebuildDay(failing(4), P, DAY, [])).rejects.toThrow("memory"); // after three inserts
    expect(await visits()).toBe(12);
    expect(await raw("SELECT count() FROM r_pages_daily WHERE project_id = {p:String} AND build > (SELECT max(build) FROM r_builds WHERE project_id = {p:String})")).toBe(0);
    expect(await raw("SELECT count() FROM r_acquisition_daily WHERE project_id = {p:String} AND build > (SELECT max(build) FROM r_builds WHERE project_id = {p:String})")).toBe(0);
    await rebuildDay(ch, P, DAY, []);
    expect(await visits()).toBe(15);
  });

  it("a failure after the marker keeps the new build", async () => {
    const before = await visits();
    await addVisits(2, 98);
    await expect(rebuildDay(failing(7 + 1 + 1), P, DAY, [])).rejects.toThrow("memory"); // 7 inserts (no conversions), the marker, then the first delete fails
    expect(await visits()).toBe(before + 2);
  });

  it("a marker that commits but errors at the client keeps the new build", async () => {
    await addVisits(2, 96);
    const before = await visits();
    const lost = new Proxy(ch, { get: (t, k) => k === "command" ? async (a: Parameters<ClickHouseClient["command"]>[0]) => { await t.command(a); if (a.query.startsWith("INSERT INTO r_builds")) throw new Error("socket hang up"); } : bind(t, k) });
    await expect(rebuildDay(lost, P, DAY, [])).rejects.toThrow("socket hang up");
    expect(await visits()).toBe(before + 2);
  });

  it("a marker that never reached the server leaves the rows and the live build alone", async () => {
    await addVisits(2, 95);
    const before = await visits();
    const live = await raw("SELECT max(build) FROM r_builds WHERE project_id = {p:String}");
    const lost = new Proxy(ch, { get: (t, k) => k === "command" ? async (a: Parameters<ClickHouseClient["command"]>[0]) => { if (a.query.startsWith("INSERT INTO r_builds")) throw new Error("socket hang up"); return t.command(a); } : bind(t, k) });
    await expect(rebuildDay(lost, P, DAY, [])).rejects.toThrow("socket hang up");
    expect(await visits()).toBe(before);
    expect(await raw("SELECT max(build) FROM r_builds WHERE project_id = {p:String}")).toBe(live);
    expect(await raw("SELECT count() FROM r_pages_daily WHERE project_id = {p:String} AND build > {l:UInt64}".replace("{l:UInt64}", String(live)))).toBeGreaterThan(0); // unread, deleted by the next build
    await rebuildDay(ch, P, DAY, []);
    expect(await raw("SELECT count() FROM r_pages_daily WHERE project_id = {p:String} AND build NOT IN (SELECT max(build) FROM r_builds WHERE project_id = {p:String})")).toBe(0);
  });

  it("two builds of one day overlapping: the newer wins, never both", async () => {
    const total = await visits();
    // build A starts first (smaller id) and is held before its marker; build B runs whole; then A finishes
    let release!: () => void; const held = new Promise<void>(r => { release = r; });
    const { client, reached } = holdBefore("INSERT INTO r_builds", held);
    const a = rebuildDay(client, P, DAY, []);
    await reached;
    const b = await rebuildDay(ch, P, DAY, []);
    release(); const a1 = await a;
    expect(a1.build).toBeLessThan(b.build);
    expect(await visits()).toBe(total);
    expect(await raw("SELECT max(build) FROM r_builds WHERE project_id = {p:String}")).toBe(b.build);
  });
});

describe("build ids", () => {
  it("exceed the live one and differ for builds started in the same millisecond", () => {
    const now = 1_800_000_000_000;
    const a = newBuild(0, now, () => 0.1), b = newBuild(0, now, () => 0.7);
    expect(a).not.toBe(b);
    const live = now * 1000 + 5000; // a clock that stepped back
    expect(newBuild(live, now, () => 0.1)).not.toBe(newBuild(live, now, () => 0.7));
    for (const id of [newBuild(live, now, () => 0), newBuild(live, now, () => 0.999)]) expect(id).toBeGreaterThan(live);
  });
});

describe("readers read the day's live build only", () => {
  it("reads the old numbers after every statement until the marker, then the new", async () => {
    await rebuildDay(ch, P, DAY, []);
    const read = async () => (await runQuery(ch, { metrics: ["acq_visits", "pageviews"], period: "today", compare: "none" }, ctx)).totals!;
    const old = await read();
    await addVisits(4, 97);
    const seen: { query: string; totals: unknown }[] = [];
    await rebuildDay(after(async query => { seen.push({ query, totals: await read() }); }), P, DAY, []);
    const at = seen.findIndex(x => x.query.startsWith("INSERT INTO r_builds"));
    expect(at).toBe(7);
    for (const x of seen.slice(0, at)) expect(x.totals, x.query.slice(0, 40)).toEqual(old);
    const now = (await read())!;
    expect(now.acq_visits!.value).toBe(old.acq_visits!.value! + 4);
    for (const x of seen.slice(at)) expect(x.totals, x.query.slice(0, 40)).toEqual(now);
  });

  it("a build without its marker is read by no reader", async () => {
    await rebuildDay(ch, P, DAY, []);
    // a speed row of the live build, so the dashboard's speed block has something to read
    const live = await raw("SELECT max(build) FROM r_builds WHERE project_id = {p:String}");
    const q = "quantilesTDigestState(0.5, 0.75, 0.9, 0.95, 0.99)";
    await ch.command({ query: `INSERT INTO r_vitals_daily (project_id, day, route, device, samples, lcp, inp, cls, fcp, ttfb, built_at, retention_days, build)
      SELECT {p:String}, {d:Date}, '/', 'mobile', 10, ${q}(toUInt32(2000)), ${q}(toUInt32(100)), ${q}(toFloat32(0.05)), ${q}(toUInt32(1000)), ${q}(toUInt32(300)), now(), 36500, {b:UInt64}`, query_params: { p: P, d: DAY, b: live } });
    const all = async () => ({
      query: (await runQuery(ch, { metrics: ["acq_visits", "pageviews"], period: "today", compare: "none" }, ctx)).totals,
      events: (await describeData(ch, ctx, { conversions: [], sources: [] } as never)).events,
      speed: ((await getDashboard(ch, ctx, {}, [])) as unknown as { blocks: { speed: unknown } }).blocks.speed,
    });
    const before = await all();
    expect(JSON.stringify(before.speed)).toContain("samples");
    const id = await ghost();
    try { expect(await all()).toEqual(before); } finally { await unghost(id); }
  });

  it("every rollup query carries the live filter once; places doesn't", async () => {
    const a = await runQuery(ch, { metrics: ["pageviews"], period: "today", compare: "none", show_sql: true }, ctx);
    const b = await runQuery(ch, { metrics: ["conversion_value[demo]"], period: "today", compare: "previous_period", in_project_currency: true, show_sql: true } as never, { ...ctx, conversions: ["demo"], currency: "EUR" });
    const c = await runQuery(ch, { metrics: ["pageviews"], dimensions: ["city"], period: "today", compare: "none", show_sql: true }, ctx);
    expect(b.sql!.some(x => x.sql.includes("__fx"))).toBe(true); // withFx was reached
    for (const x of [...a.sql!, ...b.sql!]) expect(x.sql.match(/FROM r_builds/g), x.sql.slice(0, 80)).toHaveLength(1);
    for (const x of c.sql!) expect(x.sql).not.toContain("r_builds");
  });
});
