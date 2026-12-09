import { describe, expect, it } from "vitest";
import { createTracker, type Env } from "../src";
import { checkBatch, WIRE_KEYS } from "../src/wire-check";

function env() {
  const sent: { k: string; c: Record<string, unknown>; e: Record<string, unknown>[] }[] = [];
  const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
  const e: Env = { now: () => 1_000_000, random: () => Math.random().toString(36).slice(2), consent: () => true, send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem() };
  return { e, sent };
}
const APP = { id: "com.example.shop", pl: "ios", v: "1.4.0", b: "57" } as const;
const ev = { t: "pageview", ts: 1, sid: "s", vid: "v", p: "/" };
const batch = (ap: unknown, extra: object = {}) => ({ k: "sk_northwind", c: { lg: "en", ap }, e: [{ ...ev, ...extra }] });

describe("the app context", () => {
  it("the context carries ap when an app is set, and the release is version+build", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { app: APP });
    t.pageview("/", "", undefined, "mobile");
    t.flush();
    expect(sent[0]!.c.ap).toEqual(APP);
    expect(sent[0]!.c.rl).toBe("1.4.0+57");
  });
  it("the release uses only the parts present, and none that isn't a label", () => {
    for (const [app, rl] of [[{ id: "a.b", pl: "android", v: "2.0" }, "2.0"], [{ id: "a.b", pl: "android", b: "9" }, "9"], [{ id: "a.b", pl: "android" }, undefined], [{ id: "a.b", pl: "android", v: "1 0" }, undefined]] as const) {
      const { e, sent } = env();
      const t = createTracker("sk_northwind", e, { app });
      t.pageview("/", "", undefined, "mobile");
      t.flush();
      expect(sent[0]!.c.rl).toBe(rl);
    }
  });
  it("an explicit release wins", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { app: APP, release: "abc123" });
    t.pageview("/", "", undefined, "mobile");
    t.flush();
    expect(sent[0]!.c.rl).toBe("abc123");
  });
  it("a browser batch has no ap", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { release: "v1" });
    t.pageview("/", "", undefined, "desktop");
    t.flush();
    expect(sent[0]!.c).not.toHaveProperty("ap");
  });
  it("the wire check keeps a valid ap, with every field", () => {
    const ap = { ...APP, os: "iOS", osv: "17.4", dm: "iPhone15,2", dev: true };
    const r = checkBatch(batch(ap));
    expect(r.ok && r.batch.c?.ap).toEqual(ap);
  });
  it("the wire check drops an invalid ap and keeps the batch", () => {
    for (const ap of [{ ...APP, pl: "web" }, { ...APP, id: "a b" }, { ...APP, id: "" }, { ...APP, v: "x".repeat(41) }, { ...APP, dev: "yes" }, "ios", { pl: "ios" }]) {
      const r = checkBatch(batch(ap));
      expect(r.ok).toBe(true);
      expect(r.ok && r.batch.c?.ap).toBeUndefined();
      expect(r.ok && r.batch.c?.lg).toBe("en");
    }
  });
  it("st is accepted up to 4096 and the batch over it is refused, as err's is", () => {
    const ok = checkBatch(batch(undefined, { t: "error", st: "x".repeat(4096) }));
    expect(ok.ok && ok.batch.e[0]!.st).toHaveLength(4096);
    expect(checkBatch(batch(undefined, { t: "error", st: "x".repeat(4097) })).ok).toBe(false);
  });
  it("scrubbing can't push st or err over their wire limits: the batch still passes the check", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, { app: APP });
    // "a@b.co " (7 characters) becomes "[email] " (8): the scrubber lengthens it
    const lengthens = "a@b.co ".repeat(Math.ceil(4096 / 7)).slice(0, 4096);
    t.error("/", "a@b.co ".repeat(100), "file.js", lengthens);
    t.flush();
    const ev = sent[0]!.e[0]!;
    expect((ev.st as string).length).toBeLessThanOrEqual(4096);
    expect(ev.st).toContain("[email]");
    expect((ev.err as string).length).toBeLessThanOrEqual(500);
    expect(checkBatch(sent[0]).ok).toBe(true);
  });
  it("scrubbing can't push a web batch's path, title, referrer or form texts over their wire limits", () => {
    const { e, sent } = env();
    const t = createTracker("sk_northwind", e, {});
    // each "a@b.co " (7 characters) becomes "[email] " (8)
    const grows = (n: number) => "a@b.co ".repeat(Math.ceil(n / 7)).slice(0, n);
    t.pageview(`/${grows(2047)}`, `https://shop.example/${grows(2020)}`, undefined, "desktop", { title: grows(120) });
    t.form("/", "submit", grows(60), grows(100));
    t.flush();
    const [view, form] = sent[0]!.e;
    expect(view!.p).toContain("[email]");
    expect((view!.p as string).length).toBeLessThanOrEqual(2048);
    expect((view!.r as string).length).toBeLessThanOrEqual(2048);
    expect((form!.fl as string).length).toBeLessThanOrEqual(100);
    expect(checkBatch(sent[0]).ok).toBe(true);
  });
  it("the wire keys list ap and st", () => {
    expect(WIRE_KEYS.context).toContain("ap");
    expect(WIRE_KEYS.event).toContain("st");
  });
});
