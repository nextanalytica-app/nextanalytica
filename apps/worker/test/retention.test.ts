import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extendRetentionRows, RETENTION_TABLES, setRetentionRows } from "../src/retention.ts";
import { handlers } from "../src/schedule.ts";
import { HISTORY_TABLES } from "../src/sources/sync.ts";

/** A ClickHouse that records each command it is sent. */
const recorder = () => {
  const sent: { query: string; query_params?: Record<string, unknown>; clickhouse_settings?: Record<string, unknown> }[] = [];
  return { sent, ch: { command: async (c: (typeof sent)[number]) => { sent.push(c); return {}; } } as never };
};

describe("set_retention", () => {
  it("RETENTION_TABLES lists every table whose TTL reads retention_days", () => {
    const schema = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8");
    const withTtl = schema.split("\n;\n").flatMap(stmt => {
      const m = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(stmt);
      return m && /TTL day \+ toIntervalDay\(retention_days\)/.test(stmt) ? [m[1]!] : [];
    });
    expect(withTtl.length).toBe(22);
    expect([...RETENTION_TABLES].sort()).toEqual([...new Set(withTtl)].sort());
  });

  it("refuses days that are not a whole number from 1 to 65535, before touching anything", async () => {
    const ch = { command: async () => { throw new Error("must not run"); } } as never;
    for (const d of [0, -1, 1.5, 65_536, Number.NaN, "400" as unknown as number]) await expect(setRetentionRows(ch, "p", d)).rejects.toThrow(/days/);
  });

  it("every GA4 and Search Console table is a TTL table here, so its raise-only rule is reached", () => {
    for (const t of HISTORY_TABLES) expect(RETENTION_TABLES).toContain(t);
  });

  it("submits one mutation a table and doesn't wait for it: ClickHouse applies a table's mutations in order", async () => {
    const { sent, ch } = recorder();
    expect(await setRetentionRows(ch, "p1", 400)).toEqual({ tables: 22 });
    expect(sent.map(c => /^ALTER TABLE (\w+) UPDATE/.exec(c.query)?.[1])).toEqual([...RETENTION_TABLES]);
    for (const c of sent) {
      // GA4's and Search Console's rows are kept while the project exists: only raised, never brought down to the project's days
      const t = /^ALTER TABLE (\w+)/.exec(c.query)![1]!;
      expect(c.query).toMatch(HISTORY_TABLES.has(t) ? /WHERE project_id = \{p:String\} AND retention_days < \{d:UInt16\}$/ : /WHERE project_id = \{p:String\} AND retention_days != \{d:UInt16\}$/);
      expect(c.query_params).toEqual({ d: 400, p: "p1" });
      expect(c.clickhouse_settings).toEqual({ mutations_sync: "0" });
    }
  });
});

describe("extend_retention", () => {
  it("raises every row below the days to them, one mutation a table, never lowering one; doesn't wait", async () => {
    const { sent, ch } = recorder();
    expect(await extendRetentionRows(ch, 400)).toEqual({ tables: 22, days: 400 });
    expect(sent.map(c => /^ALTER TABLE (\w+) UPDATE/.exec(c.query)?.[1])).toEqual([...RETENTION_TABLES]);
    for (const c of sent) {
      expect(c.query).toMatch(/UPDATE retention_days = \{d:UInt16\} WHERE retention_days < \{d:UInt16\}$/);
      expect(c.query_params).toEqual({ d: 400 });
      expect(c.clickhouse_settings).toEqual({ mutations_sync: "0" });
    }
  });

  it("refuses days that are not a whole number from 1 to 65535, before touching anything", async () => {
    const ch = { command: async () => { throw new Error("must not run"); } } as never;
    for (const d of [0, -1, 1.5, 65_536, Number.NaN, "400" as unknown as number, undefined as unknown as number]) await expect(extendRetentionRows(ch, d)).rejects.toThrow(/days/);
  });

  it("is a worker job: its payload's days", async () => {
    const { sent, ch } = recorder();
    const h = handlers({} as never, ch, {} as never);
    expect(await h.extend_retention({ days: 760 })).toEqual({ tables: 22, days: 760 });
    expect(sent[0]!.query_params).toEqual({ d: 760 });
    await expect(h.extend_retention({})).rejects.toThrow(/days/);
  });
});
