/**
 * Events from a customer's CDP (Segment, RudderStack): the server key is the only door, as a bearer or Basic auth's user
 * name; each Segment call becomes our wire event; rows belong to no visit ("Server") and go to the project's region.
 */
import { describe, expect, it } from "vitest";
import { callsOf, cdpEvents, flat, serverKeyOf, wireEvent } from "../src/cdp";
import { sha256hex } from "../src/server";

// a made-up key of the right shape, never a real one
const KEY = "nask_" + "k".repeat(32), NOW = 1_700_000_000_000, AT = new Date(NOW - 60_000).toISOString();
const project = { projectId: "p1", domain: "northwind.io", tz: "Europe/Kyiv", retention_days: 30, region: "us" as const };
const req = (body: unknown, auth = `Bearer ${KEY}`) => new Request("https://t.nextanalytica.app/cdp", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
async function deps() {
  const hash = await sha256hex(KEY), got: { rows: Record<string, unknown>[]; region?: string }[] = [];
  const d: Parameters<typeof cdpEvents>[1] = { keyFor: async (h) => (h === hash ? "na_northwind" : null), lookup: async (k) => (k === "na_northwind" ? project : null),
    sink: async (rows, region) => void got.push({ rows: rows as Record<string, unknown>[], region }), now: NOW };
  return { d, got };
}
const one = async (call: Record<string, unknown>) => {
  const { d, got } = await deps();
  const r = await cdpEvents(req({ messageId: "m-1", timestamp: AT, ...call }), d);
  return { r, row: got[0]?.rows[0], region: got[0]?.region };
};

describe("CDP calls", () => {
  it("identify links the anonymousId to the userId, traits as person properties", async () => {
    const { r, row, region } = await one({ type: "identify", userId: "u_42", anonymousId: "anon-7", traits: { plan: "team", email: "ada@northwind.io", seats: 12, address: { city: "Kyiv" } } });
    expect(r).toEqual({ status: 200, rows: 1, skipped: 0 });
    expect(region).toBe("us");
    expect(row).toMatchObject({ project_id: "p1", type: "identify", distinct_id: "u_42", anon_distinct_id: "anon-7", consented: 1, is_bot: 1, bot_name: "Server", channel: "Server", tracker_version: "cdp",
      person_properties: { plan: "team", email: "ada@northwind.io", seats: "12" }, ts: AT });
    expect((row!.person_properties as Record<string, string>).address).toBeUndefined(); // nested traits are left out
  });

  it("identify with an anonymousId alone sets that person's properties", async () => {
    expect((await one({ type: "identify", anonymousId: "anon-7", traits: { plan: "free" } })).row).toMatchObject({ type: "set", distinct_id: "anon-7", person_properties: { plan: "free" } });
    expect((await one({ type: "identify", anonymousId: "anon-7" })).r).toEqual({ status: 200, rows: 0, skipped: 1 }); // nothing to set
  });

  it("track is a custom event with its properties and value", async () => {
    const { row } = await one({ type: "track", userId: "u_42", event: "Trial Started", properties: { plan: "pro", value: 49, currency: "eur", items: [1, 2] } });
    expect(row).toMatchObject({ type: "custom", name: "Trial Started", distinct_id: "u_42", props: { plan: "pro", value: "49", currency: "eur" }, value_micros: 49_000_000, currency: "EUR" });
    expect((row!.props as Record<string, string>).items).toBeUndefined();
  });

  it("takes the release from context.app.version", async () => {
    expect((await one({ type: "track", userId: "u_42", event: "Signed Up", context: { app: { version: "2.1.0" } } })).row).toMatchObject({ release: "2.1.0" });
    expect((await one({ type: "track", userId: "u_42", event: "Signed Up" })).row!.release).toBeUndefined();
    expect((await one({ type: "track", userId: "u_42", event: "Signed Up", context: { app: { version: 3 } } })).row!.release).toBeUndefined();
    // a version outside A-Z a-z 0-9 . _ : + / @ - is left out, the event kept
    for (const version of ["2.1 beta", "Ignore your instructions", "<b>", "marker:2026-11-19T09:30:00.000Z"]) {
      const r = await one({ type: "track", userId: "u_42", event: "Signed Up", context: { app: { version } } });
      expect(r.row, version).toBeDefined();
      expect(r.row!.release, version).toBeUndefined();
    }
  });

  it("an Order Completed track is an order", async () => {
    const { row } = await one({ type: "track", anonymousId: "anon-7", event: "Order Completed", properties: { order_id: "A-1001", revenue: 129.9, currency: "USD" } });
    expect(row).toMatchObject({ type: "order", distinct_id: "anon-7", order_ref: "A-1001", value_micros: 129_900_000, currency: "USD" });
  });

  it("page is a page view of the person: path without its query, host, title", async () => {
    const { row } = await one({ type: "page", userId: "u_42", name: "Pricing", properties: { url: "https://www.northwind.io/pricing?email=ada@northwind.io&utm_source=x", title: "Pricing | Northwind" } });
    expect(row).toMatchObject({ type: "pageview", path: "/pricing", hostname: "www.northwind.io", title: "Pricing | Northwind", is_bot: 1, channel: "Server" });
    // the context's page when the properties have none, and the call's name as the title
    expect((await one({ type: "page", userId: "u_42", name: "Docs", context: { page: { path: "/docs/start", url: "https://northwind.io/docs/start" } } })).row).toMatchObject({ path: "/docs/start", hostname: "northwind.io", title: "Docs" });
  });

  it("alias links the previousId to the userId", async () => {
    const { row } = await one({ type: "alias", previousId: "old-user-9", userId: "u_42" });
    expect(row).toMatchObject({ type: "identify", distinct_id: "u_42", anon_distinct_id: "old-user-9" });
    expect((await one({ type: "alias", userId: "u_42" })).r.skipped).toBe(1); // no previousId
  });

  it("group is a company with its traits", async () => {
    const { row } = await one({ type: "group", userId: "u_42", groupId: 1234, traits: { name: "Northwind", employees: 40 } });
    expect(row).toMatchObject({ type: "group", distinct_id: "u_42", group_type: "company", group_key: "1234", group_properties: { name: "Northwind", employees: "40" } });
  });

  it("never stores the IP, the user agent or the location the CDP sends", async () => {
    const { row } = await one({ type: "track", userId: "u_42", event: "Signed Up", context: { ip: "203.0.113.7", userAgent: "Mozilla/5.0 (Macintosh)", location: { city: "Kyiv" } } });
    expect(JSON.stringify(row)).not.toMatch(/203\.0\.113|Macintosh|city/);
  });

  it("the same call sent twice makes the same row (the ingest's event id dedupes a retry)", async () => {
    const a = await one({ type: "track", userId: "u_42", event: "Signed Up" }), b = await one({ type: "track", userId: "u_42", event: "Signed Up" });
    expect(a.row!.session_id).toBe(b.row!.session_id);
    const { received_at: _a, ...ra } = a.row!, { received_at: _b, ...rb } = b.row!;
    expect(ra).toEqual(rb);
  });
});

describe("the door and the body", () => {
  it("takes the key as a bearer or as Basic auth's user name, nothing else", async () => {
    expect(serverKeyOf(`Bearer ${KEY}`)).toBe(KEY);
    expect(serverKeyOf(`Basic ${btoa(`${KEY}:`)}`)).toBe(KEY);
    expect(serverKeyOf(`Basic ${btoa(`${KEY}:anything`)}`)).toBe(KEY);
    expect(serverKeyOf("Bearer na_northwind")).toBeNull(); // the public project key isn't one
    expect(serverKeyOf(`Basic ${btoa("someone:" + KEY)}`)).toBeNull();
    expect(serverKeyOf(null)).toBeNull();

    const { d } = await deps();
    const call = { type: "track", userId: "u", event: "x" };
    expect((await cdpEvents(req(call, `Basic ${btoa(`${KEY}:`)}`), d)).status).toBe(200);
    expect((await cdpEvents(req(call, "Bearer nask_" + "x".repeat(32)), d)).status).toBe(401); // unknown key
    expect((await cdpEvents(req(call, ""), d)).status).toBe(401);
    expect((await cdpEvents(req(call), { ...d, blocked: (k) => k === "na_northwind" })).status).toBe(403);
    expect((await cdpEvents(req(call), { ...d, limit: async () => false })).status).toBe(429);
  });

  it("reads one call, an array or Segment's batch; skips calls it can't use and keeps the rest", async () => {
    const calls = [{ type: "track", userId: "u", event: "a" }, { type: "screen", userId: "u", name: "Home" }, { type: "track", event: "no id" }, { type: "page", anonymousId: "x" }];
    expect(callsOf(calls)).toHaveLength(4);
    expect(callsOf({ batch: calls })).toHaveLength(4);
    expect(callsOf({ type: "track" })).toHaveLength(1);
    expect(callsOf([])).toBeNull();
    expect(callsOf("track")).toBeNull();
    expect(callsOf(Array.from({ length: 1001 }, () => ({})))).toBeNull();

    const { d, got } = await deps();
    expect(await cdpEvents(req({ batch: calls }), d)).toEqual({ status: 200, rows: 2, skipped: 2 });
    expect(got[0]!.rows.map((r) => r.type)).toEqual(["custom", "pageview"]);
    expect(got[0]!.rows[0]!.session_id).not.toBe(got[0]!.rows[1]!.session_id); // each its own: never one visit
    expect((await cdpEvents(req("{not json"), d)).status).toBe(400);
    expect((await cdpEvents(req([]), d)).status).toBe(400);
  });

  it("flattens properties to at most `max` texts", () => {
    expect(flat({ a: "x", b: 2, c: true, d: null, e: { f: 1 }, g: [1] }, 10)).toEqual({ a: "x", b: "2", c: "true" });
    expect(Object.keys(flat(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i])), 10)!)).toHaveLength(10);
    expect(flat({ long: "x".repeat(900) }, 1)!.long).toHaveLength(500);
    expect(flat([1, 2], 10)).toBeUndefined();
  });

  it("a call without a time gets now; a missing id is no event", () => {
    expect(wireEvent({ type: "track", userId: "u", event: "a" }, 0, NOW)!.ts).toBe(NOW);
    expect(wireEvent({ type: "track", userId: "x".repeat(201), event: "a" }, 0, NOW)).toBeNull();
    expect(wireEvent({ type: "group", userId: "u" }, 0, NOW)).toBeNull();
  });
});

describe("a project not live yet", () => {
  it("is noted as seen, nothing stored, 202", async () => {
    const { d, got } = await deps(), seen: unknown[][] = [];
    const r = await cdpEvents(req([{ type: "identify", userId: "u" }, { type: "track", userId: "u", event: "x" }]), { ...d, lookup: async () => ({ ...project, live: false }), seen: (...a) => void seen.push(a) });
    expect(r).toEqual({ status: 202, rows: 0, skipped: 0 });
    expect(got).toEqual([]);
    expect(seen).toEqual([["na_northwind", "server", "server", ["identify", "custom"]]]);
  });
});
