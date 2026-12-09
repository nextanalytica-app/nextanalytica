/**
 * Which MCP servers have sent tool calls lately (the `mcp_tool_calls` rows, read with FINAL so a call sent twice counts
 * once): what `check_setup` shows a developer who just installed the SDK.
 */
import type { ClickHouseClient } from "@clickhouse/client";

/** How far back a server counts as seen. */
export const MCP_SERVER_DAYS = 7;

export async function mcpServers(ch: ClickHouseClient, projectId: string, now: Date = new Date()): Promise<{ server: string; versions: string[]; calls_7d: number; failed_7d: number; last_at: string }[]> {
  const since = now.getTime() - MCP_SERVER_DAYS * 86_400_000;
  const rows = (await (await ch.query({
    // arrival is received_at, our clock: a server whose own clock (ts) runs ahead still shows. The days bound the read to
    // the sorting key: a call's day comes from its ts, which the edge keeps within a day of its clock
    query: `SELECT server, arraySort(arrayFilter(v -> v != '', groupUniqArray(server_version))) AS versions, count() AS calls,
        countIf(ok = 0) AS failed, toUnixTimestamp64Milli(max(received_at)) AS last_ms FROM mcp_tool_calls FINAL
      WHERE project_id = {p:String} AND day >= {sinceDay:Date}
        AND received_at >= fromUnixTimestamp64Milli({since:Int64}) AND received_at <= fromUnixTimestamp64Milli({until:Int64})
      GROUP BY server ORDER BY calls DESC, server`,
    query_params: { p: projectId, since, sinceDay: new Date(since - 2 * 86_400_000).toISOString().slice(0, 10), until: now.getTime() },
    format: "JSONEachRow",
  })).json()) as { server: string; versions: string[]; calls: string; failed: string; last_ms: string }[];
  return rows.map(r => ({ server: r.server, versions: r.versions, calls_7d: Number(r.calls), failed_7d: Number(r.failed), last_at: new Date(Number(r.last_ms)).toISOString() }));
}
