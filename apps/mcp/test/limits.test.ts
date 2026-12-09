/**
 * The MCP server's own limits, with Postgres faked: a member's budget counts every message of a JSON-RPC batch, a
 * member's tool calls run a few at a time, and the OAuth endpoints' per-address limits key on the address Cloudflare
 * vouches for.
 */
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import * as errors from "@nextanalytica/platform/errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, devConnection, ipKeyGenerator, slots } from "../src/app.ts";
import { DevMailer } from "../src/oauth/signin.ts";
import { Store } from "../src/store.ts";
import { SteeringStore } from "../src/steering-store.ts";

const open: Server[] = [];
afterEach(() => { for (const s of open.splice(0)) { s.closeAllConnections(); s.close(); } vi.restoreAllMocks(); });

/**
 * A pool whose queries go to `query`, also through a connection: a member's reads run in a transaction of their own
 * (`asMember`, global 0029), whose BEGIN and COMMIT answer at once and aren't counted.
 */
const fakePool = (query: () => Promise<unknown>) => {
  const tx = (text: string) => /^(BEGIN|COMMIT|ROLLBACK)/.test(text) ? Promise.resolve({ rows: [], rowCount: 0 }) : query();
  return { query, connect: async () => ({ query: tx, release: () => {} }) } as unknown as pg.Pool;
};

/** A global pool whose every query waits for `release()`, counting how many wait at once. */
function slowPool() {
  let now = 0, peak = 0, started = 0, waiting: (() => void)[] = [];
  const pool = fakePool(() => new Promise(r => { started++; peak = Math.max(peak, ++now); waiting.push(() => { now--; r({ rows: [], rowCount: 0 }); }); }));
  return { pool, peak: () => peak, started: () => started, release: () => { const w = waiting; waiting = []; w.forEach(f => f()); } };
}
const quickPool = fakePool(async () => ({ rows: [], rowCount: 1 }));

async function serve(o: { pool?: pg.Pool; perMinute?: number }) {
  const pool = o.pool ?? quickPool;
  vi.spyOn(Store.prototype, "needsSetup").mockResolvedValue(false); // its own query would be counted as a tool call's
  // steering's own reads and writes too: these tests count the tools' work (steering runs inside the same slot)
  vi.spyOn(SteeringStore.prototype, "frozen").mockResolvedValue(false);
  vi.spyOn(SteeringStore.prototype, "window").mockResolvedValue({ repeats: 0, sameShape: 0, shapeArgs: 0, people: 0, outside: 0 });
  vi.spyOn(SteeringStore.prototype, "recordCall").mockResolvedValue(undefined);
  vi.spyOn(Store.prototype, "openRunOn").mockResolvedValue(false); // the scheduled-run check before a tool

  const { app } = createApp({ store: new Store(pool, {}), ch: {}, global: pool, publicUrl: new URL("http://127.0.0.1:1"), mailer: new DevMailer(true), devTokens: new Map([["t", "00000000-0000-4000-8000-000000000001"], ["u", "00000000-0000-4000-8000-000000000002"]]), perMinute: o.perMinute });
  const s: Server = await new Promise(r => { const x = app.listen(0, "127.0.0.1", () => r(x)); });
  open.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
const call = (id: number, name = "list_projects") => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
const post = (base: string, body: unknown, token = "t", signal?: AbortSignal) => fetch(`${base}/mcp`, { method: "POST", signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });

describe("member-budget-not-bounding-concurrent-clickhouse-work", () => {
  it("every message in a batch counts against the member's minute, and a batch past it is refused whole", async () => {
    const base = await serve({ perMinute: 3 });
    const list = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list" });
    expect((await post(base, [list(1), list(2), list(3), list(4)], "u")).status).toBe(429);
    expect((await post(base, [list(1), list(2), list(3)])).status).toBe(200);
    const after = await post(base, list(4));
    expect(after.status).toBe(429);
    expect(await after.json()).toMatchObject({ error: { message: expect.stringMatching(/More than 3 calls in a minute/) } });
  });

  it("a batch of 20 tool calls runs at most 8 at once, and every call is answered", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool });
    const answer = post(base, Array.from({ length: 20 }, (_, i) => call(i + 1)));
    for (let i = 0; i < 50 && db.started() < 20; i++) { await new Promise(r => setTimeout(r, 20)); db.release(); }
    const res = await answer;
    expect(res.status).toBe(200);
    expect(db.started()).toBe(20);
    expect(db.peak()).toBe(8);
  });

  it("when the caller hangs up, its waiting tool calls never start", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool }), gone = new AbortController();
    const answer = post(base, Array.from({ length: 20 }, (_, i) => call(i + 1)), "t", gone.signal).catch(() => "aborted");
    for (let i = 0; i < 50 && db.started() < 8; i++) await new Promise(r => setTimeout(r, 10));
    expect(db.started()).toBe(8);
    gone.abort();
    await answer;
    // asking again at once buys nothing: the 8 calls still running keep their slots until their work is done
    const next = post(base, call(99));
    await new Promise(r => setTimeout(r, 50));
    expect(db.started()).toBe(8);
    db.release();
    // the 8 finish, the 12 that waited never start, and the new call takes a freed slot
    for (let i = 0; i < 50 && db.started() < 9; i++) await new Promise(r => setTimeout(r, 10));
    await new Promise(r => setTimeout(r, 50));
    expect(db.started()).toBe(9);
    db.release();
    expect((await next).status).toBe(200);
  });

  /** Waits (up to a second) until `ok()`. */
  const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise(r => setTimeout(r, 10)); };
  /** The whole answer: its status and body (a streamed answer's headers come first, its body when every call is done). */
  const answered = (r: Promise<Response>) => r.then(async x => ({ status: x.status, text: await x.text() }));
  /** Whether a promise is still pending after a short wait. */
  const pending = async (p: Promise<unknown>) => { let done = false; void p.then(() => { done = true; }, () => { done = true; }); await new Promise(r => setTimeout(r, 50)); return !done; };

  it("steering's own checks run inside the slot: a batch of 20 is steered 8 at a time", async () => {
    const base = await serve({});
    let now = 0, peak = 0, waiting: (() => void)[] = [];
    vi.spyOn(SteeringStore.prototype, "frozen").mockImplementation(() => new Promise(r => { peak = Math.max(peak, ++now); waiting.push(() => { now--; r(false); }); }));
    const answer = answered(post(base, Array.from({ length: 20 }, (_, i) => call(i + 1))));
    for (let i = 0; i < 50 && (await pending(answer)); i++) { const w = waiting; waiting = []; w.forEach(f => f()); }
    expect((await answer).status).toBe(200);
    expect(peak).toBe(8);
  });

  it("a request that isn't a tool call never waits for a slot", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool });
    const busy = post(base, Array.from({ length: 8 }, (_, i) => call(i + 1)));
    await until(() => db.started() === 8);
    const list = await post(base, { jsonrpc: "2.0", id: 50, method: "tools/list" });
    expect(list.status).toBe(200);
    expect(await list.text()).toContain("list_projects");
    db.release();
    expect((await busy).status).toBe(200);
  });

  it("a call to a tool that doesn't exist waits its turn like any other", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool });
    const busy = post(base, Array.from({ length: 8 }, (_, i) => call(i + 1)));
    await until(() => db.started() === 8);
    const unknown = answered(post(base, call(60, "no_such_tool")));
    expect(await pending(unknown)).toBe(true);
    db.release();
    const res = await unknown;
    expect(res.status).toBe(200);
    expect(res.text).toContain("no_such_tool");
    await busy;
  });

  it("another member's calls are not behind this member's", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool });
    const busy = post(base, Array.from({ length: 8 }, (_, i) => call(i + 1)));
    await until(() => db.started() === 8);
    const other = post(base, call(70), "u");
    await until(() => db.started() === 9);
    expect(db.started()).toBe(9);
    db.release();
    expect((await other).status).toBe(200);
    expect((await busy).status).toBe(200);
  });

  it("a tool call that fails gives its slot back", async () => {
    const failing = { query: async () => { throw new Error("database down"); } } as unknown as pg.Pool;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = await serve({ pool: failing });
    const res = await post(base, Array.from({ length: 20 }, (_, i) => call(i + 1)));
    expect(res.status).toBe(200);
    const text = await res.text();
    for (let i = 1; i <= 20; i++) expect(text).toContain(`"id":${i}`);
  });

  it("a call cancelled while it waits never starts; one cancelled after its slot was given runs but isn't answered", async () => {
    const db = slowPool(), base = await serve({ pool: db.pool });
    const cancel = (id: number) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "no longer needed" } });
    const gone = new AbortController();
    // 8 take the slots, the 9th waits and is cancelled in the same batch
    const first = post(base, [...Array.from({ length: 9 }, (_, i) => call(i + 1)), cancel(9)], "t", gone.signal).catch(() => "aborted");
    await until(() => db.started() === 8);
    db.release();
    await new Promise(r => setTimeout(r, 50));
    expect(db.started()).toBe(8);
    gone.abort();
    await first;
    // with a slot free, a call cancelled in its own batch still runs: the cancel comes after its slot was given
    const again = new AbortController();
    const second = answered(post(base, [call(20), cancel(20)], "t", again.signal)).catch(() => "aborted");
    await until(() => db.started() === 9);
    expect(db.started()).toBe(9);
    db.release();
    expect(await pending(second)).toBe(true); // never answered
    again.abort();
    await second;
    // and it gave its slot back once its work was done: 8 more calls all run at once
    const after = post(base, Array.from({ length: 8 }, (_, i) => call(30 + i)));
    await until(() => db.started() === 17);
    expect(db.started()).toBe(17);
    db.release();
    expect((await after).status).toBe(200);
  });

  it("slots: one key's waiters don't hold up another key", async () => {
    const take = slots(1), never = new AbortController().signal;
    const a = await take("a", never);
    let b2 = false;
    void take("a", never).then(() => { b2 = true; });
    await take("b", never); // another member is not behind "a"
    expect(b2).toBe(false);
    a();
    await new Promise(r => setTimeout(r, 0));
    expect(b2).toBe(true);
  });
});

describe("xff-passthrough-trust-proxy-true", () => {
  const register = (base: string, headers: Record<string, string>) => fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ client_name: "x", redirect_uris: ["https://x.example/cb"] }) });

  it("a request carrying X-Forwarded-For 203.0.113.9 and Cf-Connecting-IP 198.51.100.7 is limited as 198.51.100.7: a new X-Forwarded-For each time buys nothing", async () => {
    const base = await serve({});
    for (let i = 0; i < 20; i++) expect((await register(base, { "x-forwarded-for": `203.0.113.${i}`, "cf-connecting-ip": "198.51.100.7" })).status).toBe(201);
    expect((await register(base, { "x-forwarded-for": "203.0.113.99", "cf-connecting-ip": "198.51.100.7" })).status).toBe(429);
    // another visitor Cloudflare vouches for has their own budget
    expect((await register(base, { "x-forwarded-for": "203.0.113.99", "cf-connecting-ip": "198.51.100.8" })).status).toBe(201);
  });

  it("without Cf-Connecting-IP, only the last proxy's X-Forwarded-For entry is believed", async () => {
    const base = await serve({});
    for (let i = 0; i < 20; i++) expect((await register(base, { "x-forwarded-for": `203.0.113.${i}, 10.0.0.2` })).status).toBe(201);
    expect((await register(base, { "x-forwarded-for": "203.0.113.99, 10.0.0.2" })).status).toBe(429);
  });

  it("an IPv6 visitor is counted by their /56, so taking a new address from their block buys nothing", () => {
    expect(ipKeyGenerator("2001:db8:abcd:12ff::1")).toBe("2001:db8:abcd:1200::/56");
    expect(ipKeyGenerator("2001:DB8:ABCD:1234:5678:9abc:def0:1")).toBe("2001:db8:abcd:1200::/56");
    expect(ipKeyGenerator("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(ipKeyGenerator("198.51.100.7")).toBe("198.51.100.7");
  });

  it("the refused-token alarm names the address Cloudflare vouches for", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = quickPool;
    const { app } = createApp({ store: new Store(pool, {}), ch: {}, global: pool, publicUrl: new URL("http://127.0.0.1:1"), mailer: new DevMailer(true), refusedAlarm: 2 });
    const s: Server = await new Promise(r => { const x = app.listen(0, "127.0.0.1", () => r(x)); });
    open.push(s);
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    for (let i = 0; i < 2; i++) await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${i}`, "cf-connecting-ip": "198.51.100.7" }, body: "{}" });
    await new Promise(r => setTimeout(r, 20));
    expect(logged.mock.calls.map(c => String(c[0])).find(l => l.includes("burst of refused tokens"))).toContain('"from":"198.51.100.7"');
  });
});

describe("a development token's connection", () => {
  it("is the same made-up uuid for the same token, another for another token", () => {
    const a = devConnection("t"), b = devConnection("t"), c = devConnection("u");
    expect(a).toEqual(b);
    expect(a.kind).toBe("dev");
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(c.id).not.toBe(a.id);
  });
});

/** A client's broken request is the client's: a 400 with a JSON-RPC parse error, never a Sentry issue (NEXTANALYTICA-SERVER-C). */
describe("a body that isn't JSON", () => {
  it("gets 400 and a parse error, and nothing goes to the error tracker", async () => {
    const tracked = vi.spyOn(errors, "captureError");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const base = await serve({});
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{'jsonrpc': 2" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: the request body isn't valid JSON." } });
    expect(tracked).not.toHaveBeenCalled();
    expect(logged.mock.calls.flat().join(" ")).not.toMatch(/unexpected error/);
  });
});
