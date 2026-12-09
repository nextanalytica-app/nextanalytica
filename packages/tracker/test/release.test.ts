import { createHash } from "node:crypto";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FILES, headersFor, release } from "../release.mjs";

/**
 * The release manifest over build.mjs's immutable copies: every built file's `/a/<hash>.js` copy is
 * checked against the file, and the manifest gives each its path and SHA-384 (what a customer puts in `integrity=`),
 * with the release's id, tag and commit; `_headers` holds the cache rules Cloudflare's static assets read: a year for
 * the immutable copies, five minutes for the moving aliases.
 */
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sri = (b: Buffer | string) => `sha384-${createHash("sha384").update(b).digest("base64")}`;
/** A dist as build.mjs leaves it: the aliases, their `a/` copies and its manifest (build.mjs's naming rule). */
function built(files: Record<string, string> = { "t.js": "console.log('t')", "x.js": "console.log('x')", "v.js": "console.log('v')", "s.js": "console.log('s')" }) {
  const d = mkdtempSync(join(tmpdir(), "tracker-release-"));
  dirs.push(d);
  mkdirSync(join(d, "a"));
  mkdirSync(join(d, "z/a"), { recursive: true });
  const m: Record<string, { sri: string; name: string }> = {};
  for (const [n, c] of Object.entries(files)) {
    writeFileSync(join(d, n), c);
    const s = sri(c), name = `a/${s.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
    writeFileSync(join(d, name), c);
    for (const rel of [n, name]) {
      writeFileSync(join(d, "z", `${rel}.br`), brotliCompressSync(c));
      writeFileSync(join(d, "z", `${rel}.gz`), gzipSync(c, { level: 9 }));
    }
    m[n] = { sri: s, name };
  }
  writeFileSync(join(d, "manifest.json"), JSON.stringify(m));
  return d;
}

describe("the tracker's release manifest", () => {
  it("names each file's immutable copy, and the manifest's integrity is the bytes'", () => {
    const d = built();
    const m = release(d, { commit: "abc123", tag: "edge-v1.0.0" });
    expect(m.id).toMatch(/^[0-9a-f]{12}$/);
    expect(m).toMatchObject({ tag: "edge-v1.0.0", commit: "abc123" });
    for (const f of FILES) {
      const bytes = readFileSync(join(d, f));
      expect(m.files[f]).toEqual({ path: expect.stringMatching(/^\/a\/[\w-]{32}\.js$/), integrity: sri(bytes), size: bytes.length, gzip: statSync(join(d, `z/${f}.gz`)).size, br: statSync(join(d, `z/${f}.br`)).size });
      expect(readFileSync(join(d, m.files[f]!.path))).toEqual(bytes);
    }
    expect(JSON.parse(readFileSync(join(d, "manifest.json"), "utf8"))).toEqual(m);
    // Run again over its own manifest: the same release.
    expect(release(d, { commit: "abc123", tag: "edge-v1.0.0" })).toEqual(m);
  });

  it("lists each file's gzip and Brotli sizes, read from dist/z", () => {
    const d = built();
    const m = release(d, {});
    expect(m.files["t.js"]!.gzip).toBe(statSync(join(d, "z/t.js.gz")).size);
    expect(m.files["t.js"]!.br).toBe(statSync(join(d, "z/t.js.br")).size);
  });

  it("refuses to release without the compressed copies", () => {
    const d = built();
    rmSync(join(d, "z/t.js.br"));
    expect(() => release(d, {})).toThrow(/z\/t\.js\.br missing/);
  });

  it("the same files give the same id and the same manifest; one changed byte gives another id", () => {
    const a = release(built(), { commit: "c", tag: "t" });
    const b = release(built(), { commit: "c", tag: "t" });
    expect(b).toEqual(a);
    const c = release(built({ "t.js": "console.log('t!')", "x.js": "console.log('x')", "v.js": "console.log('v')", "s.js": "console.log('s')" }), { commit: "c", tag: "t" });
    expect(c.id).not.toBe(a.id);
  });

  it("refuses to release without every built file, without the build's manifest, or with a copy that isn't its file", () => {
    expect(() => release(built({ "t.js": "x" }), {})).toThrow(/x\.js/);
    const bare = built();
    rmSync(join(bare, "manifest.json"));
    expect(() => release(bare, {})).toThrow(/manifest/);
    const d = built();
    writeFileSync(join(d, "x.js"), "changed after the build");
    expect(() => release(d, {})).toThrow(/x\.js/);
  });

  it("lists a lazy file (the survey and its languages) by its copy only: no alias, its integrity and sizes, marked lazy", () => {
    const d = built();
    const words = "window.__naQL&&__naQL({})", s = sri(words), name = `a/${s.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
    writeFileSync(join(d, name), words);
    writeFileSync(join(d, "z", `${name}.br`), brotliCompressSync(words));
    writeFileSync(join(d, "z", `${name}.gz`), gzipSync(words, { level: 9 }));
    const m0 = JSON.parse(readFileSync(join(d, "manifest.json"), "utf8"));
    writeFileSync(join(d, "manifest.json"), JSON.stringify({ ...m0, "q/en.js": { sri: s, name, lazy: true } }));
    const m = release(d, {});
    expect(m.files["q/en.js"]).toEqual({ path: `/${name}`, integrity: s, size: words.length, gzip: statSync(join(d, `z/${name}.gz`)).size, br: statSync(join(d, `z/${name}.br`)).size, lazy: true });
    // run again over its own manifest: the same release, and a changed lazy file is another release
    expect(release(d, {})).toEqual(m);
    writeFileSync(join(d, name), "changed");
    expect(() => release(d, {})).toThrow(/q\/en\.js/);
  });

  it("writes Cloudflare's _headers: a year and immutable for /a/*, five minutes for the aliases, CORS on every file", () => {
    const d = built();
    release(d, {});
    const h = readFileSync(join(d, "_headers"), "utf8");
    expect(h).toBe(headersFor());
    expect(h).toMatch(/^\/a\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m);
    for (const f of FILES) expect(h).toMatch(new RegExp(`^/${f.replace(".", "\\.")}\\n {2}Cache-Control: public, max-age=300$`, "m"));
    expect(h).toMatch(/^\/\*\n {2}Access-Control-Allow-Origin: \*\n {2}X-Content-Type-Options: nosniff$/m);
    // Cloudflare joins a header set by two rules with a comma: Cache-Control and CORS each come from one rule per path.
    const rules = h.split(/\n(?=\/)/);
    expect(rules.filter((r) => r.includes("Cache-Control")).map((r) => r.split("\n")[0])).toEqual(["/a/*", "/t.js", "/x.js", "/v.js", "/s.js", "/manifest.json"]);
    expect(rules.filter((r) => r.includes("Access-Control-Allow-Origin")).map((r) => r.split("\n")[0])).toEqual(["/*"]);
    expect(existsSync(join(d, "_headers"))).toBe(true);
  });
});
