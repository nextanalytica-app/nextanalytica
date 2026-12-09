import { describe, expect, it } from "vitest";
import { checkSite, privateAddress, publicLookup } from "../src/sitecheck.ts";

const page = (status: number, body = "", headers: Record<string, string> = {}) => ({ status, body, headers, url: "" });

describe("the tag check", () => {
  it("never connects to a private, loopback or link-local address", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1",
      // site-local, NAT64 (an IPv4 address inside) and 6to4: security review 2026-11-29
      "fec0::1", "feff::1", "64:ff9b::a00:1", "64:ff9b:1::1", "2002:a00:1::1"]) expect(privateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) expect(privateAddress(ip), ip).toBe(false);
  });

  it("refuses a name that resolves to a private address, inside the connection's lookup", async () => {
    const err = await new Promise<Error | null>(r => publicLookup("localhost", {}, e => r(e)));
    expect(err?.message).toMatch(/isn't on the public internet/);
  });

  it("finds our tag with its key, and the CSP lines to add", async () => {
    const html = `<head><meta http-equiv="Content-Security-Policy" content="connect-src 'self'"><script async src="https://t.nextanalytica.app/t.js" data-project="na_abc"></script></head>`;
    const r = await checkSite("a.io", "na_abc", { get: async () => page(200, html, { "content-security-policy": "script-src 'self' https://t.nextanalytica.app" }) });
    expect(r).toEqual({ reachable: true, tagInHtml: true, keyOk: true, cspFixes: ["connect-src https://t.nextanalytica.app"], error: null });
  });

  it("reads the install's own tag host, and no other", async () => {
    const html = `<script async src="https://t.example.com/t.js" data-project="na_x"></script>`;
    const r = await checkSite("a.io", "na_x", { tagHost: "t.example.com", get: async () => page(200, html, { "content-security-policy": "script-src 'self'" }) });
    expect(r).toMatchObject({ tagInHtml: true, keyOk: true });
    expect(r.cspFixes).toContain("script-src https://t.example.com");
    expect(await checkSite("a.io", "na_x", { get: async () => page(200, html) })).toMatchObject({ tagInHtml: false });
    // a dot in the host is a dot, not any character
    expect(await checkSite("a.io", "na_x", { tagHost: "t.example.com", get: async () => page(200, html.replace("t.example", "tXexample")) })).toMatchObject({ tagInHtml: false });
  });

  it("a policy that already allows an uppercase TAG_HOST gets no fix", async () => {
    const { installHosts } = await import("@nextanalytica/core/hosts");
    const tagHost = installHosts({ TAG_HOST: "T.Example.com" }).tagHost;
    const html = `<script async src="https://t.example.com/t.js" data-project="na_x"></script>`;
    const r = await checkSite("a.io", "na_x", { tagHost, get: async () => page(200, html, { "content-security-policy": "script-src 'self' T.Example.com; connect-src https://T.example.com" }) });
    expect(r).toMatchObject({ tagInHtml: true, cspFixes: [] });
  });

  it("follows a few redirects, and says plainly when the site can't be read", async () => {
    const hops: string[] = [];
    const r = await checkSite("a.io", "na_abc", { get: async u => { hops.push(u.href); return hops.length === 1 ? page(301, "", { location: "https://www.a.io/" }) : page(200, "<html></html>"); } });
    expect(hops).toEqual(["https://a.io/", "https://www.a.io/"]);
    expect(r).toMatchObject({ reachable: true, tagInHtml: false, keyOk: false });
    expect(await checkSite("a.io", "k", { get: async () => page(503) })).toMatchObject({ reachable: false, error: "The site answered 503." });
    expect(await checkSite("a.io", "k", { get: async () => { throw new Error("getaddrinfo ENOTFOUND a.io"); } })).toMatchObject({ reachable: false, error: "getaddrinfo ENOTFOUND a.io" });
  });
});

describe("the tag check's hops (platform/sitecheck/redirect-ip-literal-skips-public-lookup)", () => {
  // Node connects to an IP literal without calling the lookup that refuses private addresses, so get() refuses it by name.
  it("refuses an IP-literal host on every hop, before connecting", async () => {
    for (const host of ["127.0.0.1", "[::1]", "10.0.0.5", "2130706433", "0x7f.1"]) {
      const r = await checkSite(host, "k");
      expect(r, host).toMatchObject({ reachable: false, error: "Only a public host name, over https on port 443." });
    }
  });
});
