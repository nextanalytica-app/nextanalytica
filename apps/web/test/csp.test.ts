/**
 * The site's Content-Security-Policy (infra/docker/Caddyfile.prod) runs no inline script it doesn't name: script-src
 * has no 'unsafe-inline', only the sha256 of each inline script the build writes (App Bridge's loader, our tag snippet, GTM's,
 * the pages' "js" class and the docs' page script). Change one of them and its hash here and in the Caddyfile must
 * change with it, or the browser refuses it in production. JSON-LD blocks are data, not script: CSP doesn't apply.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFiles } from "../src/docs/build.ts";

// production's front door is in the private repository only. The public copy (scripts/publish-public.sh) carries the
// .public-copy marker and skips these checks; here a missing or empty Caddyfile fails.
const publicCopy = existsSync(new URL("../../../.public-copy", import.meta.url));
const caddy = publicCopy ? "" : readFileSync(new URL("../../../infra/docker/Caddyfile.prod", import.meta.url), "utf8");
if (!publicCopy && !caddy.trim()) throw new Error("infra/docker/Caddyfile.prod is empty");
const shell = readFileSync(new URL("../index.html", import.meta.url), "utf8");

/** Each CSP header's script-src sources, by the matcher it's sent on. */
const policies = [...caddy.matchAll(/header (@\w+) Content-Security-Policy "([^"]+)"/g)].map(m => ({
  on: m[1]!, scriptSrc: /(?:^|;\s*)script-src ([^;]+)/.exec(m[2]!)![1]!.trim().split(/\s+/),
}));

/** The inline scripts a page runs: every <script> without a src whose type is JavaScript's (none, or text/javascript). */
const inlineScripts = (html: string) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter(m => !/\bsrc\s*=/.test(m[1]!) && (!/\btype\s*=/.test(m[1]!) || /\btype\s*=\s*"(text\/javascript|module)"/.test(m[1]!)))
  .map(m => m[2]!);
const sha = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

const pages = [{ path: "index.html", body: shell }, ...buildFiles(shell).filter(f => f.path.endsWith(".html"))];

describe("the site's Content-Security-Policy", () => {
  it.skipIf(publicCopy)("is sent for the site and for the Shopify app's page", () => {
    expect(policies.map(p => p.on).sort()).toEqual(["@notShopifyPage", "@shopifyPage"]);
  });

  it.skipIf(publicCopy)("allows no inline script by 'unsafe-inline'", () => {
    for (const p of policies) expect(p.scriptSrc, p.on).not.toContain("'unsafe-inline'");
  });

  it.skipIf(publicCopy)("names every inline script the built pages carry by its hash", () => {
    const hashes = new Set(pages.flatMap(p => inlineScripts(p.body).map(sha)));
    // App Bridge's loader (/shopify), the tag, GTM, the "js" class and the docs' page script; more means a new inline
    // script to hash (or move to a file)
    expect(hashes.size).toBe(5);
    for (const p of policies) for (const h of hashes) expect(p.scriptSrc, `${p.on} ${h}`).toContain(h);
  });

  it.skipIf(publicCopy)("names no hash the pages don't carry (an old one is a script nobody can change unnoticed)", () => {
    const hashes = new Set(pages.flatMap(p => inlineScripts(p.body).map(sha)));
    for (const p of policies) for (const h of p.scriptSrc.filter(s => s.startsWith("'sha256-"))) expect(hashes.has(h), `${p.on} ${h}`).toBe(true);
  });

  it("has no inline event handlers or javascript: links, which hashes don't allow", () => {
    for (const p of pages) {
      expect(p.body, p.path).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
      expect(p.body, p.path).not.toMatch(/href\s*=\s*"javascript:/i);
    }
  });
});
