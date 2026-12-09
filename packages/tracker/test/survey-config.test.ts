import { describe, expect, it } from "vitest";
import { CONFIG_LIMITS, effective, surveyFor } from "../src/config";
import { checkConfig, CONFIG } from "../src/config-check";
import { createTracker, type Env } from "../src";

/**
 * The post-conversion survey's triggers (config `sv`): which events of the page are a conversion the project counts,
 * each named by its conversion's key, as t.js looks them up. Data only: compared, never run.
 */
const SV: [string, string][] = [["o", "purchase"], ["e:signup_completed", "signup"], ["f:contact", "lead"], ["u:/thanks", "demo"], ["u:/thanks/", "demo"], ["u:/welcome/*", "trial"]];

describe("the survey's triggers in the browser", () => {
  it("an order, a custom event or click of the name, a form sent, a page (a trailing * a prefix) name their conversion", () => {
    expect(surveyFor(SV, { t: "order", p: "/checkout" })).toBe("purchase");
    expect(surveyFor(SV, { t: "custom", n: "signup_completed", p: "/" })).toBe("signup");
    expect(surveyFor(SV, { t: "click", n: "signup_completed", p: "/" })).toBe("signup");
    expect(surveyFor(SV, { t: "form", n: "submit", fi: "contact", p: "/" })).toBe("lead");
    expect(surveyFor(SV, { t: "pageview", p: "/thanks" })).toBe("demo");
    expect(surveyFor(SV, { t: "pageview", p: "/thanks/" })).toBe("demo");
    expect(surveyFor(SV, { t: "pageview", p: "/welcome/pro" })).toBe("trial");
  });

  it("nothing else: a plain visit, another page, a form only started, another event, a leave or an error", () => {
    for (const e of [{ t: "pageview", p: "/" }, { t: "pageview", p: "/thanks/more" }, { t: "form", n: "start", fi: "contact", p: "/" }, { t: "form", n: "field", fi: "contact", p: "/" },
      { t: "custom", n: "signup", p: "/" }, { t: "leave", p: "/thanks" }, { t: "error", p: "/" }, { t: "vital", p: "/" }])
      expect(surveyFor(SV, e)).toBeUndefined();
    expect(surveyFor(undefined, { t: "order", p: "/" })).toBeUndefined();
    expect(surveyFor([], { t: "order", p: "/" })).toBeUndefined();
  });

  it("a malformed entry never throws: it matches nothing", () => {
    for (const junk of [[null], [1], ["o"], [{}], [[]], "o", { o: 1 }]) expect(surveyFor(junk as never, { t: "order", p: "/" })).toBeUndefined();
  });

  it("effective passes sv on as the config gives it, only an array", () => {
    expect(effective({}, { sv: SV }).sv).toEqual(SV);
    expect(effective({}, { sv: "o" }).sv).toBeUndefined();
    expect(effective({}).sv).toBeUndefined();
  });
});

describe("the survey's triggers at the edge and in the API", () => {
  it("passes well-formed pairs, and the strict schema agrees", () => {
    expect(checkConfig({ sv: SV })).toEqual({ sv: SV });
    expect(CONFIG.safeParse({ sv: SV }).success).toBe(true);
  });

  it("drops a malformed pair alone: no * outside a page rule, a page rule without a query, a key as conversions are named", () => {
    const bad = [["e:sign*", "a"], ["f:", "a"], ["u:thanks", "a"], ["u:/a?b=1", "a"], ["u:/a*b", "a"], ["x:/a", "a"], ["o", "Not A Key"], ["o", ""], ["o"], "o", null, ["o", "a", "b"], ["e:<script>", 1]];
    expect(checkConfig({ sv: [...SV, ...bad] })).toEqual({ sv: SV });
    expect(checkConfig({ sv: "o" })).toEqual({});
  });

  it("at most 40 pairs, and a full list stays under 8 KB", () => {
    const many = Array.from({ length: 60 }, (_, i) => [`u:/${"p".repeat(110)}${i}*`, `${"k".repeat(38)}${String(i).padStart(2, "0")}`]);
    const c = checkConfig({ sv: many });
    expect(c.sv).toHaveLength(40);
    expect(JSON.stringify(c).length).toBeLessThanOrEqual(CONFIG_LIMITS.bytes);
  });
});

describe("the core's hook for each event", () => {
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const env = (consent: boolean | null) => {
    const seen: { t: string; [k: string]: unknown }[] = [];
    let c = consent;
    const e: Env = { now: () => 1_000_000, random: () => Math.random().toString(36).slice(2), consent: () => c, send: () => undefined, store: mem(), persist: mem(), on: (x) => seen.push(x as never) };
    return { e, seen, yes: () => { c = true; } };
  };

  it("hears every event the page makes once, when it happens, with what names it", () => {
    const { e, seen } = env(true);
    const t = createTracker("sk_northwind", e);
    t.pageview("/thanks", "", undefined, "desktop");
    t.order("/thanks", { ref: "A-10492", value: 49, currency: "EUR" });
    t.track("/thanks", "signup_completed");
    t.form("/thanks", "submit", "contact");
    expect(seen.map((x) => [x.t, x.p, x.n, x.fi, x.rf])).toEqual([["pageview", "/thanks", undefined, undefined, undefined], ["order", "/thanks", undefined, undefined, "A-10492"],
      ["custom", "/thanks", "signup_completed", undefined, undefined], ["form", "/thanks", "submit", "contact", undefined]]);
  });

  it("a no forgets when the survey asked, in the tab and on the device, with every other key", () => {
    const { e } = env(true);
    const t = createTracker("sk_northwind", e);
    e.store.set("na_q", "1"); e.persist.set("na_q", "1");
    const no = { ...e, consent: () => false };
    createTracker("sk_northwind", no).flush();
    expect(e.store.get("na_q")).toBeNull();
    expect(e.persist.get("na_q")).toBeNull();
    t.flush();
  });

  it("an event held until a yes is heard when it happens, never again when it's sent", () => {
    const { e, seen, yes } = env(null);
    const t = createTracker("sk_northwind", e);
    t.order("/thanks", { ref: "A-1" });
    expect(seen).toHaveLength(1);
    yes();
    t.flush();
    expect(seen).toHaveLength(1);
  });
});
