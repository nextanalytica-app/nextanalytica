/** A failed request is its own error kind in the rollup: it never counts as a script error. Needs the local stack. */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { rebuildDay, runQuery, type ProjectContext } from "../src/index.ts";

const project = `rf_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const day = "2026-11-16";
const ctx: ProjectContext = { projectId: project, today: day, keepDays: 30, conversions: [] };
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const base = { project_id: project, day, visitor_id: 1, consented: 0, hostname: "example.com", channel: "Direct", device: "desktop", country: "US", retention_days: 36500, sample_rate: 1, path: "/", route: "/" };
  const err = (session: number, name: string, message: string, hash: number) => ({ ...base, event_id: randomUUID(), ts: `${day} 10:00:0${session}`, session_id: session, type: "error", name, error_message: message, error_hash: hash });
  await ch.insert({ table: "events", format: "JSONEachRow", values: [
    err(1, "script_error", "TypeError: x", 11), err(2, "request_failed", "POST /api/checkout → 500", 22), err(3, "request_failed", "POST /api/checkout → 500", 22),
  ] });
  await rebuildDay(ch, project, day, []);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

describe("request failures in the rollup", () => {
  it("are their own error kind, and the Script errors metric counts script errors only", async () => {
    const byKind = await runQuery(ch, { metrics: ["errors"], period: "last_7_days", compare: "none" }, ctx);
    expect(byKind.totals.errors.value).toBe(1);
    const rows = await ch.query({ query: "SELECT kind, sum(count) c FROM r_errors_daily WHERE project_id = {p:String} GROUP BY kind ORDER BY kind", query_params: { p: project }, format: "JSONEachRow" });
    expect(await rows.json()).toEqual([{ kind: "request_failed", c: 2 }, { kind: "script_error", c: 1 }]);
  });
});
