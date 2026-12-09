/**
 * Events per project per month (billing design 2026-11-30, "Over the limit"): counted from ClickHouse, kept in
 * `project_usage`, a Free project over its limit marked for the watchdog. ClickHouse and Postgres are fakes here.
 */
import { describe, expect, it } from "vitest";
import { countUsage } from "../src/usage.ts";
import { handlers } from "../src/schedule.ts";
import { OPEN_BILLING } from "../src/ee.ts";

const A = "0190a1b2-0000-7000-8000-00000000000a", B = "0190a1b2-0000-7000-8000-00000000000b", C = "0190a1b2-0000-7000-8000-00000000000c";

type Rows = { project_id: string; month: string; n: string }[];
/** ClickHouse answers `events` with `rows` and `src_revenue` with `o.orders`; the region's Postgres answers its source and run counts; `global` records the meter upserts. */
function fakes(rows: Rows, o: { region?: string[]; orders?: Rows; ads?: { project_id: string; n: string }[]; runs?: Rows } = {}) {
  const asked: { query: string; params: Record<string, unknown> }[] = [], wrote: unknown[][] = [], selects: { sql: string; args: unknown[] }[] = [], meters: { sql: string; args: unknown[] }[] = [];
  const ch = { query: async (q: { query: string; query_params: Record<string, unknown> }) => { asked.push({ query: q.query, params: q.query_params }); return { json: async () => (q.query.includes("src_revenue") ? o.orders ?? [] : rows) }; } };
  const db = { query: async (sql: string, args: unknown[]) => {
    if (/^\s*SELECT/i.test(sql)) { selects.push({ sql, args }); return { rows: sql.includes("FROM source") ? o.ads ?? [] : sql.includes("FROM run") ? o.runs ?? [] : (o.region ?? []).map(id => ({ id })), rowCount: 0 }; }
    wrote.push(args); return { rows: [], rowCount: (args[0] as unknown[]).length };
  } };
  const global = { query: async (sql: string, args: unknown[]) => { meters.push({ sql, args }); return { rows: [], rowCount: (args[0] as unknown[]).length }; } };
  return { ch, db, global, asked, wrote, selects, meters };
}

describe("counting a month's events", () => {
  it("counts this month and, near its start, the last, per project", async () => {
    const f = fakes([]);
    await countUsage({ ch: f.ch as never, db: f.db as never, now: new Date("2026-12-01T05:00:00Z") });
    expect(f.asked[0]!.query).toMatch(/FROM events WHERE day >= toStartOfMonth\(toDate\(\{today:String\}\) - 1\)/);
    expect(f.asked[0]!.params).toEqual({ today: "2026-12-01" });
  });

  it("marks a Free project over 1,000,000 while billing is enforced; a paid one or one under it never", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "1000001" }, { project_id: B, month: "2026-12-01", n: "5000000" }, { project_id: C, month: "2026-12-01", n: "10" }, { project_id: "not-a-project", month: "2026-12-01", n: "9" }]);
    const askedPlans: string[][] = [];
    const out = await countUsage({ ch: f.ch as never, db: f.db as never, now: new Date("2026-12-10T00:00:00Z"), enforce: true,
      money: async ids => { askedPlans.push(ids); return new Set([B]); } });
    expect(askedPlans).toEqual([[A, B]]); // only the ones over the limit are looked up
    expect(f.wrote[0]).toEqual([[A, B, C], ["2026-12-01", "2026-12-01", "2026-12-01"], [1000001, 5000000, 10], [true, false, false]]);
    expect(out).toMatchObject({ projects: 3, freeOver: 1 });
    expect(out.events).toEqual([{ project_id: A, month: "2026-12-01", n: "1000001" }, { project_id: B, month: "2026-12-01", n: "5000000" }, { project_id: C, month: "2026-12-01", n: "10" }]);
  });

  it("while billing isn't enforced (the beta), it counts but marks nobody, and asks no plan", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "2000000" }]);
    const askedPlans: string[][] = [];
    const out = await countUsage({ ch: f.ch as never, db: f.db as never, enforce: false, money: async ids => { askedPlans.push(ids); return new Set(); } });
    expect(out).toMatchObject({ projects: 1, freeOver: 0 });
    expect(out.events).toEqual([{ project_id: A, month: "2026-12-01", n: "2000000" }]);
    expect(f.wrote[0]).toEqual([[A], ["2026-12-01"], [2000000], [false]]);
    expect(askedPlans).toEqual([]);
  });

  it("the worker's handler passes billing's switch to the count", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "2000000" }]);
    const h = handlers({ scheduler: f.db, retention: f.db, global: f.global, master: Buffer.alloc(32), mailer: {} as never, appUrl: "http://localhost", billing: OPEN_BILLING } as never, f.ch as never, {} as never);
    expect(await h.usage()).toEqual({ projects: 1, freeOver: 0, meters: 0, emails: 0 });
    expect(f.meters).toEqual([]); // without ee/, nothing is written to the global pool
  });

  it("the worker's handler without billing counts the events only", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "2000000" }]);
    const h = handlers({ scheduler: f.db, retention: f.db, global: f.global, master: Buffer.alloc(32), mailer: {} as never, appUrl: "http://localhost" } as never, f.ch as never, {} as never);
    expect(await h.usage()).toEqual({ projects: 1, freeOver: 0, meters: 0, emails: 0 });
    expect(f.wrote).toHaveLength(1);
    expect(f.meters).toEqual([]);
  });

  it("without billing's lookup, nobody is marked", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "2000000" }]);
    expect(await countUsage({ ch: f.ch as never, db: f.db as never })).toMatchObject({ projects: 1, freeOver: 0 });
  });

  it("the count writes only project_usage", async () => {
    const f = fakes([{ project_id: A, month: "2026-12-01", n: "7" }]);
    const out = await countUsage({ ch: f.ch as never, db: f.db as never });
    expect(out).toMatchObject({ projects: 1, freeOver: 0 });
    expect(f.wrote).toHaveLength(1);
    expect(f.asked).toHaveLength(1);
    expect(f.selects).toEqual([]);
  });
});
