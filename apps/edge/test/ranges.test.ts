import { describe, expect, it } from "vitest";
import { inRanges, parseRanges, rangesOf, rangeStore, RANGE_URLS, verify } from "../src/ranges";

const DAY = 24 * 3600_000;
const list = (...p: string[]) => ({ prefixes: p.map((c) => (c.includes(":") ? { ipv6Prefix: c } : { ipv4Prefix: c })) });
const fakeKv = (init: Record<string, unknown> = {}) => {
  const data = { ...init }; const puts: string[] = [];
  return { data, puts, get: async (k: string, _t?: string) => data[k] ?? null, put: async (k: string, v: string) => { puts.push(k); data[k] = JSON.parse(v); } } as unknown as KVNamespace & { data: Record<string, unknown>; puts: string[] };
};

describe("parseRanges", () => {
  it("takes both address families and skips invalid entries", () => {
    expect(parseRanges({ prefixes: [{ ipv4Prefix: "20.171.206.0/24" }, { ipv6Prefix: "2a01:4ff::/32" }, { bad: 1 }, { ipv4Prefix: "nope" }, null] })).toEqual(["20.171.206.0/24", "2a01:4ff::/32"]);
    expect(parseRanges(null)).toEqual([]);
    expect(parseRanges({ prefixes: "x" })).toEqual([]);
  });
  it("takes Amazon's ip_prefix, and bare addresses as one-address prefixes", () => {
    expect(parseRanges({ prefixes: [{ ip_prefix: "3.82.67.224/32" }, { ipv4Prefix: "3.81.245.78" }, { ipv6Prefix: "2600:1f18::1" }, { ip_prefix: "3.82.67.300" }] }))
      .toEqual(["3.82.67.224/32", "3.81.245.78/32", "2600:1f18::1/128"]);
  });
});

describe("rangesOf", () => {
  it("reads a JSON body", () => {
    expect(rangesOf(JSON.stringify(list("216.73.216.0/22")))).toEqual(["216.73.216.0/22"]);
  });
  it("reads the JSON in an HTML page's code block, as Amazon publishes it", () => {
    const page = `<!doctype html><html><head><script>var a = 1;</script></head><body><p>10.0.0.1</p>
<button class="copybtn">Copy code</button>
<pre><code class="container">{
  "creationTime": "2026-09-08T05:24:10.610952+00:00",
  "prefixes": [
    {
      "ipv4Prefix": "3.81.245.78"
    },
    {
      &quot;ip_prefix&quot;: &quot;3.82.67.224/32&quot;
    }
  ]
}</code></pre></body></html>`;
    expect(rangesOf(page)).toEqual(["3.81.245.78/32", "3.82.67.224/32"]);
  });
  it("gives nothing for a page without a list", () => {
    expect(rangesOf("<html><body>Robot check</body></html>")).toEqual([]);
    expect(rangesOf("<pre><code>not json</code></pre>")).toEqual([]);
    expect(rangesOf("")).toEqual([]);
  });
});

describe("inRanges", () => {
  it("matches IPv4 and IPv6 prefixes", () => {
    expect(inRanges("20.171.206.7", ["20.171.206.0/24"])).toBe(true);
    expect(inRanges("20.171.207.7", ["20.171.206.0/24"])).toBe(false);
    expect(inRanges("18.97.43.81", ["18.97.43.81/32"])).toBe(true);
    expect(inRanges("2a01:4ff:1::5", ["2a01:4ff::/32"])).toBe(true);
    expect(inRanges("2a02:4ff:1::5", ["2a01:4ff::/32"])).toBe(false);
    expect(inRanges("not-an-ip", ["20.171.206.0/24"])).toBe(false);
    expect(inRanges("20.171.206.7", ["2a01:4ff::/32"])).toBe(false);
  });
  it("reads an IPv4-mapped IPv6 address as its IPv4 address", () => {
    expect(inRanges("::ffff:20.171.206.7", ["20.171.206.0/24"])).toBe(true);
    expect(inRanges("::FFFF:20.171.207.7", ["20.171.206.0/24"])).toBe(false);
    expect(inRanges("::ffff:20.171.206.7", ["2a01:4ff::/32"])).toBe(false);
  });
});

describe("rangeStore", () => {
  const urls = RANGE_URLS.openai!;
  const ok = () => { const calls: string[] = []; const f = (async (u: string) => (calls.push(u), new Response(JSON.stringify(list("20.171.206.0/24"))))) as unknown as typeof fetch; return { f, calls }; };
  it("fetches once, then serves from KV within 24 hours", async () => {
    const kv = fakeKv(); const { f, calls } = ok(); let now = 1000;
    const store = rangeStore(kv, f, () => now);
    expect(await store("openai")).toEqual(["20.171.206.0/24", "20.171.206.0/24", "20.171.206.0/24"]);
    expect(calls).toHaveLength(urls.length);
    expect(kv.data["ranges:openai"]).toMatchObject({ at: 1000 });
    now += DAY - 1;
    await store("openai");
    expect(calls).toHaveLength(urls.length);
  });
  it("keeps the old copy and KV unchanged when a refresh fails", async () => {
    const old = { at: 0, cidrs: ["1.2.3.0/24"] }; const kv = fakeKv({ "ranges:openai": old }); const waited: Promise<unknown>[] = [];
    const bad = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    const store = rangeStore(kv, bad, () => DAY + 1, (p) => waited.push(p));
    expect(await store("openai")).toEqual(["1.2.3.0/24"]);
    await Promise.all(waited);
    expect(kv.puts).toEqual([]); expect(kv.data["ranges:openai"]).toBe(old);
  });
  it("writes back the URLs that parsed when others fail, and keeps the old copy only when all fail", async () => {
    const kv = fakeKv({ "ranges:openai": { at: 0, cidrs: ["1.2.3.0/24"] } }); const waited: Promise<unknown>[] = [];
    let n = 0; const f = (async () => { if (n++ === 1) throw new Error("down"); return new Response(JSON.stringify(n === 1 ? list("9.9.9.0/24") : { prefixes: [] })); }) as unknown as typeof fetch;
    await rangeStore(kv, f, () => DAY + 1, (p) => waited.push(p))("openai"); await Promise.all(waited);
    expect(kv.data["ranges:openai"]).toEqual({ at: DAY + 1, cidrs: ["9.9.9.0/24"] });
    const empty = fakeKv({ "ranges:openai": { at: 0, cidrs: ["1.2.3.0/24"] } }); const w2: Promise<unknown>[] = [];
    const none = (async () => new Response(JSON.stringify({ prefixes: [] }))) as unknown as typeof fetch;
    await rangeStore(empty, none, () => DAY + 1, (p) => w2.push(p))("openai"); await Promise.all(w2);
    expect(empty.puts).toEqual([]);
  });
  it("gives each fetch a 5-second timeout", async () => {
    const signals: (AbortSignal | undefined)[] = []; const kv = fakeKv();
    const f = (async (_u: string, init?: RequestInit) => (signals.push(init?.signal ?? undefined), new Response(JSON.stringify(list("20.171.206.0/24"))))) as unknown as typeof fetch;
    await rangeStore(kv, f)("openai");
    expect(signals).toHaveLength(urls.length);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
  });
  it("refreshes an old copy in the background and writes it back", async () => {
    const kv = fakeKv({ "ranges:openai": { at: 0, cidrs: ["1.2.3.0/24"] } }); const waited: Promise<unknown>[] = []; const { f } = ok();
    expect(await rangeStore(kv, f, () => DAY + 1, (p) => waited.push(p))("openai")).toEqual(["1.2.3.0/24"]);
    await Promise.all(waited);
    expect(kv.data["ranges:openai"]).toMatchObject({ at: DAY + 1 });
  });
  it("returns null with no copy and a failing fetch, and for owners without URLs", async () => {
    const bad = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch; const kv = fakeKv();
    expect(await rangeStore(kv, bad)("openai")).toBeNull();
    const { f, calls } = ok();
    expect(await rangeStore(kv, f)("meta")).toBeNull(); expect(calls).toEqual([]);
  });
});

describe("verify", () => {
  const store = async (o: string) => (o === "openai" || o === "mistral" ? ["20.171.206.0/24"] : null);
  const gpt = { name: "GPTBot", owner: "openai" as const };
  it("says verified, unverified or unknown", async () => {
    expect(await verify(gpt, "20.171.206.7", store)).toBe("verified");
    expect(await verify(gpt, "8.8.8.8", store)).toBe("unverified");
    expect(await verify({ name: "Meta-ExternalAgent", owner: "meta" }, "20.171.206.7", store)).toBe("unknown");
    expect(await verify(gpt, undefined, store)).toBe("unknown");
    expect(await verify(gpt, "garbage", store)).toBe("unknown");
  });
  it("leaves a bot its owner publishes no list for unknown, never unverified", async () => {
    expect(await verify({ name: "MistralAI-Index", owner: "mistral" }, "8.8.8.8", store)).toBe("unverified");
    expect(await verify({ name: "MistralAI-Training", owner: "mistral" }, "8.8.8.8", store)).toBe("unknown");
  });
  it("verifies Bytespider inside ByteDance's published ranges, and leaves it unknown outside them", async () => {
    const bs = { name: "Bytespider", owner: "bytedance" as const };
    expect(await verify(bs, "110.249.201.37", store)).toBe("verified");
    expect(await verify(bs, "::ffff:60.8.151.9", store)).toBe("verified");
    expect(await verify(bs, "8.8.8.8", store)).toBe("unknown");
  });
});
