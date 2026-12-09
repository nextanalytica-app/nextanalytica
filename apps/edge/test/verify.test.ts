import { describe, expect, it } from "vitest";
import { collect, pendingHost, type Row } from "../src/collect";
import { lossReporter, noter, signaler, verifier } from "../src/index";

const batch = JSON.stringify({ k: "sk_northwind", e: [{ t: "pageview", ts: 1_700_000_000_000, sid: "s1", vid: "v1", p: "/" }] });
const req = (origin: string) => new Request("https://t.nextanalytica.app/e", { method: "POST", body: batch, headers: { origin, "content-type": "text/plain" } });

/** One batch against an entry: what was stored and what was reported as found. */
async function send(entry: object, origin: string) {
  const stored: Row[] = [], found: [string, string][] = [];
  const r = await collect(req(origin), { lookup: async () => ({ projectId: "northwind", domain: "northwind.io", ...entry }), sink: async (rs) => void stored.push(...rs), verify: (k, h) => void found.push([k, h]), now: 1_700_000_000_500 });
  return { r, stored: stored.length, found };
}

describe("not verified, not stored (§7.16 step 3)", () => {
  it("a pending main domain: the batch is a check only, reported as found, and nothing is stored", async () => {
    const got = await send({ pending: ["northwind.io"] }, "https://www.northwind.io");
    expect(got).toEqual({ r: { status: 204, rows: 0 }, stored: 0, found: [["sk_northwind", "www.northwind.io"]] });
  });

  it("once verified, the same page is stored and nothing is reported", async () => {
    expect(await send({ pending: [] }, "https://www.northwind.io")).toMatchObject({ stored: 1, found: [] });
    expect(await send({}, "https://www.northwind.io")).toMatchObject({ stored: 1, found: [] });
  });

  it("a pending subdomain waits on its own: the verified main domain keeps counting, the subdomain checks", async () => {
    const entry = { hosts: ["northwind.io", "shop.northwind.io"], pending: ["shop.northwind.io"] };
    expect(await send(entry, "https://northwind.io")).toMatchObject({ stored: 1, found: [] });
    expect(await send(entry, "https://eu.shop.northwind.io")).toMatchObject({ stored: 0, found: [["sk_northwind", "eu.shop.northwind.io"]] });
  });

  it("another site's page is dropped and never reported, pending or not", async () => {
    expect(await send({ pending: ["northwind.io"] }, "https://evil.example")).toMatchObject({ stored: 0, found: [] });
  });

  it("a domainless entry matches no host: dropped, never a throw", async () => {
    expect(await send({ domain: undefined, live: false }, "https://northwind.io")).toMatchObject({ r: { status: 204 }, stored: 0, found: [] });
    expect(pendingHost("northwind.io", { pending: ["northwind.io"] })).toBeNull();
    expect(pendingHost(undefined, { pending: ["northwind.io"] })).toBeNull();
  });

  it("names the closest host: a page with no readable host counts as the main domain", () => {
    const p = { domain: "northwind.io", hosts: ["northwind.io", "shop.northwind.io"], pending: ["northwind.io"] };
    expect(pendingHost("blog.northwind.io", p)).toBe("northwind.io");
    expect(pendingHost("shop.northwind.io", p)).toBeNull();
    expect(pendingHost(undefined, p)).toBe("northwind.io");
  });

  it("reports to the API with its secret, once a minute per key and host", async () => {
    const calls: { url: string; auth: string; body: string }[] = [];
    const waits: Promise<unknown>[] = [];
    let t = 0;
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, auth: (init.headers as Record<string, string>).authorization, body: String(init.body) }); return new Response("{}"); }) as unknown as typeof fetch;
    const v = verifier({ VERIFY_URL: "https://app.example/api/edge/verify", VERIFY_TOKEN: "s3cret" }, { waitUntil: (p) => void waits.push(p) }, f, () => t);
    v("sk_a", "a.example"); v("sk_a", "a.example"); v("sk_a", "b.a.example");
    t = 60_001; v("sk_a", "a.example");
    await Promise.all(waits);
    expect(calls.map(c => JSON.parse(c.body))).toEqual([{ key: "sk_a", host: "a.example" }, { key: "sk_a", host: "b.a.example" }, { key: "sk_a", host: "a.example" }]);
    expect(calls[0]).toMatchObject({ url: "https://app.example/api/edge/verify", auth: "Bearer s3cret" });
    verifier({}, { waitUntil: (p) => void waits.push(p) }, f)("sk_b", "c.example");
    expect(calls).toHaveLength(3);
  });

  it("notes seen traffic with its source and kinds, once a minute per key, host and source", async () => {
    const calls: unknown[] = [], waits: Promise<unknown>[] = [];
    let t = 1_000_000;
    const f = (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response("{}"); }) as unknown as typeof fetch;
    const n = noter({ VERIFY_URL: "https://app.example/api/edge/verify", VERIFY_TOKEN: "s3cret" }, { waitUntil: (p) => void waits.push(p) }, f, () => t);
    n("sk_n", "localhost", "browser", ["pageview"]); n("sk_n", "localhost", "browser", ["click"]); n("sk_n", "localhost", "server", ["order"]);
    t += 60_001; n("sk_n", "localhost", "browser", ["pageview"]);
    await Promise.all(waits);
    expect(calls).toEqual([
      { key: "sk_n", host: "localhost", kind: "seen", source: "browser", kinds: ["pageview"] },
      { key: "sk_n", host: "localhost", kind: "seen", source: "server", kinds: ["order"] },
      { key: "sk_n", host: "localhost", kind: "seen", source: "browser", kinds: ["pageview"] },
    ]);
  });

  it("signaler posts every batch's signals, without the minute's dedupe (a second apart); an empty list posts nothing", async () => {
    const calls: unknown[] = [], heads: unknown[] = [], waits: Promise<unknown>[] = [];
    let t = 9_000_000;
    const f = (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); heads.push((init.headers as Record<string, string>).authorization); return new Response("{}"); }) as unknown as typeof fetch;
    const s = signaler({ VERIFY_URL: "https://app.example/api/edge/verify", VERIFY_TOKEN: "s3cret" }, { waitUntil: (p) => void waits.push(p) }, f, () => t);
    const a = [{ path: "/", kind: "error" as const, text: "boom" }];
    s("sk_n", "localhost", a); t += 1_001; s("sk_n", "localhost", a); t += 1_001; s("sk_n", "localhost", []);
    await Promise.all(waits);
    expect(calls).toEqual([{ key: "sk_n", host: "localhost", kind: "signals", signals: a }, { key: "sk_n", host: "localhost", kind: "signals", signals: a }]);
    expect(heads).toEqual(["Bearer s3cret", "Bearer s3cret"]);
  });

  it("signaler sends at most five POSTs a second per key and host", async () => {
    const calls: unknown[] = [], waits: Promise<unknown>[] = [];
    let t = 5_000_000;
    const f = (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response("{}"); }) as unknown as typeof fetch;
    const s = signaler({ VERIFY_URL: "https://app.example/api/edge/verify", VERIFY_TOKEN: "s3cret" }, { waitUntil: (p) => void waits.push(p) }, f, () => t);
    const a = [{ path: "/", kind: "error" as const, text: "boom" }];
    for (let i = 0; i < 6; i++) { s("sk_t", "localhost", a); t += 100; }
    s("sk_t", "127.0.0.1", a);
    expect(calls.length).toBe(6);
    t += 600; s("sk_t", "localhost", a);
    await Promise.all(waits);
    expect(calls.map((c) => (c as { host: string }).host)).toEqual(["localhost", "localhost", "localhost", "localhost", "localhost", "127.0.0.1", "localhost"]);
  });
});

describe("the report of a lost batch", () => {
  const env = { VERIFY_URL: "https://api.example/api/edge/verify", VERIFY_TOKEN: "edge-secret" };
  const spy = (fail = false) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); if (fail) throw new Error("down"); return new Response("{}"); }) as unknown as typeof fetch;
    return { calls, f };
  };

  it("posts kind lost to the verify address with the bearer and a limit", async () => {
    const { calls, f } = spy();
    await lossReporter(env, f, () => 1_000_000_000)();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(env.VERIFY_URL);
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer edge-secret");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ kind: "lost" });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports one loss a minute", async () => {
    const { calls, f } = spy();
    let t = 2_000_000_000;
    const lost = lossReporter(env, f, () => t);
    await lost();
    t += 10_000;
    await lost();
    expect(calls).toHaveLength(1);
    t += 51_000;
    await lost();
    expect(calls).toHaveLength(2);
  });

  it("says nothing without VERIFY_URL or VERIFY_TOKEN", async () => {
    const { calls, f } = spy();
    await lossReporter({ VERIFY_URL: undefined, VERIFY_TOKEN: "x" }, f, () => 3_000_000_000)();
    await lossReporter({ VERIFY_URL: env.VERIFY_URL, VERIFY_TOKEN: undefined }, f, () => 4_000_000_000)();
    expect(calls).toHaveLength(0);
  });

  it("a failing POST is swallowed", async () => {
    const { calls, f } = spy(true);
    await expect(lossReporter(env, f, () => 5_000_000_000)()).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});
