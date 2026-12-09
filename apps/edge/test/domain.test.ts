import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { botVerdict } from "../src/bots";

/**
 * The edge on our domain: the Worker answers on t.nextanalytica.app through a Workers custom domain (the zone is on our
 * Cloudflare account), the host every project's tag line names. Its workers.dev address is off: nothing uses it, and it
 * would be a second public host for the collector and the admin doors.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => readFileSync(join(here, "..", p), "utf8");
const code = (text: string) => text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

describe("the edge's domain", () => {
  it("is t.nextanalytica.app, a Workers custom domain, with l.nextanalytica.app for the vendor loader", () => {
    const toml = code(read("wrangler.toml"));
    expect(toml).toMatch(/^routes = \[\{ pattern = "t\.nextanalytica\.app", custom_domain = true \}, \{ pattern = "l\.nextanalytica\.app", custom_domain = true \}\]$/m);
    expect(toml).toMatch(/^workers_dev = false$/m);
    // No separate deploy to a domain: the route is in the config every deploy reads.
    expect(JSON.parse(read("package.json")).scripts).not.toHaveProperty("deploy:domain");
  });

  it("names our own scanner and preview proxy nextanalytica", () => {
    for (const ua of ["nextanalytica-Render/1.0 (+https://nextanalytica.app/bot)", "Mozilla/5.0 (compatible; NextanalyticaPreview/1.0; +https://nextanalytica.app/bot)"]) {
      expect(botVerdict({ ua }), ua).toEqual({ name: "nextanalytica", reason: "crawler" });
    }
  });
});
