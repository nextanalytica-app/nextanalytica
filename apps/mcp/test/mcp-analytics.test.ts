/**
 * Our own server runs @nextanalytica/mcp-analytics, off unless NA_MCP_ANALYTICS_KEY is set: the tools answer the same
 * either way, the tool list is the same, and only the "on" server records (its calls, never what they held).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import type { Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";
import { analyticsFrom } from "../src/mcp-analytics.ts";

const M = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";
const KEY = "nask_" + "t".repeat(24);

const store = {
  resolve: async () => ({ id: P, role: "owner", region: "eu" }),
  log: async () => {},
  audit: async () => {},
  touchRun: async () => {},
  load: async () => ({ project: { id: P, name: "my-app", domain: "my-app.com", pixel_key: "na_abc12345", verified_at: null, live_at: null },
    ctx: { projectId: P, today: "2026-11-19", keepDays: 30, conversions: [], currency: "EUR" }, defs: [] }),
  projectsOf: async () => [{ project_id: P, name: "my-app", domain: "my-app.com", region: "eu", role: "owner" }],
  clientSeen: async () => {},
  domains: async () => [],
  setupSeen: async () => [],
  apps: async () => [],
} as unknown as Store;

type Sent = { url: string; calls: Record<string, unknown>[] };

/** A fresh server and a fake fetch that records requests; `env` decides whether the server is tracked. */
async function run(env: Record<string, string | undefined>) {
  const sent: Sent[] = [];
  const fakeFetch = (async (url: string, init: { body: string }) => {
    sent.push({ url: String(url), calls: (JSON.parse(init.body) as { calls: Record<string, unknown>[] }).calls });
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  const analytics = analyticsFrom(env, fakeFetch);
  const server = buildServer({ store, ch: { eu: {} as ClickHouseClient }, memberId: M, tagPackage: false } as never);
  if (analytics) analytics.track(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const text = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError, r.content[0]!.text).toBeFalsy();
    return r.content[0]!.text;
  };
  return { analytics, sent, client, text };
}

const ON = { NA_MCP_ANALYTICS_KEY: KEY, NA_MCP_ANALYTICS_URL: "http://127.0.0.1:8787/m" };

describe("our MCP server with mcp-analytics", () => {
  it("get_tag answers the same with and without analytics", async () => {
    const off = await run({}), on = await run(ON);
    const a = await off.text("get_tag", { project: "my-app" }), b = await on.text("get_tag", { project: "my-app" });
    expect((JSON.parse(a) as { script: string }).script).toContain('data-project="na_abc12345"');
    expect(b).toBe(a);
  });

  it("list_projects answers the same with and without analytics", async () => {
    const off = await run({}), on = await run(ON);
    const a = await off.text("list_projects", {}), b = await on.text("list_projects", {});
    expect(a).toContain("my-app");
    expect(b).toBe(a);
  });

  it("records only when the key is set", async () => {
    const off = await run({}), on = await run(ON);
    expect(off.analytics).toBeUndefined();
    for (const x of [off, on]) { await x.text("get_tag", { project: "my-app" }); await x.text("list_projects", {}); }
    await on.analytics!.flush();
    expect(off.sent).toEqual([]);
    expect(on.sent.map(s => s.url)).toEqual(Array(on.sent.length).fill("http://127.0.0.1:8787/m"));
    const calls = on.sent.flatMap(s => s.calls);
    expect(calls).toHaveLength(2);
    expect(calls.every(c => c.server === "nextanalytica" && !("user_id" in c) && c.ok === true)).toBe(true);
    expect(calls.map(c => c.tool).sort()).toEqual(["get_tag", "list_projects"]);
  });

  it("adds no tool", async () => {
    const off = await run({}), on = await run(ON);
    const names = async (c: Client) => (await c.listTools()).tools.map(t => t.name);
    expect(await names(on.client)).toEqual(await names(off.client));
  });

  it("serverVersion is the deploy's RELEASE when the SDK accepts it as a release label, else 0.1.0", async () => {
    const versionFor = async (RELEASE: string | undefined) => {
      const x = await run({ ...ON, RELEASE });
      await x.text("list_projects", {});
      await x.analytics!.flush();
      return x.sent.flatMap(s => s.calls)[0]!.server_version;
    };
    expect(await versionFor("a1b2c3d4e5f6")).toBe("a1b2c3d4e5f6");
    expect(await versionFor(undefined)).toBe("0.1.0");
    expect(await versionFor("")).toBe("0.1.0");
    expect(await versionFor("two words")).toBe("0.1.0");
    expect(await versionFor("marker:2026-11-19T09:30:00.000Z")).toBe("0.1.0");
    expect(await versionFor("x".repeat(81))).toBe("0.1.0");
  });

  it("the default endpoint", async () => {
    const x = await run({ NA_MCP_ANALYTICS_KEY: KEY });
    await x.text("list_projects", {});
    await x.analytics!.flush();
    expect(x.sent).toHaveLength(1);
    expect(x.sent[0]!.url).toBe("https://t.nextanalytica.app/m");
  });
});
