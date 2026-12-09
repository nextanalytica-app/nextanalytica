/** The access log: one line on stdout per tool call through run(), ids only (Shopify protected customer data). */
import type { ClickHouseClient } from "@clickhouse/client";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as errors from "@nextanalytica/platform/errors";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Role } from "@nextanalytica/core/policy";
import { CORE_CLASSES } from "@nextanalytica/core/steering";
import { AccessError, type Store } from "../src/store.ts";
import { makeKit } from "../src/tools/kit.ts";

const P = "22222222-2222-4222-8222-222222222222", M = "11111111-1111-4111-8111-111111111111", KEY = "33333333-3333-4333-8333-333333333333";

function kit(role: Role = "owner") {
  const store = {
    resolve: async (_m: string, name: string) => { if (name !== "shop.example") throw new AccessError("You have no project by that name."); return { id: P, role, region: "eu" }; },
    log: async () => {}, touchRun: async () => {}, audit: async () => {},
  } as unknown as Store;
  return makeKit({} as McpServer, { store, ch: { eu: {} as ClickHouseClient }, memberId: M, connection: { kind: "agent_key", id: KEY } }, CORE_CLASSES);
}

let out: MockInstance<typeof console.log>;
beforeEach(() => { out = vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());
const written = () => out.mock.calls.map(c => String(c[0]));
const lines = () => written().map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.msg === "data_access");

describe("the access log", () => {
  it("writes one line for a read: who, which project, which tool, the answer and when", async () => {
    await kit().run("get_person", "shop.example", "read", async () => ({ person_id: "p1", email: "jane@example.com", props: { name: "Jane Doe" } }));
    expect(lines()).toEqual([{
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/), level: "info", msg: "data_access",
      via: "agent", tool: "get_person", project_id: P, member_id: M, connection: `agent_key:${KEY}`, result: "ok",
    }]);
  });

  it("never writes the call's arguments or what it read", async () => {
    await kit().run("get_person", "shop.example", "read", async () => ({ person_id: "p1", email: "jane@example.com", props: { name: "Jane Doe" } }));
    const all = written().join("\n");
    for (const s of ["jane@example.com", "Jane Doe", "p1", "shop.example"]) expect(all).not.toContain(s);
  });

  it("logs a role refusal as refused", async () => {
    await kit("member").run("forget_person", "shop.example", "forget_person", async () => ({}));
    expect(lines()).toMatchObject([{ tool: "forget_person", project_id: P, result: "refused" }]);
  });

  it("logs a project it couldn't resolve as refused, without the name the agent gave", async () => {
    await kit().run("query", "someone-else.example", "read", async () => ({}));
    const [line, ...rest] = lines();
    expect(rest).toEqual([]);
    expect(line).toMatchObject({ tool: "query", member_id: M, result: "refused" });
    expect(line).not.toHaveProperty("project_id");
    expect(written().join("\n")).not.toContain("someone-else.example");
  });

  it("logs a failure on our side as error, once", async () => {
    await kit().run("query", "shop.example", "read", async () => { throw new Error("ClickHouse is down"); });
    expect(lines()).toMatchObject([{ tool: "query", project_id: P, result: "error" }]);
  });

  it("logs a spec that doesn't fit as refused, tells the agent which field and sends nothing to the error tracker", async () => {
    const tracked = vi.spyOn(errors, "captureError");
    const res = await kit().run("query", "shop.example", "read", async () => z.object({ start: z.object({ path: z.string() }) }).parse({ start: "/pricing-secret" }));
    expect(lines()).toMatchObject([{ tool: "query", project_id: P, result: "refused" }]);
    expect(tracked).not.toHaveBeenCalled();
    expect(res).toHaveProperty("isError", true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toMatch(/^The spec doesn't fit: start: .*expected object, received string/);
    expect(text).not.toContain("pricing-secret");
    expect(text).not.toMatch(/on our side/);
  });
});
