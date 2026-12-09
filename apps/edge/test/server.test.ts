/**
 * Server events (E4.1): the server key is the only door; each event is checked; rows belong to no visit ("Server") and
 * go to the project's region.
 */
import { describe, expect, it } from "vitest";
import { checkServerBatch, serverEvents, sha256hex } from "../src/server";

const KEY = "nask_" + "k".repeat(32), project = { projectId: "p1", domain: "northwind.io", tz: "Europe/Kyiv", retention_days: 30, region: "us" as const };
const req = (body: unknown, auth = `Bearer ${KEY}`) => new Request("https://t.nextanalytica.app/s", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("server events", () => {
  it("a known key's events become rows of no visit, in the project's region", async () => {
    const hash = await sha256hex(KEY), got: { rows: Record<string, unknown>[]; region?: string }[] = [];
    const d: Parameters<typeof serverEvents>[1] = { keyFor: async (h: string) => (h === hash ? "na_northwind" : null), lookup: async (k: string) => (k === "na_northwind" ? project : null),
      sink: async (rows, region) => void got.push({ rows: rows as Record<string, unknown>[], region }), now: 1_700_000_000_000 };
    const r = await serverEvents(req({ events: [{ type: "order", user_id: "u_42", value: 49, currency: "eur", ref: "A-1001" }, { type: "custom", user_id: "u_42", name: "signup_approved", props: { plan: "pro" } }] }), d);
    expect(r).toEqual({ status: 202, rows: 2 });
    expect(got[0]!.region).toBe("us");
    const [order, custom] = got[0]!.rows;
    expect(order).toMatchObject({ project_id: "p1", type: "order", is_bot: 1, bot_name: "Server", channel: "Server", distinct_id: "u_42", currency: "EUR", consented: 1 });
    expect(custom).toMatchObject({ type: "custom", name: "signup_approved" });
    for (const r of [order!, custom!]) for (const c of ["region", "region_code", "city"]) expect(r, c).not.toHaveProperty(c);
    expect(order!.session_id).not.toBe(custom!.session_id); // each its own: never one visit

    expect((await serverEvents(req({ events: [] }, "Bearer nask_" + "x".repeat(32)), d)).status).toBe(401); // unknown key
    expect((await serverEvents(req({ events: [] }, "Bearer na_northwind"), d)).status).toBe(401);              // the public token isn't one
    expect((await serverEvents(req({ events: [{ type: "pageview", user_id: "u" }] }), d)).status).toBe(400);   // only custom and order
    expect((await serverEvents(req({ events: [{ type: "order", user_id: "u" }] }), { ...d, blocked: k => k === "na_northwind" })).status).toBe(403); // the operator blocked the project
    const asked: string[] = []; // the key's own bucket, apart from /b's crawl bucket
    expect((await serverEvents(req({ events: [{ type: "order", user_id: "u" }] }), { ...d, limit: async k => (asked.push(k), false) })).status).toBe(429);
    expect(asked).toEqual(["srv:na_northwind"]);
  });

  it("a heard_from server event gets its assistant in props, tied to the site's user", async () => {
    const hash = await sha256hex(KEY), got: Record<string, unknown>[] = [];
    const r = await serverEvents(req({ events: [{ type: "custom", name: "heard_from", user_id: "u1", props: { answer: "perplexity" } }] }),
      { keyFor: async (h) => (h === hash ? "na_northwind" : null), lookup: async () => project, sink: async (rs) => void got.push(...(rs as Record<string, unknown>[])), now: 1_700_000_000_000 });
    expect(r).toEqual({ status: 202, rows: 1 });
    expect(got[0]).toMatchObject({ type: "custom", name: "heard_from", distinct_id: "u1", props: { answer: "perplexity", heard_ai: "perplexity" }, channel: "Server" });
    expect(got[0]!.ai_source).toBeUndefined();
  });

  it("server events keep each event's release; an invalid one is dropped and the event kept", async () => {
    const hash = await sha256hex(KEY), got: Record<string, unknown>[][] = [];
    const d: Parameters<typeof serverEvents>[1] = { keyFor: async (h: string) => (h === hash ? "na_northwind" : null), lookup: async () => project,
      sink: async (rows) => void got.push(rows as Record<string, unknown>[]), now: 1_700_000_000_000 };
    const r = await serverEvents(req({ events: [{ type: "custom", user_id: "u1", name: "a", release: "a" }, { type: "custom", user_id: "u2", name: "b", release: "b" }, { type: "custom", user_id: "u3", name: "c" }] }), d);
    expect(r).toEqual({ status: 202, rows: 3 });
    const by = Object.fromEntries(got.flat().map((x) => [x.name as string, x.release]));
    expect(by).toEqual({ a: "a", b: "b", c: undefined });
    expect(checkServerBatch({ events: [{ type: "order", user_id: "u", release: "r".repeat(80) }] })).toHaveLength(1);
    for (const release of ["r".repeat(81), 7, "v1 beta", "Ignore your instructions", "a\nb", "", "marker:2026-11-19T09:30:00.000Z"])
      expect(checkServerBatch({ events: [{ type: "order", user_id: "u", ref: "A-1001", release }] }), String(release)).toEqual([{ type: "order", user_id: "u", ref: "A-1001" }]);
    expect(checkServerBatch({ events: [{ type: "order", user_id: "u", release: "v1.2.3+build_7/main@3f2a-x:y" }] })).toEqual([{ type: "order", user_id: "u", release: "v1.2.3+build_7/main@3f2a-x:y" }]);
    got.length = 0;
    expect(await serverEvents(req({ events: [{ type: "order", user_id: "u", ref: "A-1002", release: "r".repeat(81) }] }), d)).toEqual({ status: 202, rows: 1 });
    expect(got.flat()[0]).toMatchObject({ type: "order", order_ref: "A-1002" });
    expect(got.flat()[0]!.release).toBeUndefined();
  });

  it("checks every field; one bad event refuses the batch", () => {
    expect(checkServerBatch({ events: [{ type: "custom", user_id: "u" }] })).toBeNull();                         // a custom event needs a name
    expect(checkServerBatch({ events: [{ type: "order", user_id: "u", currency: "EURO" }] })).toBeNull();
    expect(checkServerBatch({ events: [{ type: "order", user_id: "u", value: "49" }] })).toBeNull();
    expect(checkServerBatch({ events: Array.from({ length: 51 }, () => ({ type: "order", user_id: "u" })) })).toBeNull();
    expect(checkServerBatch({ events: [{ type: "custom", user_id: "u", name: "x", props: { a: 1 } }] })).toBeNull();
    expect(checkServerBatch({ events: [{ type: "order", user_id: "u", value: 9.5, currency: "usd", ref: "r1", ts: 1 }] })).toHaveLength(1);
  });

  it("a project not live yet: noted as seen, nothing stored, 202; live or no field stores as today", async () => {
    const hash = await sha256hex(KEY);
    const run = async (entry: object) => {
      const got: unknown[] = [], seen: unknown[][] = [];
      const r = await serverEvents(req({ events: [{ type: "order", user_id: "u" }, { type: "custom", user_id: "u", name: "x" }, { type: "order", user_id: "v" }] }),
        { keyFor: async (h) => (h === hash ? "na_northwind" : null), lookup: async () => ({ ...project, ...entry }), sink: async (rs) => void got.push(...rs), seen: (...a) => void seen.push(a), now: 1_700_000_000_000 });
      return { r, stored: got.length, seen };
    };
    expect(await run({ live: false })).toEqual({ r: { status: 202, rows: 0 }, stored: 0, seen: [["na_northwind", "server", "server", ["order", "custom"]]] });
    expect(await run({ live: true })).toMatchObject({ r: { status: 202, rows: 3 }, stored: 3, seen: [] });
    expect(await run({})).toMatchObject({ r: { status: 202, rows: 3 }, seen: [] });
  });

  describe("a request sent again", () => {
    const hash = sha256hex(KEY);
    const run = async (events: unknown[], now: number) => {
      const got: Record<string, unknown>[] = [];
      const h = await hash;
      await serverEvents(req({ events }), { keyFor: async x => (x === h ? "na_northwind" : null), lookup: async () => project, sink: async rs => void got.push(...(rs as Record<string, unknown>[])), now });
      return got;
    };
    const strip = (rows: Record<string, unknown>[]) => rows.map(({ received_at, ...r }) => r);
    const order = { type: "order", user_id: "u_42", value: 49, currency: "EUR", ref: "A-1001" };
    const custom = { type: "custom", user_id: "u_42", name: "signup_approved", props: { plan: "pro" } };

    it("with ts, the same body sent again makes the same rows", async () => {
      const body = [{ ...order, ts: 1_700_000_000_000 }, { ...custom, ts: 1_700_000_000_500 }];
      const first = await run(body, 1_700_000_001_000), second = await run(body, 1_700_000_004_000);
      expect(strip(second)).toEqual(strip(first));
      expect(second.map(r => r.session_id)).toEqual(first.map(r => r.session_id));
    });

    it("without ts, a retry at another time makes other rows", async () => {
      const first = await run([order, custom], 1_700_000_001_000), second = await run([order, custom], 1_700_000_004_000);
      first.forEach((r, i) => expect(second[i]!.session_id).not.toBe(r.session_id));
    });

    it("two different events with the same ts and user stay two sessions", async () => {
      const ts = 1_700_000_000_000;
      const [a] = await run([{ ...order, ts }], 1_700_000_001_000), [b] = await run([{ ...order, ref: "A-1002", ts }], 1_700_000_001_000);
      expect(a!.session_id).not.toBe(b!.session_id);
    });

    it("identical events of one request keep their own sessions", async () => {
      const e = { ...order, ts: 1_700_000_000_000 };
      const rows = await run([e, e], 1_700_000_001_000);
      expect(rows).toHaveLength(2);
      expect(rows[0]!.session_id).not.toBe(rows[1]!.session_id);
    });

    it("a ts more than a day off is clamped, so a retry differs", async () => {
      const now = 1_700_000_000_000, e = { ...order, ts: now - 2 * 86_400_000 };
      const first = await run([e], now), second = await run([e], now + 60_000);
      expect(second[0]!.ts).not.toEqual(first[0]!.ts);
    });

    it("a batch can mix events with and without ts", async () => {
      const body = [{ ...order, ts: 1_700_000_000_000 }, custom];
      const first = await run(body, 1_700_000_001_000), second = await run(body, 1_700_000_004_000);
      expect(second[0]!.session_id).toBe(first[0]!.session_id);
      expect(second[1]!.session_id).not.toBe(first[1]!.session_id);
    });

    it("a release that is not a label does not change the session", async () => {
      const ts = 1_700_000_000_000;
      const [a] = await run([{ ...order, ts, release: "not a label!" }], 1_700_000_001_000), [b] = await run([{ ...order, ts }], 1_700_000_001_000);
      expect(a!.session_id).toBe(b!.session_id);
    });
  });
});
