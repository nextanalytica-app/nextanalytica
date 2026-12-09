import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";
import { scopeClient } from "../src/scope.ts";

/** The reader's row policy matches the X-NA-Project header (packages/db clickhouse-access.ts); every call carries it. */
describe("scopeClient", () => {
  const P = "00000000-0000-7000-8000-0000000000a1";
  const fake = () => {
    const calls: { http_headers?: Record<string, string> }[] = [];
    const rec = (o: { http_headers?: Record<string, string> }) => { calls.push(o); return Promise.resolve(); };
    return { calls, ch: { query: rec, command: rec, insert: rec, exec: rec, close: () => Promise.resolve() } as unknown as ClickHouseClient };
  };

  it("names the project in a header on every query, command, insert and exec, keeping the caller's own headers", async () => {
    const { calls, ch } = fake(), s = scopeClient(ch, P);
    await s.query({ query: "SELECT 1", http_headers: { "X-Trace": "t" } });
    await s.command({ query: "SELECT 1" });
    await s.insert({ table: "t", values: [] });
    await s.exec({ query: "SELECT 1" });
    expect(calls.map(c => c.http_headers)).toEqual([{ "X-Trace": "t", "X-NA-Project": P }, { "X-NA-Project": P }, { "X-NA-Project": P }, { "X-NA-Project": P }]);
  });

  it("a caller can't name another project in its own headers", async () => {
    const { calls, ch } = fake();
    await scopeClient(ch, P).query({ query: "SELECT 1", http_headers: { "X-NA-Project": "other", "x-na-project": "other" } });
    expect(calls[0]!.http_headers).toEqual({ "X-NA-Project": P });
  });

  it("refuses a project that isn't an id", () => {
    expect(() => scopeClient(fake().ch, "a\r\nX-Evil: 1")).toThrow(/not a project id/);
  });
});
