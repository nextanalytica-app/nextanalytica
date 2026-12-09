import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { crawlerWorker } from "../src/cloudflare.ts";

const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";
const CHATGPT = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot";
const env = { NEXTANALYTICA_SERVER_KEY: "nask_test" };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A fake `fetch`: a Request goes to the origin, which answers `res`; a string URL is the send, which `send` decides the fate of. */
function setup(send: (init: RequestInit) => Promise<Response>, res = new Response("origin", { status: 200 })) {
  const sent = vi.fn((_url: string, init: RequestInit) => send(init));
  vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) => (typeof input === "string" ? sent(input, init!) : Promise.resolve(res)));
  const waited: Promise<unknown>[] = [], order: string[] = [];
  vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) => (order.push(typeof input === "string" ? "send" : "origin"), typeof input === "string" ? sent(input, init!) : Promise.resolve(res)));
  return { sent, waited, order, ctx: { waitUntil: (p: Promise<unknown>) => void waited.push(p), passThroughOnException: () => void order.push("passThroughOnException") }, res };
}
const ok = async () => new Response(null, { status: 202 });

const req = (ua: string, url = "https://example.com/pricing?x=1", ip = "20.171.206.7") =>
  new Request(url, { headers: { "user-agent": ua, "cf-connecting-ip": ip } });

describe("the Cloudflare Worker sender", () => {
  it("returns a person's response as it is and sends nothing", async () => {
    const t = setup(ok);
    const r = await crawlerWorker().fetch(req(CHROME), env, t.ctx);
    expect(r).toBe(t.res);
    expect(t.waited).toHaveLength(0);
    expect(t.sent).not.toHaveBeenCalled();
  });

  it("sends an AI crawler's hit after the response, with the key as a bearer", async () => {
    const t = setup(() => new Promise(() => {}));
    const r = await crawlerWorker().fetch(req(CHATGPT), env, t.ctx);
    expect(r).toBe(t.res);
    expect(t.waited).toHaveLength(1);
    const [url, init] = t.sent.mock.calls[0]!;
    expect(url).toBe("https://t.nextanalytica.app/b");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer nask_test");
    expect(JSON.parse(init.body as string)).toEqual({
      sender: "cloudflare", version: expect.any(String),
      hits: [{ host: "example.com", path: "/pricing", status: 200, ua: CHATGPT, ip: "20.171.206.7", ts: expect.any(Number) }],
    });
  });

  it("sends to the host it is given", async () => {
    const t = setup(ok);
    await crawlerWorker({ apiHost: "https://t.example.test" }).fetch(req(CHATGPT), env, t.ctx);
    expect(t.sent.mock.calls[0]![0]).toBe("https://t.example.test/b");
  });

  it("is the default export, ready to deploy", () => { expect(typeof worker.fetch).toBe("function"); });

  it("fails open first: an exception in the Worker sends the request on to the origin", async () => {
    for (const ua of [CHROME, CHATGPT]) {
      const t = setup(ok);
      await crawlerWorker().fetch(req(ua), env, t.ctx);
      expect(t.order[0], ua).toBe("passThroughOnException");
    }
  });

  it("a send that rejects neither throws nor changes the response", async () => {
    const t = setup(async () => { throw new Error("down"); }, new Response("gone", { status: 404 }));
    const r = await crawlerWorker().fetch(req(CHATGPT), env, t.ctx);
    expect(r.status).toBe(404);
    await expect(Promise.all(t.waited)).resolves.toBeDefined();
  });

  it("gives a send 1 second: its signal times out then, and the response was not held for it", async () => {
    // the timeout's own signal, aborted by hand: no real second passes
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    let signal!: AbortSignal;
    const t = setup((init) => { signal = init.signal as AbortSignal; return new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))); });
    const r = await crawlerWorker().fetch(req(CHATGPT), env, t.ctx);
    expect(r).toBe(t.res);
    expect(timeout).toHaveBeenCalledWith(1000);
    expect(signal).toBe(timer.signal);
    expect(signal.aborted).toBe(false);
    timer.abort(new DOMException("timed out", "TimeoutError"));
    await expect(Promise.all(t.waited)).resolves.toBeDefined();
  });

  it("without the server key it passes through and sends nothing", async () => {
    const t = setup(ok);
    const r = await crawlerWorker().fetch(req(CHATGPT), { NEXTANALYTICA_SERVER_KEY: "" }, t.ctx);
    expect(r).toBe(t.res);
    expect(t.waited).toHaveLength(0);
  });

  it("leaves out the ip when Cloudflare gave none", async () => {
    const t = setup(ok);
    await crawlerWorker().fetch(new Request("https://example.com/", { headers: { "user-agent": CHATGPT } }), env, t.ctx);
    expect(JSON.parse(t.sent.mock.calls[0]![1].body as string).hits[0]).not.toHaveProperty("ip");
  });
});
