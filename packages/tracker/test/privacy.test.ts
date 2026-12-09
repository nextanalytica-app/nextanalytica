import { describe, expect, it } from "vitest";
import { createTracker, type Env, type WireBatch } from "../src";
import { scrub, scrubUrl } from "../src/scrub";

/**
 * Personal data and secrets out of what the tracker sends: one scrub for every text an event carries.
 */
describe("scrub", () => {
  it("keeps an ad id behind `ad_` (utm_content={{ad.id}} template); a bare long number is scrubbed", () => {
    expect(scrub("ad_120210123456789012")).toBe("ad_120210123456789012");
    expect(scrub("120210123456789012")).toBe("[number]");
  });

  it("replaces emails, tokens, JWTs, UUIDs and card-like numbers", () => {
    expect(scrub("Reset password for john@example.com")).toBe("Reset password for [email]");
    expect(scrub("/unsubscribe/jane.doe%40mail.co.uk")).toBe("/unsubscribe/[email]");
    expect(scrub("/password/reset/9f86d081884c7d659a2feaa0c55ad015")).toBe("/password/reset/[token]");
    expect(scrub("/invite/3fa85f64-5717-4562-b3fc-2c963f66afa6/accept")).toBe("/invite/[token]/accept");
    expect(scrub("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c")).toBe("Bearer [token]");
    expect(scrub("/c/pay/cs_live_a1B2c3D4e5F6g7H8i9J0kLmN")).toBe("/c/pay/cs_live_[token]");
    expect(scrub("card 4242 4242 4242 4242 ok")).toBe("card [number] ok");
    expect(scrub("IBAN DE89 3704 0044 0532 0130 00")).toBe("IBAN DE89 [number]");
  });

  it("keeps words, slugs, short ids and ordinary numbers, so paths still group into pages", () => {
    for (const s of ["/blog/how-to-grow-your-store-in-2025", "/product/1234", "/order/98765/status", "Internationalization guide", "Pricing – Northwind", "/a/b_c-d", "Call +44 20 7946 0958"])
      expect(scrub(s)).toBe(s);
  });

  it("scrubUrl is idempotent", () => {
    for (const x of ["/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", "/u/john@example.com", "/call/+380671234567", "/c/4111 1111 1111 1111", "/p/550e8400-e29b-41d4-a716-446655440000"])
      expect(scrubUrl(scrubUrl(x)), x).toBe(scrubUrl(x));
  });

  it("a page view's path and referrer and the visit's context carry cleaned values", () => {
    const sent: WireBatch[] = [];
    let n = 0;
    const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
    const env: Env = { now: () => 1_800_000_000_000, random: () => `id${++n}`, consent: () => true, send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem() };
    const t = createTracker("sk_northwind", env);
    t.pageview("/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", "https://ex.com/u/john@example.com", undefined, "desktop");
    t.flush();
    expect(sent[0]!.e[0]).toMatchObject({ p: "/reset/[token]" });
    expect(sent[0]!.e[0]!.r).toContain("[email]");
    expect(sent[0]!.c!.sr).toContain("[email]");
  });

  it("the tracker scrubs every text of an event and of the visit's context before it's queued", () => {
    const sent: WireBatch[] = [];
    let n = 0;
    const mem = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
    const env: Env = { now: () => 1_800_000_000_000, random: () => `id${++n}`, consent: () => true, send: (b) => sent.push(JSON.parse(b)), store: mem(), persist: mem() };
    const t = createTracker("sk_northwind", env);
    t.pageview("/password/reset/9f86d081884c7d659a2feaa0c55ad015", "https://mail.example/inbox/john@example.com", { s: "news", tm: "jane@example.com" }, "desktop", { title: "Reset password for john@example.com" });
    t.click("/account/cs_live_a1B2c3D4e5F6g7H8i9J0kLmN", "outbound", { host: "checkout.stripe.com" });
    t.error("/account", "Failed for john@example.com with 4242424242424242", "/u/john@example.com/app.js:1:2");
    t.form("/x", "field", "form-for-john@example.com", "Your email, john@example.com");
    t.flush();
    const text = JSON.stringify(sent);
    for (const secret of ["john@example.com", "jane@example.com", "9f86d081884c7d659a2feaa0", "cs_live_a1B2c3D4", "4242424242424242"]) expect(text).not.toContain(secret);
    expect(sent[0]!.c).toMatchObject({ sr: "https://mail.example/inbox/[email]", su: { s: "news", tm: "[email]" } });
    expect(sent[0]!.e[0]).toMatchObject({ p: "/password/reset/[token]", ti: "Reset password for [email]" });
  });
});

/** Nothing on the device before a yes, and a no clears what a yes made (§7.18). */
describe("device storage follows consent", () => {
  const SESSION = ["na_sid", "na_last", "na_ctx", "na_sq"], DEVICE = ["na_id"];
  function rig(consent: boolean | null, opts: { cookieless?: boolean } = {}) {
    const sent: WireBatch[] = [];
    let n = 0, now = 1_800_000_000_000;
    const mem = () => { const m = new Map<string, string>(); return { m, get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
    const store = mem(), persist = mem();
    const env: Env & { c: boolean | null } = { c: consent, now: () => now, random: () => `id${++n}`, consent: () => env.c, send: (b) => sent.push(JSON.parse(b)), store, persist };
    const t = createTracker("sk_northwind", env, opts);
    const keys = () => [...store.m.keys(), ...persist.m.keys()].filter((k) => k.startsWith("na_"));
    return { env, t, sent, store, persist, keys, tick: (ms: number) => { now += ms; } };
  }

  it("holds events in memory while the answer is open: no na_ key in either store, nothing sent", () => {
    const r = rig(null);
    r.t.pageview("/", "", undefined, "desktop");
    r.t.click("/", "outbound", { host: "github.com" });
    r.t.leave("/", 1000, 30);
    r.t.identify("/", "customer-1");
    r.t.flush();
    expect(r.keys()).toEqual([]);
    expect(r.sent).toHaveLength(0);
  });

  it("a yes sends all held events in one batch and one session, with their own times, and makes the first-party id then", () => {
    const r = rig(null);
    r.t.pageview("/a", "", undefined, "desktop");
    r.tick(4000);
    r.t.click("/a", "mailto");
    r.tick(4000);
    r.t.pageview("/b", "", undefined, "desktop");
    const first = 1_800_000_000_000;
    r.env.c = true; r.t.flush();
    expect(r.sent).toHaveLength(1);
    const e = r.sent[0]!.e;
    expect(e.map((x) => x.t)).toEqual(["pageview", "click", "pageview"]);
    expect(new Set(e.map((x) => x.sid)).size).toBe(1);
    expect(e.map((x) => x.ts)).toEqual([first, first + 4000, first + 8000]);
    expect(e.filter((x) => x.t === "pageview").map((x) => x.sq)).toEqual([1, 2]);
    expect(r.sent[0]!.c).toMatchObject({ ss: first, cs: "granted" });
    expect(r.persist.get("na_id")).toBe(e[0]!.vid);
    expect(r.persist.get("na_id")).not.toBe(e[0]!.sid);
    expect(e.every((x) => x.di === r.persist.get("na_id"))).toBe(true);
  });

  it("a no after a yes removes every na_ key from both stores and empties the queue", () => {
    const r = rig(true);
    r.t.pageview("/", "", undefined, "desktop");
    expect(r.keys().sort()).toEqual([...SESSION, ...DEVICE].sort());
    r.env.c = false; r.t.flush();
    expect(r.keys()).toEqual([]);
    expect(r.t.queued()).toBe(0);
  });

  it("a no while the answer was open drops what was held", () => {
    const r = rig(null);
    r.t.pageview("/", "", undefined, "desktop");
    r.env.c = false; r.t.flush();
    r.env.c = true; r.t.flush();
    expect(r.sent).toHaveLength(0);
    expect(r.keys()).toEqual([]);
  });

  it("yes, no, yes: the second visitor id is a new one", () => {
    const r = rig(true);
    r.t.pageview("/", "", undefined, "desktop"); r.t.flush();
    const one = r.sent[0]!.e[0]!;
    r.env.c = false; r.t.flush();
    r.env.c = true;
    r.t.pageview("/", "", undefined, "desktop"); r.t.flush();
    const two = r.sent[1]!.e[0]!;
    expect(two.vid).not.toBe(one.vid);
    expect(two.sid).not.toBe(one.sid);
  });

  it("cookieless mode still sends at once and keeps its session in the tab only: no first-party id, no distinct id", () => {
    const r = rig(null, { cookieless: true });
    r.t.pageview("/", "", undefined, "desktop");
    r.t.identify("/", "customer-1", { plan: "team" });
    r.t.group("/", "company", "acme.com");
    r.t.setPersonProperties("/", { plan: "team" });
    r.t.flush();
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.e.map((x) => x.t)).toEqual(["pageview"]);
    expect(r.sent[0]!.e[0]!.di).toBeUndefined();
    expect(r.sent[0]!.e[0]!.vid).toBe(r.sent[0]!.e[0]!.sid);
    expect(r.sent[0]!.c).toMatchObject({ cs: "none" });
    expect(r.sent[0]!.c!.g).toBeUndefined();
    expect(r.persist.m.size).toBe(0);
    expect(r.store.get("na_sid")).toBeTruthy();
  });

  it("after a no nothing is written in any mode, cookieless included, and nothing is sent", () => {
    const r = rig(true, { cookieless: true });
    r.t.pageview("/", "", undefined, "desktop");
    r.env.c = false; r.t.flush();
    for (const p of ["/a", "/b", "/c"]) { r.t.click(p, "tel"); expect(r.keys()).toEqual([]); }
    r.t.flush();
    expect(r.keys()).toEqual([]);
    expect(r.sent).toHaveLength(0);
  });

  it("Global Privacy Control clears keys left by an earlier visit at start and they never come back", () => {
    const r = rig(false);
    r.store.set("na_sid", "old"); r.store.set("na_ctx", "{}"); r.persist.set("na_id", "oldv"); r.persist.set("na_uid", "customer-1"); r.persist.set("na_g", "{}");
    const again = createTracker("sk_northwind", r.env);
    expect(r.keys()).toEqual([]);
    for (const p of ["/a", "/b", "/c"]) { again.pageview(p, "", undefined, "desktop"); expect(r.keys()).toEqual([]); }
    again.flush();
    expect(r.keys()).toEqual([]);
    expect(r.sent).toHaveLength(0);
  });

  it("a session opened at the yes starts at the first held event's time", () => {
    const r = rig(null);
    const T = 1_800_000_000_000;
    r.t.pageview("/a", "", undefined, "desktop");
    r.tick(10 * 60 * 1000);
    r.t.click("/a", "outbound", { host: "x.com" });
    r.env.c = true; r.t.flush();
    expect(r.sent[0]!.c!.ss).toBe(T);
    expect(r.sent[0]!.e.map((x) => x.ts)).toEqual([T, T + 600_000]);
  });
});

/** §7.18: the first-party id, identify, group, person properties and reset. */
describe("identity after consent", () => {
  function rig() {
    const sent: WireBatch[] = [];
    let n = 0;
    const mem = () => { const m = new Map<string, string>(); return { m, get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), del: (k: string) => void m.delete(k) }; };
    const persist = mem(), store = mem();
    const env: Env = { now: () => 1_800_000_000_000 + n, random: () => `id${++n}`, consent: () => true, send: (b) => sent.push(JSON.parse(b)), store, persist };
    return { t: createTracker("sk_northwind", env), sent, persist, events: () => sent.flatMap((b) => b.e) };
  }

  it("a random first-party id is the distinct id until identify names the user; identify links the two", () => {
    const r = rig();
    r.t.pageview("/", "", undefined, "desktop");
    const naId = r.persist.get("na_id")!;
    expect(naId).toBeTruthy();
    r.t.identify("/", "customer-881", { email: "ann@example.com", plan: "team" });
    r.t.track("/", "signed_in");
    r.t.flush();
    const [pv, id, after] = r.events();
    expect(pv).toMatchObject({ vid: naId, di: naId });
    expect(id).toMatchObject({ t: "identify", di: "customer-881", ai: naId, pp: { email: "ann@example.com", plan: "team" } });
    expect(after).toMatchObject({ t: "custom", n: "signed_in", vid: naId, di: "customer-881" });
    // The same user again without properties is nothing new.
    r.t.identify("/", "customer-881"); r.t.flush();
    expect(r.events()).toHaveLength(3);
  });

  it("another user id without reset links nothing: two people on one device are never merged", () => {
    const r = rig();
    r.t.identify("/", "ann"); r.t.identify("/", "bob"); r.t.flush();
    const [a, b] = r.events();
    expect(a!.ai).toBe(r.persist.get("na_id"));
    expect(b).toMatchObject({ t: "identify", di: "bob" });
    expect(b!.ai).toBeUndefined();
  });

  it("group: the event names the group, and every later batch carries the person's groups", () => {
    const r = rig();
    r.t.group("/", "company", "acme.com", { name: "Acme", seats: 12 });
    r.t.setPersonProperties("/", { role: "admin" });
    r.t.flush();
    expect(r.events()[0]).toMatchObject({ t: "group", gt: "company", gk: "acme.com", gp: { name: "Acme", seats: "12" } });
    expect(r.events()[1]).toMatchObject({ t: "set", pp: { role: "admin" } });
    expect(r.sent[0]!.c!.g).toEqual({ company: "acme.com" });
  });

  it("reset: a new first-party id, no user id, no groups, a new visit", () => {
    const r = rig();
    r.t.pageview("/", "", undefined, "desktop");
    r.t.identify("/", "ann");
    r.t.group("/", "company", "acme.com");
    const before = r.persist.get("na_id");
    r.t.reset();
    r.t.pageview("/", "", undefined, "desktop"); r.t.flush();
    const last = r.sent.at(-1)!;
    expect(last.e[0]!.vid).not.toBe(before);
    expect(last.e[0]!.di).toBe(last.e[0]!.vid);
    expect(last.e[0]!.sid).not.toBe(r.sent[0]!.e[0]!.sid);
    expect(last.c!.g).toBeUndefined();
    expect(r.persist.get("na_uid")).toBeNull();
  });
});
