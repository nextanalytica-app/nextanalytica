#!/usr/bin/env node
/**
 * The tracker's files against their release manifest. `packages/tracker/release.mjs` writes the
 * manifest (each file's path and SHA-384); this compares bytes with it:
 *   node scripts/bundle-check.mjs local <dist>                 dist's aliases and this release's copies (before a deploy)
 *   node scripts/bundle-check.mjs release-dir <dist> <manifest> [--only-listed]
 *                                                              an earlier release carried into dist, its copies only;
 *                                                              `--only-listed` also refuses any a/ file it doesn't list
 *   node scripts/bundle-check.mjs live <base-url> <manifest> [--aliases-may-lag]
 *                                                              what the edge serves now (the scheduled watch)
 * Prints one line per difference and exits 1 when there is any. `--aliases-may-lag`: right after a release the moving
 * aliases may still be served from a cache for their five minutes, so a difference there is a warning, not a failure.
 *
 * An immutable copy must also be named by its content, as build.mjs names it, and be a regular file (never a link): an
 * earlier release's manifest comes from the same release asset as its files, so whoever can replace the asset can
 * replace both, and only the name ties a pinned URL to the bytes it was published with.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { zPathOf } from "../packages/tracker/served.mjs";

export const sriOf = (bytes) => `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
/** A copy's immutable path as build.mjs names it: the first 32 characters of its SHA-384, URL-safe. */
export const addressOf = (bytes) => `/a/${sriOf(bytes).slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
const IMMUTABLE = /^\/a\/[\w-]{32}\.js$/;

/** Each alias (`/v1.js`) and immutable copy (`/a/<hash>.js`) the manifest names, with the integrity it must have. */
export function expected(m, { aliases = true } = {}) {
  const entries = Object.entries(m.files ?? {});
  // A build-format manifest (checked before `release` adds `files`) names nothing: that is no check, not a pass.
  if (!entries.length) throw new Error("the manifest lists no files (a manifest from build.mjs, not yet released by release.mjs?); there is nothing to check");
  const out = [];
  for (const [f, x] of entries) {
    // a lazy file (the survey and its languages) is loaded only by its hash: it has no alias
    if (aliases && !x.lazy) out.push({ path: `/${f}`, want: x.integrity, alias: true });
    out.push({ path: x.path, want: x.integrity, alias: false });
  }
  return out;
}

function compare(list, read) {
  const bad = [];
  for (const e of list) {
    // The name is checked before anything is read, so a manifest can't point the check outside a/.
    if (!e.alias && !IMMUTABLE.test(e.path)) { bad.push({ path: e.path, want: e.want, got: "not an immutable name", alias: false }); continue; }
    const got = read(e.path);
    const sum = typeof got === "string" ? got : sriOf(got);
    if (sum !== e.want) bad.push({ path: e.path, want: e.want, got: sum, alias: e.alias });
    else if (!e.alias && addressOf(got) !== e.path) bad.push({ path: e.path, want: e.path, got: `named ${addressOf(got)} by its content`, alias: false });
  }
  return bad;
}
/** A file of dir, never through a link (`lstat`), or why not. */
const fromDir = (dir) => (p) => {
  const f = join(dir, ...p.split("/").filter(Boolean));
  const st = lstatSync(f, { throwIfNoEntry: false });
  return !st ? "missing" : st.isFile() ? readFileSync(f) : "not a regular file";
};
/** The files of dir's a/ that the list doesn't name. */
function unlisted(dir, list) {
  const named = new Set(list.map((e) => e.path));
  const st = lstatSync(join(dir, "a"), { throwIfNoEntry: false });
  if (!st) return [];
  if (!st.isDirectory()) return [{ path: "/a", want: "a directory", got: "not a directory", alias: false }];
  return readdirSync(join(dir, "a")).map((n) => `/a/${n}`).filter((p) => !named.has(p)).map((path) => ({ path, want: "nothing", got: "not in the manifest", alias: false }));
}

const DECODE = { br: brotliDecompressSync, gzip: gunzipSync };
/**
 * Each alias's and immutable copy's `z/` files must exist and decode to the manifest's integrity. `mayLack`: an earlier
 * release's copies, which releases from before z/ don't have (the Worker then serves the plain file).
 */
function compressed(list, read, { mayLack = false } = {}) {
  const bad = [];
  for (const e of list) {
    if (!e.alias && !IMMUTABLE.test(e.path)) continue; // already reported by compare()
    for (const enc of Object.keys(DECODE)) {
      const path = zPathOf(e.path, enc);
      const got = read(path);
      if (mayLack && got === "missing") continue;
      let sum = got;
      if (typeof got != "string") { try { sum = sriOf(DECODE[enc](got)); } catch { sum = "doesn't decode"; } }
      if (sum !== e.want) bad.push({ path, want: e.want, got: sum, alias: e.alias });
    }
  }
  return bad;
}

/** dist before a deploy: the aliases and this release's copies, and their compressed copies in z/. */
export const verifyLocal = (dir, m) => {
  const list = expected(m), read = fromDir(dir);
  return [...compare(list, read), ...compressed(list, read)];
};
/**
 * An earlier release added back into dist: its immutable copies only (the aliases are this release's), and their z/
 * copies when it has them. `onlyListed` checks the release as unpacked, before anything is copied: its a/ must hold the
 * listed copies and nothing else.
 */
export function verifyReleaseDir(dir, m, { onlyListed = false } = {}) {
  const list = expected(m, { aliases: false }), read = fromDir(dir);
  return [...compare(list, read), ...compressed(list, read, { mayLack: true }), ...(onlyListed ? unlisted(dir, list) : [])];
}

/**
 * What the edge serves now, asked as Brotli, gzip and plain; `f` is fetch (replaceable in tests). fetch decodes the
 * body by its `Content-Encoding`, so the decoded bytes are what's compared: a body compressed twice, or gzip labelled
 * br, is a difference (` (br)` or ` (gzip)` after the path), as is an answer in another encoding than the one asked.
 */
export async function checkLive(base, m, f = fetch) {
  const root = base.replace(/\/+$/, "");
  const bad = [];
  for (const enc of ["br", "gzip", "identity"]) {
    const got = new Map();
    for (const e of expected(m)) {
      try {
        const r = await f(`${root}${e.path}`, { cache: "no-store", redirect: "error", headers: { "accept-encoding": enc } });
        const sent = r.headers.get("content-encoding") ?? "identity";
        got.set(e.path, !r.ok ? `HTTP ${r.status}` : sent !== enc ? `content-encoding ${sent}` : new Uint8Array(await r.arrayBuffer()));
      } catch (err) { got.set(e.path, `fetch failed: ${String(err?.message ?? err).slice(0, 120)}`); }
    }
    const tag = enc === "identity" ? "" : ` (${enc})`;
    bad.push(...compare(expected(m), (p) => got.get(p)).map((x) => ({ ...x, path: `${x.path}${tag}` })));
  }
  return bad;
}

const manifestAt = (p) => JSON.parse(readFileSync(p, "utf8"));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, a, b, ...flags] = process.argv.slice(2);
  let bad;
  try {
  if (mode === "local" && a) bad = verifyLocal(a, manifestAt(b ?? join(a, "manifest.json")));
  else if (mode === "release-dir" && a && b) bad = verifyReleaseDir(a, manifestAt(b), { onlyListed: flags.includes("--only-listed") });
  else if (mode === "live" && a && b) bad = await checkLive(a, manifestAt(b));
  else { console.error("usage: bundle-check.mjs local <dist> [manifest] | release-dir <dist> <manifest> [--only-listed] | live <base-url> <manifest> [--aliases-may-lag]"); process.exit(2); }
  } catch (err) { console.error(`bundle-check: ${err.message}`); process.exit(1); }
  const lag = flags.includes("--aliases-may-lag");
  const failing = bad.filter((x) => !(lag && x.alias));
  for (const x of bad) console.log(`${failing.includes(x) ? "MISMATCH" : "warning (alias may still be cached)"} ${x.path}: expected ${x.want}, got ${x.got}`);
  if (!bad.length) console.log("every file matches its release manifest");
  process.exit(failing.length ? 1 : 0);
}
