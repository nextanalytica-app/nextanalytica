/**
 * Local only: a demo project with two weeks of visits up to today, and a demo owner, for trying the MCP server from a
 * real agent. Run: pnpm --filter @nextanalytica/mcp demo   (needs pnpm stack:up)
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@clickhouse/client";
import pg from "pg";
import { migrate } from "@nextanalytica/db";
import { rebuildDay } from "@nextanalytica/data";
import { makeVisits, toEvents } from "../../../packages/data/test/seed.ts";

const PG = "postgres://na:dev-only@127.0.0.1:15432";
const P = "6f9d3c1e-0000-4000-8000-00000000d3e0", OWNER = "6f9d3c1e-0000-4000-8000-0000000000aa";
const tz = "Europe/Kyiv";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
const days = Array.from({ length: 14 }, (_, i) => { const t = new Date(today + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - 13 + i); return t.toISOString().slice(0, 10); });

await migrate(`${PG}/na_global`, "global"); await migrate(`${PG}/na_eu`, "regional");
const g = new pg.Client({ connectionString: `${PG}/na_global` }); await g.connect();
const r = new pg.Client({ connectionString: `${PG}/na_eu` }); await r.connect();
await g.query("INSERT INTO member (id, email, name) VALUES ($1, 'owner@demo.nextanalytica.app', 'Demo owner') ON CONFLICT DO NOTHING", [OWNER]);
await g.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'demo.nextanalytica.app') ON CONFLICT DO NOTHING", [P]);
await g.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING", [P, OWNER]);
await r.query("INSERT INTO project (id, domain, tz, currency, pixel_key, verified_at) VALUES ($1, 'demo.nextanalytica.app', $2, 'EUR', 'na_demo', $3) ON CONFLICT DO NOTHING", [P, tz, days[0]]);
await r.query(`INSERT INTO conversion_def (project_id, key, label, kind, rule) VALUES ($1, 'demo', 'Demo requests', 'lead', '{"form":"demo","step":"submit"}'),
  ($1, 'purchase', 'Orders', 'purchase', '{"order":true}') ON CONFLICT DO NOTHING`, [P]);
await r.query("INSERT INTO project_instructions (project_id, body) VALUES ($1, 'Demo B2B SaaS. A conversion is a demo request. Prices changed on /pricing on ' || $2 || '.') ON CONFLICT DO NOTHING", [P, days[9]]);
await r.query("INSERT INTO timeline_event (id, project_id, at, day, kind, title, origin) VALUES ($1, $2, $3::date, $3::date, 'price', 'New prices on /pricing', 'person')", [randomUUID(), P, days[9]]);
await g.end(); await r.end();

const ch = createClient({ url: "http://na:dev-only@127.0.0.1:18123/nextanalytica" });
for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
  if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p: P } });
await ch.command({ query: "DELETE FROM sessions WHERE project_id = {p:String}", query_params: { p: P } });
await ch.insert({ table: "events", values: toEvents(P, makeVisits(days, 90, 21)), format: "JSONEachRow" });
for (const d of days) await rebuildDay(ch, P, d, [{ key: "demo", rule: { form: "demo", step: "submit" } }, { key: "purchase", rule: { order: true }, value: { from: "event" } }]);
await ch.close();
console.log(`demo ready: demo.nextanalytica.app, ${days[0]} to ${today} (${tz}); sign in as owner@demo.nextanalytica.app`);
