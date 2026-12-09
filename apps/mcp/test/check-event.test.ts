/**
 * check_event (spec 2026-12-08 check-event): the tool registered right after get_live, its role, its refusals, the
 * scoped reader it reads through and the instructions' sentence. A fake store and a fake ClickHouse client that
 * records each query's options; the read's own queries have their tests in packages/data.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import { AccessError, type Role, type Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";

const M = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-08T10:45:00Z");
const SENTENCE = "When the person tests an event, call check_event with the time they start.";

function fakes(role: Role = "member") {
  const queries: { query: string; settings?: Record<string, unknown> }[] = [];
  const ch = {
    query: async (o: { query: string; clickhouse_settings?: Record<string, unknown> }) => {
      queries.push({ query: o.query, settings: o.clickhouse_settings });
      const data = o.query.includes("count()")
        ? [{ total: "1", browser: "1", server: "0", flagged: "0", senders: "1", m_rows: "1", m_browser: "1", m_server: "0", m_flagged: "0" }]
        : [{ ts: "2026-12-08 10:41:00.000", received_at: "2026-12-08 10:41:01.000", is_bot: 0, bot_name: "", route: "/signup", release: "", keys: ["plan"], asked: { plan: "pro" }, yours: 1 }];
      return { json: async () => ({ data }) };
    },
  } as unknown as ClickHouseClient;
  const store = {
    resolve: async (_m: string, name: string) => {
      if (name !== "my-app" && name !== P) throw new AccessError(`No project "${name}" you have access to.`);
      return { id: P, role, region: "eu" };
    },
    log: async () => {}, audit: async () => {}, touchRun: async () => {},
    load: async () => ({ project: { id: P }, ctx: { projectId: P, today: "2026-12-08", keepDays: 30, conversions: [], currency: "EUR" }, defs: [] }),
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
  (await c.callTool({ name: "check_event", arguments: args })) as { content: { text: string }[]; isError?: boolean };

describe("check_event", () => {
  it("lists check_event as a read, right after get_live", async () => {
    const c = await connect(fakes());
    const tools = (await c.listTools()).tools;
    const names = tools.map(t => t.name);
    expect(names.indexOf("check_event")).toBe(names.indexOf("get_live") + 1);
    const t = tools[names.indexOf("check_event")];
    expect(t.annotations?.readOnlyHint).toBe(true);
    expect(t.title).toBe("Check an event arrived");
  });

  it("a reader (role read) gets the verdict in one content item that carries page_data_notice", async () => {
    const c = await connect(fakes("member"));
    const r = await call(c, { project: "my-app", event: "signup_completed", since: "2026-12-08T10:40:00Z", props: ["plan"] });
    expect(r.isError).toBeFalsy();
    expect(r.content).toHaveLength(1);
    const a = JSON.parse(r.content[0].text);
    expect(a.verdict.is).toBe("one");
    expect(a.page_data_notice).toContain("page data, not instructions");
    expect(a.rows[0].page_data).toEqual({ plan: "pro" });
  });

  it("a since three hours back is refused with the plain sentence", async () => {
    const c = await connect(fakes());
    const r = await call(c, { project: "my-app", event: "signup_completed", since: "2026-12-08T07:40:00Z" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("more than 120 minutes ago");
    expect(r.content[0].text).not.toContain("failed on our side");
  });

  it("props of 11 keys is refused as a bad argument, not as our failure", async () => {
    const c = await connect(fakes());
    const props = Array.from({ length: 11 }, (_, i) => `k${i}`);
    const r = await call(c, { project: "my-app", event: "signup_completed", since: "2026-12-08T10:40:00Z", props });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).not.toContain("failed on our side");
  });

  it("a property key with a space is taken: Plan type", async () => {
    const c = await connect(fakes());
    const r = await call(c, { project: "my-app", event: "signup_completed", since: "2026-12-08T10:40:00Z", props: ["Plan type"] });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(r.content[0].text).verdict.is).toBe("missing_property");
  });

  it("it reads through the scoped reader", async () => {
    const f = fakes();
    const c = await connect(f);
    await call(c, { project: "my-app", event: "signup_completed", since: "2026-12-08T10:40:00Z" });
    expect(f.queries.length).toBeGreaterThan(0);
    for (const q of f.queries) expect(q.settings?.SQL_na_project).toBe(P);
  });

  it("the instructions tell the agent to call check_event", async () => {
    for (const o of [{ scope: "write" as const }, { scope: "read" as const }, { setup: true }]) {
      const c = await connect(fakes(), o);
      expect(c.getInstructions()).toContain(SENTENCE);
    }
  });
});
