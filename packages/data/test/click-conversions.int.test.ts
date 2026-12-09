/**
 * A click conversion counts the tag's own event `conversion_<key>` from the moment it was set, and nothing else: a site
 * event named like the key never counts for it, and the tag's event never counts for an event conversion of that key.
 * Needs the local stack.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { clickEvent, rebuildDay, runQuery, type ConversionDef, type ProjectContext } from "../src/index.ts";

const project = `cc_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const day = "2026-11-16";
const ctx: ProjectContext = { projectId: project, today: day, keepDays: 30, conversions: ["demo"] };
let ch: ClickHouseClient;

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const base = { project_id: project, day, visitor_id: 1, consented: 0, hostname: "example.com", channel: "Direct", device: "desktop", country: "US", retention_days: 36500, sample_rate: 1, path: "/", route: "/" };
  const ev = (session: number, at: string, type: string, name?: string, value_micros?: number) =>
    ({ ...base, event_id: randomUUID(), ts: `${day} ${at}`, session_id: session, type, ...(name ? { name } : {}), ...(value_micros ? { value_micros, currency: "EUR" } : {}) });
  await ch.insert({ table: "events", format: "JSONEachRow", values: [
    ev(1, "08:00:00", "pageview"), ev(1, "08:00:05", "custom", clickEvent("demo"), 50_000_000), // a click before the conversion was set
    ev(2, "11:00:00", "pageview"), ev(2, "11:00:05", "custom", clickEvent("demo"), 50_000_000), // a click after
    ev(3, "11:30:00", "pageview"), ev(3, "11:30:05", "custom", "demo"),                          // the site's own event named like the key
  ] });
});
afterAll(async () => {
  for (const t of ["events", "sessions", "r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_events_daily"])
    await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: project } });
  await ch.close();
});

const demos = async (defs: ConversionDef[]) => {
  await rebuildDay(ch, project, day, defs);
  const a = await runQuery(ch, { metrics: ["conversions[demo]", "conversion_value[demo]"], period: "today", compare: "none" }, ctx);
  return { n: a.totals["conversions[demo]"]!.value, value: a.totals["conversion_value[demo]"]!.value };
};

describe("a click conversion", () => {
  it("is sent by the tag as conversion_<key>, a name GOAL_NAME takes", () => {
    expect(clickEvent("demo")).toBe("conversion_demo");
  });

  it("counts the tag's event from the moment it was set, after a rebuild too, never the site's event named like the key", async () => {
    const click: ConversionDef = { key: "demo", rule: { click: ".book-demo" }, since: `${day}T10:00:00.000Z`, value: { fixed: { amount_micros: 50_000_000, currency: "EUR" } } };
    expect(await demos([click])).toEqual({ n: 1, value: 50 });
    // without a start it would have counted both clicks: the start is what keeps the earlier one out
    expect((await demos([{ ...click, since: `${day}T07:00:00.000Z` }])).n).toBe(2);
  });

  it("the tag's event never counts for an event conversion of the same key", async () => {
    expect((await demos([{ key: "demo", rule: { event: "demo" } }])).n).toBe(1); // session 3 only
  });
});
