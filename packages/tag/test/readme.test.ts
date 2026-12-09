/**
 * The README is what npm and GitHub show: it must keep up with the package. Every entry point and every option has
 * to be in it, so a new one can't ship undocumented; for the details, it links to the docs on the site.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const readme = read("README.md");

describe("README", () => {
  it("names every entry point of the package", () => {
    const exports = Object.keys((JSON.parse(read("package.json")) as { exports: Record<string, unknown> }).exports)
      .filter(k => k !== "." && k !== "./package.json" && !k.includes("*") && !k.startsWith("./gatsby"));
    for (const e of exports) expect(readme, `README is missing ${e}`).toContain(`@nextanalytica/tag${e.slice(1)}`);
  });
  it("names every option", () => {
    const body = /export interface Options \{([\s\S]*?)\n\}/.exec(read("src/index.ts"))![1]!;
    for (const [, k] of body.matchAll(/^\s+(\w+)\?:/gm)) expect(readme, `README is missing the option ${k}`).toMatch(new RegExp("`" + k + "[`:]"));
  });
  it("points to the docs on the site for the details", () => {
    expect(readme).toContain("https://nextanalytica.app/docs");
  });
});
