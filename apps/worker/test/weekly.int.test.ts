/**
 * The weekly email against the real stores (owner decision 2026-11-30): the worker's `scheduler` role reads the
 * project, its members (global project_role, scoped to the project) and their choices, claims each week in Postgres,
 * and reads last week from ClickHouse with the specs `query` takes. A week goes to a member once.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { DevMailer, type Mailer } from "@nextanalytica/auth";
import { rebuildDay, runQuery, type ConversionDef } from "@nextanalytica/data";
import { makeVisits, toEvents } from "../../../packages/data/test/seed.ts";
import { pgWeeklyStore, sendWeekly } from "../src/weekly/send.ts";
import { SCHEDULES } from "../src/schedule.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const REGIONAL = `it_wwr_${run}`, GLOBAL = `it_wwg_${run}`;
const urlOf = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const KEY = Object.assign(Buffer.alloc(32, 7), { keyId: 1, ring: new Map<number, Buffer>() });
const MONDAY = new Date("2026-11-30T07:30:00Z"); // 08:30 in Berlin
const P = randomUUID(), OWNER = randomUUID(), ADMIN = randomUUID(), CLIENT = randomUUID();
const DAYS = Array.from({ length: 14 }, (_, i) => new Date(Date.parse("2026-11-16T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10));
const defs: ConversionDef[] = [{ key: "purchase", rule: { order: true }, value: { from: "event" } }];
let owner: pg.Pool, ownerGlobal: pg.Pool, scheduler: pg.Pool, schedulerGlobal: pg.Pool, ch: ClickHouseClient, worker: ClickHouseClient;

const fresh = async (db: string) => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); await admin.end();
};

beforeAll(async () => {
  await fresh(REGIONAL); await fresh(GLOBAL);
  await migrate(urlOf(REGIONAL), "regional");
  await migrate(urlOf(GLOBAL), "global", { next: true });
  owner = new pg.Pool({ connectionString: urlOf(REGIONAL) }); ownerGlobal = new pg.Pool({ connectionString: urlOf(GLOBAL) });
  scheduler = new pg.Pool({ connectionString: urlOf(REGIONAL), options: "-c role=scheduler" });
  schedulerGlobal = new pg.Pool({ connectionString: urlOf(GLOBAL), options: "-c role=scheduler" });
  await owner.query("INSERT INTO project (id, name, domain, tz, currency, pixel_key, verified_at) VALUES ($1, 'Northwind', 'northwind.example', 'Europe/Berlin', 'EUR', $2, now())", [P, `na_${P.slice(0, 12)}`]);
  await owner.query("INSERT INTO conversion_def (project_id, key, label, kind, rule, value) VALUES ($1, 'purchase', 'Purchase', 'purchase', '{\"order\":true}', '{\"from\":\"event\"}')", [P]);
  await ownerGlobal.query("INSERT INTO member (id, email, name) VALUES ($1, 'olena@northwind.example', 'Olena'), ($2, 'admin@northwind.example', null), ($3, 'taras@agency.example', 'Taras')", [OWNER, ADMIN, CLIENT]);
  await ownerGlobal.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'northwind.example')", [P]);
  await ownerGlobal.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($1, $4, 'member')", [P, OWNER, ADMIN, CLIENT]);
  // the admin turned it off; the agency's client, a member, turned it on in Ukrainian
  await owner.query("INSERT INTO weekly_email_choice (project_id, member_id, subscribed, lang) VALUES ($1, $2, false, null), ($1, $3, true, 'uk')", [P, ADMIN, CLIENT]);

  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "events", values: toEvents(P, makeVisits(DAYS, 40)), format: "JSONEachRow" });
  for (const d of DAYS) await rebuildDay(ch, P, d, defs);
  worker = createClient({ url: STACK.clickhouse.replace("//na:", "//na_worker:") });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_events_daily"])
    await ch?.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: P } });
  await ch?.close(); await worker?.close();
  await owner?.end(); await ownerGlobal?.end(); await scheduler?.end(); await schedulerGlobal?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of [REGIONAL, GLOBAL]) await dropDatabase(admin, db);
  await admin.end();
});

const deps = (mailer: Mailer, now = MONDAY) => ({ store: pgWeeklyStore({ db: scheduler, global: schedulerGlobal, ch: worker, now: () => now }), mailer, appUrl: "https://eu.nextanalytica.app", key: KEY, now, log: () => undefined });

describe("the weekly email", () => {
  it("is queued every 15 minutes", () => {
    expect(SCHEDULES.find(s => s.kind === "weekly_email")).toEqual({ name: "weekly_email", kind: "weekly_email", everyMs: 15 * 60_000 });
  });

  it("goes to the owner and the member who turned it on, with query's own numbers, once a week", async () => {
    const mailer = new DevMailer(true);
    expect(await sendWeekly(deps(mailer))).toEqual({ projects: 1, emails: 2, empty: 0, failed: 0 });
    expect(mailer.sent.map(m => m.to)).toEqual(["olena@northwind.example", "taras@agency.example"]);
    const visits = await runQuery(worker, { metrics: ["visits"], period: { from: "2026-11-23", to: "2026-11-29" } },
      { projectId: P, today: "2026-11-30", keepDays: 400, conversions: ["purchase"], currency: "EUR" });
    expect(visits.totals.visits!.value).toBe(280);
    expect(mailer.sent[0]!.text).toContain("Visits: 280 (no change)");
    expect(mailer.sent[1]!.text).toContain("Візити: 280 (без змін)");
    expect((await owner.query("SELECT member_id, week::text, sent_at IS NOT NULL AS sent FROM weekly_email_sent ORDER BY member_id")).rows)
      .toEqual([{ member_id: OWNER, week: "2026-11-23", sent: true }, { member_id: CLIENT, week: "2026-11-23", sent: true }].sort((a, b) => a.member_id.localeCompare(b.member_id)));

    // later that Monday, or after a restart: nothing more
    const again = new DevMailer(true);
    expect(await sendWeekly(deps(again, new Date("2026-11-30T15:00:00Z")))).toMatchObject({ emails: 0 });
    expect(again.sent).toEqual([]);
  });

  it("a failed send gives the claim back for the next run", async () => {
    await owner.query("DELETE FROM weekly_email_sent");
    const failing: Mailer = { send: async to => { if (to === "taras@agency.example") throw new Error("mail provider answered 502"); } };
    expect(await sendWeekly(deps(failing))).toMatchObject({ emails: 1, failed: 1 });
    expect((await owner.query("SELECT member_id FROM weekly_email_sent")).rows).toEqual([{ member_id: OWNER }]);
    const mailer = new DevMailer(true);
    expect(await sendWeekly(deps(mailer))).toMatchObject({ emails: 1, failed: 0 });
    expect(mailer.sent.map(m => m.to)).toEqual(["taras@agency.example"]);
  });

  it("the scheduler reads the choices but can't change them", async () => {
    await expect(scheduler.query("UPDATE weekly_email_choice SET subscribed = true")).rejects.toThrow(/permission denied/);
  });
});
