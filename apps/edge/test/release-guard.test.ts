import { createHash } from "node:crypto";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { release } from "../../../packages/tracker/release.mjs";
import { checkLive, verifyLocal, verifyReleaseDir } from "../../../scripts/bundle-check.mjs";
import { decide } from "../../../scripts/edge-deploy-guard.mjs";

/**
 * Delivery: the tracker reaches customers' pages only from the release workflow, from a tag, whose push is the
 * owner's approval; what is live is checked against what was released.
 */
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
/** A dist as build.mjs leaves it (the aliases, their content-named `a/` copies and its manifest), released. */
function built() {
  const d = mkdtempSync(join(tmpdir(), "edge-release-"));
  dirs.push(d);
  mkdirSync(join(d, "a"));
  mkdirSync(join(d, "z/a"), { recursive: true });
  const pins: Record<string, { sri: string; name: string }> = {};
  for (const f of ["t.js", "x.js", "v.js", "s.js"]) {
    const c = `/*${f}*/`, sri = `sha384-${createHash("sha384").update(c).digest("base64")}`;
    const name = `a/${sri.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
    writeFileSync(join(d, f), c);
    writeFileSync(join(d, name), c);
    for (const rel of [f, name]) {
      writeFileSync(join(d, "z", `${rel}.br`), brotliCompressSync(c));
      writeFileSync(join(d, "z", `${rel}.gz`), gzipSync(c, { level: 9 }));
    }
    pins[f] = { sri, name };
  }
  writeFileSync(join(d, "manifest.json"), JSON.stringify(pins));
  return { d, m: release(d, { tag: "edge-v1.2.0", commit: "abc" }) };
}
const ci = { GITHUB_ACTIONS: "true", GITHUB_WORKFLOW_REF: "acme/nextanalytica/.github/workflows/edge-release.yml@refs/tags/edge-v1.2.0", GITHUB_REF: "refs/tags/edge-v1.2.0" };

describe("the deploy guard: no hand deploys of the tracker", () => {
  it("lets the release workflow deploy a tag whose files match the manifest", () => {
    const { d } = built();
    expect(decide(ci, d)).toEqual({ ok: true, warn: "" });
  });

  it("refuses a laptop, another workflow, a branch, and a tag that isn't an edge release", () => {
    const { d } = built();
    expect(decide({}, d)).toMatchObject({ ok: false, why: expect.stringMatching(/edge-release workflow/) });
    expect(decide({ ...ci, GITHUB_WORKFLOW_REF: "acme/nextanalytica/.github/workflows/ci.yml@refs/heads/main" }, d).ok).toBe(false);
    expect(decide({ ...ci, GITHUB_REF: "refs/heads/main" }, d).ok).toBe(false);
    expect(decide({ ...ci, GITHUB_REF: "refs/tags/v1.2.0" }, d).ok).toBe(false);
    // A fork's workflow of the same name runs in another repository: the workflow ref must be this repository's.
    expect(decide({ ...ci, GITHUB_REPOSITORY: "acme/nextanalytica", GITHUB_WORKFLOW_REF: "mallory/nextanalytica/.github/workflows/edge-release.yml@refs/tags/edge-v1.2.0" }, d).ok).toBe(false);
  });

  it("refuses files that don't match the manifest, or no manifest, even in the workflow", () => {
    const { d } = built();
    writeFileSync(join(d, "t.js"), "/*changed after the release*/");
    expect(decide(ci, d)).toMatchObject({ ok: false, why: expect.stringMatching(/t\.js/) });
    const bare = mkdtempSync(join(tmpdir(), "edge-release-"));
    dirs.push(bare);
    expect(decide(ci, bare)).toMatchObject({ ok: false, why: expect.stringMatching(/manifest/) });
  });

  it("an emergency deploy by hand goes with the override, loudly, and still only with matching files", () => {
    const { d } = built();
    expect(decide({ EDGE_EMERGENCY_DEPLOY: "yes-i-know" }, d)).toEqual({ ok: true, warn: expect.stringMatching(/EMERGENCY/) });
    expect(decide({ EDGE_EMERGENCY_DEPLOY: "yes" }, d).ok).toBe(false);
    writeFileSync(join(d, "x.js"), "x");
    expect(decide({ EDGE_EMERGENCY_DEPLOY: "yes-i-know" }, d).ok).toBe(false);
  });
});

describe("the files against their manifest", () => {
  it("a built dist matches its manifest, aliases and immutable copies alike", () => {
    const { d, m } = built();
    expect(verifyLocal(d, m)).toEqual([]);
    writeFileSync(join(d, m.files["x.js"]!.path), "tampered");
    expect(verifyLocal(d, m)).toEqual([expect.objectContaining({ path: m.files["x.js"]!.path })]);
  });

  it("a lazy file (the survey, a language) is checked by its copy only: it has no alias, here or live", async () => {
    const { d, m } = built();
    const c = "window.__naQL&&__naQL({})", sri = `sha384-${createHash("sha384").update(c).digest("base64")}`;
    const path = `/a/${sri.slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;
    writeFileSync(join(d, path), c);
    writeFileSync(join(d, `z${path}.br`), brotliCompressSync(c));
    writeFileSync(join(d, `z${path}.gz`), gzipSync(c, { level: 9 }));
    const withLazy = { ...m, files: { ...m.files, "q/en.js": { path, integrity: sri, size: c.length, gzip: 0, br: 0, lazy: true } } };
    expect(verifyLocal(d, withLazy)).toEqual([]);
    expect(verifyReleaseDir(d, withLazy, { onlyListed: true })).toEqual([]);
    const asked: string[] = [];
    await checkLive("https://t.example", withLazy, async (u) => { asked.push(String(u)); return new Response("x"); });
    expect(asked.some((u) => u.endsWith("/q/en.js"))).toBe(false);
    expect(asked.filter((u) => u.endsWith(path))).toHaveLength(3); // br, gzip, identity
  });

  it("a manifest that lists no files (a build manifest, not yet released) fails instead of passing", async () => {
    const { d } = built();
    const m = JSON.parse(readFileSync(join(d, "manifest.json"), "utf8"));
    delete m.files;
    expect(() => verifyLocal(d, m)).toThrow(/lists no files/);
    expect(() => verifyReleaseDir(d, m)).toThrow(/lists no files/);
    await expect(checkLive("https://t.example", m, async () => new Response("x"))).rejects.toThrow(/lists no files/);
  });

  it("an earlier release carried into dist is checked against its own manifest only", () => {
    const { d, m } = built();
    expect(verifyReleaseDir(d, m)).toEqual([]);
    expect(verifyReleaseDir(d, { ...m, id: "0123456789ab", files: Object.fromEntries(Object.entries(m.files).map(([f, x]) => [f, { ...x, path: `/a/earlier-${f}` }])) }))
      .toHaveLength(4); // not there (t.js, x.js, v.js, s.js)
  });

  describe("ci/edge-release/carried-release-assets-self-verified: an earlier release's asset is not its own root of trust", () => {
    const sri = (c: string) => `sha384-${createHash("sha384").update(c).digest("base64")}`;
    const address = (c: string) => `/a/${sri(c).slice(7, 39).replace(/\//g, "_").replace(/\+/g, "-")}.js`;

    it("an unchanged earlier release passes, only-listed included", () => {
      const { d, m } = built();
      expect(verifyReleaseDir(d, m, { onlyListed: true })).toEqual([]);
    });

    it("a copy replaced together with its manifest entry is refused: its name is no longer its content's", () => {
      const { d, m } = built();
      const path = m.files["x.js"]!.path;
      writeFileSync(join(d, path), "evil()");
      const forged = { ...m, files: { ...m.files, "x.js": { ...m.files["x.js"]!, integrity: sri("evil()") } } };
      // its z/ copies, still the released bytes, no longer match the forged entry either
      expect(verifyReleaseDir(d, forged).map((x) => x.path)).toEqual([path, `/z${path}.br`, `/z${path}.gz`]);
    });

    it("a file the manifest doesn't list is refused", () => {
      const { d, m } = built();
      writeFileSync(join(d, "a", "extra.js"), "evil()");
      expect(verifyReleaseDir(d, m, { onlyListed: true })).toEqual([expect.objectContaining({ path: "/a/extra.js", got: "not in the manifest" })]);
    });

    it("a listed name that is a link is refused, whatever it points at", () => {
      const { d, m } = built();
      const outside = mkdtempSync(join(tmpdir(), "edge-release-outside-"));
      dirs.push(outside);
      writeFileSync(join(outside, "secret"), "token=marker");
      const path = address("token=marker");
      symlinkSync(join(outside, "secret"), join(d, path));
      const listed = { ...m, files: { ...m.files, "leak.js": { path, integrity: sri("token=marker"), size: 12, gzip: 0, br: 0 } } };
      expect(verifyReleaseDir(d, listed, { onlyListed: true })).toEqual([expect.objectContaining({ path, got: "not a regular file" })]);
    });

    it("a name outside /a/ is refused before anything is read", () => {
      const { d, m } = built();
      const listed = { ...m, files: { ...m.files, "x.js": { ...m.files["x.js"]!, path: "/../../../etc/hosts" } } };
      expect(verifyReleaseDir(d, listed)).toEqual([expect.objectContaining({ path: "/../../../etc/hosts", got: "not an immutable name" })]);
    });
  });

  it("a compressed copy that doesn't decode to its file is refused", () => {
    const { d, m } = built();
    expect(verifyLocal(d, m)).toEqual([]);
    writeFileSync(join(d, "z/x.js.br"), "wrong bytes");
    expect(verifyLocal(d, m)).toEqual([expect.objectContaining({ path: "/z/x.js.br" })]);
    writeFileSync(join(d, "z/x.js.br"), brotliCompressSync("/*x.js*/"));
    rmSync(join(d, "z/v.js.gz"));
    expect(verifyLocal(d, m)).toEqual([expect.objectContaining({ path: "/z/v.js.gz", got: "missing" })]);
  });

  /** A fake fetch as Node's is: it decodes the body it got, so `served` holds decoded bytes and the encoding sent. */
  function edge(m: ReturnType<typeof built>["m"], d: string) {
    const served = new Map<string, Uint8Array>(), sentAs = new Map<string, string>();
    for (const [f, x] of Object.entries(m.files)) { served.set(`/${f}`, readFileSync(join(d, f))); served.set(x.path, readFileSync(join(d, f))); }
    const asked: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      const enc = new Headers(init?.headers).get("accept-encoding") ?? "";
      const path = new URL(url).pathname;
      asked.push(`${url} ${enc}`);
      const b = served.get(`${path} ${enc}`) ?? served.get(path);
      const sent = sentAs.get(`${path} ${enc}`) ?? enc;
      return b ? new Response(b, { headers: sent === "identity" ? {} : { "content-encoding": sent } }) : new Response("nope", { status: 404 });
    }) as unknown as typeof fetch;
    return { served, sentAs, asked, f };
  }

  it("the live check fetches every alias and immutable copy and names each that differs or is missing", async () => {
    const { d, m } = built();
    const { served, asked, f } = edge(m, d);
    expect(await checkLive("https://t.example.com/", m, f)).toEqual([]);
    expect(asked.every((u) => u.startsWith("https://t.example.com/"))).toBe(true);
    served.set("/t.js", new TextEncoder().encode("evil()"));
    served.delete(m.files["x.js"]!.path);
    const bad = await checkLive("https://t.example.com", m, f);
    expect(bad.filter((b) => !/\((br|gzip)\)$/.test(b.path)).map((b) => b.path).sort()).toEqual(["/t.js", m.files["x.js"]!.path].sort());
    expect(bad.find((b) => b.path === "/t.js")!.got).toMatch(/^sha384-/);
    expect(bad.find((b) => b.path === m.files["x.js"]!.path)!.got).toBe("HTTP 404");
  });

  it("the live check asks for br, gzip and identity, and names an encoding whose bytes differ", async () => {
    const { d, m } = built();
    const { served, asked, f } = edge(m, d);
    expect(await checkLive("https://t.example.com", m, f)).toEqual([]);
    for (const enc of ["br", "gzip", "identity"]) expect(asked.filter((u) => u.endsWith(` ${enc}`))).toHaveLength(8); // four files, alias and immutable copy
    // e.g. a body compressed twice: decoded once, it isn't the file
    served.set("/t.js br", brotliCompressSync("/*t.js*/"));
    expect(await checkLive("https://t.example.com", m, f)).toEqual([expect.objectContaining({ path: "/t.js (br)", alias: true })]);
  });

  it("names a file served as gzip when br was asked", async () => {
    const { d, m } = built();
    const { sentAs, f } = edge(m, d);
    const path = m.files["x.js"]!.path;
    sentAs.set(`${path} br`, "gzip");
    expect(await checkLive("https://t.example.com", m, f)).toEqual([expect.objectContaining({ path: `${path} (br)`, got: expect.stringMatching(/gzip/), alias: false })]);
  });

  it("an earlier release's compressed copies are checked when it has them, and may be absent", () => {
    const { d, m } = built();
    expect(verifyReleaseDir(d, m, { onlyListed: true })).toEqual([]);
    const path = m.files["x.js"]!.path;
    writeFileSync(join(d, `z${path}.gz`), "wrong bytes");
    expect(verifyReleaseDir(d, m)).toEqual([expect.objectContaining({ path: `/z${path}.gz`, got: "doesn't decode" })]);
    rmSync(join(d, "z"), { recursive: true });
    expect(verifyReleaseDir(d, m, { onlyListed: true })).toEqual([]);
  });
});
