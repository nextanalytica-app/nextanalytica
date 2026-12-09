/** What search engines and AI answers read beyond the docs (GEO audit, 2026-11-18): the agent pages as HTML, the 404. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFiles } from "../src/docs/build.ts";

const shell = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const files = new Map(buildFiles(shell).map(f => [f.path, f.body]));

describe("the agent pages as HTML", () => {
  it("FAQ, Platform, Pricing, Install, MCP brief and Setup get an HTML page with their own canonical, in the sitemap", () => {
    for (const p of ["faq", "platform", "pricing", "install", "mcp", "setup"]) {
      const html = files.get(`${p}/index.html`);
      expect(html, p).toContain(`<link rel="canonical" href="https://nextanalytica.app/${p}">`);
      expect(files.get("sitemap.xml")).toContain(`<loc>https://nextanalytica.app/${p}</loc>`);
      expect(html).not.toMatch(/href="https:\/\/nextanalytica\.app\/(faq|install|pricing|platform|mcp|setup)\.md"/);
    }
  });
  it("the FAQ answers as FAQPage data, including that we are not Next Analytica", () => {
    const html = files.get("faq/index.html")!;
    expect(html).toContain('"@type":"FAQPage"');
    expect(html).toContain("Is nextanalytica the same as Next Analytica?");
  });
  it("a missing address has its own noindex page", () => {
    expect(files.get("404.html")).toContain('<meta name="robots" content="noindex">');
  });
});
