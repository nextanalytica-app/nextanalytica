/** Development hosts: noted as seen, never stored, never used to verify a domain; the wizard's /check. */
import { describe, expect, it } from "vitest";
import { collect, type ProjectEntry, type Row } from "../src/collect";
import worker from "../src/index";

const batch = JSON.stringify({ k: "sk_northwind", e: [{ t: "pageview", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/" }, { t: "click", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/", n: "go" }, { t: "pageview", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/b" }] });
const entry = { projectId: "northwind", domain: "northwind.io" };

async function send(origin: string, over: Record<string, unknown> = {}, e: ProjectEntry = entry) {
  const stored: Row[] = [], found: string[][] = [], seen: unknown[][] = [];
  const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: batch, headers: { origin, "content-type": "text/plain" } }), {
    lookup: async () => e, sink: async (rs) => void stored.push(...rs), verify: (k, h) => void found.push([k, h]), seen: (...a) => void seen.push(a), now: 1_700_000_000_500, ...over });
  return { r, stored: stored.length, found, seen };
}

describe("development hosts", () => {
  it("a localhost batch: 0 rows, one seen note with the distinct kinds", async () => {
    expect(await send("http://localhost:3000")).toEqual({ r: { status: 204, rows: 0 }, stored: 0, found: [], seen: [["sk_northwind", "localhost", "browser", ["pageview", "click"]]] });
  });

  it("a development host never verifies a domain, even when it is pending", async () => {
    const got = await send("http://localhost:3000", {}, { projectId: "northwind", domain: "localhost", pending: ["localhost"] });
    expect(got).toMatchObject({ stored: 0, found: [], seen: [["sk_northwind", "localhost", "browser", ["pageview", "click"]]] });
  });

  it("a tunnel and a domainless project are noted too", async () => {
    expect(await send("https://abc.ngrok-free.app", {}, { projectId: "northwind", live: false })).toMatchObject({ stored: 0, seen: [["sk_northwind", "abc.ngrok-free.app", "browser", ["pageview", "click"]]] });
  });

  it("a development host longer than 253 characters is dropped, no note", async () => {
    const long = `${"a".repeat(60)}.`.repeat(5) + "localhost";
    expect(long.length).toBeGreaterThan(253);
    expect(await send(`http://${long}`)).toMatchObject({ r: { status: 204, rows: 0 }, stored: 0, seen: [] });
    const ok = `${"a".repeat(60)}.`.repeat(3) + "localhost";
    expect(await send(`http://${ok}`)).toMatchObject({ seen: [["sk_northwind", ok, "browser", ["pageview", "click"]]] });
  });

  it("an unknown key is dropped without a note", async () => {
    expect(await send("http://localhost:3000", { lookup: async () => null })).toMatchObject({ r: { status: 204 }, seen: [] });
  });

  it("other hosting domains are dropped as before: no note, not stored", async () => {
    expect(await send("https://app.vercel.app")).toMatchObject({ r: { status: 204, rows: 0 }, stored: 0, found: [], seen: [] });
  });

  it("the shares still apply to a development host's batch", async () => {
    expect(await send("http://localhost:3000", { keyIpLimit: async () => false, ip: "203.0.113.9", daySalt: async () => "salt" })).toMatchObject({ r: { status: 429 }, seen: [] });
    expect(await send("http://localhost:3000", { limit: async () => false })).toMatchObject({ r: { status: 429 }, seen: [] });
  });
});

describe("POST /check", () => {
  const env = (extra = {}) => ({ KEYS: { put: async () => {}, get: async (k: string) => (k === "sk_known" ? { projectId: "p", domain: "a.io" } : k.startsWith("salt:") ? "s" : null) }, ...extra }) as never;
  const post = (body: string, e = env()) => {
    const calls: unknown[] = [], waits: Promise<unknown>[] = [];
    const f = globalThis.fetch;
    globalThis.fetch = (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response("{}"); }) as never;
    const done = worker.fetch(new Request("https://t.nextanalytica.app/check", { method: "POST", body, headers: { "cf-connecting-ip": "203.0.113.5" } }), { VERIFY_URL: "https://app.example/v", VERIFY_TOKEN: "t", ...(e as object) } as never, { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as never)
      .then(async (r) => { await Promise.all(waits); return { r, calls }; }).finally(() => { globalThis.fetch = f; });
    return done;
  };

  it("a known key: known true and a seen note from the wizard", async () => {
    const { r, calls } = await post(JSON.stringify({ k: "sk_known" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ known: true });
    expect(calls).toEqual([{ key: "sk_known", host: "wizard", kind: "seen", source: "check", kinds: [] }]);
  });

  it("an unknown key or a bad body: known false, no note", async () => {
    for (const body of [JSON.stringify({ k: "sk_nope" }), "not json", JSON.stringify({ k: 5 }), "null"]) {
      const { r, calls } = await post(body);
      expect([r.status, await r.json(), calls]).toEqual([200, { known: false }, []]);
    }
  });

  it("a blocked network gets 403 before the key list is read, as /s and /cdp do", async () => {
    const { r, calls } = await post(JSON.stringify({ k: "sk_known" }), env({ BLOCKED_NETS: "203.0.113.0" }));
    expect([r.status, calls]).toEqual([403, []]);
  });

  it("an address over its share gets 429", async () => {
    const { r } = await post(JSON.stringify({ k: "sk_known" }), env({ IP_LIMITER: { limit: async () => ({ success: false }) } }));
    expect(r.status).toBe(429);
  });

  it("signals only for development hosts", async () => {
    const errBatch = JSON.stringify({ k: "sk_northwind", e: [{ t: "error", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/", err: "boom" }] });
    const go = async (origin: string) => {
      const got: unknown[][] = [];
      await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: errBatch, headers: { origin, "content-type": "text/plain" } }), {
        lookup: async () => ({ projectId: "northwind", domain: "shop.example" }), sink: async () => undefined, signals: (...a) => void got.push(a), now: 1_700_000_000_500 });
      return got;
    };
    expect(await go("https://shop.example")).toEqual([]);
    expect(await go("http://localhost:3000")).toEqual([["sk_northwind", "localhost", [{ path: "/", kind: "error", text: "boom" }]]]);
    // a batch with nothing to report calls nothing
    const none: unknown[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: batch, headers: { origin: "http://localhost:3000", "content-type": "text/plain" } }), {
      lookup: async () => entry, sink: async () => undefined, signals: (...a) => void none.push(a), now: 1_700_000_000_500 });
    expect(none).toEqual([]);
  });

  it("a dev batch of 30 errors sends exactly 20 signals", async () => {
    const body = JSON.stringify({ k: "sk_northwind", e: Array.from({ length: 30 }, (_, i) => ({ t: "error", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/", err: `e${i}` })) });
    const got: { length: number }[] = [];
    await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { origin: "http://localhost:3000", "content-type": "text/plain" } }), {
      lookup: async () => entry, sink: async () => undefined, signals: (_k, _h, l) => void got.push(l), now: 1_700_000_000_500 });
    expect(got.map((l) => l.length)).toEqual([20]);
  });
});
