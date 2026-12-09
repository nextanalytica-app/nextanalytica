import { describe, expect, it } from "vitest";
import { collect, memoryLimiter, type Row, type ProjectEntry } from "../src/collect";
import { cachedLookup, implausible, netOf, readCapped, throttled } from "../src/guard";
import worker from "../src/index";

/**
 * What a project's public key can cost it. The key is in every page, and
 * Origin is a header anyone outside a browser can set, so the edge can't tell a forged batch from a real one. It bounds
 * what a sender gets instead: per-address buckets before the key's own share, the origin checked before the key pays,
 * `Origin: null` refused unless the project opts in, and implausible batches flagged so they never count toward the plan.
 */
const NOW = Date.UTC(2026, 9, 23, 12);
const project: ProjectEntry = { projectId: "northwind", domain: "northwind.io", salt: "s".repeat(64) };
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const browserish = { "user-agent": CHROME, "sec-fetch-mode": "no-cors", "sec-fetch-site": "cross-site", "sec-fetch-dest": "empty" };
const ev = (extra: object = {}) => ({ t: "pageview", ts: NOW, sid: "s-1", vid: "v-1", p: "/pricing", ...extra });
const body = (e: object[] = [ev()], c?: object) => JSON.stringify({ k: "sk_northwind", ...(c ? { c } : {}), e });
const req = (b = body(), headers: Record<string, string> = {}) =>
  new Request("https://t.nextanalytica.app/e", { method: "POST", body: b, headers: { origin: "https://northwind.io", ...browserish, ...headers } });
const deps = (over: Partial<Parameters<typeof collect>[1]> = {}) => {
  const got: Row[] = [];
  return { got, d: { lookup: async () => project, sink: async (rs: Row[]) => void got.push(...rs), now: NOW, ip: "203.0.113.77", ua: CHROME, daySalt: async () => "day-salt", ...over } };
};

describe("Origin: null is refused unless the project allows it", () => {
  it("a sandboxed frame anywhere on the web sends `Origin: null`: dropped by default, kept for a project that opts in", async () => {
    const a = deps();
    expect(await collect(req(body(), { origin: "null" }), a.d)).toEqual({ status: 204, rows: 0 });
    const b = deps({ lookup: async () => ({ ...project, nullOrigin: true }) });
    expect((await collect(req(body(), { origin: "null" }), b.d)).rows).toBe(1);
    // A Referer still decides where it names a page, opted in or not.
    const c = deps({ lookup: async () => ({ ...project, nullOrigin: true }) });
    expect((await collect(req(body(), { origin: "null", referer: "https://evil.example/x" }), c.d)).rows).toBe(0);
  });
});

describe("the key's share is charged last, after the origin and the address's own buckets", () => {
  it("junk from other origins never spends the key's share: a real visitor still gets in", async () => {
    const key = memoryLimiter(2, 60_000, () => NOW);
    for (let i = 0; i < 50; i++) expect((await collect(req(body(), { origin: "https://attacker.example" }), deps({ limit: key, ip: `198.51.100.${i}` }).d)).status).toBe(204);
    expect((await collect(req(), deps({ limit: key }).d)).rows).toBe(1);
  });

  it("an unknown key is never charged to anyone's share and reads nothing more", async () => {
    const asked: string[] = [];
    const key = async (k: string) => { asked.push(k); return true; };
    expect(await collect(req(), deps({ lookup: async () => null, limit: key }).d)).toEqual({ status: 204, rows: 0 });
    expect(asked).toEqual([]);
  });

  it("one address has its own bucket, before the key list is read; another address is untouched", async () => {
    let reads = 0;
    const ipLimit = memoryLimiter(3, 10_000, () => NOW);
    const d = (ip: string) => deps({ ipLimit, ip, lookup: async () => { reads++; return project; } }).d;
    for (let i = 0; i < 3; i++) expect((await collect(req(), d("203.0.113.9"))).rows).toBe(1);
    expect(await collect(req(), d("203.0.113.9"))).toEqual({ status: 429, rows: 0 });
    expect(reads).toBe(3);
    expect((await collect(req(), d("203.0.113.10"))).rows).toBe(1);
  });

  it("one address can't use up the key's share: past its slice of this project it is turned away, others go on", async () => {
    const keyIpLimit = memoryLimiter(2, 10_000, () => NOW);
    const key = memoryLimiter(5, 10_000, () => NOW);
    const d = (ip: string) => deps({ keyIpLimit, limit: key, ip }).d;
    expect((await collect(req(), d("192.0.2.1"))).rows).toBe(1);
    expect((await collect(req(), d("192.0.2.1"))).rows).toBe(1);
    for (let i = 0; i < 10; i++) expect((await collect(req(), d("192.0.2.1"))).status).toBe(429);
    // The flood above charged the key twice, not twelve times.
    for (let i = 0; i < 3; i++) expect((await collect(req(), d(`192.0.2.${10 + i}`))).rows).toBe(1);
  });

  it("an IPv6 sender is one address for its whole /64; the bucket's name is a keyed hash, never the address", async () => {
    expect(netOf("2001:db8:85a3:8d3:1319:8a2e:370:7348")).toBe("2001:db8:85a3:8d3::");
    expect(netOf("2001:db8:85a3:8d3::1")).toBe("2001:db8:85a3:8d3::");
    expect(netOf("203.0.113.77")).toBe("203.0.113.77");
    expect(netOf("junk")).toBe("");
    const names: string[] = [];
    const ipLimit = async (k: string) => { names.push(k); return true; };
    await collect(req(), deps({ ipLimit, ip: "2001:db8:85a3:8d3:1319:8a2e:370:7348" }).d);
    await collect(req(), deps({ ipLimit, ip: "2001:db8:85a3:8d3::9" }).d);
    expect(names[0]).toBe(names[1]);
    expect(names.join()).not.toMatch(/2001|db8/);
  });

  it("a refusal tells staff (throttled), with the project and the cut network, never an event", async () => {
    const alarms: [string, Record<string, string>][] = [];
    const ipLimit = async () => false;
    await collect(req(), deps({ ipLimit, alarm: (kind, extra) => void alarms.push([kind, extra]) }).d);
    expect(alarms).toEqual([["edge: one address over its share", expect.objectContaining({ net: "203.0.113.0" })]]);
    expect(JSON.stringify(alarms)).not.toContain("203.0.113.77");
    let n = 0, t = 0;
    const once = throttled(() => { n++; }, 600_000, () => t);
    once("x", { project: "a" }); once("x", { project: "a" }); once("x", { project: "b" });
    t = 600_001; once("x", { project: "a" });
    expect(n).toBe(3);
  });
});

describe("implausible batches are kept but flagged, so they never count toward the plan or reach reports", () => {
  const flagged = async (b: string, headers: Record<string, string> = {}, ua = CHROME) => {
    const a = deps({ ua });
    await collect(req(b, { "user-agent": ua, ...headers }), a.d);
    return a.got;
  };
  it("a real batch is not flagged", async () => {
    const rows = await flagged(body([ev(), ev({ t: "click", ts: NOW + 10, n: "outbound", th: "x.com" })], { ss: NOW - 1000 }));
    expect(rows.map((r) => r.is_bot)).toEqual([0, 0]);
  });
  it("what our tracker never sends: several sessions in a batch, many visitors, time running backwards, events before the session began, a pile of orders", async () => {
    const cases: [string, object[], object?][] = [
      ["sessions", [ev(), ev({ sid: "s-2" })]],
      ["visitors", [ev(), ev({ vid: "v-2" }), ev({ vid: "v-3" })]],
      ["order", [ev(), ev({ t: "click", ts: NOW - 120_000, n: "tel" })]],
      ["before start", [ev({ ts: NOW - 600_000 })], { ss: NOW }],
      ["orders", [1, 2, 3, 4].map((i) => ev({ t: "order", ts: NOW + i, rf: `t${i}`, gv: 10 }))],
    ];
    for (const [why, e, c] of cases) {
      const rows = await flagged(body(e, c));
      expect(rows.length, why).toBe(e.length);
      for (const r of rows) expect(r, why).toMatchObject({ is_bot: 1, bot_name: `Implausible: ${why}` });
    }
  });
  it("a modern browser always sends fetch metadata; a request claiming to be one without it is flagged, an old browser isn't", async () => {
    const bare = { "sec-fetch-mode": "", "sec-fetch-site": "", "sec-fetch-dest": "" };
    expect((await flagged(body(), bare))[0]).toMatchObject({ is_bot: 1, bot_name: "Implausible: no fetch metadata" });
    const oldSafari = "Mozilla/5.0 (iPhone; CPU iPhone OS 15_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1";
    expect((await flagged(body(), bare, oldSafari))[0]!.is_bot).toBe(0);
    expect(implausible({ k: "sk_x", e: [ev() as never] }, new Headers(browserish), CHROME)).toBe("");
  });
  it("a self-declared bot keeps its own name", async () => {
    const rows = await flagged(body([ev(), ev({ sid: "s-2" })]), {}, "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)");
    expect(rows[0]).toMatchObject({ is_bot: 1, bot_name: "GPTBot" });
  });
});

describe("bodies are read as a bounded stream", () => {
  const stream = (chunks: number, size: number, pulled: { n: number }) => new ReadableStream<Uint8Array>({
    pull(c) { if (pulled.n >= chunks) { c.close(); return; } pulled.n++; c.enqueue(new Uint8Array(size).fill(0x20)); },
  });
  it("stops reading past the limit even without a Content-Length", async () => {
    const pulled = { n: 0 };
    const r = new Request("https://t.nextanalytica.app/e", { method: "POST", body: stream(10_000, 16_384, pulled), duplex: "half" } as RequestInit);
    expect(await readCapped(r, 65_536)).toEqual({ ok: false, status: 413 });
    expect(pulled.n).toBeLessThan(10);
    expect(await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: stream(10_000, 16_384, { n: 0 }), duplex: "half", headers: { origin: "https://northwind.io" } } as RequestInit), deps().d)).toEqual({ status: 413, rows: 0 });
  });
  it("a declared length over the limit is refused unread; a body within it is read whole; bytes are counted, not characters", async () => {
    expect(await readCapped(new Request("https://x/", { method: "POST", body: "x", headers: { "content-length": "999999" } }), 100)).toEqual({ ok: false, status: 413 });
    expect(await readCapped(new Request("https://x/", { method: "POST", body: "hello" }), 100)).toEqual({ ok: true, text: "hello" });
    expect(await readCapped(new Request("https://x/", { method: "POST", body: "й".repeat(60) }), 100)).toEqual({ ok: false, status: 413 });
  });
});

describe("text is scrubbed at the edge too, for older trackers and forged batches (the tracker scrubs first)", () => {
  it("emails, tokens and card-like numbers leave paths, titles, referrers, errors, form ids, field labels and campaign values", async () => {
    const a = deps();
    const e = [
      ev({ p: "/password/reset/PATHTOKENabc123def456ghi789?token=x", ti: "Reset password for john@example.com", r: "https://mail.example/inbox?u=john@example.com&t=1" }),
      ev({ t: "click", ts: NOW + 1, n: "outbound", th: "pay.example" }),
      ev({ t: "error", ts: NOW + 2, err: "TypeError at /api/users/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", es: "/app.js:1:2" }),
      ev({ t: "form", ts: NOW + 3, n: "field", fi: "/subscribe?email=amy@example.com", fl: "Card 4242 4242 4242 4242" }),
    ];
    await collect(req(body(e, { ss: NOW - 1000, su: { s: "news", c: "oct", tm: "bob@example.com" } })), a.d);
    const all = JSON.stringify(a.got);
    for (const leak of ["john@example.com", "PATHTOKENabc123def456ghi789", "4242 4242", "eyJhbGciOiJIUzI1NiJ9", "amy@example.com", "bob@example.com", "?u="]) expect(all, leak).not.toContain(leak);
    expect(a.got[0]).toMatchObject({ path: "/password/reset/[token]", title: "Reset password for [email]", referrer_host: "mail.example", utm_term: "[email]", utm_campaign: "oct" });
    expect(a.got[3]).toMatchObject({ form_id: "/subscribe?email=[email]", field: "Card [number]" });
  });
});

describe("the Worker's wiring", () => {
  const ctx = { waitUntil: () => {} } as never;
  const kv = (entry: object | null, reads: string[] = []) => ({ get: async (k: string) => { reads.push(k); return k.startsWith("salt:") ? "day" : entry; }, put: async () => {} });
  it("asks the address's bucket by a hash, then reads the key, checks the page, and only then the key's share", async () => {
    const order: string[] = [];
    const reads: string[] = [];
    const env = {
      KEYS: kv(project, reads), KAFKA_REST_URL: "https://kafka.example",
      IP_LIMITER: { limit: async ({ key }: { key: string }) => { order.push(`ip ${key}`); return { success: true }; } },
      KEY_IP_LIMITER: { limit: async ({ key }: { key: string }) => { order.push(`keyip ${key.split(":")[0]}`); return { success: true }; } },
      RATE_LIMITER: { limit: async ({ key }: { key: string }) => { order.push(`key ${key}`); return { success: false }; } },
    };
    const r = await worker.fetch(req(body(), { "cf-connecting-ip": "203.0.113.77" }), env as never, ctx);
    expect(r.status).toBe(429);
    expect(order.map((o) => o.split(" ")[0])).toEqual(["ip", "keyip", "key"]);
    expect(order.join()).not.toContain("203.0.113");
    expect(reads.filter((k) => !k.startsWith("salt:"))).toEqual(["sk_northwind"]);
  });
  it("a network or key the operator blocked is refused before anything is read", async () => {
    const reads: string[] = [];
    const env = { KEYS: kv(project, reads), KAFKA_REST_URL: "https://kafka.example", BLOCKED_NETS: "198.51.100.0, 2001:db8:85a3::", BLOCKED_KEYS: "sk_flooded" };
    expect((await worker.fetch(req(body(), { "cf-connecting-ip": "198.51.100.23" }), env as never, ctx)).status).toBe(403);
    expect((await worker.fetch(req(body(), { "cf-connecting-ip": "2001:db8:85a3:1::5" }), env as never, ctx)).status).toBe(403);
    const flooded = JSON.stringify({ k: "sk_flooded", e: [ev()] });
    expect((await worker.fetch(req(flooded, { "cf-connecting-ip": "192.0.2.5" }), env as never, ctx)).status).toBe(403);
    expect(reads.filter((k) => !k.startsWith("salt:"))).toEqual([]);
  });
  it("a key's entry is kept a minute in the isolate, found or not, so a flood can't buy key-list reads", async () => {
    let reads = 0, t = 0;
    const look = cachedLookup(async (k) => { reads++; return k === "sk_a" ? project : null; }, 60_000, () => t);
    await look("sk_a"); await look("sk_a"); await look("sk_b"); await look("sk_b");
    expect(reads).toBe(2);
    t = 60_001; await look("sk_a");
    expect(reads).toBe(3);
  });
});
