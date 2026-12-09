import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { indexNowKey, sitemapEntries, toSubmit } from "../../../scripts/indexnow.mjs";

/** IndexNow: after a deploy, Bing and the other IndexNow engines hear about the pages that are new or changed. */
const xml = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  "  <url><loc>https://nextanalytica.app/</loc><lastmod>2026-11-17</lastmod></url>",
  "  <url><loc>https://nextanalytica.app/docs</loc><lastmod>2026-11-18</lastmod></url>",
  "  <url><loc>https://nextanalytica.app/docs/sources/odoo</loc><lastmod>2026-11-16</lastmod></url>",
  "</urlset>",
].join("\n");

describe("indexnow", () => {
  it("reads every address and its date from the sitemap", () => {
    expect(sitemapEntries(xml)).toEqual({
      "https://nextanalytica.app/": "2026-11-17",
      "https://nextanalytica.app/docs": "2026-11-18",
      "https://nextanalytica.app/docs/sources/odoo": "2026-11-16",
    });
  });

  it("sends everything the first time", () => {
    expect(toSubmit(sitemapEntries(xml), {})).toHaveLength(3);
  });

  it("then sends only new pages and pages with a newer date", () => {
    const sent = { "https://nextanalytica.app/": "2026-11-17", "https://nextanalytica.app/docs": "2026-11-16" };
    expect(toSubmit(sitemapEntries(xml), sent)).toEqual(["https://nextanalytica.app/docs", "https://nextanalytica.app/docs/sources/odoo"]);
  });

  it("serves exactly one key file, named after the key it holds", () => {
    const dir = new URL("../public/", import.meta.url).pathname;
    const files = readdirSync(dir).filter(f => /^[0-9a-f]{32}\.txt$/.test(f));
    expect(files).toHaveLength(1);
    const key = indexNowKey(dir);
    expect(files[0]).toBe(`${key}.txt`);
    expect(readFileSync(`${dir}${files[0]}`, "utf8").trim()).toBe(key);
  });
});
