import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCrawlerHit } from "../src/next-crawlers.ts";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";
const PERPLEXITY = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function setup(send: () => Promise<Response> = async () => new Response(null, { status: 202 })) {
  const sent = vi.fn((_url: string, _init: RequestInit) => send());
  vi.stubGlobal("fetch", sent);
  const waited: Promise<unknown>[] = [];
  return { sent, waited, event: { waitUntil: (p: Promise<unknown>) => void waited.push(p) } };
}
const req = (ua: string, headers: Record<string, string> = {}) => new Request("https://example.com/pricing?x=1", { headers: { "user-agent": ua, ...headers } });

describe("the Next.js middleware sender", () => {
  it("sends nothing for a person", () => {
    const t = setup();
    sendCrawlerHit(req(CHROME), t.event, { serverKey: "nask_test" });
    expect(t.waited).toHaveLength(0);
    expect(t.sent).not.toHaveBeenCalled();
  });

  it("sends an AI crawler's hit through waitUntil, as sender next and with no status", async () => {
    vi.stubEnv("VERCEL", "1");
    const t = setup();
    sendCrawlerHit(req(PERPLEXITY, { "x-vercel-forwarded-for": "20.171.206.7" }), t.event, { serverKey: "nask_test" });
    expect(t.waited).toHaveLength(1);
    const [url, init] = t.sent.mock.calls[0]!;
    expect(url).toBe("https://t.nextanalytica.app/b");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer nask_test");
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ sender: "next", version: expect.any(String), hits: [{ host: "example.com", path: "/pricing", ua: PERPLEXITY, ip: "20.171.206.7", ts: expect.any(Number) }] });
    expect(body.hits[0]).not.toHaveProperty("status");
    await t.waited[0];
  });

  /** The address the hit carries, or undefined. */
  const ipOf = (headers: Record<string, string>, o: Parameters<typeof sendCrawlerHit>[2] = {}) => {
    const t = setup();
    sendCrawlerHit(req(PERPLEXITY, headers), t.event, { serverKey: "nask_test", ...o });
    return JSON.parse(t.sent.mock.calls[0]![1].body as string).hits[0].ip as string | undefined;
  };

  it("never sends x-forwarded-for by default: anyone can write it, so a spoofed bot could pass the check", () => {
    vi.stubEnv("VERCEL", ""); vi.stubEnv("NETLIFY", "");
    expect(ipOf({})).toBeUndefined();
    expect(ipOf({ "x-forwarded-for": "20.171.206.7, 10.0.0.1" })).toBeUndefined();
    expect(ipOf({ "x-real-ip": "20.171.206.7" })).toBeUndefined();
    // a platform's header off that platform is just another header a client can send
    expect(ipOf({ "x-vercel-forwarded-for": "20.171.206.7", "x-nf-client-connection-ip": "20.171.206.7" })).toBeUndefined();
  });

  it("on Vercel, the address Vercel sets; never x-forwarded-for", () => {
    vi.stubEnv("VERCEL", "1");
    expect(ipOf({ "x-vercel-forwarded-for": "20.171.206.7", "x-forwarded-for": "1.2.3.4" })).toBe("20.171.206.7");
    expect(ipOf({ "x-real-ip": "20.171.206.8", "x-forwarded-for": "1.2.3.4" })).toBe("20.171.206.8");
    expect(ipOf({ "x-forwarded-for": "20.171.206.7" })).toBeUndefined();
  });

  it("on Netlify, the address Netlify sets", () => {
    vi.stubEnv("NETLIFY", "true");
    expect(ipOf({ "x-nf-client-connection-ip": "20.171.206.9", "x-forwarded-for": "1.2.3.4" })).toBe("20.171.206.9");
    expect(ipOf({ "x-real-ip": "20.171.206.8" })).toBeUndefined();
  });

  it("an ip function, for a proxy that overwrites its header, decides the address", () => {
    vi.stubEnv("VERCEL", "1");
    expect(ipOf({ "x-real-ip": "20.171.206.8", "x-vercel-forwarded-for": "1.2.3.4" }, { ip: r => r.headers.get("x-real-ip") ?? undefined })).toBe("20.171.206.8");
    expect(ipOf({ "x-vercel-forwarded-for": "1.2.3.4" }, { ip: () => undefined })).toBeUndefined();
  });

  it("reads the key from NEXTANALYTICA_SERVER_KEY and sends to the host it is given", () => {
    vi.stubEnv("NEXTANALYTICA_SERVER_KEY", "nask_env");
    const t = setup();
    sendCrawlerHit(req(PERPLEXITY), t.event, { apiHost: "https://t.example.test" });
    const [url, init] = t.sent.mock.calls[0]!;
    expect(url).toBe("https://t.example.test/b");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer nask_env");
  });

  it("without a key it sends nothing", () => {
    vi.stubEnv("NEXTANALYTICA_SERVER_KEY", "");
    const t = setup();
    sendCrawlerHit(req(PERPLEXITY), t.event);
    expect(t.waited).toHaveLength(0);
    expect(t.sent).not.toHaveBeenCalled();
  });

  it("does not throw where process does not exist", () => {
    vi.stubGlobal("process", undefined);
    const t = setup();
    expect(() => sendCrawlerHit(req(PERPLEXITY), t.event)).not.toThrow();
    expect(t.waited).toHaveLength(0);
  });

  it("a send that rejects neither throws nor leaves a rejected promise", async () => {
    const t = setup(async () => { throw new Error("down"); });
    expect(() => sendCrawlerHit(req(PERPLEXITY), t.event, { serverKey: "nask_test" })).not.toThrow();
    await expect(Promise.all(t.waited)).resolves.toBeDefined();
  });
});
