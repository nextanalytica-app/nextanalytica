/** The steering wrapper's small pieces, without a database. */
import type { ClickHouseClient } from "@clickhouse/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { guardedWrite, TAINTED_WRITE_EXEMPT } from "@nextanalytica/core/steering";
import { peopleIn } from "../src/steering.ts";
import type { ApprovalAsk, SteeringStore } from "../src/steering-store.ts";
import type { Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";

const ok = (o: unknown) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });

describe("people a call returned", () => {
  it("counts find_people's list and one person get_person found", () => {
    expect(peopleIn("find_people", ok({ count: 90, people: [{}, {}, {}] }))).toBe(3);
    expect(peopleIn("get_person", ok({ person_id: "p", events: [] }))).toBe(1);
  });
  it("counts nobody when get_person found no one, or the call failed", () => {
    expect(peopleIn("get_person", ok(null))).toBe(0);
    expect(peopleIn("get_person", { ...ok({ person_id: "p" }), isError: true })).toBe(0);
    expect(peopleIn("query", ok({ rows: [] }))).toBe(0);
  });
});

/** The wrapper over a server with every real tool, with steering's state and the project store faked: no database. */
const P = "22222222-2222-4222-8222-222222222222", M = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-28T12:00:00Z");
async function agent(o: { outside: number; frozen?: boolean; scope?: "read" | "write"; openRun?: boolean }) {
  const asked: ApprovalAsk[] = [], recorded: { tool: string; result: string }[] = [];
  const steering = {
    frozen: async () => !!o.frozen, recordCall: async (_c: unknown, r: { tool: string; result: string }) => { recorded.push({ tool: r.tool, result: r.result }); },
    hash: (s: string) => s, noteClient: async () => {}, currentIncident: async () => null,
    window: async () => ({ repeats: 0, sameShape: 0, shapeArgs: 0, people: 0, outside: o.outside }),
    ruleStates: async () => ({ TAINTED_WRITE: "enforce", TAINTED_EGRESS: "enforce" }), ruleSince: async () => ({}), isNewClient: async () => false,
    approval: async (_c: unknown, a: ApprovalAsk) => { asked.push(a); return { kind: "awaiting", id: "r1", until: new Date(NOW.getTime() + 30 * 60_000), created: true }; },
    steer: async () => ({ frozen: false, budgetLeft: 2 }),
  } as unknown as SteeringStore;
  // past steering, a tool reaches this store and fails on what it lacks: these tests look only at what steering decided
  const store = { resolve: async () => ({ id: P, role: "owner", region: "eu" }), clientSeen: async () => {}, log: async () => {}, openRunOn: async () => !!o.openRun,
    connectorAction: async (_p: string, _c: string, action: string) => ({ id: "c1", name: "Linear", readOnly: action === "list_issues" }) } as unknown as Store;
  const server = buildServer({ store, ch: { eu: {} as ClickHouseClient }, memberId: M, scope: o.scope ?? "write", connection: { kind: "dev", id: M }, steering, now: () => NOW });
  server.registerTool("a_write_added_later", { description: "test", inputSchema: { project: z.string() }, annotations: { readOnlyHint: false } },
    async () => ({ content: [{ type: "text" as const, text: "{}" }] }));
  server.registerTool("a_read_added_later", { description: "test", inputSchema: { project: z.string() }, annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text" as const, text: "{\"title\":\"from a page\"}" }] }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
  const listed = async () => (await client.listTools()).tools.map(t => t.name);
  return { server, call, listed, asked, recorded };
}

describe("the steering wrapper over tools/list and tools/call", () => {
  it("lists every tool but why_frozen on a write connection, a tool registered later included", async () => {
    const names = await (await agent({ outside: 0 })).listed();
    expect(names).toEqual(expect.arrayContaining(["get_context", "create_project", "a_write_added_later", "a_read_added_later"]));
    expect(names).not.toContain("why_frozen");
  });
  it("lists only the read tools on a read connection", async () => {
    const names = await (await agent({ outside: 0, scope: "read" })).listed();
    expect(names).toEqual(expect.arrayContaining(["get_context", "a_read_added_later"]));
    expect(names).not.toContain("create_project");
    expect(names).not.toContain("a_write_added_later");
    expect(names).not.toContain("why_frozen");
  });
  it("refuses a write on a read connection with the read-only words, before the tool runs", async () => {
    const a = await agent({ outside: 0, scope: "read" });
    const r = await a.call("a_write_added_later", { project: "x.io" });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ violation: "WRITE_ON_READ" });
    expect(r.content[0]!.text.startsWith("This connection is read only.")).toBe(true);
  });
  it("on a frozen connection lists only why_frozen, and answers every call frozen and records it", async () => {
    const a = await agent({ outside: 0, frozen: true });
    expect(await a.listed()).toEqual(["why_frozen"]);
    const r = await a.call("a_read_added_later", { project: "x.io" });
    expect(r.structuredContent).toMatchObject({ status: "FROZEN" });
    expect(a.recorded).toEqual([{ tool: "a_read_added_later", result: "frozen" }]);
  });
  it("leaves wrong arguments and an unknown tool to the SDK's own errors, recording nothing", async () => {
    const a = await agent({ outside: 0 });
    const bad = await a.call("a_read_added_later", { project: 7 });
    expect(bad.isError).toBe(true);
    expect(bad.content[0]!.text).toMatch(/Invalid arguments for tool a_read_added_later/);
    expect((await a.call("no_such_tool", {})).content[0]!.text).toMatch(/Tool no_such_tool not found/);
    expect(a.recorded).toEqual([]);
  });
  it("while a scheduled run is open on the connection, only a run's tools are called (the check stays in core)", async () => {
    const a = await agent({ outside: 0, openRun: true });
    const refused = await a.call("list_projects", {});
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/^A scheduled run is open on this connection, so only its tools can be called until it ends: get_context, /);
    expect(a.recorded).toEqual([{ tool: "list_projects", result: "error" }]);
    expect((await a.call("get_context", {})).content[0]!.text).not.toMatch(/scheduled run is open/); // one of a run's tools: steering lets it through
    expect((await (await agent({ outside: 0 })).call("list_projects", {})).content[0]!.text).not.toMatch(/scheduled run is open/);
  });
  it("runs a read, records it and marks its answer as outside text", async () => {
    const a = await agent({ outside: 0 });
    const r = await a.call("a_read_added_later", { project: "x.io" });
    expect(r.isError).toBeFalsy();
    expect(r.content.map(c => c.text)).toEqual(["{\"title\":\"from a page\"}", expect.stringMatching(/^This answer may hold text from outside the team/)]);
    expect(a.recorded).toEqual([{ tool: "a_read_added_later", result: "ok" }]);
  });
});

describe("a write after outside text (TAINTED_WRITE)", () => {
  it("guards every registered tool that isn't read only, unless it is on the exempt list", async () => {
    const tools = (await agent({ outside: 0 })).server.tools;
    const writes = [...tools.keys()].filter(n => tools.get(n)!.annotations?.readOnlyHint !== true && n !== "a_write_added_later");
    // a new write tool lands here, guarded, until it is decided otherwise in TAINTED_WRITE_EXEMPT (packages/core/src/steering.ts)
    expect(writes.filter(n => guardedWrite(n, false)).sort()).toEqual([
      "add_app", "add_domain", "add_note", "delete_cohort", "forget_person", "get_skills_plugin", "go_live", "link_campaign", "make_server_key",
      "mark_release", "remember", "save_cohort", "set_conversions", "set_goal",
    ]);
    // the exempt list names only real write tools: no leftover from a renamed tool, no read tool
    expect(Object.keys(TAINTED_WRITE_EXEMPT).filter(n => !writes.includes(n))).toEqual([]);
  });
  it("asks the project's owners and admins, with the tool and no connector, and the call doesn't run", async () => {
    const a = await agent({ outside: 1 });
    const r = await a.call("set_goal", { project: "x.io", goal: "More bookings" });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ status: "AWAITING_APPROVAL", violation: "TAINTED_WRITE", risk: "medium" });
    expect(a.asked).toEqual([expect.objectContaining({ projectId: P, tool: "set_goal", violation: "TAINTED_WRITE", connector: undefined })]);
  });
  it("guards a write tool registered later too", async () => {
    const a = await agent({ outside: 1 });
    expect((await a.call("a_write_added_later", { project: "x.io" })).structuredContent).toMatchObject({ status: "AWAITING_APPROVAL", violation: "TAINTED_WRITE" });
  });
  it("lets a read, an exempt write and a write before any outside text go to the tool", async () => {
    const a = await agent({ outside: 1 });
    await a.call("get_context", { project: "x.io" });
    await a.call("mark_insight", { project: "x.io", insight_id: "33333333-3333-4333-8333-333333333333", mark: "seen" });
    expect(a.asked).toEqual([]);
    const clean = await agent({ outside: 0 });
    await clean.call("set_goal", { project: "x.io", goal: "More bookings" });
    expect(clean.asked).toEqual([]);
  });
});

describe("a connector after outside text (TAINTED_EGRESS)", () => {
  const W = { project: "x.io", connector: "linear", action: "create_issue", arguments: { title: "Churn" }, confirm: true };
  it("act_with_connector with the person's yes waits for an owner or admin, naming the connector and action", async () => {
    const a = await agent({ outside: 1 });
    const r = await a.call("act_with_connector", W);
    expect(r.structuredContent).toMatchObject({ status: "AWAITING_APPROVAL", violation: "TAINTED_EGRESS" });
    expect(a.asked).toEqual([expect.objectContaining({ tool: "act_with_connector", violation: "TAINTED_EGRESS", connector: { id: "c1", name: "Linear", action: "create_issue" } })]);
  });
  it("act_with_connector without confirm, and call_connector, go to the tool", async () => {
    const a = await agent({ outside: 1 });
    await a.call("act_with_connector", { ...W, confirm: undefined });
    const { confirm: _, ...read } = { ...W, action: "list_issues" };
    await a.call("call_connector", read);
    expect(a.asked).toEqual([]);
  });
  it("a read connection lists call_connector and refuses act_with_connector", async () => {
    const a = await agent({ outside: 0, scope: "read" });
    expect(await a.listed()).toContain("call_connector");
    expect(await a.listed()).not.toContain("act_with_connector");
    expect((await a.call("act_with_connector", W)).structuredContent).toMatchObject({ violation: "WRITE_ON_READ" });
  });
});
