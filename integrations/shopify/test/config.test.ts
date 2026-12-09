/**
 * The app configs: Shopify calls the app's page and posts its webhooks to these addresses, and follows no redirect, so
 * each is the dashboard's own host (app.nextanalytica.app only redirects there), where Caddy serves /shopify and sends
 * /api/shopify/* to the EU API. Apart from those, `[network_access]` declares the servers the storefront code reaches:
 * the edge, where the tag and its events live.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../", import.meta.url);
const configs = readdirSync(dir).filter(f => /^shopify\.app\..+\.toml$/.test(f));
const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
/** The config without its `[network_access]` table (up to the next table). */
const withoutNetworkAccess = (t: string) => t.replace(/^\[network_access\][\s\S]*?(?=^\[)/m, "");

describe("the app configs", () => {
  it("name only the dashboard's own host", () => {
    expect(configs.sort()).toEqual(["shopify.app.public.toml", "shopify.app.test-shop.toml"]);
    for (const f of configs) {
      const urls = withoutNetworkAccess(read(f)).match(/https:\/\/[^"\s]+/g) ?? [];
      expect(urls.length, f).toBeGreaterThan(3);
      for (const u of urls) expect(u, f).toMatch(/^https:\/\/dash\.nextanalytica\.app\/(shopify|api\/shopify\/webhooks)$/);
    }
  });

  it("declare the edge as the storefront's only network access", () => {
    for (const f of configs) expect(read(f), f).toMatch(/^\[network_access\]\n(#.*\n)*allowed_sources = \["https:\/\/t\.nextanalytica\.app"\]$/m);
  });
});
