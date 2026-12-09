import { describe, expect, it } from "vitest";
import { cspFixes } from "../src/csp.ts";

describe("the site's CSP and our tag", () => {
  it("no policy, or one that already allows us: nothing to add", () => {
    expect(cspFixes([])).toEqual([]);
    expect(cspFixes(["img-src 'self'"])).toEqual([]);
    expect(cspFixes(["default-src 'self'; script-src 'self' https://t.nextanalytica.app; connect-src https://*.nextanalytica.app"])).toEqual([]);
    expect(cspFixes(["script-src * ; connect-src https:"])).toEqual([]);
  });
  it("says exactly what to add, falling back to default-src", () => {
    expect(cspFixes(["default-src 'self'"])).toEqual(["script-src https://t.nextanalytica.app", "connect-src https://t.nextanalytica.app"]);
    expect(cspFixes(["script-src 'self' https://t.nextanalytica.app; connect-src 'self'"])).toEqual(["connect-src https://t.nextanalytica.app"]);
    expect(cspFixes(["script-src 'none'"])).toEqual(["script-src https://t.nextanalytica.app"]);
  });
  it("every policy counts (header and meta are both enforced)", () => {
    expect(cspFixes(["script-src *", "script-src 'self'"])).toEqual(["script-src https://t.nextanalytica.app"]);
  });
  it("warns that strict-dynamic needs a nonce", () => {
    expect(cspFixes(["script-src 'nonce-abc' 'strict-dynamic' https://t.nextanalytica.app"])[0]).toMatch(/nonce/);
  });
});
