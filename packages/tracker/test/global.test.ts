import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The tracker's global: `window.nextanalytica` is the name we hand out, the one a website's cookie banner or its own
 * events call. (browser.int.test.ts drives it in a real browser.)
 */
const browser = readFileSync(fileURLToPath(new URL("../src/browser.ts", import.meta.url)), "utf8");

describe("the tracker's global", () => {
  it("is window.nextanalytica", () => {
    expect(browser).toMatch(/const w = window as Win;/);
    expect(browser).toMatch(/ {2}w\.nextanalytica = \{\n {4}consent: /);
    expect(browser).toMatch(/interface Window \{ nextanalytica\?: Api \}/);
  });
});
