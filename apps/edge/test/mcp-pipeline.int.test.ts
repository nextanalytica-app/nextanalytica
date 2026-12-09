import { execFile } from "node:child_process";
import { createConnection } from "node:net";
import { promisify } from "node:util";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { Client as ClientV2 } from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport as TransportV1 } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer as ServerV1 } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport as TransportV2, McpServer as ServerV2 } from "@modelcontextprotocol/server";
import { mcpServers, runQuery } from "@nextanalytica/data";
import { createMcpAnalytics } from "@nextanalytica/mcp-analytics";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { IT, STACK } from "../../../vitest.shared";
import worker from "../src/index";
import { sha256hex } from "../src/server";

/**
 * MCP tool calls on the local stack, every call over the whole path: the SDK of an MCP server → the edge worker's
 * `fetch` (POST /m) → Kafka through its REST proxy → the Go ingest → ClickHouse (the migrated schema, with no end-user
 * id column) → `runQuery` and `mcpServers`. Skipped where Kafka isn't up.
 */
const CH = new URL((process.env.CLICKHOUSE_TEST_URL ?? "http://na:dev-only@127.0.0.1:18123").replace(/\/$/, ""));
const open = (hostPort: string) => new Promise<boolean>((ok) => {
  const [host, port] = hostPort.replace(/^https?:\/\//, "").split(":");
  const s = createConnection({ host, port: Number(port) }, () => { s.end(); ok(true); });
  s.on("error", () => ok(false));
  s.setTimeout(1000, () => { s.destroy(); ok(false); });
});
const kafkaUp = (await open(STACK.kafka[0]!)) && (await open(STACK.kafkaRest));

/** A Map-backed KV, as the worker's own tests use. */
const kv = () => {
  const store = new Map<string, string>();
  return {
    async get(k: string, type?: string) { const v = store.get(k) ?? null; return v !== null && type === "json" ? JSON.parse(v) : v; },
    async put(k: string, v: string) { store.set(k, v); },
    async delete(k: string) { store.delete(k); },
  } as unknown as KVNamespace;
};

/** A project with its server key, seeded in the worker's key list. */
async function seed(KEYS: KVNamespace, projectId: string, letter: string) {
  const serverKey = `nask_${letter.repeat(24)}`, projectKey = `na_${projectId}`;
  await KEYS.put(`srv:${await sha256hex(serverKey)}`, JSON.stringify({ key: projectKey }));
  await KEYS.put(projectKey, JSON.stringify({ projectId, live: true, tz: "UTC", retention_days: 30 }));
  return serverKey;
}

/**
 * A topic, a group, a DLQ and a database of the test's own; `body` sends through the worker, then the Go ingest runs
 * once and `after` reads what it wrote. Everything made is dropped.
 */
async function pipeline(kind: string, body: (edge: { env: Record<string, unknown>; waits: Promise<unknown>[]; fetchEdge: typeof fetch; statuses: number[] }) => Promise<void>,
  after: (ch: ClickHouseClient, admin: { dlqMessages(): Promise<number> }) => Promise<void>) {
  const topic = IT.name(kind), db = IT.db(kind);
  const auth = { url: CH.origin, username: decodeURIComponent(CH.username), password: decodeURIComponent(CH.password) };
  const base = createClient(auth), ch = createClient({ ...auth, database: db });
  const { Kafka } = await import("kafkajs");
  const kafka = new Kafka({ brokers: STACK.kafka }).admin();
  try {
    await base.command({ query: `CREATE DATABASE ${db}` });
    await kafka.connect();
    await kafka.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
    const waits: Promise<unknown>[] = [], statuses: number[] = [];
    const env = { KEYS: kv(), KAFKA_REST_URL: STACK.kafkaRest, TOPIC: topic };
    const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} };
    // The SDK's `fetch`: each request goes to the worker's own handler; nothing leaves the machine.
    const fetchEdge = (async (url: string, init: RequestInit) => {
      const r = await worker.fetch(new Request(url, init), env as never, ctx as never);
      statuses.push(r.status);
      return r;
    }) as unknown as typeof fetch;
    await body({ env, waits, fetchEdge, statuses });
    await Promise.all(waits); // the edge's delivery to Redpanda
    // The Go service, once; the schema is created in its own database.
    await promisify(execFile)("go", ["run", "."], {
      cwd: new URL("../../../services/ingest/", import.meta.url).pathname,
      env: { ...process.env, KAFKA_BROKERS: STACK.kafka.join(","), KAFKA_TOPIC: topic, KAFKA_GROUP: `${topic}-g`, KAFKA_DLQ: `${topic}-dlq`, CLICKHOUSE_URL: `${CH.href.replace(/\/$/, "")}/${db}`, INGEST_ONCE: "1" },
      timeout: 120_000,
    });
    await after(ch, {
      async dlqMessages() {
        if (!(await kafka.listTopics()).includes(`${topic}-dlq`)) return 0;
        return (await kafka.fetchTopicOffsets(`${topic}-dlq`)).reduce((n, p) => n + Number(p.high) - Number(p.low), 0);
      },
    });
  } finally {
    await kafka.deleteTopics({ topics: [topic, `${topic}-dlq`] }).catch(() => undefined);
    await kafka.deleteGroups([`${topic}-g`]).catch(() => undefined);
    await kafka.disconnect();
    await ch.close();
    await base.command({ query: `DROP DATABASE IF EXISTS ${db}` });
    await base.close();
  }
}

const count = async (ch: ClickHouseClient, sql: string, params: Record<string, unknown> = {}) =>
  Number(((await (await ch.query({ query: sql, query_params: params, format: "JSONEachRow" })).json()) as { n: string }[])[0]!.n);

/** How many rows of the tables that could hold an id, for the project, contain the text in any column (case-insensitive). */
async function rowsWithText(ch: ClickHouseClient, project: string, text: string) {
  let n = 0;
  for (const table of ["mcp_tool_calls", "events", "persons", "person_distinct_id"])
    n += await count(ch, `SELECT count() AS n FROM ${table} WHERE project_id = {p:String} AND positionCaseInsensitive(toString(tuple(*)), {t:String}) > 0`, { p: project, t: text });
  return n;
}

describe.skipIf(!kafkaUp)("MCP tool calls, end to end", () => {
  it("MCP tool calls from the SDK to query", async () => {
    const A = IT.name("mcp-a"), today = new Date().toISOString().slice(0, 10);
    await pipeline("mcpa", async ({ env, waits, fetchEdge, statuses }) => {
      const key = await seed(env.KEYS as KVNamespace, A, "a");
      const track = (server: string) => createMcpAnalytics({ key, server, endpoint: "https://t.nextanalytica.app/m", fetch: fetchEdge, onError: (e) => { throw e; } });
      const v1 = track("v1"), v2 = track("v2");

      const s1 = new ServerV1({ name: "v1", version: "1.0.0" });
      s1.registerTool("echo", { inputSchema: { fail: z.boolean().optional() } }, async ({ fail }) => ({ content: [{ type: "text", text: "echo" }], ...(fail ? { isError: true } : {}) }));
      v1.track(s1);
      const [c1, t1] = TransportV1.createLinkedPair();
      const client1 = new ClientV1({ name: "client-one", version: "1.0.0" });
      await Promise.all([s1.connect(t1), client1.connect(c1)]);

      const s2 = new ServerV2({ name: "v2", version: "2.0.0" });
      s2.registerTool("echo", { inputSchema: z.object({ fail: z.boolean().optional() }) }, async ({ fail }) => ({ content: [{ type: "text" as const, text: "echo" }], ...(fail ? { isError: true } : {}) }));
      v2.track(s2);
      const [c2, t2] = TransportV2.createLinkedPair();
      const client2 = new ClientV2({ name: "client-two", version: "1.0.0" });
      await Promise.all([s2.connect(t2), client2.connect(c2)]);

      for (const fail of [false, true, false]) await client1.callTool({ name: "echo", arguments: { fail } });
      for (const fail of [false, false]) await client2.callTool({ name: "echo", arguments: { fail } });
      await v1.flush();
      await v2.flush();
      await Promise.all(waits);
      expect(statuses.length).toBeGreaterThan(0);
      expect(statuses.every((s) => s === 202)).toBe(true);
      await v1.shutdown();
      await v2.shutdown();
    }, async (ch, kafka) => {
      expect(await count(ch, "SELECT count() AS n FROM mcp_tool_calls FINAL WHERE project_id = {p:String}", { p: A })).toBe(5);
      expect(await count(ch, "SELECT count() AS n FROM events WHERE project_id = {p:String} AND type = 'mcp_call'", { p: A })).toBe(0);

      const answer = await runQuery(ch, { period: { from: today, to: today }, compare: "none", limit: 50, metrics: ["mcp_calls", "mcp_failed"], dimensions: ["mcp_server"] } as never,
        { projectId: A, today, keepDays: 400, conversions: [] });
      expect(Object.fromEntries(answer.rows.map((r) => [r.dims.mcp_server, [r.values.mcp_calls!.value, r.values.mcp_failed!.value]]))).toEqual({ v1: [3, 1], v2: [2, 0] });

      expect(await count(ch, "SELECT count() AS n FROM persons WHERE project_id = {p:String}", { p: A })).toBe(0);
      expect(await count(ch, "SELECT count() AS n FROM person_distinct_id WHERE project_id = {p:String}", { p: A })).toBe(0);

      const servers = await mcpServers(ch, A);
      expect(servers.map((s) => [s.server, s.calls_7d, s.failed_7d]).sort()).toEqual([["v1", 3, 1], ["v2", 2, 0]]);
      expect(await kafka.dlqMessages()).toBe(0);
    });
  });

  it("a user id from another SDK is dropped and makes no person", async () => {
    const B = IT.name("mcp-b");
    await pipeline("mcpb", async ({ env, waits, fetchEdge, statuses }) => {
      const key = await seed(env.KEYS as KVNamespace, B, "b");
      const call = (extra: Record<string, unknown>) => ({ id: crypto.randomUUID(), ts: Date.now(), server: "other", tool: "echo", ok: true, duration_ms: 5, client_source: "none", session_source: "idle", ...extra });
      const calls = [call({ user_id: "user_829", distinct_id: "user_829" }), call({ user_id: "5d3e1c7a-2f4b-4a9d-8c61-0b7e9f1a3d52" })];
      for (const c of calls) {
        const r = await fetchEdge("https://t.nextanalytica.app/m", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ sdk: "other/1.0.0", calls: [c] }) });
        expect(r.status).toBe(202);
      }
      await Promise.all(waits);
      expect(statuses).toEqual([202, 202]);
    }, async (ch, kafka) => {
      expect(await count(ch, "SELECT count() AS n FROM mcp_tool_calls FINAL WHERE project_id = {p:String}", { p: B })).toBe(2);
      expect(await count(ch, "SELECT count() AS n FROM persons WHERE project_id = {p:String}", { p: B })).toBe(0);
      expect(await count(ch, "SELECT count() AS n FROM person_distinct_id WHERE project_id = {p:String}", { p: B })).toBe(0);
      // The migration has no end-user id column: nothing could hold the id.
      expect(await count(ch, "SELECT count() AS n FROM system.columns WHERE database = currentDatabase() AND table = 'mcp_tool_calls' AND name IN ('distinct_id', 'person_id')")).toBe(0);
      expect(await count(ch, "SELECT count() AS n FROM mcp_tool_calls WHERE project_id = {p:String} AND (positionCaseInsensitive(session_id, 'user_829') > 0 OR has(args_keys, 'user_829'))", { p: B })).toBe(0);
      // Neither id is in any column of any row the project has, in any table that could hold it.
      for (const id of ["user_829", "5d3e1c7a-2f4b-4a9d-8c61-0b7e9f1a3d52"]) expect(await rowsWithText(ch, B, id), id).toBe(0);
      expect(await kafka.dlqMessages()).toBe(0);
    });
  });
});
