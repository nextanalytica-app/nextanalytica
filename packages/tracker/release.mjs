// The release manifest, run after build.mjs: `node release.mjs` (the `release` script). build.mjs already
// gives every file an immutable copy named by its content (`/a/<32 characters of its SHA-384>.js`) and lists
// them in dist/manifest.json; this checks each copy against the moving alias it was made from, and rewrites
// dist/manifest.json as the release's: an id (the first 12 hex digits of a SHA-256 over the files), the tag and commit
// it came from (RELEASE_TAG, RELEASE_COMMIT, set by CI), and for every file its immutable path, SHA-384 (the SRI value)
// and size, plus the byte counts of its Brotli and gzip copies in dist/z (written and decode-checked by build.mjs).
// It also writes dist/_headers, which Cloudflare's static assets read (it isn't served itself): a year and
// `immutable` for /a/*, five minutes for the moving aliases /t.js, /x.js, /v.js, CORS on every file so a
// pinned URL can carry `crossorigin` and `integrity`. Deterministic: the same files give the same output.
// The release workflow adds the earlier published releases' /a/ files back (verified against their own manifests)
// before it deploys, so pinned URLs keep working.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ALIAS_CACHE, FILES, IMMUTABLE_CACHE, ENCODINGS, zPathOf } from "./served.mjs";

export { ALIAS_CACHE, FILES, IMMUTABLE_CACHE };

/** The rules for Cloudflare's `_headers` (one Cache-Control per path: two matching rules would be joined with a comma). */
export function headersFor() {
  return [
    "# Written by packages/tracker/release.mjs. Cloudflare's static assets apply these; the file isn't served.",
    "/*",
    "  Access-Control-Allow-Origin: *",
    "  X-Content-Type-Options: nosniff",
    "/a/*",
    `  Cache-Control: ${IMMUTABLE_CACHE}`,
    ...FILES.flatMap((f) => [`/${f}`, `  Cache-Control: ${ALIAS_CACHE}`]),
    "/manifest.json",
    "  Cache-Control: public, max-age=60",
    "",
  ].join("\n");
}

export const sriOf = (bytes) => `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

/** Each file's immutable path as build.mjs named it, from its manifest or from an earlier run of this one. */
function pinsOf(dir) {
  const mf = join(dir, "manifest.json");
  if (!existsSync(mf)) throw new Error(`release: build first, no manifest.json in ${dir}`);
  const m = JSON.parse(readFileSync(mf, "utf8"));
  return Object.fromEntries(FILES.map((f) => {
    const name = m.files?.[f]?.path?.replace(/^\//, "") ?? m[f]?.name;
    if (typeof name != "string" || !/^a\/[\w-]+\.js$/.test(name)) throw new Error(`release: manifest.json names no immutable copy of ${f}`);
    return [f, name];
  }));
}

/**
 * The lazy files (q.js and each survey language): loaded only by their hash, so they have an immutable copy and no
 * alias. Named `lazy` in the build's manifest, or in an earlier run of this one; their copy's path, by name.
 */
function lazyOf(dir) {
  const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  const entries = m.files ? Object.entries(m.files).map(([f, x]) => [f, x.lazy ? x.path?.replace(/^\//, "") : undefined]) : Object.entries(m).map(([f, x]) => [f, x?.lazy ? x.name : undefined]);
  return Object.fromEntries(entries.filter(([, name]) => name !== undefined).map(([f, name]) => {
    if (typeof name != "string" || !/^a\/[\w-]+\.js$/.test(name)) throw new Error(`release: manifest.json names no immutable copy of ${f}`);
    return [f, name];
  }));
}

/** Writes the release manifest and `_headers` into `dir` and returns the manifest. */
export function release(dir, { tag = "", commit = "" } = {}) {
  const missing = FILES.filter((f) => !existsSync(join(dir, f)));
  if (missing.length) throw new Error(`release: build first, ${missing.join(", ")} missing in ${dir}`);
  const z = (f, enc) => join(dir, zPathOf(`/${f}`, enc));
  for (const f of FILES) for (const enc of Object.keys(ENCODINGS)) {
    if (!existsSync(z(f, enc))) throw new Error(`release: build first, ${zPathOf(`/${f}`, enc).slice(1)} missing in ${dir}`);
  }
  const pins = pinsOf(dir), lazy = lazyOf(dir);
  const bytes = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(dir, f))]));
  for (const f of FILES) {
    const copy = join(dir, pins[f]);
    if (!existsSync(copy) || !readFileSync(copy).equals(bytes[f])) throw new Error(`release: /${pins[f]} isn't ${f} as built`);
  }
  // a lazy file is its copy, which must still be named by its content
  for (const [f, name] of Object.entries(lazy)) {
    const copy = join(dir, name);
    if (!existsSync(copy)) throw new Error(`release: build first, ${name} (${f}) missing in ${dir}`);
    bytes[f] = readFileSync(copy);
    if (`a/${sriOf(bytes[f]).slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js` !== name) throw new Error(`release: /${name} isn't ${f} as built`);
    for (const enc of Object.keys(ENCODINGS)) if (!existsSync(join(dir, zPathOf(`/${name}`, enc)))) throw new Error(`release: build first, ${zPathOf(`/${name}`, enc).slice(1)} missing in ${dir}`);
  }
  const all = [...FILES, ...Object.keys(lazy)];
  const h = createHash("sha256");
  for (const f of all) h.update(`${f}\0${createHash("sha256").update(bytes[f]).digest("hex")}\n`);
  const id = h.digest("hex").slice(0, 12);
  const zOf = (f, enc) => (lazy[f] ? join(dir, zPathOf(`/${lazy[f]}`, enc)) : z(f, enc));
  const manifest = { id, tag, commit, files: Object.fromEntries(all.map((f) => [f, { path: `/${lazy[f] ?? pins[f]}`, integrity: sriOf(bytes[f]), size: bytes[f].length,
    gzip: statSync(zOf(f, "gzip")).size, br: statSync(zOf(f, "br")).size, ...(lazy[f] ? { lazy: true } : {}) }])) };
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, "_headers"), headersFor());
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = release(join(dirname(fileURLToPath(import.meta.url)), "dist"), { tag: process.env.RELEASE_TAG ?? "", commit: process.env.RELEASE_COMMIT ?? "" });
  for (const [f, x] of Object.entries(m.files)) console.log(`${x.path}  ${x.integrity}  ${x.size} B  gzip ${x.gzip} B  br ${x.br} B  (${f})`);
}
