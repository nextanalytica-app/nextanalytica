/** The wizard's check command: asks the edge whether it knows a tag key, with a fake fetch and no network. */
import { describe, expect, it } from "vitest";
import { check, DEFAULT_HOST } from "../src/check.ts";

const KEY = "na_abc123XYZ789";
const reply = (status: number, body = "") => (async () => new Response(body, { status })) as typeof fetch;

describe("check", () => {
  it("a known key: exit 0 and the key-known message; posts { k } to /check", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const fetch = (async (url: string, init?: RequestInit) => { seen = { url, init }; return new Response('{"known":true}'); }) as unknown as typeof globalThis.fetch;
    expect(await check(KEY, { fetch })).toEqual({ code: 0, message: "Key known: nextanalytica knows this key. That is all this checks, not your pages and not an event. Open the site, make a test event, then ask your agent to check it with check_event." });
    expect(seen?.url).toBe(`${DEFAULT_HOST}/check`);
    expect(seen?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen?.init?.body))).toEqual({ k: KEY });
  });
  it("says nothing about the page or an event being installed", async () => {
    const { message } = await check(KEY, { fetch: reply(200, '{"known":true}') });
    expect(message).not.toMatch(/installed/i);
    expect(message).toMatch(/not your pages and not an event/);
    expect(message).toMatch(/check_event/);
  });
  it("an unknown key: exit 1", async () => {
    expect(await check(KEY, { fetch: reply(200, '{"known":false}') })).toEqual({ code: 1, message: "Unknown key: copy it again from get_tag." });
  });
  it("uses --api-host, without a trailing slash", async () => {
    let url = "";
    const fetch = (async (u: string) => { url = u; return new Response('{"known":true}'); }) as unknown as typeof globalThis.fetch;
    await check(KEY, { fetch, host: "http://localhost:8787/" });
    expect(url).toBe("http://localhost:8787/check");
  });
  it("a bad key shape: exit 1, no network call", async () => {
    let called = false;
    const fetch = (async () => { called = true; return new Response("{}"); }) as unknown as typeof globalThis.fetch;
    expect(await check("nope", { fetch })).toEqual({ code: 1, message: "That doesn't look like a nextanalytica key (na_…)." });
    expect(called).toBe(false);
  });
  it("no network, blocked, other errors or garbled answers: exit 1, one line", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    expect(await check(KEY, { fetch: down })).toEqual({ code: 1, message: "Couldn't reach nextanalytica." });
    expect(await check(KEY, { fetch: reply(403) })).toEqual({ code: 1, message: "Couldn't reach nextanalytica." });
    expect(await check(KEY, { fetch: reply(500) })).toEqual({ code: 1, message: "Couldn't reach nextanalytica." });
    expect(await check(KEY, { fetch: reply(200, "<html>") })).toEqual({ code: 1, message: "Couldn't reach nextanalytica." });
    expect(await check(KEY, { fetch: reply(200, '{"nope":1}') })).toEqual({ code: 1, message: "Couldn't reach nextanalytica." });
  });
  it("rate-limited: asks to try again", async () => {
    expect(await check(KEY, { fetch: reply(429) })).toEqual({ code: 1, message: "Couldn't check right now: try again in a minute." });
  });
  it("refuses a host that isn't http(s)", async () => {
    expect((await check(KEY, { fetch: reply(200, '{"known":true}'), host: "file:///etc" })).code).toBe(1);
  });
});
