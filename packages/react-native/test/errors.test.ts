import { describe, expect, it, vi } from "vitest";
import { launch, settle } from "./harness";

const KEY = "na_TestKey1234";
const STACK = [
  "TypeError: Cannot read property 'id' of undefined",
  "    at onPress (http://192.168.1.5:8081/index.bundle//&platform=ios&dev=true&minify=false:120:7)",
  "    at call (native)",
  "    at dispatch (http://192.168.1.5:8081/index.bundle//&platform=ios&dev=true&minify=false:88:3)",
].join("\n");

describe("JavaScript errors", () => {
  it("a JS error is sent with its stack and the previous handler still runs", async () => {
    const previous = vi.fn();
    const a = await launch({ previous });
    a.sdk.init(KEY);
    a.sdk.screen("Cart", "/cart");
    const err = new TypeError("Cannot read property 'id' of undefined");
    err.stack = STACK;
    a.handler()(err, false);
    expect(previous).toHaveBeenCalledWith(err, false);
    await a.background();
    const e = a.events().find((x) => x.t === "error")!;
    // where it was thrown: the top frame's file (Metro's bundle URL without its host and options), line and column
    expect(e).toMatchObject({ p: "/cart", err: "TypeError: Cannot read property 'id' of undefined", es: "/index.bundle:120:7" });
    expect(e.st).toBe(STACK);
  });

  it("a fatal error leaves at once, before the app goes", async () => {
    const a = await launch({ previous: () => {} });
    a.sdk.init(KEY);
    await settle();
    a.sdk.screen("Home");
    a.handler()(new Error("boom"), true);
    await Promise.resolve();
    expect(a.events().map((e) => e.t)).toEqual(["pageview", "error"]);
    expect(a.events()[1]!.err).toBe("boom");
  });

  it("a fatal error while the phone is read leaves at once, before the app's handler ends it", async () => {
    let sentBefore = -1;
    const sent: unknown[][] = [];
    const previous = vi.fn(() => { sentBefore = sent[0]!.length; });
    const a = await launch({ slowRead: 2000, previous });
    sent.push(a.sent);
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    a.handler()(new Error("crash at start"), true);
    expect(previous).toHaveBeenCalled();
    expect(sentBefore).toBe(1);
    const { c, e } = a.sent[0]!.batch;
    expect(c.cs).toBe("none");
    expect(e.map((x) => [x.t, x.p, x.err])).toEqual([["pageview", "/Home", undefined], ["error", "/Home", "crash at start"]]);
    expect(e[1]!.vid).toBe(e[1]!.sid);
  });

  it("after a fatal start the id kept earlier is still the visitor's once the phone is read", async () => {
    const a = await launch({ slowRead: 2000, previous: () => {}, storage: new Map([["@nextanalytica/na_id", "kept-id-123456"]]) });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.handler()(new Error("crash at start"), true);
    expect(a.events()[0]).toMatchObject({ t: "error", vid: a.events()[0]!.sid });
    await vi.advanceTimersByTimeAsync(2000);
    a.sdk.screen("Home");
    await a.background();
    expect(a.events().at(-1)).toMatchObject({ t: "pageview", vid: "kept-id-123456" });
    expect(a.kept!.get("@nextanalytica/na_id")).toBe("kept-id-123456");
  });

  it("a fatal error after a yes while the phone is read is sent once", async () => {
    // the first try meets no network; the batch waits on the phone and goes once it is read
    const a = await launch({ slowRead: 5, previous: () => {}, answers: ["fail"] });
    a.sdk.init(KEY);
    a.sdk.consent("granted");
    a.handler()(new Error("crash at start"), true);
    await vi.advanceTimersByTimeAsync(5);
    await a.background();
    expect(a.events().filter((e) => e.t === "error")).toHaveLength(1);
    expect(a.kept!.has("@nextanalytica/na_q")).toBe(false);
  });

  it("the previous handler runs even if ours fails", async () => {
    const previous = vi.fn();
    const a = await launch({ previous });
    a.sdk.init(KEY);
    const broken = { get message(): string { throw new Error("not readable"); }, get stack(): string { throw new Error("not readable"); } };
    expect(() => a.handler()(broken, true)).not.toThrow();
    expect(previous).toHaveBeenCalledWith(broken, true);
  });

  it("an unhandled rejection is reported", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Home");
    a.rejections()!.onUnhandled(1, new Error("payment declined"));
    a.rejections()!.onUnhandled(2, "a string");
    await a.background();
    expect(a.events().filter((e) => e.t === "error").map((e) => e.err)).toEqual(["payment declined", "unhandled rejection"]);
  });

  it("in development React Native's own rejection messages stay: unhandled, then handled", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const a = await launch({ dev: true });
    a.sdk.init(KEY);
    a.rejections()!.onUnhandled(7, new Error("late"));
    a.rejections()!.onHandled(7);
    expect(warn.mock.calls.map((c) => String(c[0]).split("\n")[0])).toEqual([
      "Possible unhandled promise rejection (id: 7):",
      "Promise rejection handled (id: 7)",
    ]);
    warn.mockRestore();
  });

  it("with Sentry present the rejection tracker isn't replaced, and a development build says so once", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const a = await launch({ dev: true, others: { __SENTRY__: { version: "8" } } });
    a.sdk.init(KEY);
    expect(a.rejections()).toBeUndefined();
    expect(info).toHaveBeenCalledTimes(1);
    expect(String(info.mock.calls[0]![0])).toMatch(/rejection/);
    info.mockRestore();
  });

  it("captureRejections: false leaves the rejection tracker alone", async () => {
    const a = await launch();
    a.sdk.init(KEY, { captureRejections: false });
    expect(a.rejections()).toBeUndefined();
    const b = await launch();
    b.sdk.init(KEY);
    expect(b.rejections()).toBeDefined();
  });
});
