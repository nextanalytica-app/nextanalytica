/**
 * Tool calls of a customer's MCP server: the server key is the only door; each call becomes one `mcp_call` row in the
 * project's region; the call's own ts is kept or the call is left out; no end-user id is stored.
 */
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { mcpCalls } from "../src/mcp";
import { sha256hex } from "../src/server";

const KEY = "nask_" + "k".repeat(32), project = { projectId: "p1", domain: "example.com", tz: "Europe/Kyiv", retention_days: 30, region: "us" as const };
const NOW = 1_700_000_000_000, DAY = 86_400_000, ID = "0193c4a2-7b1e-7c3d-9f00-1a2b3c4d5e6f";
const raw = (text: string, auth = `Bearer ${KEY}`) => new Request("https://t.nextanalytica.app/m", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: text });
const req = (body: unknown, auth?: string) => raw(JSON.stringify(body), auth);
const call = (o: object = {}) => ({ id: ID.toUpperCase(), ts: NOW, server: "acme", server_version: "1.4.0", tool: "search_orders", ok: false, error_kind: "tool_error", duration_ms: 412,
  client: "cursor", client_version: "2.3.1", client_source: "initialize", session: "6f1c", session_source: "transport", user_id: "user_829", args_keys: ["limit", "q"], result_size: 96, ...o });
const minimal = (o: object = {}) => ({ id: ID, ts: NOW, server: "acme", tool: "ping", ok: true, duration_ms: 3, client_source: "none", session_source: "idle", ...o });
const batch = (calls: object[], sdk: string | null = "ts/0.1.0") => ({ ...(sdk === null ? {} : { sdk }), calls });

async function setup(over: { entry?: object; now?: number; limit?: (k: string) => Promise<boolean>; blocked?: () => boolean } = {}) {
  const hash = await sha256hex(KEY), got: { rows: Record<string, unknown>[]; region?: string }[] = [], seen: unknown[][] = [];
  const d: Parameters<typeof mcpCalls>[1] = { keyFor: async h => (h === hash ? "na_example" : null), lookup: async k => (k === "na_example" ? { ...project, ...over.entry } : null),
    sink: async (rows, region) => void got.push({ rows: rows as Record<string, unknown>[], region }), seen: (...a) => void seen.push(a), now: over.now ?? NOW,
    limit: over.limit, blocked: over.blocked };
  return { d, got, seen };
}

describe("mcp calls", () => {
  it("accepts a batch and writes one row per call to the project's region", async () => {
    const { d, got } = await setup();
    const r = await mcpCalls(req(batch([call(), call({ id: "0193c4a2-7b1e-7c3d-9f00-1a2b3c4d5e70" })])), d);
    expect(r).toEqual({ status: 202, accepted: 2 });
    expect(got[0]!.region).toBe("us");
    expect(got[0]!.rows).toHaveLength(2);
    expect(got[0]!.rows[0]).toEqual({ project_id: "p1", type: "mcp_call", ts: new Date(NOW).toISOString(), received_at: new Date(NOW).toISOString(), tz: "Europe/Kyiv", retention_days: 30,
      event_id: ID, server: "acme", server_version: "1.4.0", tool: "search_orders", ok: 0, error_kind: "tool_error", duration_ms: 412, client: "cursor", client_version: "2.3.1",
      client_source: "initialize", session_id: "6f1c", session_source: "transport", args_keys: "limit,q", result_size: 96, sdk: "ts/0.1.0" });
    expect(JSON.stringify(got)).not.toContain("user_829");
  });
  it("leaves absent fields empty", async () => {
    const { d, got } = await setup();
    expect((await mcpCalls(req(batch([minimal()], null)), d)).status).toBe(202);
    expect(got[0]!.rows[0]).toMatchObject({ server_version: "", error_kind: "", client: "", client_version: "", session_id: "", args_keys: "", result_size: 0, sdk: "", ok: 1 });
  });
  it("asks the key's own mcp bucket", async () => {
    const asked: string[] = [];
    const { d, got } = await setup({ limit: async k => (asked.push(k), false) });
    expect((await mcpCalls(req(batch([call()])), d)).status).toBe(429);
    expect(asked).toEqual(["mcp:na_example"]);
    expect(got).toEqual([]);
  });
  const bad: [string, unknown][] = [
    ["51 calls", batch(Array.from({ length: 51 }, () => call()))], ["no calls", batch([])], ["id not a uuid", batch([call({ id: "not-a-uuid" })])],
    ["ts a string", batch([call({ ts: "1" })])], ["empty server", batch([call({ server: "" })])], ["tool with a space", batch([call({ tool: "has space" })])],
    ["ok a string", batch([call({ ok: "yes" })])], ["error_kind on ok", batch([call({ ok: true, error_kind: "tool_error" })])],
    ["no error_kind when not ok", batch([minimal({ ok: false })])], ["unknown error_kind", batch([call({ error_kind: "boom" })])],
    ["negative duration", batch([call({ duration_ms: -1 })])], ["fractional duration", batch([call({ duration_ms: 1.5 })])], ["duration over an hour", batch([call({ duration_ms: 3_600_001 })])],
    ["unknown client_source", batch([call({ client_source: "oauth" })])], ["unknown session_source", batch([call({ session_source: "meta" })])],
    ["21 args_keys", batch([call({ args_keys: Array.from({ length: 21 }, (_, i) => `k${i}`) })])], ["args_key with a comma", batch([call({ args_keys: ["a,b"] })])],
    ["negative result_size", batch([call({ result_size: -1 })])], ["user_id of 201 characters", batch([call({ user_id: "u".repeat(201) })])],
    ["sdk of 41 characters", batch([call()], "s".repeat(41))],
  ];
  it.each(bad)("refuses the whole batch when any call is off: %s", async (_n, body) => {
    const { d, got } = await setup();
    expect((await mcpCalls(req(body), d)).status).toBe(400);
    expect(got).toEqual([]);
  });
  it("refuses a body that isn't JSON", async () => {
    const { d, got } = await setup();
    expect((await mcpCalls(raw("{nope"), d)).status).toBe(400);
    expect(got).toEqual([]);
  });
  it("drops a server version that isn't a release label, keeps the call", async () => {
    const { d, got } = await setup();
    expect(await mcpCalls(req(batch([call({ server_version: "1.4 beta" })])), d)).toEqual({ status: 202, accepted: 1 });
    expect(got[0]!.rows[0]).toMatchObject({ server_version: "" });
  });
  it("a call whose ts is more than a day off is left out, the others kept", async () => {
    const { d, got } = await setup();
    const other = "0193c4a2-7b1e-7c3d-9f00-1a2b3c4d5e70";
    expect(await mcpCalls(req(batch([call({ ts: NOW - 2 * DAY }), call({ id: other })])), d)).toEqual({ status: 202, accepted: 1 });
    expect(got).toHaveLength(1);
    expect(got[0]!.rows).toHaveLength(1);
    expect(got[0]!.rows[0]!.event_id).toBe(other);
    expect(await mcpCalls(req(batch([call({ ts: NOW - 2 * DAY })])), d)).toEqual({ status: 202, accepted: 0 });
    expect(await mcpCalls(req(batch([call({ ts: NOW + 2 * DAY })])), d)).toEqual({ status: 202, accepted: 0 });
    expect(got).toHaveLength(1);
    expect(await mcpCalls(req(batch([call({ ts: NOW - DAY + 1 })])), d)).toEqual({ status: 202, accepted: 1 });
  });
  it("the edge never changes a kept ts", async () => {
    const { d, got } = await setup();
    await mcpCalls(req(batch([call({ ts: NOW - 3_600_000 })])), d);
    expect(got[0]!.rows[0]!.ts).toBe(new Date(NOW - 3_600_000).toISOString());
  });
  it("the same body received on either side of local midnight is the same row", async () => {
    const ts = Date.parse("2026-12-09T21:59:59.500Z");
    const before = await setup({ now: Date.parse("2026-12-09T21:59:59.900Z") }), after = await setup({ now: Date.parse("2026-12-09T22:00:00.900Z") });
    const body = batch([call({ ts })]);
    await mcpCalls(req(body), before.d);
    await mcpCalls(req(body), after.d);
    const a = before.got[0]!.rows[0]!, b = after.got[0]!.rows[0]!;
    const { received_at: ra, ...restA } = a, { received_at: rb, ...restB } = b;
    expect(ra).not.toBe(rb);
    expect(restA).toEqual(restB);
    expect(a.ts).toBe("2026-12-09T21:59:59.500Z");
    expect(a.event_id).toBe(b.event_id);
    for (const s of [before, after]) {
      const old = batch([call({ ts: s.d.now! - 2 * DAY })]);
      expect(await mcpCalls(req(old), s.d)).toEqual({ status: 202, accepted: 0 });
      expect(s.got).toHaveLength(1);
    }
  });
  it("a project that isn't live is noted, nothing kept", async () => {
    const { d, got, seen } = await setup({ entry: { live: false } });
    expect(await mcpCalls(req(batch([call()])), d)).toEqual({ status: 202, accepted: 0 });
    expect(seen).toEqual([["na_example", "server", "server", ["mcp_call"]]]);
    expect(got).toEqual([]);
  });
  it("no key or an unknown key: 401", async () => {
    const { d, got } = await setup();
    expect((await mcpCalls(req(batch([call()]), ""), d)).status).toBe(401);
    expect((await mcpCalls(req(batch([call()]), "Bearer nask_" + "x".repeat(32)), d)).status).toBe(401);
    expect(got).toEqual([]);
  });
  it("a blocked key: 403", async () => {
    const { d, got } = await setup({ blocked: () => true });
    expect((await mcpCalls(req(batch([call()])), d)).status).toBe(403);
    expect(got).toEqual([]);
  });
  it("the worker routes POST /m", async () => {
    const ctx = { waitUntil: () => {} } as never;
    const env = { KEYS: { get: async (k: string) => (k.startsWith("salt:") ? "day" : null), put: async () => {} }, KAFKA_REST_URL: "https://kafka.example" } as never;
    const post = await worker.fetch(new Request("https://t.nextanalytica.app/m", { method: "POST", body: "{}", headers: { "cf-connecting-ip": "192.0.2.5" } }), env, ctx);
    expect(post.status).toBe(401);
    const get = await worker.fetch(new Request("https://t.nextanalytica.app/m", { method: "GET" }), env, ctx);
    expect(get.status).not.toBe(401);
  });
});
