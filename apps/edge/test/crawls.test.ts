/**
 * AI crawler hits: the server key is the only door; only AI user agents are kept, each checked against the owner's
 * ranges; the IP is never stored; rows belong to no visit and go to the project's region.
 */
import { describe, expect, it } from "vitest";
import { checkCrawlBatch, crawlHits } from "../src/crawls";
import { scrubPath } from "../src/guard";
import { sha256hex } from "../src/server";

const KEY = "nask_" + "k".repeat(32), project = { projectId: "p1", domain: "example.com", tz: "Europe/Kyiv", retention_days: 30, region: "us" as const };
const NOW = 1_700_000_000_000, IP = "198.51.100.77";
const CHATGPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const raw = (text: string, auth = `Bearer ${KEY}`) => new Request("https://t.nextanalytica.app/b", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: text });
const req = (body: unknown, auth?: string) => raw(JSON.stringify(body), auth);
const hit = (o: object = {}) => ({ ts: NOW, host: "Example.com", path: "/pricing", status: 200, ua: CHATGPT, ip: IP, bytes: 2048, ...o });
const batch = (hits: object[]) => ({ sender: "cloudflare", hits });

async function setup(over: { entry?: object; ranges?: (o: string) => Promise<string[] | null> } = {}) {
  const hash = await sha256hex(KEY), got: { rows: Record<string, unknown>[]; region?: string }[] = [], seen: unknown[][] = [];
  const d: Parameters<typeof crawlHits>[1] = { keyFor: async h => (h === hash ? "na_example" : null), lookup: async k => (k === "na_example" ? { ...project, ...over.entry } : null),
    sink: async (rows, region) => void got.push({ rows: rows as Record<string, unknown>[], region }), seen: (...a) => void seen.push(a), now: NOW,
    ranges: over.ranges ?? (async o => (o === "openai" ? ["198.51.100.0/24"] : null)) };
  return { d, got, seen };
}

describe("crawl hits", () => {
  it("keeps the AI hit, skips the browser, verifies the address and never stores it", async () => {
    const { d, got } = await setup();
    const r = await crawlHits(req(batch([hit(), hit({ ua: CHROME })])), d);
    expect(r).toEqual({ status: 202, accepted: 1, skipped: 1 });
    expect(got[0]!.region).toBe("us");
    const row = got[0]!.rows[0]!;
    expect(row).toMatchObject({ project_id: "p1", type: "crawl", is_bot: 1, bot_name: "ChatGPT-User", bot_owner: "openai", bot_purpose: "user_fetch", bot_verified: "verified", bot_sender: "cloudflare",
      ai_source: "chatgpt", status: 200, hostname: "example.com", path: "/pricing", bytes: 2048, session_id: 0, consented: 0, tz: "Europe/Kyiv", retention_days: 30 });
    expect(row.visitor_id).toBeUndefined();
    expect(row.ts).toBe(new Date(NOW).toISOString());
    expect(JSON.stringify(got)).not.toContain(IP);
    expect(row).not.toHaveProperty("ip");
  });

  it("an address outside the owner's ranges is unverified", async () => {
    const { d, got } = await setup();
    await crawlHits(req(batch([hit({ ip: "203.0.113.9" })])), d);
    expect(got[0]!.rows[0]!.bot_verified).toBe("unverified");
  });

  it("scrubs the path: query and fragment cut, an email-like segment out", async () => {
    const { d, got } = await setup();
    await crawlHits(req(batch([hit({ path: "/pricing?utm=x#top" }), hit({ path: "/u/jane.doe@example.com/profile" })])), d);
    const [a, b] = got[0]!.rows;
    expect(a!.path).toBe("/pricing");
    expect(b!.path).toBe(scrubPath("/u/jane.doe@example.com/profile"));
    expect(String(b!.path)).not.toContain("jane.doe@");
  });

  it("reads an owner's list once per batch", async () => {
    let calls = 0;
    const { d, got } = await setup({ ranges: async o => { calls++; return o === "openai" ? ["198.51.100.0/24"] : null; } });
    await crawlHits(req(batch([hit(), hit(), hit()])), d);
    expect(calls).toBe(1);
    expect(got[0]!.rows.map(r => r.bot_verified)).toEqual(["verified", "verified", "verified"]);
  });

  it("rows go to the EU unless the project's data lives in the US", async () => {
    const { d, got } = await setup({ entry: { region: "eu" } });
    await crawlHits(req(batch([hit()])), d);
    expect(got[0]!.region).toBe("eu");
  });

  it("the key's crawl bucket refuses with 429, counted per key apart from /s and /cdp", async () => {
    const { d, got } = await setup(), asked: string[] = [];
    expect(await crawlHits(req(batch([hit()])), { ...d, limit: async k => (asked.push(k), false) })).toEqual({ status: 429, accepted: 0, skipped: 0 });
    expect(asked).toEqual(["crawl:na_example"]);
    expect(got).toEqual([]);
  });

  it("the size cap counts bytes, not characters", async () => {
    const { d, got } = await setup();
    const big = JSON.stringify(batch([hit({ path: "/" + "é".repeat(33_000) })])); // ~66,000 bytes, ~33,000 characters
    expect(big.length).toBeLessThan(65_536);
    expect(new TextEncoder().encode(big).length).toBeGreaterThan(65_536);
    expect((await crawlHits(raw(big), d)).status).toBe(413);
    expect(got).toEqual([]);
  });

  it("a time two days off is stored as now", async () => {
    const { d, got } = await setup();
    await crawlHits(req(batch([hit({ ts: NOW - 2 * 86_400_000 })])), d);
    expect(got[0]!.rows[0]!.ts).toBe(new Date(NOW).toISOString());
  });

  it("refuses by status: unknown key 401, the public token 401, blocked 403, malformed 400, too large 413", async () => {
    const { d, got } = await setup();
    expect((await crawlHits(req(batch([hit()]), "Bearer nask_" + "x".repeat(32)), d)).status).toBe(401);
    expect((await crawlHits(req(batch([hit()]), "Bearer na_example"), d)).status).toBe(401);
    expect((await crawlHits(req(batch([hit()])), { ...d, blocked: k => k === "na_example" })).status).toBe(403);
    expect((await crawlHits(req({ sender: "cloudflare", hits: [] }), d)).status).toBe(400);
    expect((await crawlHits(raw("not json"), d)).status).toBe(400);
    expect((await crawlHits(raw(JSON.stringify(batch([hit({ path: "/" + "a".repeat(65_536) })]))), d)).status).toBe(413);
    expect(got).toEqual([]);
  });

  it("a project not live yet: noted as seen, nothing stored, 202", async () => {
    const { d, got, seen } = await setup({ entry: { live: false } });
    expect(await crawlHits(req(batch([hit()])), d)).toEqual({ status: 202, accepted: 0, skipped: 0 });
    expect(got).toEqual([]);
    expect(seen).toEqual([["na_example", "server", "server", ["crawl"]]]);
  });

  it("no list for the owner is unknown; a list that throws is still a 202, unknown", async () => {
    for (const ranges of [async () => null, async (): Promise<string[] | null> => { throw new SyntaxError("bad KV value"); }]) {
      const { d, got } = await setup({ ranges });
      expect(await crawlHits(req(batch([hit()])), d)).toEqual({ status: 202, accepted: 1, skipped: 0 });
      expect(got[0]!.rows[0]!.bot_verified).toBe("unknown");
    }
  });

  it("checks every field; one bad hit refuses the batch", () => {
    expect(checkCrawlBatch(batch([hit()]))).not.toBeNull();
    expect(checkCrawlBatch({ hits: [hit()] })).toBeNull();                                  // no sender
    expect(checkCrawlBatch({ sender: "nginx", hits: [hit()] })).toBeNull();
    expect(checkCrawlBatch(batch(Array.from({ length: 51 }, () => hit())))).toBeNull();
    for (const bad of [{ host: "h".repeat(254) }, { path: "/" + "p".repeat(2048) }, { ua: "u".repeat(513) }, { status: 600 }, { status: -1 }, { status: 200.5 }, { bytes: 4e9 + 1 }, { bytes: -1 }, { ts: "1" }, { ip: 5 }])
      expect(checkCrawlBatch(batch([hit(bad)])), JSON.stringify(bad).slice(0, 40)).toBeNull();
    expect(checkCrawlBatch(batch([{ ts: NOW, host: "h", path: "/", ua: "" }]))).not.toBeNull(); // status, ip and bytes are optional
  });
});
