import { describe, expect, it } from "vitest";
import { createTracker, type Env } from "../src";
import { effective, OFF_KEYS, trim } from "../src/config";
import { checkConfig } from "../src/config-check";

/**
 * Settings' tracking switches reach the script: outbound clicks, JavaScript errors, clicks and forms, sources and
 * campaigns, the project's own events. Each arrives in the remote config as false when it's off, and the script takes
 * what's off out of every batch as it leaves, even what was queued first. (Failed requests are errors now, so the errors
 * switch takes them out; rage and dead clicks are no longer measured. `nr` and `fz` are still read from older configs and
 * change nothing.)
 */
function env() {
  const sent: { c: Record<string, unknown>; e: Record<string, unknown>[] }[] = [];
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const e: Env = { now: () => 1_000_000, random: () => Math.random().toString(36).slice(2), consent: () => true, send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem() };
  return { e, sent };
}

describe("tracking switches in the script", () => {
  it("a switch is off only when the config says false; absent, everything stays on as before", () => {
    expect(effective({ cookieless: "" }, {}).off).toEqual([]);
    expect(effective({ cookieless: "" }, { ob: true, er: 0 }).off).toEqual([]);
    expect(effective({ cookieless: "" }, Object.fromEntries(OFF_KEYS.map((k) => [k, false]))).off).toEqual(["ob", "er", "cl", "cp", "ce", "dl"]);
    expect([...OFF_KEYS]).toEqual(["ob", "er", "cl", "cp", "ce", "dl"]);
  });

  it("the edge keeps the switches as booleans and drops anything else", () => {
    expect(checkConfig({ ob: false, er: false, nr: false, cl: false, fz: false, cp: false, ce: false, dl: false })).toEqual({ ob: false, er: false, nr: false, cl: false, fz: false, cp: false, ce: false, dl: false });
    expect(checkConfig({ dl: "off" })).toEqual({});
    expect(checkConfig({ ob: "no", ce: 0 })).toEqual({});
  });

  it("each switch takes its own events out, and nothing else", () => {
    const off = (k: string, e: Record<string, unknown>) => trim(e, [k]);
    expect(off("ob", { t: "click", n: "outbound", th: "x.com" })).toBeUndefined();
    expect(off("ob", { t: "click", n: "download", fx: "pdf" })).toEqual({ t: "click", n: "download", fx: "pdf" });
    expect(off("er", { t: "error", err: "boom" })).toBeUndefined();
    expect(off("er", { t: "error", ek: "request", err: "GET /api/a → 500" })).toBeUndefined(); // failed requests go with errors
    expect(off("nr", { t: "error", ek: "request", err: "GET /api/a → 500" })).toEqual({ t: "error", ek: "request", err: "GET /api/a → 500" });
    expect(off("ce", { t: "custom", n: "signup" })).toBeUndefined();
    expect(off("ce", { t: "order", rf: "1" })).toEqual({ t: "order", rf: "1" });
    for (const t of ["click", "form"]) expect(off("cl", { t })).toBeUndefined();
    for (const k of ["nr", "fz"]) expect(off(k, { t: "click", n: "tel" })).toEqual({ t: "click", n: "tel" });
    expect(off("cp", { t: "pageview", r: "https://google.com/", u: { s: "x" }, p: "/" })).toEqual({ t: "pageview", p: "/" });
    expect(trim({ sr: "https://google.com/", su: { s: "x" }, ck: "gclid", cv: "abc", ss: 1 }, ["cp"], true)).toEqual({ ss: 1 });
    expect(trim({ t: "error", err: "x" }, [])).toEqual({ t: "error", err: "x" });
  });

  it("what was queued before the settings came follows them when it leaves", () => {
    const { e, sent } = env();
    const o = { off: [] as string[] };
    const t = createTracker("sk_x", e, o);
    t.pageview("/", "https://news.example/", { s: "newsletter" }, "desktop");
    t.click("/", "outbound", { host: "partner.com" });
    t.error("/", "boom");
    t.click("/", "download", { ext: "pdf" });
    o.off = ["ob", "er", "cp"];
    t.flush();
    const events = sent.flatMap((b) => b.e);
    expect(events.map((x) => x.t)).toEqual(["pageview", "click"]);
    expect(events[0]!.r).toBeUndefined();
    expect(sent.every((b) => b.c.sr === undefined && b.c.su === undefined)).toBe(true);
  });

  it("hold: a page counted cookieless forgets the tab's keys and holds; a yes sends what was held", () => {
    const { e, sent } = env();
    let yes: boolean | null = null;
    e.consent = () => yes;
    const t = createTracker("sk_x", e, { cookieless: true });
    t.pageview("/", "", undefined, "desktop");
    t.flush();
    expect(sent.flatMap((b) => b.e).map((x) => x.t)).toEqual(["pageview"]);
    t.hold();
    for (const k of ["na_sid", "na_ctx", "na_sq"]) expect(e.store.get(k), k).toBeNull();
    t.click("/", "tel");
    t.flush();
    expect(sent).toHaveLength(1);
    expect(e.store.get("na_sid")).toBeNull();
    yes = true;
    t.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]!.e.map((x) => x.t)).toEqual(["click"]);
    expect(sent[1]!.c.cs).toBe("granted");
  });
});
