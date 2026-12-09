/**
 * The MCP servers a project has sent calls from lately (`mcp_tool_calls` rows, read with FINAL): what `check_setup`
 * shows a developer who just installed the SDK.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { mcpServers } from "../src/index.ts";

const project = `it_mcpsrv_${process.env.IT_RUN ?? Date.now()}`.replace(/[^a-z0-9_]/gi, "_");
const other = `${project}_other`;
const NOW = new Date();
const at = (min: number) => new Date(NOW.getTime() - min * 60_000);
const sql = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
let ch: ClickHouseClient;

const call = (p: string, server: string, version: string, min: number, o: Partial<Record<string, unknown>> = {}) => ({
  project_id: p, day: at(min).toISOString().slice(0, 10), event_id: randomUUID(), ts: sql(at(min)), received_at: sql(at(min)),
  server, server_version: version, tool: "search_orders", ok: 1, error_kind: "", duration_ms: 100, client: "cursor", client_version: "1",
  client_source: "initialize", session_id: "s1", session_source: "transport", args_keys: [], result_size: 10, sdk: "test", retention_days: 400, ...o,
});

beforeAll(async () => {
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  const dup = call(project, "acme", "1.4.0", 30);
  await ch.insert({
    table: "mcp_tool_calls", format: "JSONEachRow", values: [
      call(project, "acme", "1.4.0", 60), call(project, "acme", "1.4.0", 50, { ok: 0, error_kind: "tool_error" }),
      call(project, "acme", "1.5.0", 20), call(project, "acme", "", 40),
      call(project, "beta", "0.1.0", 90),
      // the server's clock is five minutes ahead: it arrived two minutes ago, so it still shows
      call(project, "beta", "0.1.0", -5, { received_at: sql(at(2)) }),
      // eight days old: outside the week
      call(project, "acme", "1.0.0", 60 * 24 * 8),
      // another project's
      call(other, "gamma", "9.9.9", 10),
      // a call sent twice is one call
      dup, { ...dup, received_at: sql(at(0)) },
    ],
  });
});
afterAll(async () => {
  await ch.command({ query: "DELETE FROM mcp_tool_calls WHERE project_id IN ({a:String}, {b:String})", query_params: { a: project, b: other } });
  await ch.close();
});

describe("mcpServers", () => {
  it("lists each server with its versions and calls", async () => {
    // acme: 1.4.0 x 3 (one failed, one sent twice counts once), 1.5.0 x 1, an empty version x 1 = 5 calls
    expect(await mcpServers(ch, project, NOW)).toEqual([
      // last_at is the latest arrival: the call sent twice came again just now
      { server: "acme", versions: ["1.4.0", "1.5.0"], calls_7d: 5, failed_7d: 1, last_at: at(0).toISOString() },
      { server: "beta", versions: ["0.1.0"], calls_7d: 2, failed_7d: 0, last_at: at(2).toISOString() },
    ]);
  });
  it("shows nothing for a project with no calls", async () => {
    expect(await mcpServers(ch, `${project}_none`, NOW)).toEqual([]);
  });
});
