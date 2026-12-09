// Builds what the edge serves from t.nextanalytica.app:
// - dist/t.js, the script websites load (the test keeps every file within budget.json, measured on dist/z);
// - dist/x.js, the extension: goals without code, the banner's consent, site search, sampled Web Vitals;
// - dist/s.js, a Shopify storefront's part (src/shopify.ts), on its own script line next to the tag's;
// - the lazy files of ee/'s build step (ee.mjs), when this install has it: the post-conversion survey (dist/q.js)
//   and each language's words, each in a file of its own, loaded only by their hash, so each has an immutable a/ copy
//   and a manifest entry marked `lazy` but no moving alias. Without the step QS is false and t.js has no survey.
// t.js loads x.js only by its content, `/a/<name>.js` (immutable, named from its SHA-384) with `integrity`, the hash
// baked into t.js here; t.js itself gets the same immutable copy for anyone who pins it with SRI (dist/manifest.json).
// /t.js stays the moving alias; /x.js stays for a t.js still cached.
// Every alias and this build's a/ copies also get a Brotli 11 and a gzip 9 copy under dist/z/ (the edge picks one by
// Accept-Encoding); each is decoded again here and must equal its file.
// Earlier builds' a/ files are kept (they are named by their content), so a page that loaded the last t.js finds them.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync, gzipSync } from "node:zlib";
import { eeBuild } from "./ee.mjs";
import { MANGLE } from "./mangle.mjs";
import { ENCODINGS, FILES, IMMUTABLE_CACHE } from "./served.mjs";

const opts = { bundle: true, minify: true, format: "iife", target: ["es2020"], legalComments: "none", mangleProps: new RegExp(`^(?:${MANGLE.join("|")})$`) };
// One cache through every build, in order: a name shortened in one file is the same short name in the others (the extension's
// host object is built in t.js and read in x.js).
let mangleCache = {};
const make = async (o) => { ({ mangleCache } = await build({ ...opts, ...o, mangleCache })); };
mkdirSync("dist/a", { recursive: true });
/** The file's SRI and its immutable name: the first 32 characters of its SHA-384, URL-safe (the same rule as t.js's `load`). */
const pin = (file) => {
  const sri = `sha384-${createHash("sha384").update(readFileSync(`dist/${file}`)).digest("base64")}`;
  const name = `a/${sri.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
  copyFileSync(`dist/${file}`, `dist/${name}`);
  return { sri, name };
};
/** Writes `dist/z/<rel>.br` and `.gz`, checks each decodes to `dist/<rel>`, and returns their sizes. */
const compress = (rel) => {
  const raw = readFileSync(`dist/${rel}`);
  const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT } });
  const gzip = gzipSync(raw, { level: 9 });
  for (const [ext, bytes, decode] of [[ENCODINGS.br, br, brotliDecompressSync], [ENCODINGS.gzip, gzip, gunzipSync]]) {
    const out = `dist/z/${rel}${ext}`;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, bytes);
    if (!decode(readFileSync(out)).equals(raw)) throw new Error(`build: z/${rel}${ext} doesn't decode to ${rel}`);
  }
  return { gzip: gzip.length, br: br.length };
};
await make({ entryPoints: ["src/ext-entry.ts"], outfile: "dist/x.js" });
// The vendor loader (vendors.ts): served from its own host, so a block list that catches it leaves t.js alone.
await make({ entryPoints: ["src/vendors.ts"], outfile: "dist/v.js" });
await make({ entryPoints: ["src/shopify-entry.ts"], outfile: "dist/s.js" });
// ee/'s step makes its files here, after s.js and before t.js (the mangle cache runs through them in this order).
const extra = (await (await eeBuild())?.({ make, pin })) ?? { sri: {}, lazy: {} };
const files = { x: pin("x.js"), v: pin("v.js") };
// s.js isn't loaded by t.js, so its hash stays out of t.js
const shop = pin("s.js");
const VHOST = "https://l.nextanalytica.app/";
await make({ entryPoints: ["src/browser.ts"], outfile: "dist/t.js", define: { SRI: JSON.stringify({ ...Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.sri])), ...extra.sri }), VHOST: JSON.stringify(VHOST), QS: JSON.stringify("q" in extra.sri) } });
const tag = pin("t.js");
const lazy = extra.lazy;
for (const rel of [...FILES, tag.name, files.x.name, files.v.name, shop.name, ...Object.values(lazy).map((f) => f.name)]) compress(rel);
writeFileSync("dist/manifest.json", `${JSON.stringify({ "t.js": tag, "x.js": files.x, "v.js": files.v, "s.js": shop,
  ...Object.fromEntries(Object.entries(lazy).map(([k, f]) => [k, { ...f, lazy: true }])) }, null, 2)}\n`);
// Cloudflare's static assets read this file: the immutable copies cached a year, and readable cross-origin (the
// `integrity` check loads them in CORS mode).
writeFileSync("dist/_headers", ["/a/*", "  Access-Control-Allow-Origin: *", `  Cache-Control: ${IMMUTABLE_CACHE}`, ""].join("\n"));
