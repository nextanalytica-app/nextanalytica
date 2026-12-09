/** A rollup table with one more column (PR 3a's build) still takes a rebuild. Its own database; dropped after. */
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { rebuildDay, ROLLUP_TABLES } from "../src/index.ts";
import { makeVisits, toEvents } from "./seed.ts";

const DB = `it_rollup_cols_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase()}`;
const P = "cols", DAY = "2026-11-16";
let admin: ClickHouseClient, ch: ClickHouseClient;
const visits = async () => Number((await (await ch.query({ query: "SELECT sum(visits) AS v FROM r_acquisition_daily WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p: P, d: DAY }, format: "JSONEachRow" })).json<{ v: string }>())[0]!.v);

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

describe("rollup inserts with column lists", () => {
  it("a rebuild still works when every rollup table has one more column", async () => {
    await rebuildDay(ch, P, DAY, [{ key: "demo", rule: { form: "demo", step: "submit" } }]);
    expect(await visits()).toBe(12);
    for (const t of ROLLUP_TABLES) await ch.command({ query: `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS extra UInt64` });
    await rebuildDay(ch, P, DAY, [{ key: "demo", rule: { form: "demo", step: "submit" } }]);
    expect(await visits()).toBe(12);
  });
});
