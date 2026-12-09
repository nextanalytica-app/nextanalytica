/**
 * What Claude's connector directory checks on every tool (https://claude.com/docs/connectors/building/review-criteria,
 * checked 2026-11-30): a `title`, the right readOnlyHint or destructiveHint, reads and writes in separate tools, and
 * descriptions that say what a tool does rather than tell the agent how to behave.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { endedServer } from "../src/ended.ts";
import type { SteeringStore } from "../src/steering-store.ts";
import type { Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";
import { expectDescriptions, expectHints, expectTitles } from "./directory-rules.ts";

const M = "11111111-1111-4111-8111-111111111111";
const store = { resolve: async () => { throw new Error("not here"); }, clientSeen: async () => {} } as unknown as Store;
const steering = { frozen: async () => true, noteClient: async () => {} } as unknown as SteeringStore;

async function list(server: McpServer): Promise<Tool[]> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return (await client.listTools()).tools;
}
const all = async () => list(buildServer({ store, ch: { eu: {} as ClickHouseClient }, memberId: M }));
const byName = async () => new Map((await all()).map(t => [t.name, t]));

/** Every tool any connection can be shown: the full list, why_frozen (a frozen connection) and reconnect (an ended key). */
async function everyTool(): Promise<Tool[]> {
  const frozen = await list(buildServer({ store, ch: {}, memberId: M, connection: { kind: "dev", id: M }, steering, now: () => new Date() }));
  const ended = await list(endedServer({ why: "expired", at: new Date("2026-11-01") }, new URL("https://mcp.nextanalytica.app/mcp")));
  return [...(await all()), ...frozen, ...ended];
}

describe("every tool, as Claude's connector directory reads it", () => {
  it("has a short, sentence-case title, the same at the top and in its annotations", async () => {
    const tools = await everyTool();
    expect(tools.length).toBe(43); // 41 on a write connection, why_frozen and reconnect
    expectTitles(tools);
  });

  it("says whether it is read only, and a tool that writes says whether it is destructive", async () => {
    expectHints(await everyTool());
  });

  it("marks destructive every write that replaces or removes what is there", async () => {
    const t = await byName();
    const destructive = [...t.values()].filter(x => x.annotations?.destructiveHint === true).map(x => x.name).sort();
    expect(destructive).toEqual(["act_with_connector", "delete_cohort", "forget_person", "get_skills_plugin", "make_server_key", "save_cohort",
      "set_conversions", "set_goal", "suggest_ideas"]);
  });

  it("marks idempotent the writes that leave the same state when called again with the same arguments", async () => {
    const t = await byName();
    const idempotent = [...t.values()].filter(x => x.annotations?.readOnlyHint === false && x.annotations?.idempotentHint === true).map(x => x.name).sort();
    expect(idempotent).toEqual(["create_project", "delete_cohort", "forget_person", "go_live", "link_campaign", "mark_insight", "save_cohort", "set_conversions",
      "set_goal"]);
  });

  it("reads through a connector in one tool and acts through one in another, both reaching outside nextanalytica", async () => {
    const t = await byName();
    expect(t.get("call_connector")!.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    expect(t.get("act_with_connector")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    expect(Object.keys(t.get("call_connector")!.inputSchema.properties ?? {})).not.toContain("confirm");
    expect(Object.keys(t.get("act_with_connector")!.inputSchema.properties ?? {})).toContain("confirm");
    for (const [name, x] of t) if (name !== "call_connector" && name !== "act_with_connector") expect(x.annotations?.openWorldHint, name).toBe(false);
  });

  it("describes what it does and doesn't tell the agent how to behave", async () => {
    expectDescriptions(await everyTool());
  });
});
