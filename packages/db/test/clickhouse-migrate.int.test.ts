import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";

/**
 * The migrate job brings an older ClickHouse database to the schema file's shape: `events.release` (added after the
 * first shape) is added once; the app columns of `events` and `sessions` and the sessions view that fills them, too;
 * and a second run changes nothing. Each database is its own and dropped after.
 */
const run = `it_chm_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const chUrl = new URL(STACK.clickhouse), auth = `Basic ${btoa(`${chUrl.username}:${chUrl.password}`)}`;
const ch = async (query: string, database?: string) => {
  const q = new URL(chUrl.origin); if (database) q.searchParams.set("database", database);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: auth } });
  if (!res.ok) throw new Error(`ClickHouse: ${(await res.text()).slice(0, 300)}`);
  return (await res.text()).trim();
};
const pgAdmin = STACK.postgres, pgUrl = (db: string) => pgAdmin.replace(/\/[^/]+$/, `/${db}`);
const chDb = run, chApps = `${run}_ap`, chPlace = `${run}_pl`, chRetention = `${run}_rt`, chBuilds = `${run}_bu`, chHosts = `${run}_ho`, pgGlobal = `${run}_g`, pgEu = `${run}_eu`;

afterAll(async () => {
  for (const db of [chDb, chApps, chPlace, chRetention, chHosts, chBuilds]) await ch(`DROP DATABASE IF EXISTS ${db}`);
  const c = new pg.Client({ connectionString: pgAdmin }); await c.connect();
  for (const db of [pgGlobal, pgEu]) await dropDatabase(c, db);
  await c.end();
});

const dbUrl = (db: string) => `${chUrl.origin.replace("//", `//${chUrl.username}:${chUrl.password}@`)}/${db}`;
const migrateJob = (db = chDb, urls = dbUrl(db)) => execFileSync("pnpm", ["exec", "tsx", "scripts/migrate.ts"], {
  cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: "pipe",
  env: { ...process.env, REGIONS: "eu", MIGRATE_PG_GLOBAL_URL: pgUrl(pgGlobal), MIGRATE_PG_EU_URL: pgUrl(pgEu), MIGRATE_CLICKHOUSE_EU_URL: urls },
});
const hasRelease = async () => Number(await ch(`SELECT count() FROM system.columns WHERE database = '${chDb}' AND table = 'events' AND name = 'release'`));

/** The schema file's statements. */
const file = () => readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n")
  .filter(st => st.split("\n").some(l => l.trim() && !l.startsWith("--")));
/** The file as it was before region and city: no place columns, the view without them, nothing that adds them. */
const beforePlace = () => file()
  .filter(st => !/^ALTER TABLE (events|sessions) ADD COLUMN IF NOT EXISTS region /m.test(st))
  .map(st => st.replace(/^ {2}(region|region_code|city) .*\n/gm, "").replace(/,\n {2}max\(region\) AS region.*\n/g, "\n"));
/** The file as it was before app events: no app columns, no `sessions.release`, the old sessions view, nothing that adds them. */
const beforeApps = () => beforePlace()
  .filter(st => !/^(ALTER TABLE (events|sessions) ADD COLUMN IF NOT EXISTS platform|ALTER TABLE sessions_mv MODIFY QUERY)/m.test(st))
  .map(st => st.replace(/^ {2}(platform|app_id|os_version|device_model|error_stack) .*\n/gm, "").replace(/^ {2}release SimpleAggregateFunction.*\n/m, "")
    .replace(/,\n {2}max\(platform\) AS platform.*\n/g, "\n"));

/** The file as it was before builds: no build column or key, no guards, no r_builds, no backfill. */
const beforeBuilds = () => file()
  .filter(st => !/^(ALTER TABLE r_\w+ ADD COLUMN IF NOT EXISTS build|CREATE TABLE IF NOT EXISTS r_builds|INSERT INTO r_builds)/m.test(st))
  .map(st => st.replace(/,\s*build UInt64/, "").replace(/, build\)\n/, ")\n"));

describe("ClickHouse migrate job", () => {
  it("adds events.release to a database made without it, and a second run is a no-op", async () => {
    // the file as it was before `release` (so before app events too): no column, no ALTER
    const schema = beforeApps()
      .filter(st => !/^ALTER TABLE events ADD COLUMN IF NOT EXISTS release/m.test(st))
      .map(st => st.replace(/^ {2}release LowCardinality\(String\),.*\n/m, ""));
    await ch(`CREATE DATABASE ${chDb}`);
    for (const st of schema) await ch(st, chDb);
    expect(await hasRelease()).toBe(0);

    migrateJob();
    expect(await hasRelease()).toBe(1);
    expect(await ch(`SELECT type FROM system.columns WHERE database = '${chDb}' AND table = 'events' AND name = 'release'`)).toBe("LowCardinality(String)");
    const columns = await ch(`SELECT groupArray(name) FROM system.columns WHERE database = '${chDb}' AND table = 'events'`);
    expect(columns.indexOf("'release'") - columns.indexOf("'tracker_version'")).toBeGreaterThan(0);

    migrateJob();
    expect(await ch(`SELECT count() FROM system.columns WHERE database = '${chDb}' AND table = 'events' AND name = 'release'`)).toBe("1");
  }, 120_000);

  it("brings a database made before builds to them; a second run is a no-op", async () => {
    const q = (sql: string) => ch(sql, chBuilds);
    await ch(`CREATE DATABASE ${chBuilds}`);
    for (const st of beforeBuilds()) await q(st);
    // two stored days of one project, in two tables, written by the old code
    await q(`INSERT INTO r_events_daily (project_id, day, type, name, route, device, count, prop_keys, built_at, retention_days) VALUES ('p', '2026-12-06', 'pageview', '', '/', 'desktop', 7, [], now(), 400), ('p', '2026-12-07', 'pageview', '', '/', 'desktop', 5, [], now(), 400)`);
    await q(`INSERT INTO r_crawls_daily (project_id, day, bot_name, bot_owner, bot_purpose, bot_verified, bot_sender, ai_source, route, status_class, hits, built_at, retention_days) VALUES ('p', '2026-12-07', 'GPTBot', '', '', '', '', '', '/', '2xx', 3, now(), 400)`);
    expect(await q("SELECT count() FROM system.columns WHERE database = currentDatabase() AND name = 'build' AND table LIKE 'r\\_%'")).toBe("0");

    migrateJob(chBuilds);
    expect(await q("SELECT count() FROM system.tables WHERE database = currentDatabase() AND name LIKE 'r\\_%\\_daily' AND sorting_key LIKE '%, build'")).toBe("8");
    expect(await q("SELECT toString(day), build, retention_days FROM r_builds WHERE project_id = 'p' ORDER BY day FORMAT CSV")).toBe("\"2026-12-06\",0,400\n\"2026-12-07\",0,400");
    expect(await q("SELECT sum(count) FROM r_events_daily WHERE project_id = 'p' AND (day, build) IN (SELECT day, max(build) FROM r_builds WHERE project_id = 'p' GROUP BY day)")).toBe("12");

    migrateJob(chBuilds);
    expect(await q("SELECT count() FROM r_builds WHERE project_id = 'p'")).toBe("2");
  }, 180_000);

  it("brings a database made before app events to them: the columns, and the sessions view that fills them; a second run is a no-op", async () => {
    const q = (sql: string) => ch(sql, chApps);
    const columns = () => q(`SELECT table, name, type, default_expression FROM system.columns WHERE database = currentDatabase() AND table IN ('events', 'sessions') ORDER BY table, position FORMAT TSV`);
    const view = () => q(`SELECT create_table_query FROM system.tables WHERE database = currentDatabase() AND name = 'sessions_mv'`);
    const APP_EVENTS = ["platform", "app_id", "os_version", "device_model", "error_stack"], APP_SESSIONS = ["platform", "release", "os_version", "device_model"];
    const has = async (table: string, names: string[]) => Number(await q(`SELECT count() FROM system.columns WHERE database = currentDatabase() AND table = '${table}' AND name IN (${names.map(n => `'${n}'`).join(", ")})`));
    await ch(`CREATE DATABASE ${chApps}`);
    for (const st of beforeApps()) await q(st);
    expect(await has("events", APP_EVENTS)).toBe(0);
    expect(await has("sessions", APP_SESSIONS)).toBe(0);
    expect(await view()).not.toContain("platform");
    // a web visit before the migration
    const event = (cols: string, values: string) => q(`INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id, hostname${cols}) VALUES ('p', generateUUIDv4(), now64(), now64(), today(), 'pageview', ${values})`);
    await event("", "1, 'example.com'");

    migrateJob(chApps);
    expect(await has("events", APP_EVENTS)).toBe(5);
    expect(await has("sessions", APP_SESSIONS)).toBe(4);
    const order = (await q(`SELECT groupArray(name) FROM (SELECT name FROM system.columns WHERE database = currentDatabase() AND table = 'events' ORDER BY position)`));
    for (const [before, after] of [["hostname", "platform"], ["platform", "app_id"], ["os", "os_version"], ["os_version", "device_model"], ["error_message", "error_stack"]])
      expect(order.indexOf(`'${after}'`) - order.indexOf(`'${before}'`), `${after} after ${before}`).toBeGreaterThan(0);
    for (const c of ["max(platform) AS platform", "max(release) AS release", "max(os_version) AS os_version", "max(device_model) AS device_model"]) expect(await view()).toContain(c);
    // an app's visit after it: the view carries its columns into the visit; the earlier web visit reads as web
    await event(", platform, app_id, os_version, device_model, release", "2, 'com.example.shop', 'ios', 'com.example.shop', '18.1', 'iPhone15,2', '2.1.0+41'");
    expect(await q(`SELECT session_id, platform FROM events ORDER BY session_id FORMAT TSV`)).toBe("1\tweb\n2\tios");
    expect(await q(`SELECT session_id, max(platform), max(release), max(os_version), max(device_model), sum(pageviews) FROM sessions GROUP BY session_id ORDER BY session_id FORMAT TSV`))
      .toBe("1\tweb\t\t\t\t1\n2\tios\t2.1.0+41\t18.1\tiPhone15,2\t1");

    const [cols, query] = [await columns(), await view()];
    migrateJob(chApps);
    expect(await columns()).toBe(cols);
    expect(await view()).toBe(query);
    expect(await q(`SELECT count() FROM sessions`)).toBe("2");
  }, 120_000);

  it("brings a database made before region and city to them: the columns, and the sessions view that fills them; a second run is a no-op", async () => {
    const q = (sql: string) => ch(sql, chPlace);
    const columns = () => q(`SELECT table, name, type FROM system.columns WHERE database = currentDatabase() AND table IN ('events', 'sessions') ORDER BY table, position FORMAT TSV`);
    const view = () => q(`SELECT create_table_query FROM system.tables WHERE database = currentDatabase() AND name = 'sessions_mv'`);
    const PLACE = ["region", "region_code", "city"];
    const has = async (table: string) => Number(await q(`SELECT count() FROM system.columns WHERE database = currentDatabase() AND table = '${table}' AND name IN ('region', 'region_code', 'city')`));
    await ch(`CREATE DATABASE ${chPlace}`);
    // the file before region and city, with app events (their MODIFY QUERY is in the file, so keep the statements that name the view)
    for (const st of beforePlace().filter(st => !/^ALTER TABLE sessions_mv MODIFY QUERY/m.test(st))) await q(st);
    expect(await has("events")).toBe(0);
    expect(await has("sessions")).toBe(0);
    const event = (cols: string, values: string) => q(`INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id, country${cols}) VALUES ('p', generateUUIDv4(), now64(), now64(), today(), 'pageview', ${values})`);
    await event("", "1, 'UA'");

    migrateJob(chPlace);
    expect(await has("events")).toBe(3);
    expect(await has("sessions")).toBe(3);
    const order = await q(`SELECT groupArray(name) FROM (SELECT name FROM system.columns WHERE database = currentDatabase() AND table = 'events' ORDER BY position)`);
    for (const [before, after] of [["country", "region"], ["region", "region_code"], ["region_code", "city"]]) expect(order.indexOf(`'${after}'`) - order.indexOf(`'${before}'`), `${after} after ${before}`).toBeGreaterThan(0);
    for (const c of PLACE.map(n => `max(${n}) AS ${n}`)) expect(await view()).toContain(c);
    await event(", region, region_code, city", "2, 'UA', 'Lviv', 'UA-46', 'Lviv'");
    expect(await q(`SELECT session_id, max(region), max(region_code), max(city) FROM sessions GROUP BY session_id ORDER BY session_id FORMAT TSV`)).toBe("1\t\t\t\n2\tLviv\tUA-46\tLviv");

    const [cols, query] = [await columns(), await view()];
    migrateJob(chPlace);
    expect(await columns()).toBe(cols);
    expect(await view()).toBe(query);
  }, 120_000);

  it("brings retention_days defaults to 400 in a database made with 30, and a second run changes nothing", async () => {
    const q = (sql: string) => ch(sql, chRetention);
    const defaults = () => q(`SELECT table, default_expression FROM system.columns WHERE database = currentDatabase() AND name = 'retention_days' AND table IN ('events', 'persons', 'src_ads_daily', 'src_search_daily', 'src_bing_daily', 'src_revenue', 'src_analytics_daily') ORDER BY table FORMAT TSV`);
    // a database made with the older file: DEFAULT 30, and no statement that moves it to 400
    await ch(`CREATE DATABASE ${chRetention}`);
    for (const st of file().filter(st => !/^ALTER TABLE \w+ MODIFY COLUMN retention_days/m.test(st)).map(st => st.replace(/retention_days UInt16 DEFAULT 400/g, "retention_days UInt16 DEFAULT 30"))) await q(st);
    expect(await q(`SELECT default_expression FROM system.columns WHERE database = currentDatabase() AND table = 'events' AND name = 'retention_days'`)).toBe("30");

    migrateJob(chRetention);
    expect(await q(`SELECT default_expression FROM system.columns WHERE database = currentDatabase() AND table = 'events' AND name = 'retention_days'`)).toBe("400");
    expect(await q(`SELECT default_expression FROM system.columns WHERE database = currentDatabase() AND table = 'src_search_daily' AND name = 'retention_days'`)).toBe("400");
    const after = await defaults();
    expect(after.split("\n")).toHaveLength(7);
    expect(after.split("\n").every(l => l.endsWith("\t400"))).toBe(true);

    migrateJob(chRetention);
    expect(await defaults()).toBe(after);
  }, 120_000);

  it("with one URL (the one-node cluster) makes the sessions view and the reader's row policies; two URLs for a cluster of one host stop it before anything is made", async () => {
    const q = (sql: string) => ch(sql, chHosts);
    // the cluster `na` has one host here, so the same host listed twice is a mismatch: refused, and no database made
    let message = "";
    try { migrateJob(chHosts, `${dbUrl(chHosts)}, ${dbUrl(chHosts)}`); } catch (e) { message = String((e as { stderr?: string }).stderr); }
    expect(message).toMatch(/cluster na has 1 host but .* lists 2 URLs/);
    expect(await ch(`SELECT count() FROM system.databases WHERE name = '${chHosts}'`)).toBe("0");

    const out = migrateJob(chHosts);
    expect(out).toMatch(/\(ClickHouse .*\): \d+ statements applied/);
    expect(await q(`SELECT count() FROM system.tables WHERE database = currentDatabase() AND name = 'sessions_mv'`)).toBe("1");
    expect(Number(await q(`SELECT count() FROM system.row_policies WHERE database = currentDatabase() AND table = 'events' AND short_name = 'na_scoped'`))).toBe(1);
  }, 120_000);
});
