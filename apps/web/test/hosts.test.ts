/** The public site and the dashboard on two hosts: who goes where (lib/hosts.ts). */
import { describe, expect, it } from "vitest";
import { configRetry, hostFor, leavesPublic, ourHost, routingConfig, signedOutView } from "../src/lib/hosts.ts";

const site = "https://nextanalytica.app", app = "https://dash.nextanalytica.app", cfg = { site, app };
const me = { id: "m1" };

describe("the site and the dashboard", () => {
  it("on the site: the signed out stay on the landing and public pages; Sign in and app addresses go to the dashboard", () => {
    expect(hostFor(cfg, null, site, "/", null)).toBeNull();
    expect(hostFor(cfg, null, site, "/privacy", "privacy")).toBeNull();
    expect(hostFor(cfg, null, site, "/signin", null)).toBe(app);
    expect(hostFor(cfg, null, site, "/projects/x", null)).toBe(app);
  });
  it("on the site, the signed in go to the dashboard", () => {
    expect(hostFor(cfg, me, site, "/", null)).toBe(app);
    expect(hostFor(cfg, me, site, "/terms", "terms")).toBe(app);
  });
  it("on the dashboard: the signed out at its first page or a public page go to the site; Sign in and app addresses stay", () => {
    expect(hostFor(cfg, null, app, "/", null)).toBe(site);
    expect(hostFor(cfg, null, app, "/security", "security")).toBe(site);
    expect(hostFor(cfg, null, app, "/signin", null)).toBeNull();
    expect(hostFor(cfg, null, app, "/projects/x", null)).toBeNull();
    expect(hostFor(cfg, me, app, "/", null)).toBeNull();
  });
  it("one host (locally), no config yet, or not knowing who it is yet: stay", () => {
    expect(hostFor({ site: app, app }, null, app, "/", null)).toBeNull();
    expect(hostFor(undefined, null, site, "/signin", null)).toBeNull();
    expect(hostFor(cfg, undefined, site, "/", null)).toBeNull();
  });
});

import { signedOut } from "../src/lib/hosts.ts";

describe("a public page without the API (Googlebot, an outage)", () => {
  it("the landing and the public pages show as signed out when the sign-in check fails; the app's own pages say so", () => {
    expect(signedOut({ data: undefined, isError: true }, "/", null)).toBe(true);
    expect(signedOut({ data: undefined, isError: true }, "/security", "security")).toBe(true);
    expect(signedOut({ data: undefined, isError: true }, "/projects/x", null)).toBe(false);
    expect(signedOut({ data: null, isError: false }, "/projects/x", null)).toBe(true);
    expect(signedOut({ data: { id: "m" }, isError: false }, "/", null)).toBe(false);
  });
});

/** Regional app servers: a project opens on its region's host; dash keeps sign-in and the list (2026-11-18). */
describe("the region hosts", () => {
  const eu = "https://eu.nextanalytica.app", us = "https://us.nextanalytica.app";
  const rc = { site, app, hosts: { eu, us } };
  const who = { projects: [{ id: "p-eu", region: "eu" as const }, { id: "p-us", region: "us" as const }] };
  it("on dash or the site, a project goes to its region's host", () => {
    expect(hostFor(rc, who, app, "/projects/p-eu", null)).toBe(eu);
    expect(hostFor(rc, who, site, "/projects/p-us", null)).toBe(us);
  });
  it("on a region host, a project of the other region goes to its host; its own stays", () => {
    expect(hostFor(rc, who, eu, "/projects/p-us", null)).toBe(us);
    expect(hostFor(rc, who, eu, "/projects/p-eu", null)).toBeNull();
  });
  it("on a region host, the list, Admin and the signed out go to dash; a public page to the site", () => {
    expect(hostFor(rc, who, eu, "/", null)).toBe(app);
    expect(hostFor(rc, who, eu, "/admin", null)).toBe(app);
    expect(hostFor(rc, null, eu, "/projects/p-eu", null)).toBe(app);
    expect(hostFor(rc, who, eu, "/privacy", "privacy")).toBe(site);
  });
  it("a project nobody listed stays where it is (the API answers it isn't there)", () => {
    expect(hostFor(rc, who, app, "/projects/other", null)).toBeNull();
  });
  it("never sends a page to the host it is already on", () => {
    expect(hostFor({ site, app: eu, hosts: { eu } }, who, eu, "/", null)).toBeNull();
  });
  it("no region hosts in config (locally): nothing changes", () => {
    expect(hostFor(cfg, who, app, "/projects/p-eu", null)).toBeNull();
  });
});

describe("what a signed-out visitor sees", () => {
  it("in the cloud: the landing at /, a public page, Sign in anywhere else", () => {
    expect(signedOutView("/", null, false)).toBe("landing");
    expect(signedOutView("/privacy", "privacy", false)).toBe("public");
    expect(signedOutView("/projects/x", null, false)).toBe("signin");
  });
  it("on a self-host: Sign in at /, at a public page's address and at /signin", () => {
    expect(signedOutView("/", null, true)).toBe("signin");
    expect(signedOutView("/privacy", "privacy", true)).toBe("signin");
    expect(signedOutView("/signin", null, true)).toBe("signin");
  });
});

describe("our own hosts", () => {
  it("nextanalytica.app and its subdomains, nothing else", () => {
    for (const h of ["nextanalytica.app", "dash.nextanalytica.app", "eu.nextanalytica.app"]) expect(ourHost(h)).toBe(true);
    for (const h of ["evilnextanalytica.app", "nextanalytica.app.evil.io", "localhost", "example.com", ""]) expect(ourHost(h)).toBe(false);
  });
});

describe("a self-host sends nobody anywhere", () => {
  // whatever SITE_URL or APP_URL an operator set, a self-host's config never reaches hostFor
  const own = "https://example.com";
  const set = { site: "https://elsewhere.example.org", app: own, selfHosted: true };
  it("the routing config is none on a self-host and the config as it was elsewhere", () => {
    expect(routingConfig(set)).toBeUndefined();
    expect(hostFor(routingConfig(set), null, own, "/", null)).toBeNull();
    expect(hostFor(routingConfig(set), me, own, "/", null)).toBeNull();
    expect(routingConfig({ site, app })).toEqual({ site, app });
    expect(routingConfig(undefined)).toBeUndefined();
  });
});

describe("a signed-in member of a self-host at a former public address", () => {
  it("leaves it for /: only on a self-host, at a public page, signed in", () => {
    expect(leavesPublic(true, "privacy", true)).toBe(true);
    expect(leavesPublic(true, null, true)).toBe(false);
    expect(leavesPublic(true, "privacy", false)).toBe(false);
    expect(leavesPublic(false, "privacy", true)).toBe(false); // the cloud's public pages stay
  });
});

describe("how often /api/config is asked again", () => {
  it("on our hosts as the query client's default did (3 retries); elsewhere never", () => {
    expect(configRetry("nextanalytica.app")).toBe(3);
    expect(configRetry("dash.nextanalytica.app")).toBe(3);
    expect(configRetry("example.com")).toBe(false);
    expect(configRetry("localhost")).toBe(false);
  });
});
