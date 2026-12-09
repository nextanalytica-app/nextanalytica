/**
 * get_dashboard's `detail`: the AI chain read alone, on request, and what the first answer, the tool list and the
 * instructions say about it. A fake store and a fake ClickHouse client that answers every query with no rows.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import type { Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";

const M = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-08T10:45:00Z");

function fakes(fail?: RegExp) {
  const queries: string[] = [];
  const ch = {
    query: async (o: { query: string }) => {
      queries.push(o.query);
      if (fail?.test(o.query)) throw new Error("Code: 241. DB::Exception: Memory limit exceeded SELECT secret_query_text");
      // the chain reads a list of rows, the catalog's queries an object with `data`: both empty
      return { json: async () => Object.assign([], { data: [], meta: [], rows: 0 }) };
    },
  } as unknown as ClickHouseClient;
  const store = {
    resolve: async () => ({ id: P, role: "member", region: "eu" }),
    log: async () => {}, audit: async () => {}, touchRun: async () => {},
    load: async () => ({ project: { id: P, tz: "UTC", verified_at: null, live_at: null }, ctx: { projectId: P, today: "2026-12-08", keepDays: 30, conversions: [], currency: "EUR" }, defs: [] }),
  } as unknown as Store;
  return { store, ch, queries };
}

async function connect(f: ReturnType<typeof fakes>, o: { scope?: "read" | "write"; setup?: boolean } = {}) {
  const server = buildServer({ store: f.store, ch: { eu: f.ch }, memberId: M, now: () => NOW, ...o });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const call = async (c: Client, args: Record<string, unknown>) =>
  (await c.callTool({ name: "get_dashboard", arguments: args })) as { content: { text: string }[]; isError?: boolean };

afterEach(() => vi.restoreAllMocks());

describe("get_dashboard detail", () => {
  it("detail ai_chain returns the chain alone, with no report", async () => {
    const f = fakes();
    const r = await call(await connect(f), { project: "my-app", detail: "ai_chain" });
    expect(r.isError).toBeFalsy();
    const a = JSON.parse(r.content[0]!.text);
    expect(a.detail).toBe("ai_chain");
    expect(a.device).toBe("all");
    expect(Object.keys(a.blocks)).toEqual(["ai_chain"]);
    expect(a).not.toHaveProperty("report");
    expect(f.queries.length).toBe(4);
  });

  it("detail and cursor together are refused", async () => {
    const r = await call(await connect(fakes()), { project: "my-app", detail: "ai_chain", cursor: "pages.pages:10" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("Pass either cursor or detail, not both.");
  });

  it("the default answer's ai_chain block says on_request", async () => {
    const f = fakes();
    const r = await call(await connect(f), { project: "my-app", device: "mobile" });
    expect(r.isError).toBeFalsy();
    const a = JSON.parse(r.content[0]!.text);
    expect(a.blocks.ai_chain).toMatchObject({ rows: [], state: "on_request" });
    expect(a.blocks.ai_chain.note).toContain("detail \"ai_chain\"");
    expect(f.queries.some(q => /ASOF LEFT JOIN fetches/.test(q))).toBe(false);
  });

  it("the instructions say how to ask for ai_chain", async () => {
    for (const o of [{}, { scope: "read" as const }, { setup: true }]) {
      const said = (await connect(fakes(), o)).getInstructions()!;
      expect(said).toContain("call get_dashboard with detail ai_chain");
      expect(said).toContain("state on_request");
    }
  });

  it("the tool lists detail with its one value, and its description says how to ask", async () => {
    const t = (await (await connect(fakes())).listTools()).tools.find(x => x.name === "get_dashboard")!;
    expect((t.inputSchema.properties as { detail: { enum: string[] } }).detail.enum).toEqual(["ai_chain"]);
    expect(t.description).toContain("call get_dashboard with detail \"ai_chain\"");
  });

  it("a failed part is logged by name, with no query text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(await connect(fakes(/ASOF LEFT JOIN fetches/)), { project: "my-app", detail: "ai_chain" });
    expect(r.isError).toBeFalsy();
    const lines = warn.mock.calls.map(c => JSON.parse(String(c[0])));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: "warn", msg: "dashboard_part_failed", project_id: P, part: "ai_chain" });
    expect(lines[0].error.length).toBeLessThanOrEqual(200);
  });
});
