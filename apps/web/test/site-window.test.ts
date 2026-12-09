/** The Site window's words and rights (lib/site-window.ts): its state line, the tags row, who may change what. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FW, pasteWhere, PASTE_WHERE, PLATFORMS, sdkInit, serverKeyExample } from "../src/lib/tag.ts";
import { NO_TAGS } from "../src/lib/api.ts";
import { domainValue, keysValue, siteCanEdit, siteState, subdomain, tagsValue, toolName } from "../src/lib/site-window.ts";

const NOW = new Date("2026-11-27T12:00:00Z");

describe("siteState", () => {
  it("live: since the day it was verified", () =>
    expect(siteState({ live: true, verifiedAt: "2026-11-17T10:00:00Z", tz: "Europe/Kyiv" }, NOW)).toEqual({ live: true, title: "Live since Nov 17" }));
  it("live with no date: just live", () =>
    expect(siteState({ live: true, verifiedAt: null, tz: "UTC" }, NOW)).toEqual({ live: true, title: "Live" }));
  it("not live: what to do", () =>
    expect(siteState({ live: false, verifiedAt: null, tz: "UTC" }, NOW)).toEqual({
      live: false, title: "Not on your site yet",
      sub: "Your agent can put it on for you: copy a message, paste it into Claude and it checks that visits count.",
    }));
  it("the day is the project's own: near midnight in another time zone", () => {
    const at = "2026-11-16T23:30:00Z"; // Nov 17 in Kyiv, still Nov 16 in New York
    expect(siteState({ live: true, verifiedAt: at, tz: "Europe/Kyiv" }, NOW).title).toBe("Live since Nov 17");
    expect(siteState({ live: true, verifiedAt: at, tz: "America/New_York" }, NOW).title).toBe("Live since Nov 16");
  });
  it("another year says the year", () =>
    expect(siteState({ live: true, verifiedAt: "2025-03-02T12:00:00Z", tz: "UTC" }, NOW).title).toBe("Live since Mar 2, 2025"));
  it("a time zone the browser doesn't know falls back to UTC", () =>
    expect(siteState({ live: true, verifiedAt: "2026-11-16T23:30:00Z", tz: "Mars/Olympus" }, NOW).title).toBe("Live since Nov 16"));
});

describe("the survey line", () => {
  const site = readFileSync(new URL("../src/screens/windows/Site.tsx", import.meta.url), "utf8");
  it("is the door's, and without it the window says where the survey is", () => {
    expect(site).toContain("{Survey ? <Survey p={p} can={can.tags} /> : <Line title={<>Ask how they heard about you<small>A short question right after a conversion</small></>} value={IN_CLOUD} />}");
    for (const gone of ["After each conversion", "Your site no longer asks", "/survey`"]) expect(site, gone).not.toContain(gone);
  });
  it("where the Plan section would be, the window without it lists what the cloud has", () => {
    expect(site).toContain("{Plan ? <Plan p={p} /> : <CloudOnly />}");
  });
});

describe("tagsValue", () => {
  it("none on", () => expect(tagsValue(NO_TAGS)).toBe("None"));
  it("one", () => expect(tagsValue({ ...NO_TAGS, fb: "1234567890123456" })).toBe("Meta Pixel"));
  it("three, no Oxford comma", () =>
    expect(tagsValue({ ...NO_TAGS, ga: "G-XXXXXXXXXX", aw: "AW-123456789", fb: "1234567890123456" })).toBe("Google Analytics 4, Google Ads and Meta Pixel"));
  it("two", () => expect(tagsValue({ ...NO_TAGS, ga: "G-XXXXXXXXXX", aw: "AW-123456789" })).toBe("Google Analytics 4 and Google Ads"));
  it("an API from before vendor tags sends none", () => expect(tagsValue(undefined)).toBe("None"));
});

describe("siteCanEdit", () => {
  it("owner: everything", () => expect(siteCanEdit("owner")).toEqual({ tags: true, delete: true, domains: true, timeZone: true, keys: true, tools: true }));
  it("admin: all but delete", () => expect(siteCanEdit("admin")).toEqual({ tags: true, delete: false, domains: true, timeZone: true, keys: true, tools: true }));
  it("member: reads only", () => expect(siteCanEdit("member")).toEqual({ tags: false, delete: false, domains: false, timeZone: false, keys: false, tools: false }));
});

describe("keysValue: the project's own keys, not the person's agent keys", () => {
  it("the token alone", () => expect(keysValue({ serverKeyAt: null })).toBe("1 key"));
  it("the token and a server events key", () => expect(keysValue({ serverKeyAt: "2026-11-26T09:00:00Z" })).toBe("2 keys"));
});

describe("domainValue", () => {
  it("a verified main domain is Main", () => expect(domainValue(true, true)).toEqual({ value: "Main" }));
  it("a verified subdomain or app is Verified", () => expect(domainValue(true, false)).toEqual({ value: "Verified" }));
  it.each([true, false])("unverified (main %s) needs you", main => expect(domainValue(false, main)).toEqual({ value: "Not verified", tone: "stop" }));
});

describe("subdomain", () => {
  it.each([
    ["shop", "shop.example.com"], [" Shop ", "shop.example.com"], ["shop.example.com", "shop.example.com"],
    ["https://blog.example.com/path", "blog.example.com"], ["eu.shop", "eu.shop.example.com"],
  ])("%s adds %s", (typed, d) => expect(subdomain(typed, "example.com")).toBe(d));
  it.each(["", "-shop", "shop_1", "shop..x", "a b"])("%s is refused", typed => expect(subdomain(typed, "example.com")).toBeNull());
});

describe("toolName", () => {
  it("the server's host", () => expect(toolName("https://mcp.example.com/mcp")).toBe("mcp.example.com"));
  it("nothing for an address that isn't one", () => expect(toolName("not a url")).toBe(""));
});

describe("the package snippets carry the install's tag host only when given one", () => {
  const host = "https://t.example.com";
  it("every framework: no api_host for the cloud, the host when passed", () => {
    for (const [id, fw] of Object.entries(FW)) {
      expect(fw.code("na_x"), id).not.toContain("api_host");
      expect(fw.code("na_x", host), id).toContain(host);
      expect(fw.code("na_x", host), id).toContain("api_host");
    }
  });
  it("each framework puts it where its package reads it", () => {
    expect(FW.nextjs!.code("na_x", host)).toContain(`<Analytics project="na_x" api_host="${host}" />`);
    expect(FW.react!.code("na_x", host)).toContain(`<Analytics project="na_x" api_host="${host}" />`);
    expect(FW.vue!.code("na_x", host)).toContain(`{ project: 'na_x', api_host: '${host}' }`);
    expect(FW.nuxt!.code("na_x", host)).toContain(`nextanalytica: { project: 'na_x', api_host: '${host}' },`);
    expect(FW.svelte!.code("na_x", host)).toContain(`inject({ project: 'na_x', api_host: '${host}' })`);
    expect(FW.gatsby!.code("na_x", host)).toContain(`options: { project: 'na_x', api_host: '${host}' }`);
  });
  it("the JavaScript init", () => {
    expect(sdkInit("na_x", host).endsWith(`nextanalytica.init('na_x', { api_host: '${host}' })`)).toBe(true);
    expect(sdkInit("na_x")).not.toContain("api_host");
  });
});

describe("the server key's curl example and the paste text", () => {
  it("the example names the install's tag host, ours by default", () => {
    expect(serverKeyExample("na_agent_x", "https://t.example.com")).toContain("https://t.example.com/s");
    expect(serverKeyExample("na_agent_x", "https://t.example.com")).not.toContain("nextanalytica.app");
    expect(serverKeyExample("na_agent_x")).toContain("https://t.nextanalytica.app/s");
  });
  it("a self-host is never sent to a plugin or an app that has our host built in", () => {
    for (const [, l] of PLATFORMS) for (const [id, , kind] of l) {
      if (kind !== "paste") continue;
      expect(pasteWhere(id, false), id).toBe(PASTE_WHERE[id]);
      expect(pasteWhere(id, true), id).not.toMatch(/plugin|Connections/i);
      expect(pasteWhere(id, true), id).toContain("tag line");
    }
  });
});
