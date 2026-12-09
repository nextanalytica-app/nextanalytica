import { describe, expect, it, vi } from "vitest";
import { launch } from "./harness";

// React's hooks, by hand: an effect runs as soon as it is declared, and its clean-up is kept for the test.
const cleanups: (() => void)[] = [];
vi.mock("react", () => ({
  useEffect: (f: () => (() => void) | void) => { const c = f(); if (typeof c === "function") cleanups.push(c); },
  useState: <T>(init: T | (() => T)) => [typeof init === "function" ? (init as () => T)() : init, () => {}],
}));

const KEY = "na_TestKey1234";

/** A React Navigation container ref: its current route, and the listeners it calls on a change. */
function container(name: string, ready = true) {
  const on = new Map<string, Set<() => void>>();
  let route: { name: string; key: string } | undefined = { name, key: `${name}-1` };
  const nav = {
    isReady: () => ready,
    getCurrentRoute: vi.fn(() => route),
    addListener: (e: string, fn: () => void) => { if (!on.has(e)) on.set(e, new Set()); on.get(e)!.add(fn); return () => on.get(e)!.delete(fn); },
  };
  const go = (to: string) => { route = { name: to, key: `${to}-1` }; for (const f of on.get("state") ?? []) f(); };
  const mount = () => { ready = true; for (const f of on.get("ready") ?? []) f(); };
  return { nav, ref: { current: nav }, go, mount, listeners: () => [...on.values()].reduce((n, s) => n + s.size, 0) };
}

describe("screens", () => {
  it("screens from React Navigation and Expo Router become page views with the route", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    const nav = container("Home");
    a.sdk.useNextanalyticsNavigation(nav.ref);
    nav.go("Cart");
    nav.go("Cart"); // a change of params: the same screen
    nav.go("Home");
    await a.background();
    expect(a.events().map((e) => [e.t, e.p, e.ti])).toEqual([
      ["pageview", "/Home", "Home"], ["pageview", "/Cart", "Cart"], ["pageview", "/Home", "Home"],
    ]);
    for (const c of cleanups.splice(0)) c();
    expect(nav.listeners()).toBe(0);

    let pathname = "/settings/profile";
    const b = await launch({ router: { usePathname: () => pathname } });
    b.sdk.init(KEY);
    b.sdk.useNextanalyticsExpoRouter();
    pathname = "/orders/42";
    b.sdk.useNextanalyticsExpoRouter();
    await b.background();
    expect(b.events().map((e) => [e.t, e.p])).toEqual([["pageview", "/settings/profile"], ["pageview", "/orders/42"]]);
  });

  it("a container not ready yet is left alone until it says ready", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    const c = container("Home", false);
    // createNavigationContainerRef(): the ref answers itself
    a.sdk.useNextanalyticsNavigation(c.nav);
    expect(c.nav.getCurrentRoute).not.toHaveBeenCalled();
    c.mount();
    await a.background();
    expect(a.events().map((e) => [e.t, e.p])).toEqual([["pageview", "/Home"]]);
    for (const f of cleanups.splice(0)) f();
  });

  it("screen() counts a screen by its name or its route, and events carry it", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    a.sdk.screen("Settings");
    a.sdk.screen("Profile", "/settings/profile");
    a.sdk.track("saved", { tab: "privacy" });
    await a.background();
    expect(a.events().map((e) => [e.t, e.p, e.ti ?? e.n])).toEqual([
      ["pageview", "/Settings", "Settings"], ["pageview", "/settings/profile", "Profile"], ["custom", "/settings/profile", "saved"],
    ]);
    expect(a.events()[2]!.pr).toEqual({ tab: "privacy" });
  });

  it("the hooks do nothing without their router, and never throw into the app", async () => {
    const a = await launch();
    a.sdk.init(KEY);
    expect(() => a.sdk.useNextanalyticsExpoRouter()).not.toThrow();
    expect(() => a.sdk.useNextanalyticsNavigation(null)).not.toThrow();
    expect(() => a.sdk.useNextanalyticsNavigation({ current: { getCurrentRoute: () => { throw new Error("not ready"); } } })).not.toThrow();
    await a.background();
    expect(a.sent).toHaveLength(0);
  });

  it("the provider starts the SDK once, with its options", async () => {
    const a = await launch();
    a.sdk.NextanalyticsProvider({ projectKey: KEY, apiHosts: ["api.example.com"], release: "r1", children: null });
    a.sdk.NextanalyticsProvider({ projectKey: "na_Other12345678", children: null });
    a.sdk.screen("Home");
    a.xhr("GET", "https://api.example.com/x").finish(500);
    await a.background();
    expect(a.sent[0]!.batch.k).toBe(KEY);
    expect(a.sent[0]!.batch.c.rl).toBe("r1");
    expect(a.events().map((e) => e.t)).toEqual(["pageview", "error"]);
  });
});
