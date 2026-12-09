import { describe, expect, it } from "vitest";
import { FakeXhr, launch } from "./harness";

const KEY = "na_TestKey1234";

describe("failed requests", () => {
  it("a 500 from an apiHost is reported, one from another host isn't, at most 5 per screen", async () => {
    const a = await launch();
    a.sdk.init(KEY, { apiHosts: ["api.example.com", "https://pay.example.net/v1"] });
    a.sdk.screen("Cart", "/cart");
    a.xhr("get", "https://other.example.org/orders").finish(500);
    a.xhr("POST", "https://api.example.com/orders?card=4111111111111111").finish(502);
    a.xhr("GET", "https://eu.api.example.com:8443/me").finish(0);
    a.xhr("GET", "https://pay.example.net/v1/intents#x").finish(503);
    a.xhr("GET", "https://api.example.com/ok").finish(200);
    a.xhr("GET", "https://api.example.com/missing").finish(404);
    for (let i = 0; i < 4; i++) a.xhr("GET", `https://api.example.com/retry/${i}`).finish(500);
    a.sdk.screen("Home");
    a.xhr("GET", "https://api.example.com/feed").finish(500);
    await a.background();
    const failed = a.events().filter((e) => e.ek === "request");
    expect(failed.map((e) => [e.p, e.err])).toEqual([
      ["/cart", "POST /orders → 502"],
      ["/cart", "GET /me → network error"],
      ["/cart", "GET /v1/intents → 503"],
      ["/cart", "GET /retry/0 → 500"],
      ["/cart", "GET /retry/1 → 500"],
      ["/Home", "GET /feed → 500"],
    ]);
  });

  it("an aborted request isn't reported, and the wrapped open keeps its this and its result", async () => {
    const a = await launch();
    a.sdk.init(KEY, { apiHosts: ["api.example.com"] });
    a.sdk.screen("Home");
    const x = a.xhr("GET", "https://api.example.com/search?q=shoes");
    x.abort();
    const y = new (globalThis as unknown as { XMLHttpRequest: typeof FakeXhr }).XMLHttpRequest();
    expect(y.open("GET", "https://api.example.com/x")).toBe(FakeXhr.opened);
    expect(FakeXhr.made.at(-1)).toBe(y);
    await a.background();
    expect(a.events().some((e) => e.ek === "request")).toBe(false);
  });

  it("without apiHosts nothing is reported, and the SDK's own batches never are", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    a.xhr("GET", "https://api.example.com/feed").finish(500);
    await a.background();
    expect(a.events().some((e) => e.ek === "request")).toBe(false);
    const b = await launch();
    b.sdk.init(KEY, { apiHosts: ["nextanalytica.app"] });
    b.sdk.screen("Home");
    b.xhr("POST", "https://t.nextanalytica.app/e").finish(0);
    await b.background();
    expect(b.events().some((e) => e.ek === "request")).toBe(false);
  });
});
