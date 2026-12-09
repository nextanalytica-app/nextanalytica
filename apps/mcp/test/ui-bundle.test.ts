/**
 * The chart page is one committed HTML file built from src/ui (spec 2026-11-20 charts): it must be what the sources
 * build now (run `pnpm --filter @nextanalytica/mcp ui:build` after changing src/ui), and stay self-contained and small.
 */
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { SLOW_MS } from "../../../vitest.shared.ts";
import { buildHtml } from "../scripts/build-ui.ts";

const saved = () => readFile(new URL("../src/ui/chart.html", import.meta.url), "utf8");

describe("the bundled chart page", () => {
  it("matches what the sources build (run `pnpm --filter @nextanalytica/mcp ui:build`)", async () => {
    expect(await saved()).toBe(await buildHtml());
  }, SLOW_MS);

  it("loads nothing from outside and reaches no network", async () => {
    const html = await saved();
    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).not.toMatch(/<script[^>]*\ssrc=/i);
    expect(html).not.toMatch(/<link/i);
    expect(html).not.toContain("fetch(");
    expect(html).not.toContain("XMLHttpRequest");
    expect(html.match(/<script/gi)).toHaveLength(1);
  });

  it("is under 100 KB", async () => {
    expect(Buffer.byteLength(await saved())).toBeLessThan(100_000);
  });
});
