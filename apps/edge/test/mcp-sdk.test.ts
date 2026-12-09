/**
 * The SDK (packages/mcp-analytics) against the edge's real `mcpCalls`: the two sides keep their limits in two places
 * (`src/mcp.ts` here, `record.ts` and `sender.ts` there), and this file proves they are the same.
 */
import { createMcpAnalytics } from "@nextanalytica/mcp-analytics";
import { describe, expect, it } from "vitest";
import { MAX_CALLS, createSender } from "../../../packages/mcp-analytics/src/sender";
import { checkCall, type WireCall } from "../../../packages/mcp-analytics/src/record";
import { MCP_MAX_CALLS, checkMcpBatch, mcpCalls } from "../src/mcp";
import { sha256hex } from "../src/server";

const KEY = "nask_" + "k".repeat(32), project = { projectId: "p1", domain: "example.com", tz: "Europe/Kyiv", retention_days: 30, region: "us" as const };
const NOW = 1_700_000_000_000, ID = "0193c4a2-7b1e-7c3d-9f00-1a2b3c4d5e6f";
const id = (n: number) => `0193c4a2-7b1e-7c3d-9f00-${String(n).padStart(12, "0")}`;

async function edge(now = NOW) {
  const hash = await sha256hex(KEY), rows: Record<string, unknown>[] = [], statuses: number[] = [], bodies: string[] = [];
  const d: Parameters<typeof mcpCalls>[1] = { keyFor: async h => (h === hash ? "na_example" : null), lookup: async k => (k === "na_example" ? project : null),
    sink: async r => void rows.push(...(r as Record<string, unknown>[])), now };
  // The SDK's `fetch` option: each request goes to the edge's own handler, and the answer is the edge's.
  const fetchEdge = (async (url: string, init: RequestInit) => {
    bodies.push(init.body as string);
    const r = await mcpCalls(new Request(url, init), d);
    statuses.push(r.status);
    return new Response(null, { status: r.status });
  }) as unknown as typeof fetch;
  return { fetchEdge, rows, statuses, bodies };
}

// The spec's example call (the core sends no user_id) and the per-call cases of the edge test's "refuses the whole batch" list.
const example = (o: Record<string, unknown> = {}) => ({ id: ID, ts: NOW, server: "acme", server_version: "1.4.0", tool: "search_orders", ok: false, error_kind: "tool_error", duration_ms: 412,
  client: "cursor", client_version: "2.3.1", client_source: "initialize", session: "6f1c", session_source: "transport", args_keys: ["limit", "q"], result_size: 96, ...o }) as unknown as WireCall;
const refused: [string, Record<string, unknown>][] = [
  ["id not a uuid", { id: "not-a-uuid" }], ["ts a string", { ts: "1" }], ["empty server", { server: "" }], ["tool with a space", { tool: "has space" }], ["ok a string", { ok: "yes" }],
  ["error_kind on ok", { ok: true, error_kind: "tool_error" }], ["no error_kind when not ok", { error_kind: undefined }], ["unknown error_kind", { error_kind: "boom" }],
  ["negative duration", { duration_ms: -1 }], ["fractional duration", { duration_ms: 1.5 }], ["duration over an hour", { duration_ms: 3_600_001 }],
  ["unknown client_source", { client_source: "oauth" }], ["unknown session_source", { session_source: "meta" }],
  ["21 args_keys", { args_keys: Array.from({ length: 21 }, (_, i) => `k${i}`) }], ["args_key with a comma", { args_keys: ["a,b"] }],
  ["negative result_size", { result_size: -1 }], ["user_id of 201 characters", { user_id: "u".repeat(201) }],
  ["server of 101 characters", { server: "s".repeat(101) }], ["tool of 129 characters", { tool: "t".repeat(129) }], ["client of 101 characters", { client: "c".repeat(101) }],
  ["client_version of 65 characters", { client_version: "v".repeat(65) }], ["session of 201 characters", { session: "s".repeat(201) }],
  ["result_size over 4,294,967,295", { result_size: 4_294_967_296 }], ["empty client", { client: "" }], ["args_key of 65 characters", { args_keys: ["k".repeat(65)] }],
];
const heavy = (n: number): WireCall => ({ id: id(n), ts: NOW, server: "€".repeat(100), tool: "ping", ok: true, duration_ms: 3, client: "€".repeat(100), client_version: "€".repeat(64),
  client_source: "initialize", session: "ж".repeat(200), session_source: "transport", args_keys: Array.from({ length: 20 }, (_, i) => `${String(i).padStart(2, "0")}${"k".repeat(62)}`) });

describe("the SDK and the edge", () => {
  it("the SDK's limits are the edge's", () => {
    expect(MAX_CALLS).toBe(MCP_MAX_CALLS);
    expect(checkCall(example())).toBe(true);
    expect(checkMcpBatch({ sdk: "ts/0.1.0", calls: [example()] })).not.toBeNull();
    for (const [name, over] of refused) {
      expect(checkCall(example(over)), `checkCall: ${name}`).toBe(false);
      expect(checkMcpBatch({ sdk: "ts/0.1.0", calls: [example(over)] }), `checkMcpBatch: ${name}`).toBeNull();
    }
  });

  it("the two take every field at its limit", () => {
    const widest = example({ server: "s".repeat(100), tool: "t".repeat(128), client: "c".repeat(100), client_version: "v".repeat(64), session: "s".repeat(200), duration_ms: 3_600_000,
      result_size: 4_294_967_295, args_keys: Array.from({ length: 20 }, () => "k".repeat(64)) });
    expect(checkCall(widest)).toBe(true);
    expect(checkMcpBatch({ calls: [widest] })).not.toBeNull();
  });

  it("the edge takes every batch the SDK cuts", async () => {
    const { fetchEdge, rows, statuses, bodies } = await edge(), errors: unknown[] = [];
    const sender = createSender({ key: KEY, endpoint: "https://t.nextanalytica.app/m", fetch: fetchEdge, onError: e => void errors.push(e) });
    const calls = Array.from({ length: 50 }, (_, i) => heavy(i));
    for (const c of calls) sender.add(c);
    await sender.flush();
    expect(errors).toEqual([]);
    expect(statuses.length).toBeGreaterThanOrEqual(3);
    expect(statuses.every(s => s === 202)).toBe(true);
    expect(bodies.every(b => new TextEncoder().encode(b).length <= 65_536)).toBe(true);
    expect(rows).toHaveLength(50);
    expect(rows.map(r => r.event_id).sort()).toEqual(calls.map(c => c.id).sort());
    expect(rows[0]).toMatchObject({ type: "mcp_call", server: "€".repeat(100), session_id: "ж".repeat(200), sdk: "ts/0.1.0", ok: 1 });
  });

  it("a call the SDK records through its public API is a row", async () => {
    const { fetchEdge, rows } = await edge(Date.now()), errors: unknown[] = []; // the SDK stamps its own clock
    const analytics = createMcpAnalytics({ key: KEY, server: "acme", serverVersion: "1.4.0", endpoint: "https://t.nextanalytica.app/m", fetch: fetchEdge, onError: e => void errors.push(e) });
    // A server in the shape of a v2 McpServer: the middleware is all the SDK needs from it.
    let middleware!: (req: unknown, ctx: unknown, next: () => Promise<unknown>) => Promise<unknown>;
    const server = { server: { use: (_m: string, f: typeof middleware) => { middleware = f; }, getClientVersion: () => ({ name: "cursor", version: "2.3.1" }) } };
    analytics.track(server);
    await middleware({ params: { name: "search_orders", arguments: { q: "ann@example.com", limit: 2 } } }, { sessionId: "t1" }, async () => ({ isError: true, content: [{ type: "text", text: "secret" }] }));
    await analytics.flush();
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "mcp_call", tool: "search_orders", ok: 0, error_kind: "tool_error", args_keys: "limit,q", client: "cursor", client_version: "2.3.1",
      client_source: "initialize", session_id: "t1", session_source: "transport", server: "acme", server_version: "1.4.0", sdk: "ts/0.1.0" });
    expect(JSON.stringify(rows)).not.toContain("ann@example.com");
    expect(JSON.stringify(rows)).not.toContain("secret");
  });
});
