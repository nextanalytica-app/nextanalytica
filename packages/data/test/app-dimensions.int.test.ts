/** App visits and web visits side by side: sessions split by platform, app version, OS version and device model. Needs the local stack. */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { rebuildDay, runQuery, type ProjectContext } from "../src/index.ts";

const project = `ad_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const day = "2026-11-16";
const ctx: ProjectContext = { projectId: project, today: day, keepDays: 30, conversions: [] };
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const base = { project_id: project, day, consented: 0, channel: "Direct", country: "US", retention_days: 36500, sample_rate: 1, path: "/", route: "/" };
  const view = (session: number, extra: Record<string, unknown>) => ({ ...base, event_id: randomUUID(), ts: `${day} 10:00:0${session}`, session_id: session, visitor_id: session, type: "pageview", ...extra });
  await ch.insert({ table: "events", format: "JSONEachRow", values: [
    view(1, { hostname: "example.com", device: "desktop" }),
    view(4, { hostname: "example.com", device: "desktop", release: "abc123" }),
    view(2, { hostname: "com.example.shop", platform: "ios", app_id: "com.example.shop", device: "mobile", os: "iOS", os_version: "17.4", device_model: "iPhone15,2", release: "1.2.0+34" }),
    view(3, { hostname: "com.example.shop", platform: "android", app_id: "com.example.shop", device: "mobile", os: "Android", os_version: "14", device_model: "Pixel 8", release: "1.2.0+34" }),
  ] });
  await rebuildDay(ch, project, day, []);
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

describe("app dimensions on sessions", () => {
  it("visits by platform return the web and the app rows", async () => {
    const a = await runQuery(ch, { metrics: ["visits"], dimensions: ["platform"], period: "last_7_days", compare: "none" }, ctx);
    const by = Object.fromEntries(a.rows.map(r => [String(r.dims.platform), r.values.visits.value]));
    expect(by).toEqual({ web: 2, ios: 1, android: 1 });
  });
  it("visits by app version, OS version and device model", async () => {
    const v = await runQuery(ch, { metrics: ["visits"], dimensions: ["release"], period: "last_7_days", compare: "none" }, ctx);
    expect(v.rows.find(r => r.dims.release === "1.2.0+34")?.values.visits.value).toBe(2);
    expect(v.rows.find(r => r.dims.release === "abc123")?.values.visits.value).toBe(1);
    const ios = await runQuery(ch, { metrics: ["visits"], dimensions: ["release"], filters: [{ dimension: "platform", value: "ios" }], period: "last_7_days", compare: "none" }, ctx);
    expect(ios.rows.map(r => r.dims.release)).toEqual(["1.2.0+34"]);
    const o = await runQuery(ch, { metrics: ["visits"], dimensions: ["os_version"], filters: [{ dimension: "platform", value: "ios" }], period: "last_7_days", compare: "none" }, ctx);
    expect(o.rows.map(r => r.dims.os_version)).toEqual(["17.4"]);
    const m = await runQuery(ch, { metrics: ["visits"], dimensions: ["device_model"], filters: [{ dimension: "platform", value: "android" }], period: "last_7_days", compare: "none" }, ctx);
    expect(m.rows.map(r => r.dims.device_model)).toEqual(["Pixel 8"]);
  });
});
