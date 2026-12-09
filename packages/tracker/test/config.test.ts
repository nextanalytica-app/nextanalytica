import { describe, expect, it } from "vitest";
import { bannerConsent, clickGoals, CONFIG_LIMITS, effective, goalOk, type Goal } from "../src/config";
import { checkConfig, CONFIG } from "../src/config-check";
import { startExt } from "../src/ext-entry";

/**
 * The remote config in the script: what the browser takes from `GET /c`, how it meets the line's own
 * attributes, the goals without code, the banner's consent, and the edge's schema of the same contract.
 */
const LINE = { cookieless: "" }; // the one line every project pastes: data-cookieless

describe("the config as the script takes it", () => {
  it("without a config the line's attributes decide, as before: back-compat and fail-safe", () => {
    // the line as the product hands it out (no attribute) counts cookieless: a site without a banner still counts
    expect(effective({})).toEqual({ ck: true, vt: 10, g: [], cmp: false, off: [] });
    expect(effective({ cookieless: "off" }).ck).toBe(false);
    expect(effective({ cookieless: "off" }, { ck: true }).ck).toBe(false); // Settings never switch on what the line switched off
    expect(effective({ cookieless: "", vitals: "all" }))
      .toEqual({ ck: true, vt: 100, g: [], cmp: false, off: [] });
    for (const junk of [null, undefined, 0, "", "x", [], [1], true]) expect(effective(LINE, junk)).toEqual(effective(LINE));
  });

  it("switches on from Settings what the line never said: every page's vitals", () => {
    const e = effective(LINE, { ck: true, vt: 100, g: [{ n: "signup", u: "/thanks" }], cmp: true });
    expect(e).toEqual({ ck: true, vt: 100, g: [{ n: "signup", u: "/thanks" }], cmp: true, off: [] });
  });

  it("an attribute wins for what it says, except where the config is the more private", () => {
    // Cookieless counting needs both: Settings' "Cookie" (wait for consent) holds even though the line says cookieless.
    expect(effective(LINE, { ck: false }).ck).toBe(false);
    expect(effective({}, { ck: true }).ck).toBe(true);
    // The line's own vitals still win.
    expect(effective({ vitals: "all" }, { vt: 0 }).vt).toBe(100);
  });

  it("never reads the retired keys sq, nr and fz; the edge's check keeps them", () => {
    const e = effective(LINE, { sq: ["q"], nr: false, fz: false });
    expect(e.off).toEqual([]);
    expect(e).not.toHaveProperty("sq");
  });

  it("checkConfig keeps the retired keys", () => {
    const old = { sq: ["q"], nr: false, fz: false };
    expect(checkConfig(old)).toEqual(old);
  });

  it("drops a field of the wrong type or size", () => {
    expect(effective(LINE, { vt: 101, cmp: "yes", ck: "no" })).toMatchObject({ vt: 10, cmp: false, ck: true });
  });
});

describe("goals without code", () => {
  it("takes a page rule or a selector, one of the two, with a name, a value and a currency", () => {
    for (const g of [{ n: "signup", u: "/thank-you" }, { n: "order", u: "/order/*", v: 49.9, c: "EUR" }, { n: "buy", s: "button.buy" }, { n: "demo", s: "#demo > a, a[data-goal=\"demo\"]" }, { n: "x", s: "main [data-cta]" }])
      expect(goalOk(g)).toBe(true);
    for (const g of [{ n: "Sign Up", u: "/x" }, { n: "a", u: "/x", s: "a" }, { n: "a" }, { n: "a", u: "x" }, { n: "a", u: "/x?y=1" }, { n: "a", u: "/a*b" },
      { n: "a", u: "/x", v: -1 }, { n: "a", u: "/x", c: "usd" }, null, "a", 1])
      expect(goalOk(g)).toBe(false);
  });

  it("refuses selectors that could read a field or spell out a value: pseudo-classes, partial matches, [value]", () => {
    for (const s of ["input:checked", "form:has(input)", "input:placeholder-shown", "[value]", "input[value=\"a\"]", "[data-email^=\"a\"]", "[data-x*=b]", "a[href$=pdf]", "*|a", "a\\:b", "<img src=x>", "javascript:alert(1)", "a{color:red}", ",", " ", "#"])
      expect(goalOk({ n: "a", s }), s).toBe(false);
    expect(goalOk({ n: "a", s: "a".repeat(CONFIG_LIMITS.selector + 1) })).toBe(false);
  });

  it("a click counts for the nearest element a selector names, never inside a field, and a bad selector counts nothing", () => {
    type Fake = { tag: string; parent: Fake | null; closest(sel: string): Fake | null; matches(sel: string): boolean };
    const el = (tag: string, parent: Fake | null = null): Fake => ({
      tag, parent,
      closest(sel) { if (sel === "!!") throw new SyntaxError("bad"); return sel.split(",").some((x) => x.trim() === this.tag) ? this : this.parent ? this.parent.closest(sel) : null; },
      matches(sel) { return sel.startsWith("input:not") && this.tag === "input"; },
    });
    const button = el("button.buy", el("main"));
    const goals: Goal[] = [{ n: "buy", s: "button.buy" }, { n: "page", u: "/x" }, { n: "main", s: "main" }, { n: "bad", s: "!!" }];
    expect(clickGoals(button, goals).map((g) => g.n)).toEqual(["buy", "main"]);
    expect(clickGoals(el("input", el("button.buy")), [{ n: "x", s: "input" }]).map((g) => g.n)).toEqual([]);
    expect(clickGoals(null, goals)).toEqual([]);
  });
});

describe("consent from the website's banner", () => {
  const args = (...a: unknown[]) => (function () { return arguments; } as (...x: unknown[]) => IArguments)(...a);
  it("reads Google Consent Mode's last analytics_storage, Cookiebot once answered, OneTrust's analytics group", () => {
    expect(bannerConsent({})).toBeUndefined();
    expect(bannerConsent({ dataLayer: [args("consent", "default", { analytics_storage: "denied" })] })).toBe(false);
    expect(bannerConsent({ dataLayer: [args("consent", "default", { analytics_storage: "denied" }), { event: "x" }, args("consent", "update", { ad_storage: "granted" }), args("consent", "update", { analytics_storage: "granted" })] })).toBe(true);
    expect(bannerConsent({ dataLayer: [["consent", "update", { analytics_storage: "maybe" }]] })).toBeUndefined();
    expect(bannerConsent({ Cookiebot: { hasResponse: false, consent: { statistics: true } } })).toBeUndefined();
    expect(bannerConsent({ Cookiebot: { hasResponse: true, consent: { statistics: true } } })).toBe(true);
    expect(bannerConsent({ Cookiebot: { hasResponse: true, consent: { statistics: false } } })).toBe(false);
    expect(bannerConsent({ OneTrust: {}, OnetrustActiveGroups: ",C0001,C0002," })).toBe(true);
    expect(bannerConsent({ OneTrust: {}, OnetrustActiveGroups: ",C0001," })).toBe(false);
    expect(bannerConsent({ OnetrustActiveGroups: ",C0002," })).toBeUndefined(); // a stray global, not OneTrust's
    const hostile = Object.defineProperty({}, "dataLayer", { get() { throw new Error("no"); } });
    expect(bannerConsent(hostile)).toBeUndefined();
  });
});

describe("the extension (x.js)", () => {
  function fakeWindow(search = "") {
    const on: Record<string, ((e: unknown) => void)[]> = {};
    return {
      w: { location: { search }, addEventListener: (t: string, f: (e: unknown) => void) => { (on[t] ??= []).push(f); }, setInterval: () => 0,
        document: { visibilityState: "visible" }, performance: { getEntriesByType: () => [] }, PerformanceObserver: class { observe() { throw new Error("unsupported"); } } } as never,
      fire: (t: string, e: unknown = {}) => on[t]?.forEach((f) => f(e)),
      on,
    };
  }
  it("page goals on each page view, click goals on clicks, malformed goals dropped", () => {
    const f = fakeWindow("?q=blue+shoes"), got: string[] = [];
    let path = "/thank-you";
    const view = startExt({ e: { g: [{ n: "signup", u: "/thank-you" }, { n: "bad", u: "nope" }, { n: "buy", s: "button" }], cmp: false }, v: false, path: () => path,
      track: (n, _p, o) => got.push(`goal:${n}:${o.value ?? ""}`), order: () => got.push("order"), vitals: () => got.push("vitals"), consent: () => got.push("consent") }, f.w);
    expect(got).toEqual(["goal:signup:"]); // no site search in v1
    path = "/other"; view();
    expect(got).toHaveLength(1); // no goal on another page
    f.fire("click", { target: { closest: (s: string) => (s === "button" ? { matches: () => false } : null) } });
    expect(got.at(-1)).toBe("goal:buy:");
    expect(f.on.CookiebotOnConsentReady).toBeUndefined();
  });

  it("reads the banner only when the project asked, and says what it read", () => {
    const f = fakeWindow(), said: boolean[] = [];
    (f.w as unknown as Record<string, unknown>).Cookiebot = { hasResponse: true, consent: { statistics: true } };
    startExt({ e: { g: [], cmp: true }, v: false, path: () => "/", track: () => undefined, order: () => undefined, vitals: () => undefined, consent: (on) => said.push(on) }, f.w);
    expect(said).toEqual([true]);
    (f.w as unknown as { Cookiebot: { consent: { statistics: boolean } } }).Cookiebot.consent.statistics = false;
    f.fire("CookiebotOnConsentReady");
    expect(said).toEqual([true, false]);
  });
});

describe("the config's schema at the edge and in the API", () => {
  const full = { ck: false, vt: 100, sq: ["q"], g: [{ n: "signup", u: "/thanks", v: 10, c: "USD" }, { n: "buy", s: "button.buy" }], cmp: true };
  it("passes a well-formed config whole, and the strict schema agrees", () => {
    expect(checkConfig(full)).toEqual(full);
    expect(CONFIG.safeParse(full).success).toBe(true);
    expect(CONFIG.safeParse({ ...full, script: "x" }).success).toBe(false);
  });

  it("field by field: an unknown key or a bad field is dropped, a bad goal alone, the rest still served", () => {
    expect(checkConfig({ ...full, endpoint: "https://evil.example", html: "<b>", g: [...full.g, { n: "x", s: "input:checked" }, { n: "y", u: "javascript:alert(1)" }, "<script>"] })).toEqual(full);
    expect(checkConfig({ ck: "false", vt: 200, sq: ["\"><script>"], cmp: 1 })).toEqual({});
    for (const junk of [null, "x", [], 1]) expect(checkConfig(junk)).toEqual({});
  });

  it("can never carry code or markup: every string has a narrow grammar, and the worst case stays under 8 KB", () => {
    for (const bad of ["<script>alert(1)</script>", "javascript:alert(1)", "\" onload=\"x", "</style>", "a{}", "url(x)", "data:text/html,x"]) {
      expect(checkConfig({ sq: [bad] }).sq).toBeUndefined();
      expect(checkConfig({ g: [{ n: "a", s: bad }, { n: "b", u: bad }] }).g).toEqual([]);
    }
    const sel = ("[data-a=\"" + "x".repeat(10) + "\"]").repeat(8).slice(0, CONFIG_LIMITS.selector);
    const worst = { ck: false, vt: 100, cmp: false, sq: Array(5).fill("p".repeat(40)),
      g: Array.from({ length: 20 }, (_, i) => ({ n: `${i}`.padEnd(40, "g"), s: sel.length <= CONFIG_LIMITS.selector && goalOk({ n: "a", s: sel }) ? sel : "a".repeat(120), v: 123456789.12345679, c: "USD" })) };
    const c = checkConfig(worst);
    expect(c.g).toHaveLength(20);
    expect(JSON.stringify(c).length).toBeLessThanOrEqual(CONFIG_LIMITS.bytes);
  });
});
