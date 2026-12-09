/** The `mcp` catalog table: MCP tool calls read through `query` and `describe_data`. */
import { describe, expect, it } from "vitest";
import { checkSpec, compile, describeCatalog, METRICS, SpecError, TABLES, type ProjectContext } from "../src/index.ts";

const ctx: ProjectContext = { projectId: "p1", today: "2026-12-09", keepDays: 400, conversions: [] };
const sql = (spec: object) => compile(checkSpec({ period: "last_7_days", ...spec } as never, ctx), "p1").sql;

describe("mcp catalog", () => {
  it("the mcp table reads mcp_tool_calls with FINAL", () => {
    expect(TABLES.mcp.from).toBe("mcp_tool_calls FINAL");
  });

  it("five mcp metrics, all on the mcp table", () => {
    const mcp = METRICS.filter(m => m.table === "mcp");
    expect(mcp.map(m => m.key)).toEqual(["mcp_calls", "mcp_failed", "mcp_error_rate", "mcp_duration_p75", "mcp_sessions"]);
    expect(JSON.stringify(mcp)).not.toContain("distinct_id");
  });

  it("the release is a dimension", () => {
    expect(TABLES.mcp.dims.mcp_release).toBe("server_version");
    expect(sql({ metrics: ["mcp_error_rate"], dimensions: ["mcp_tool", "mcp_client", "mcp_release"] })).toContain("server_version AS d2");
  });

  it("calls and failures by tool", () => {
    const s = sql({ metrics: ["mcp_calls", "mcp_failed"], dimensions: ["mcp_tool"] });
    expect(s).toContain("FROM mcp_tool_calls FINAL");
    expect(s).toContain("sumIf(1, ");
    expect(s).toContain("sumIf(ok = 0, ");
    expect(s).toContain("tool AS d0");
    expect(s).not.toContain("FROM r_builds");
  });

  it("the error rate divides failures by calls", () => {
    expect(sql({ metrics: ["mcp_error_rate"] })).toContain("/ nullIf((sumIf(1, ");
  });

  it("p75 reads the raw column", () => {
    expect(sql({ metrics: ["mcp_duration_p75"] })).toContain("quantileIf(0.75)(duration_ms, ");
  });

  it("sessions leave empty ids out", () => {
    expect(sql({ metrics: ["mcp_sessions"] })).toContain("uniqExactIf(nullIf(session_id, ''), ");
  });

  it("a client that didn't say reads (unknown)", () => {
    expect(TABLES.mcp.dims.mcp_client).toBe("if(client = '', '(unknown)', client)");
  });

  it("an mcp metric with a visit dimension is refused", () => {
    expect(() => checkSpec({ metrics: ["mcp_calls"], dimensions: ["channel"], period: "last_7_days" } as never, ctx)).toThrow(SpecError);
    expect(() => checkSpec({ metrics: ["mcp_calls"], dimensions: ["channel"], period: "last_7_days" } as never, ctx)).toThrow(/"channel" can't be used with mcp_calls/);
  });

  it("checkSpec alone still refuses two tables", () => {
    expect(() => checkSpec({ metrics: ["mcp_calls", "visits"], period: "last_7_days" } as never, ctx)).toThrow(/different data/);
  });

  it("describe_data lists them with their dimensions and note", () => {
    const d = describeCatalog();
    const calls = d.metrics.find(m => m.key === "mcp_calls")!;
    expect(calls.dimensions).toEqual(["day", "week", "month", "weekday", "mcp_tool", "mcp_client", "mcp_server", "mcp_error_kind", "mcp_release"]);
    expect(calls.note).toContain("@nextanalytica/mcp-analytics");
    const keys = d.dimensions.map(x => x.key);
    for (const k of ["mcp_tool", "mcp_client", "mcp_server", "mcp_error_kind", "mcp_release"]) expect(keys).toContain(k);
    expect(d.dimensions.find(x => x.key === "mcp_release")!.label).toBe("MCP server version");
  });
});
