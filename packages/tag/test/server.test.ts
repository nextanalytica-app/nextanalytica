import { describe, expect, it } from "vitest";
import { renew, renewCookies } from "../src/server.ts";

const YEAR = "Max-Age=34214400";

describe("the site's server renews the visitor's cookie (Safari keeps a script's for 7 days only)", () => {
  it("renews the id the script made, on the site's domain, for 13 months, and marks it renewed", () => {
    expect(renewCookies("theme=dark; na_id=3f2a-77; na_d=shop.com", "www.shop.com")).toEqual([
      `na_id=3f2a-77; ${YEAR}; Domain=shop.com; Path=/; SameSite=Lax; Secure`,
      `na_d=shop.com; ${YEAR}; Domain=shop.com; Path=/; SameSite=Lax; Secure`,
      `na_s=1; ${YEAR}; Domain=shop.com; Path=/; SameSite=Lax; Secure`,
    ]);
  });

  it("never makes one: without the script's id (no consent yet, or a no) nothing is set", () => {
    expect(renewCookies("theme=dark", "www.shop.com")).toEqual([]);
    expect(renewCookies(null, "www.shop.com")).toEqual([]);
  });

  it("an id on the host alone (localhost, an IP) stays on the host; a port doesn't matter", () => {
    expect(renewCookies("na_id=abc-123", "localhost:3000", { secure: false })).toEqual([
      `na_id=abc-123; ${YEAR}; Path=/; SameSite=Lax`,
      `na_s=1; ${YEAR}; Path=/; SameSite=Lax`,
    ]);
  });

  it("ignores what it can't trust: a domain this host isn't under, or an id that isn't one of ours", () => {
    expect(renewCookies("na_id=abc-123; na_d=other.com", "www.shop.com")).toEqual([]);
    expect(renewCookies("na_id=abc-123; na_d=shop.com", "evilshop.com")).toEqual([]);
    expect(renewCookies("na_id=a%3Bb; na_d=shop.com", "www.shop.com")).toEqual([]);
  });

  it("renew(request, headers): only on a page, not on an image or an API call", () => {
    const page = new Request("https://www.shop.com/pricing", { headers: { cookie: "na_id=abc-123; na_d=shop.com", "sec-fetch-dest": "document", accept: "text/html" } });
    const h = new Headers();
    renew(page, h);
    expect(h.getSetCookie()).toHaveLength(3);
    const img = new Request("https://www.shop.com/logo.png", { headers: { cookie: "na_id=abc-123; na_d=shop.com", "sec-fetch-dest": "image", accept: "image/*" } });
    const h2 = new Headers();
    renew(img, h2);
    expect(h2.getSetCookie()).toEqual([]);
  });
});
