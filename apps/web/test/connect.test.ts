/** Connect a site (a CMS plugin's button): the link's checks, the way back and the projects' order (lib/connect.ts). */
import { describe, expect, it } from "vitest";
import { backTo, parseConnect, sortForHost, type ConnectMode, type ConnectRequest } from "../src/lib/connect.ts";

const state = "a".repeat(40);
const q = (o: Record<string, string>) => "?" + new URLSearchParams(o).toString();
const ok = (o: Record<string, string>) => {
  const r = parseConnect(q(o));
  if ("error" in r) throw new Error(r.error);
  return r as ConnectRequest;
};
const wp = { site: "https://shop.example", return: "https://shop.example/wp-admin/options-general.php?page=nextanalytica", state };

describe("parseConnect", () => {
  it("accepts a site, its own settings page and a state", () => {
    const r = ok(wp);
    expect(r).toEqual({ site: "https://shop.example", host: "shop.example", dev: false, ret: wp.return, state });
  });
  it("names the host without www and port", () => {
    expect(ok({ ...wp, site: "https://www.Shop.example/", return: "https://www.shop.example/wp-admin/" }).host).toBe("shop.example");
  });
  it("allows http on a development host only", () => {
    expect(ok({ site: "http://shop.local", return: "http://shop.local/wp-admin/x", state }).dev).toBe(true);
    expect(ok({ site: "http://localhost:8881", return: "http://localhost:8881/wp-admin/x", state }).dev).toBe(true);
    expect(parseConnect(q({ ...wp, site: "http://shop.example", return: "http://shop.example/wp-admin/" }))).toHaveProperty("error");
  });
  it("refuses a link that is missing a part", () => {
    for (const k of ["site", "return", "state"] as const) {
      const o: Record<string, string> = { ...wp };
      delete o[k];
      expect(parseConnect(q(o)), k).toHaveProperty("error");
    }
    expect(parseConnect("")).toHaveProperty("error");
  });
  it("never sends the key to another address than the site", () => {
    for (const ret of ["javascript:alert(1)", "data:text/html,x", "https://evil.example/wp-admin/", "https://shop.example.evil.example/", "//evil.example/x", "/wp-admin/"])
      expect(parseConnect(q({ ...wp, return: ret })), ret).toHaveProperty("error");
  });
  it("refuses a return address over 300 characters", () => {
    const base = "https://shop.example/wp-admin/?x=";
    expect(ok({ ...wp, return: base + "a".repeat(300 - base.length) }).ret).toHaveLength(300);
    expect(parseConnect(q({ ...wp, return: base + "a".repeat(301 - base.length) }))).toHaveProperty("error");
  });
  it("takes a state of 32 to 64 letters, digits, - or _", () => {
    expect(ok({ ...wp, state: "A-_9".repeat(8) }).state).toHaveLength(32);
    expect(ok({ ...wp, state: "b".repeat(64) }).state).toHaveLength(64);
    for (const s of ["c".repeat(31), "d".repeat(65), "e".repeat(39) + "."]) expect(parseConnect(q({ ...wp, state: s })), s).toHaveProperty("error");
  });
});

describe("backTo", () => {
  it("adds to the return address's query, or starts one", () => {
    expect(backTo("https://a.example/x?page=n", { na_key: "na_abc", state: "s" })).toBe("https://a.example/x?page=n&na_key=na_abc&state=s");
    expect(backTo("https://a.example/x", { na_error: "cancelled", state: "s" })).toBe("https://a.example/x?na_error=cancelled&state=s");
  });
});

describe("sortForHost", () => {
  it("puts the project for the site first, www or not, and keeps the rest in order", () => {
    const ps = [{ id: "1", domain: "other.example" }, { id: "2", domain: null }, { id: "3", domain: "www.shop.example" }, { id: "4", domain: "a.example" }];
    expect(sortForHost(ps, "shop.example").map(p => p.id)).toEqual(["3", "1", "2", "4"]);
  });
});

describe("parseConnect and a mode of the Connect screen", () => {
  const mode: ConnectMode = { parse: p => (p.has("from") ? { site: "https://m.example", host: "m.example", dev: false, ret: "https://m.example/back", state,
    via: { name: "Mode", region: "eu", then: "Then it finishes the link.", answer: async id => ({ code: id }) } } : null) };
  it("a mode that knows the link answers for it", () => expect(parseConnect(q({ from: "mode" }), [mode])).toMatchObject({ host: "m.example", via: { name: "Mode", region: "eu" } }));
  it("a link no mode knows gets the common checks", () => {
    expect(parseConnect(q(wp), [mode])).toEqual(parseConnect(q(wp)));
    expect(parseConnect(q(wp))).not.toHaveProperty("via");
  });
  it("with no mode for it, a link from the Shopify app is incomplete: nothing is guessed", () =>
    expect(parseConnect(q({ shop: "test-shop.myshopify.com", state }))).toEqual({ error: "This link to connect a site is incomplete. Start again from your site's nextanalytica settings." }));
});
