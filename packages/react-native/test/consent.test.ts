import { describe, expect, it, vi } from "vitest";
import { launch, settle } from "./harness";

const KEY = "na_TestKey1234";
const P = "@nextanalytica/";

describe("consent and what is kept on the phone", () => {
  it("before consent nothing is persisted", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    a.sdk.track("signup");
    a.sdk.identify("user-1");
    await a.background();
    expect(a.sent).toHaveLength(1);
    const { c, e } = a.sent[0]!.batch;
    expect(c.cs).toBe("none");
    expect(e.map((x) => x.t)).toEqual(["pageview", "custom"]);
    // The visitor is the session: no id of its own, no distinct id.
    expect(e[0]!.vid).toBe(e[0]!.sid);
    expect(e[0]).not.toHaveProperty("di");
    expect(a.storage!.setItem).not.toHaveBeenCalled();
    expect(a.storage!.removeItem).not.toHaveBeenCalled();
    expect(a.kept!.size).toBe(0);
  });

  it("after consent the device id and queue persist", async () => {
    const a = await launch({ offline: true });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Home");
    await a.background();
    const id = a.kept!.get(`${P}na_id`);
    expect(id).toMatch(/^[\w-]{8,64}$/);
    // the answer itself is the app's to keep: it says it again at every launch
    expect(a.kept!.has(`${P}na_cs`)).toBe(false);
    // The batch couldn't leave: it waits on the phone for the next launch.
    const waiting = JSON.parse(a.kept!.get(`${P}na_q`)!) as string[];
    expect(waiting).toHaveLength(1);
    expect(JSON.parse(waiting[0]!).e[0]).toMatchObject({ t: "pageview", p: "/Home", vid: id });

    // The next launch: the waiting batch is read back and goes. Until the app says yes again the visit is counted
    // without the id; after the yes the id kept earlier is the visitor's again.
    const b = await launch({ storage: a.kept });
    b.sdk.init(KEY);
    await settle();
    expect(b.sent).toHaveLength(1);
    expect(b.sent[0]!.batch.e[0]!.vid).toBe(id);
    expect(b.kept!.has(`${P}na_q`)).toBe(false);
    b.sdk.screen("Cart");
    await b.background();
    expect(b.sent[1]!.batch.c.cs).toBe("none");
    expect(b.sent[1]!.batch.e[0]!.vid).not.toBe(id);
    b.sdk.consent("granted");
    b.sdk.screen("Home");
    await b.background();
    expect(b.sent[2]!.batch.c.cs).toBe("granted");
    expect(b.sent[2]!.batch.e[0]).toMatchObject({ p: "/Home", vid: id, di: id });
  });

  it("an answer given before the phone is read keeps the id kept earlier", async () => {
    const kept = new Map([[`${P}na_id`, "kept-id-123456"]]);
    const a = await launch({ storage: kept });
    // init, consent and a screen in the same tick, before AsyncStorage has answered
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Home");
    await a.background();
    expect(a.events()[0]).toMatchObject({ t: "pageview", vid: "kept-id-123456" });
  });

  it("identify and reset called before the phone is read are kept, in order", async () => {
    const a = await launch({ storage: new Map([[`${P}na_id`, "kept-id-123456"]]) });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.identify("user_8412", { plan: "team" });
    a.sdk.screen("Home");
    await a.background();
    expect(a.events().map((e) => e.t)).toEqual(["identify", "pageview"]);
    expect(a.events()[0]).toMatchObject({ vid: "kept-id-123456", di: "user_8412", ai: "kept-id-123456", pp: { plan: "team" } });

    const b = await launch({ storage: new Map([[`${P}na_id`, "kept-id-123456"], [`${P}na_uid`, "user_8412"]]) });
    b.sdk.init(KEY);
    b.sdk.consent("granted");
    b.sdk.reset();
    b.sdk.screen("Home");
    await b.background();
    // signed out before the phone was read: the next person on it is someone new
    expect(b.events()[0]!.vid).not.toBe("kept-id-123456");
    expect(b.events()[0]!.di).not.toBe("user_8412");
  });

  it("a batch the network never answers is tried again after 15 seconds, and stays on the phone meanwhile", async () => {
    const a = await launch({ offline: "hang" });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Home");
    await a.background();
    const fetch = globalThis.fetch as unknown as { mock: { calls: [string, { signal?: AbortSignal }][] } };
    expect(fetch.mock.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(fetch.mock.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetch.mock.calls[0]![1].signal?.aborted).toBe(true);
    expect(JSON.parse(a.kept!.get(`${P}na_q`)!)).toHaveLength(1);
    await a.background();
    expect(fetch.mock.calls).toHaveLength(2);
  });

  it("events made while the phone is read keep the time they were made", async () => {
    const a = await launch({ slowRead: 2000 });
    a.sdk.init(KEY);
    const t0 = Date.now();
    a.sdk.screen("Home");
    await vi.advanceTimersByTimeAsync(2000);
    await a.background();
    expect(a.events()[0]).toMatchObject({ t: "pageview", ts: t0 });
  });

  it("without a yes, batches an earlier launch kept leave the phone as soon as one is sent", async () => {
    const old = (n: number) => JSON.stringify({ k: KEY, c: {}, e: [{ t: "pageview", ts: n, sid: "s", vid: "s", p: `/old${n}` }] });
    const kept = new Map([[`${P}na_q`, JSON.stringify([old(1), old(2)])]]);
    // the first goes, the second meets no network
    const a = await launch({ storage: kept, answers: [204, "fail"] });
    a.sdk.init(KEY);
    await settle();
    expect(a.events().map((e) => e.p)).toEqual(["/old1"]);
    // removed (a removal needs no yes); nothing written in its place
    expect(kept.has(`${P}na_q`)).toBe(false);
    expect(a.storage!.setItem).not.toHaveBeenCalled();
    // the next launch can't send /old1 again
    const b = await launch({ storage: kept });
    b.sdk.init(KEY);
    await settle();
    expect(b.events()).toEqual([]);
  });

  it("a yes given while the phone is read keeps the batches an earlier launch couldn't send", async () => {
    const a = await launch({ offline: true });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Old");
    await a.background();
    expect(JSON.parse(a.kept!.get(`${P}na_q`)!)).toHaveLength(1);

    // the documented pattern: consent at every launch, milliseconds after init, before AsyncStorage answers
    const b = await launch({ storage: a.kept, slowRead: 5 });
    b.sdk.init(KEY);
    b.sdk.consent("granted");
    b.sdk.screen("New");
    await vi.advanceTimersByTimeAsync(5);
    await b.background();
    expect(b.events().map((e) => e.p)).toEqual(["/Old", "/New"]);
    expect(b.kept!.has(`${P}na_q`)).toBe(false);
  });

  it("a 5xx answer keeps the batch for the next try; a 4xx one is a bad batch and goes", async () => {
    const a = await launch({ answers: [503] });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    await a.background();
    expect(a.sent.map((s) => [s.status, s.batch.e[0]!.p])).toEqual([[503, "/Home"], [204, "/Home"]]);
    const b = await launch({ answers: [400] });
    b.sdk.init(KEY);
    b.sdk.screen("Home");
    await b.background();
    await b.background();
    expect(b.sent.map((s) => s.status)).toEqual([400]);
  });

  it("AsyncStorage's multiGet reads what was kept in one call", async () => {
    const a = await launch({ multiGet: true, storage: new Map([[`${P}na_id`, "kept-id-123456"]]) });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Home");
    await a.background();
    expect(a.storage!.getItem).not.toHaveBeenCalled();
    expect((a.storage as unknown as { multiGet: { mock: { calls: unknown[] } } }).multiGet.mock.calls).toHaveLength(1);
    expect(a.events()[0]!.vid).toBe("kept-id-123456");
  });

  it("a no forgets what a yes kept", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.sdk.screen("Home");
    await a.background();
    expect(a.kept!.size).toBeGreaterThan(0);
    a.sdk.consent("denied");
    a.sdk.screen("Cart");
    await a.background();
    await settle();
    expect(a.kept!.size).toBe(0);
    expect(a.events().map((e) => e.p)).toEqual(["/Home"]);
  });

  it("without AsyncStorage the SDK works in memory", async () => {
    const a = await launch({ storage: false });
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    await a.background();
    a.sdk.consent("granted");
    a.sdk.screen("Cart");
    a.sdk.identify("user-1");
    await a.background();
    expect(a.events().map((e) => e.t)).toEqual(["pageview", "pageview", "identify"]);
    const [, cart, who] = a.events();
    expect(cart!.vid).not.toBe(cart!.sid);
    expect(who).toMatchObject({ di: "user-1", ai: cart!.vid });
  });

  it("batches leave on a timer and when the queue is full", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    // what waited while the phone was read goes once it is read
    await settle();
    expect(a.events().map((e) => e.p)).toEqual(["/Home"]);
    a.sdk.screen("Cart");
    await vi.advanceTimersByTimeAsync(4900);
    expect(a.events()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(a.events().map((e) => e.p)).toEqual(["/Home", "/Cart"]);
    for (let i = 0; i < 50; i++) a.sdk.track(`e${i}`);
    await settle();
    expect(a.events()).toHaveLength(52);
  });
});
