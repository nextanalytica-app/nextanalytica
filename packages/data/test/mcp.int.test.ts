/**
 * MCP tool calls (`mcp_tool_calls` rows) read through `query` as the `mcp` table: rows in directly, then the counts,
 * rates and the release check the seed implies. A call sent twice is one call (FINAL).
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { runQuery, SpecError, type ProjectContext } from "../src/index.ts";

const project = `it_mcp_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const other = `${project}_other`, rel = `${project}_rel`;
const D = "2026-12-08";
const ctx: ProjectContext = { projectId: project, today: "2026-12-09", keepDays: 400, conversions: [] };
const ctxRel: ProjectContext = { ...ctx, projectId: rel };
let ch: ClickHouseClient;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const call = (p: string, tool: string, o: Partial<Record<string, unknown>> = {}) => ({
  project_id: p, day: D, event_id: randomUUID(), ts: `${D} 12:00:00.000`, received_at: `${D} 12:00:01.000`,
  server: "acme", server_version: "1.0.0", tool, ok: 1, error_kind: "", duration_ms: 100, client: "cursor", client_version: "1",
  client_source: "initialize", session_id: "s1", session_source: "transport", args_keys: [], result_size: 10, sdk: "test", retention_days: 400, ...o,
});

const main = [
  call(project, "search_orders", { event_id: id(1), ok: 1, duration_ms: 100, client: "cursor" }),
  call(project, "search_orders", { event_id: id(2), ok: 0, error_kind: "tool_error", duration_ms: 200, client: "cursor" }),
  call(project, "search_orders", { event_id: id(3), ok: 1, duration_ms: 300, client: "" }),
  // the first call sent again: same id, a later received_at
  call(project, "search_orders", { event_id: id(1), ok: 1, duration_ms: 100, client: "cursor", received_at: `${D} 12:00:09.000` }),
  call(project, "get_order", { event_id: id(4), ok: 1, client: "", session_id: "" }),
];
// another project's calls, which no number of the first may show
const others = Array.from({ length: 6 }, () => call(other, "search_orders", { ok: 0, error_kind: "exception", duration_ms: 900 }));

const many = (n: number, tool: string, version: string, extra: Partial<Record<string, unknown>> = {}, failed = 0) =>
  Array.from({ length: n }, (_, i) => call(rel, tool, { server_version: version, duration_ms: 100, ...extra, ...(i < failed ? { ok: 0, error_kind: "tool_error" } : {}) }));
const release = [
  ...many(10, "search_orders", "1.4.0", {}, 1),
  ...many(10, "get_order", "1.4.0"),
  ...many(5, "search_orders", "1.5.0", { duration_ms: 400, client: "cursor" }, 4),
  ...many(5, "search_orders", "1.5.0", { duration_ms: 400, client: "claude-ai" }, 1),
  ...many(10, "get_order", "1.5.0"),
];

const q = (spec: object, c = ctx) => runQuery(ch, { period: { from: D, to: D }, compare: "none", limit: 50, ...spec } as never, c);

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  await ch.insert({ table: "mcp_tool_calls", values: [...main, ...others, ...release], format: "JSONEachRow" });
});
afterAll(async () => {
  await ch.command({ query: "DELETE FROM mcp_tool_calls WHERE project_id IN ({a:String}, {b:String}, {c:String})", query_params: { a: project, b: other, c: rel } });
  await ch.close();
});

describe("mcp", () => {
  it("counts a call sent twice once", async () => {
    const a = await q({ metrics: ["mcp_calls"], dimensions: ["mcp_tool"] });
    expect(Object.fromEntries(a.rows.map(r => [r.dims.mcp_tool, r.values.mcp_calls.value]))).toEqual({ search_orders: 3, get_order: 1 });
  });

  it("the error rate and failures by tool", async () => {
    const a = await q({ metrics: ["mcp_failed", "mcp_error_rate"], dimensions: ["mcp_tool"] });
    const so = a.rows.find(r => r.dims.mcp_tool === "search_orders")!;
    expect(so.values.mcp_failed.value).toBe(1);
    expect(so.values.mcp_error_rate.value).toBeCloseTo(1 / 3, 4);
  });

  it("a client that didn't say reads (unknown)", async () => {
    const a = await q({ metrics: ["mcp_calls"], dimensions: ["mcp_client"] });
    expect(Object.fromEntries(a.rows.map(r => [r.dims.mcp_client, r.values.mcp_calls.value]))).toEqual({ cursor: 2, "(unknown)": 2 });
  });

  it("p75 of the call time", async () => {
    const a = await q({ metrics: ["mcp_duration_p75"], dimensions: ["mcp_tool"], filters: [{ dimension: "mcp_tool", value: "search_orders" }] });
    const v = a.rows[0].values.mcp_duration_p75.value as number;
    expect(v).toBeGreaterThanOrEqual(200);
    expect(v).toBeLessThanOrEqual(300);
  });

  it("another project's calls are never read", async () => {
    const a = await q({ metrics: ["mcp_calls", "mcp_failed"] });
    expect(a.totals.mcp_calls.value).toBe(4);
    expect(a.totals.mcp_failed.value).toBe(1);
  });

  it("MCP calls and visits in one ask", async () => {
    const a = await q({ metrics: ["mcp_calls", "visits"], dimensions: ["day"] });
    const row = a.rows.find(r => r.dims.day === D)!;
    expect(row.values.mcp_calls.value).toBe(4);
    expect(a.totals.mcp_calls.value).toBe(4);
    expect(a.totals.visits?.value ?? 0).toBe(0);
  });

  it("the release check: one tool fails more often in the new version", async () => {
    const a = await q({ metrics: ["mcp_calls", "mcp_error_rate", "mcp_duration_p75"], dimensions: ["mcp_tool", "mcp_release"] }, ctxRel);
    const by = (t: string, v: string) => a.rows.find(r => r.dims.mcp_tool === t && r.dims.mcp_release === v)!.values;
    expect(by("search_orders", "1.4.0").mcp_calls.value).toBe(10);
    expect(by("search_orders", "1.4.0").mcp_error_rate.value).toBeCloseTo(0.1, 4);
    expect(by("search_orders", "1.5.0").mcp_calls.value).toBe(10);
    expect(by("search_orders", "1.5.0").mcp_error_rate.value).toBeCloseTo(0.5, 4);
    const p75 = by("search_orders", "1.5.0").mcp_duration_p75.value as number;
    expect(p75).toBeGreaterThan(399);
    expect(p75).toBeLessThan(401);
    expect(by("get_order", "1.4.0").mcp_error_rate.value).toBe(0);
    expect(by("get_order", "1.5.0").mcp_error_rate.value).toBe(0);

    const c = await q({
      metrics: ["mcp_failed", "mcp_calls"], dimensions: ["mcp_tool", "mcp_client", "mcp_release"],
      filters: [{ dimension: "mcp_tool", value: "search_orders" }, { dimension: "mcp_release", value: "1.5.0" }],
    }, ctxRel);
    const got = Object.fromEntries(c.rows.map(r => [r.dims.mcp_client, [r.values.mcp_failed.value, r.values.mcp_calls.value]]));
    expect(got).toEqual({ cursor: [4, 5], "claude-ai": [1, 5] });
  });

  it("an MCP dimension with visits is refused, with the reason", async () => {
    const p = q({ metrics: ["mcp_calls", "visits"], dimensions: ["mcp_tool"] });
    await expect(p).rejects.toThrow(SpecError);
    await expect(p).rejects.toThrow(/"mcp_tool" can't be used with visits/);
  });
});
