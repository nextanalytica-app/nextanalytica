import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { eeBuild } from "../ee.mjs";
import { MANGLE } from "../mangle.mjs";
import { FILES } from "../served.mjs";
import { CONFIG_FIELDS } from "../src/config-check";
import { WIRE_KEYS } from "../src/wire-check";
import { SLOW_MS } from "../../../vitest.shared";
import { createTracker, invalid, type Env } from "../src";

function env(consent: boolean | null = true) {
  const sent: { k: string; e: { t: string; [k: string]: unknown }[] }[] = [];
  let t = 1_000_000;
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const e: Env & { c: boolean | null; tick(ms: number): void } = {
    c: consent, now: () => t, tick: (ms) => { t += ms; }, random: () => Math.random().toString(36).slice(2), consent: () => e.c,
    send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem(),
  };
  return { e, sent };
}

/** build.mjs, run once for the tests that read dist, whichever of them runs first. */
let builtOnce = false;
const build = () => { if (!builtOnce) execFileSync("node", ["build.mjs"], { cwd: new URL("..", import.meta.url) }); builtOnce = true; };

describe("the tracker", async () => {
  const step = await eeBuild();

  it("carries the app's release in the context, as rl", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { release: "v42" });
    t.pageview("/", "", undefined, "desktop");
    t.flush();
    expect((sent[0] as unknown as { c: { rl?: string } }).c.rl).toBe("v42");
    const { e: e2, sent: s2 } = env();
    const t2 = createTracker("sk_northwind", e2);
    t2.pageview("/", "", undefined, "desktop");
    t2.flush();
    expect((s2[0] as unknown as { c: object }).c).not.toHaveProperty("rl");
  });

  it("a failed request is an error event with ek request: method, scrubbed path, status; at most 5 per page view", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.pageview("/cart", "", undefined, "desktop");
    t.request("/cart", "post", "/api/checkout", 500);
    t.request("/cart", "GET", "/api/items", undefined);
    t.request("/cart", "GET", "/api/users/42?email=a@b.c", 503);
    for (let i = 0; i < 5; i++) t.request("/cart", "GET", `/api/x${i}`, 500);
    t.flush();
    const errs = sent[0]!.e.filter((x) => x.t === "error");
    expect(errs).toHaveLength(5);
    expect(errs[0]).toMatchObject({ ek: "request", p: "/cart", err: "POST /api/checkout → 500" });
    expect(errs[1]).toMatchObject({ err: "GET /api/items → network error" });
    expect(errs[2]).toMatchObject({ err: "GET /api/users/42 → 503" });
    expect(JSON.stringify(errs)).not.toContain("a@b.c");
    // a new page view starts the count again
    t.pageview("/next", "", undefined, "desktop");
    t.request("/next", "GET", "/api/y", 500);
    t.flush();
    expect(sent[1]!.e.filter((x) => x.t === "error")).toHaveLength(1);
  });

  it("sends nothing before consent, everything after; a no drops the queue", () => {
    const { e, sent } = env(null);
    const t = createTracker("sk_northwind", e);
    t.pageview("/", "", undefined, "desktop");
    t.flush();
    expect(sent).toHaveLength(0);
    e.c = true; t.flush();
    expect(sent[0]!.e[0]).toMatchObject({ t: "pageview", p: "/" });
    const { e: e2, sent: s2 } = env(false);
    const t2 = createTracker("sk_northwind", e2);
    t2.pageview("/", "", undefined, "desktop"); t2.flush();
    expect(t2.queued()).toBe(0);
    expect(s2).toHaveLength(0);
  });

  it("batches at 50, and starts a new session after 30 idle minutes", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    for (let i = 0; i < 50; i++) t.click("/", "outbound", { host: "github.com" });
    expect(sent).toHaveLength(1);
    const sid = sent.at(-1)!.e[0]!.sid;
    e.tick(31 * 60 * 1000); t.click("/", "download", { ext: "PDF" }); t.flush();
    expect(sent.at(-1)!.e[0]).toMatchObject({ t: "click", n: "download", fx: "pdf" });
    expect(sent.at(-1)!.e[0]!.sid).not.toBe(sid);
  });

  it("never reads what people type: a form's steps carry its id and the field's name, never a value", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e);
    t.form("/signup", "start", "signup"); t.form("/signup", "field", "signup", "email"); t.form("/signup", "submit", "signup"); t.flush();
    expect(sent[0]!.e.map((x) => [x.n, x.fi, x.fl])).toEqual([["start", "signup", undefined], ["field", "signup", "email"], ["submit", "signup", undefined]]);
    expect(JSON.stringify(sent)).not.toMatch(/@/);
  });

  it("says when a script drives the browser (navigator.webdriver), and nothing otherwise", () => {
    const run = (automated?: boolean) => {
      const { e, sent } = env(true);
      const t = createTracker("sk_northwind", e, { au: automated });
      t.pageview("/", "", undefined, "desktop"); t.flush();
      return (sent[0] as unknown as { c: Record<string, unknown> }).c;
    };
    expect(run(true).au).toBe(1);
    expect(run(false)).not.toHaveProperty("au");
    expect(invalid({ k: "sk_northwind", c: { au: 1 }, e: [{ t: "pageview", ts: 1, sid: "s", vid: "v", p: "/" }] })).toBeNull();
  });

  it("the edge's check refuses what isn't a batch of ours", () => {
    expect(invalid({ k: "sk_northwind", e: [{ t: "pageview", ts: 1, sid: "s", vid: "v", p: "/" }] })).toBeNull();
    expect(invalid({ k: "nope", e: [] })).toMatch(/key/);
    expect(invalid({ k: "sk_northwind", e: [{ t: "hack", ts: 1, sid: "s", vid: "v", p: "/" }] })).toMatch(/event/);
    expect(invalid({ k: "sk_northwind", e: Array(51).fill({ t: "click", ts: 1, sid: "s", vid: "v", p: "/" }) })).toMatch(/events/);
    // The old schema's kinds are gone; a form always names its step.
    for (const t of ["scroll", "purchase", "exposure", "page_version", "goal"]) expect(invalid({ k: "sk_northwind", e: [{ t, ts: 1, sid: "s", vid: "v", p: "/" }] })).toMatch(/event/);
    expect(invalid({ k: "sk_northwind", e: [{ t: "form", ts: 1, sid: "s", vid: "v", p: "/", n: "typed" }] })).toMatch(/step/);
  });

  it("every served file is within packages/tracker/budget.json, measured on dist/z", () => {
    build();
    const budget = JSON.parse(readFileSync(new URL("../budget.json", import.meta.url), "utf8")) as Record<string, { raw?: number; gzip?: number; br?: number }>;
    const manifest = JSON.parse(readFileSync(new URL("../dist/manifest.json", import.meta.url), "utf8")) as Record<string, { name: string; lazy?: boolean }>;
    for (const [f, b] of Object.entries(budget)) {
      const z = manifest[f]?.lazy ? manifest[f].name : f; // a lazy file is served from its copy only
      if (b.raw !== undefined) expect(readFileSync(new URL(`../dist/${f}`, import.meta.url)).length, `${f} raw`).toBeLessThanOrEqual(b.raw);
      if (b.gzip !== undefined) expect(statSync(new URL(`../dist/z/${z}.gz`, import.meta.url)).size, `${f} gzip`).toBeLessThanOrEqual(b.gzip);
      if (b.br !== undefined) expect(statSync(new URL(`../dist/z/${z}.br`, import.meta.url)).size, `${f} br`).toBeLessThanOrEqual(b.br);
    }
  }, SLOW_MS);

  it("every .br and .gz in dist/z decodes to its file byte for byte", () => {
    build();
    const dist = (p: string) => new URL(`../dist/${p}`, import.meta.url);
    const manifest = JSON.parse(readFileSync(dist("manifest.json"), "utf8")) as Record<string, { name: string; lazy?: boolean }>;
    // the aliases and their copies; a lazy file (the survey and its languages) has its copy only
    const rels = Object.entries(manifest).flatMap(([f, x]) => (x.lazy ? [x.name] : [f, x.name]));
    expect(Object.values(manifest).filter((x) => !x.lazy)).toHaveLength(FILES.length);
    for (const rel of rels) {
      const raw = readFileSync(dist(rel));
      expect(brotliDecompressSync(readFileSync(dist(`z/${rel}.br`))).equals(raw), `${rel}.br`).toBe(true);
      expect(gunzipSync(readFileSync(dist(`z/${rel}.gz`))).equals(raw), `${rel}.gz`).toBe(true);
    }
  }, SLOW_MS);

  it("what loads only when asked stays out of t.js, and t.js loads it only by content, checked", () => {
    build();
    const dist = (f: string) => readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8");
    const tag = dist("t.js"), manifest = JSON.parse(dist("manifest.json")) as Record<string, { sri: string; name: string }>;
    // The extension's code isn't in the script every page loads.
    for (const marker of ["CookiebotOnConsentReady", "layout-shift", "goalOk"]) expect(tag).not.toContain(marker);
    // Nor anything of the old schema's behaviour units.
    for (const marker of ["IntersectionObserver", "MutationObserver", "data-na-block"]) expect(tag).not.toContain(marker);
    // The sub-script by its SHA-384, from an immutable name made of it; never the moving /x.js.
    for (const f of ["x.js"]) {
      const { sri, name } = manifest[f]!;
      expect(tag).toContain(sri);
      expect(dist(name)).toBe(dist(f));
      expect(`sha384-${createHash("sha384").update(dist(name)).digest("base64")}`).toBe(sri);
    }
    expect(tag).not.toMatch(/"\/x\.js"/);
    expect(tag).toContain("integrity");
    expect(dist("_headers")).toMatch(/\/a\/\*\n {2}Access-Control-Allow-Origin: \*\n {2}Cache-Control: public, max-age=31536000, immutable/);
    // No sink that could run text as code, in either of them.
    for (const f of ["t.js", "x.js"]) expect(dist(f)).not.toMatch(/\beval\(|new Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it.runIf(!step)("a build without the survey's step: no lazy file, and t.js can't load or ask", () => {
    build();
    const dist = (f: string) => readFileSync(new URL(`../dist/${f}`, import.meta.url), "utf8");
    const manifest = JSON.parse(dist("manifest.json")) as Record<string, { lazy?: boolean }>;
    expect(Object.keys(manifest)).toEqual(["t.js", "x.js", "v.js", "s.js"]);
    for (const marker of ["__naQ", "heard_from"]) expect(dist("t.js"), marker).not.toContain(marker);
    expect(dist("t.js").match(/sha384-/g)).toHaveLength(2); // x.js and v.js
  }, SLOW_MS);

  it("the built files keep every public name, and MANGLE takes none of them", () => {
    build();
    const tag = readFileSync(new URL("../dist/t.js", import.meta.url), "utf8");
    const src = readFileSync(new URL("../src/browser.ts", import.meta.url), "utf8");
    const api = [...(/type Api = \{([\s\S]*?)\n\};/.exec(src)![1]!).matchAll(/^\s+(\w+)\(/gm)].map((m) => m[1]!);
    expect(api).toHaveLength(7);
    for (const name of ["nextanalytica", ...api, "__q", "__naExt", "__naV", "data-na-event", "data-na-status"]) expect(tag, name).toContain(name);
    const dataset = [...src.matchAll(/dataset\.(\w+)|\bd\.(\w+)/g)].map((m) => (m[1] ?? m[2])!);
    const line = [...(/LineAttrs = \{([^}]*)\}/.exec(readFileSync(new URL("../src/config.ts", import.meta.url), "utf8"))![1]!).matchAll(/(\w+)\?:/g)].map((m) => m[1]!);
    const taken = new Set([...Object.keys(CONFIG_FIELDS), ...WIRE_KEYS.event, ...WIRE_KEYS.context, ...api, ...dataset, ...line]);
    for (const name of MANGLE) {
      expect(name.length, name).toBeGreaterThanOrEqual(4);
      expect(taken.has(name), name).toBe(false);
    }
  }, SLOW_MS);
});
