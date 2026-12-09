import { describe, expect, it } from "vitest";
import { buildFiles } from "../src/docs/build.ts";
import { HUB_PATH, reportPages, reportPath, reports } from "../src/docs/gen/ai-reports.ts";
import { REPORT_SITES } from "../src/docs/gen/ai-report-sites.ts";
import ROWS from "../src/docs/gen/ai-reports.json";

const SHELL = "<html><head><title>x</title></head><body><div id=\"root\"></div></body></html>";

describe("AI visibility reports", () => {
  const pages = reportPages();

  it("have a row from the script for every site, and a page for every site it could read", () => {
    expect((ROWS as { domain: string }[]).map(r => r.domain)).toEqual(REPORT_SITES.map(s => s.domain));
    expect(pages.map(p => p.path)).toEqual([HUB_PATH, ...reports().map(r => reportPath(r.domain))]);
    expect(pages.length).toBeGreaterThan(30);
  });

  it("keep the docs' rules: a title under 60, a description under 160, no ·, no simply/just/easy", () => {
    for (const p of pages) {
      expect(p.seoTitle!.length, p.path).toBeLessThanOrEqual(60);
      expect(p.description.length, p.path).toBeLessThan(160);
      expect(p.description.length, p.path).toBeGreaterThan(50);
      expect(`${p.title}\n${p.description}\n${p.body}`, p.path).not.toMatch(/·|\byour AI\b|\bsimply\b|\bjust\b|\beas(y|ily)\b/i);
    }
  });

  it("link only to pages that exist, and every report is linked from the hub", () => {
    const files = new Set(buildFiles(SHELL).map(f => f.path));
    const hub = pages[0]!;
    for (const p of pages) {
      for (const [, to] of p.body.matchAll(/\]\((\/[^)?#]*)/g)) expect(files.has(`${to!.slice(1)}/index.html`) || files.has(to!.slice(1)), `${p.path} → ${to}`).toBe(true);
    }
    for (const p of pages.slice(1)) expect(hub.body).toContain(`](${p.path})`);
  });

  it("have addresses with no dot in their last part, which Caddy would take for a missing file", () => {
    expect(reportPath("datafa.st")).toBe("/tools/ai-visibility-check/datafa-st");
    for (const p of pages) expect(p.path.split("/").at(-1), p.path).not.toMatch(/\.[A-Za-z0-9]+$/);
  });

  it("are in the sitemap, each with its markdown copy", () => {
    const files = buildFiles(SHELL);
    const sitemap = files.find(f => f.path === "sitemap.xml")!.body;
    for (const p of pages) {
      expect(sitemap).toContain(`<loc>https://nextanalytica.app${p.path}</loc>`);
      expect(files.some(f => f.path === p.md.slice(1))).toBe(true);
    }
  });
});
