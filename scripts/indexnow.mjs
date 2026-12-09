#!/usr/bin/env node
/**
 * IndexNow: tells Bing (and the other engines that share IndexNow: Yandex, Seznam, Naver) which pages are new or
 * changed, so they crawl them within hours instead of waiting for the sitemap. Run it after a deploy that changed the
 * site or the docs:
 *   node scripts/indexnow.mjs            sends the pages the live sitemap has new or with a newer date
 *   node scripts/indexnow.mjs --dry-run  only lists them
 * It remembers what it sent in .cache/indexnow.json (on this machine; the first run sends every page). The key is
 * public by design: IndexNow checks it at https://nextanalytica.app/<key>.txt (apps/web/public), so it proves only
 * that we own the site, and grants nothing else.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://nextanalytica.app";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const STATE = join(ROOT, ".cache/indexnow.json");

/** The key, from the one `<32 hex>.txt` file the site serves. */
export function indexNowKey(publicDir = join(ROOT, "apps/web/public")) {
  const files = readdirSync(publicDir).filter(f => /^[0-9a-f]{32}\.txt$/.test(f));
  if (files.length !== 1) throw new Error(`Expected one IndexNow key file in ${publicDir}, found ${files.length}.`);
  return files[0].slice(0, -4);
}

/** Every `<loc>` in a sitemap, with its `<lastmod>` ("" when it has none). */
export function sitemapEntries(xml) {
  const out = {};
  for (const [, url] of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(url)?.[1]?.trim();
    if (loc) out[loc] = /<lastmod>([^<]+)<\/lastmod>/.exec(url)?.[1]?.trim() ?? "";
  }
  return out;
}

/** The addresses to send: new ones, and ones whose date is newer than when we last sent them. */
export function toSubmit(entries, sent) {
  return Object.keys(entries).filter(u => !(u in sent) || entries[u] > sent[u]);
}

async function main(dryRun) {
  const key = indexNowKey();
  const live = await fetch(`${SITE}/${key}.txt`).then(r => (r.ok ? r.text() : ""));
  if (live.trim() !== key) throw new Error(`${SITE}/${key}.txt doesn't serve the key yet: deploy the site first.`);
  const res = await fetch(`${SITE}/sitemap.xml`);
  if (!res.ok) throw new Error(`${SITE}/sitemap.xml: ${res.status}`);
  const entries = sitemapEntries(await res.text());
  const sent = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  const urls = toSubmit(entries, sent);
  if (!urls.length) return console.log("Nothing new or changed in the sitemap.");
  console.log(`${urls.length} of ${Object.keys(entries).length} pages:\n${urls.map(u => `  ${u}`).join("\n")}`);
  if (dryRun) return;
  const r = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: new URL(SITE).host, key, keyLocation: `${SITE}/${key}.txt`, urlList: urls }),
  });
  if (r.status !== 200 && r.status !== 202) throw new Error(`IndexNow answered ${r.status}: ${await r.text()}`);
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify({ ...sent, ...Object.fromEntries(urls.map(u => [u, entries[u]])) }, null, 2) + "\n");
  console.log(`Sent (${r.status}).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.includes("--dry-run")).catch(e => { console.error(e.message); process.exit(1); });
}
