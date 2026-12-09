import { describe, expect, it } from "vitest";
import { IN_CLOUD_HOW } from "@nextanalytica/core/cloud";
import { OPEN } from "@nextanalytica/core/features";
import { CLOUD_SOURCES } from "@nextanalytica/core/sources";
import { NO_SOURCE_KINDS } from "../src/ee.ts";
import type { Projects } from "../src/projects.ts";
import { KEY_CHECKS, providersFromEnv, Sources, type Provider } from "../src/sources.ts";

// an owner on an EU project with no source rows; add a member here if Sources comes to read one
const projects = { access: async () => ({ role: "owner", region: "eu" }), db: () => ({ query: async () => ({ rows: [], rowCount: 0 }) }),
  entitlements: OPEN, entitle: async () => {}, o: { publicUrl: new URL("https://dash.example"), global: {} } } as unknown as Projects;
const called: string[] = [];
const vendor = (name: string): Provider => ({ authorize: () => { called.push(name); return `https://${name}.example/auth`; }, exchange: async () => ({ kept: {}, account: "a" }) });
const http = (async () => { called.push("http"); return new Response("{}"); }) as unknown as typeof fetch;
// every sign-in app set, and no ee/
const open = new Sources(projects, { master: Buffer.alloc(32), providers: { google: vendor("google"), facebook: vendor("facebook") }, http });
const refusal = async (f: () => Promise<unknown>) => f().then(() => null, (e: { status: number; message: string }) => ({ status: e.status, message: e.message }));

describe("the cloud's sources in a build without ee/", () => {
  it("are listed as the cloud's, never offered, whatever sign-in app is set", async () => {
    const l = await open.list("m1", "p1");
    for (const kind of CLOUD_SOURCES) expect(l.sources.find(x => x.kind === kind), kind).toMatchObject({ available: false, cloud: true, connected: null });
    expect(l.sources.find(x => x.kind === "gsc")).toMatchObject({ available: true });
    expect(l.sources.find(x => x.kind === "gsc")).not.toHaveProperty("cloud");
    expect(l.sources.find(x => x.kind === "li")).toMatchObject({ available: false }); // nobody implements it: not open yet, as in the cloud
    expect(l.sources.find(x => x.kind === "li")).not.toHaveProperty("cloud");
  });
  it("connecting one answers the sentence and how to get it, and nothing is sent to a vendor", async () => {
    expect(IN_CLOUD_HOW).toBe("Available in nextanalytica Cloud. To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over.");
    expect(await refusal(() => open.connect("m1", "p1", "gads"))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connect("m1", "p1", "meta"))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connectKey("m1", "p1", "chatgpt-ads", "oaiGOODkey1234567890abcdef"))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connectKey("m1", "p1", "stripe", "k".repeat(24)))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connectKey("m1", "p1", "odoo", "odooGOODkey1234567890abcdef", { url: "https://erp.shop.io" }))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connectKey("m1", "p1", "shopify", "g".repeat(32), { shop: "good.myshopify.com", client_id: "a".repeat(32) }))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(await refusal(() => open.connect("m1", "p1", "stripe"))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(called).toEqual([]);
  });
  it("a key not of the common shape is refused before any vendor is asked", async () => {
    expect(await refusal(() => open.connectKey("m1", "p1", "bing-webmaster", "short"))).toEqual({ status: 400, message: "That doesn't look like an API key. Copy it again." });
    expect(called).toEqual([]);
  });
  it("a build that implements them offers the ones whose sign-in app is set", async () => {
    const mine = new Sources(projects, { master: Buffer.alloc(32), providers: { google: vendor("google"), facebook: vendor("facebook") }, http, kinds: { ...NO_SOURCE_KINDS, kinds: CLOUD_SOURCES } });
    const l = await mine.list("m1", "p1");
    // the two that sign in with a vendor are offered; the one with a key also needs a key check, which this build doesn't hand it
    for (const kind of ["gads", "meta"]) { expect(l.sources.find(x => x.kind === kind), kind).toMatchObject({ available: true }); expect(l.sources.find(x => x.kind === kind)).not.toHaveProperty("cloud"); }
    for (const x of l.sources) expect(x, x.kind).not.toHaveProperty("cloud");
  });
});

describe("what core keeps of connecting", () => {
  it("Google's sign-in, for Search Console and GA4, and Bing's key check", () => {
    expect(Object.keys(providersFromEnv({ GOOGLE_OAUTH_CLIENT_ID: "i", GOOGLE_OAUTH_CLIENT_SECRET: "s", META_APP_ID: "a", META_APP_SECRET: "s" }))).toEqual(["google"]);
    expect(Object.keys(KEY_CHECKS)).toEqual(["bing-webmaster"]);
  });
  it("Google's sign-in asks Search Console's and GA4's own read-only scope, and none for a kind core has no scope for", () => {
    const google = providersFromEnv({ GOOGLE_OAUTH_CLIENT_ID: "google-client", GOOGLE_OAUTH_CLIENT_SECRET: "google-secret" }).google!;
    const scope = (kind: string) => new URL(google.authorize({ redirectUri: "https://dash.example/api/sources/callback", state: "state-1", kind })).searchParams.get("scope");
    expect(scope("gsc")).toBe("https://www.googleapis.com/auth/webmasters.readonly");
    expect(scope("ga4")).toBe("https://www.googleapis.com/auth/analytics.readonly");
    expect(scope("gads")).toBe(""); // the open build never sends it: connecting Google Ads is refused first
  });
  it("the open default adds nothing and refuses nothing", async () => {
    expect(NO_SOURCE_KINDS).toEqual({ kinds: [], providers: {}, scopes: {}, keyChecks: {}, closed: [], before: expect.any(Function), beforeChoose: expect.any(Function) });
    await expect(NO_SOURCE_KINDS.before({} as never, "p1", {} as never)).resolves.toBeUndefined();
    await expect(NO_SOURCE_KINDS.beforeChoose({} as never, "p1", { kind: "ga4", status: "choose" })).resolves.toBeUndefined();
  });
});

describe("a cloud source left from a build that implemented it", () => {
  const M = "0193a1b2-0000-7000-8000-000000000001", S = "0193a1b2-0000-7000-8000-0000000000aa";
  it("its sign-in coming back is a failed one, and its code goes to no vendor", async () => {
    const asked: string[] = [];
    const meta: Provider = { authorize: () => "https://facebook.example/auth", exchange: async () => { asked.push("exchange"); return { kept: {}, account: "acct_1" }; } };
    // the global layer holds a Meta sign-in this member started
    const global = { connect: async () => ({ release() {}, query: async (text: string) => ({ rows: /DELETE FROM source_signin/.test(text) ? [{ project_id: "p1", kind: "meta", member_id: M, created_at: new Date() }] : [], rowCount: 0 }) }) };
    const p = { ...projects, o: { ...projects.o, global } } as unknown as Projects;
    const s = new Sources(p, { master: Buffer.alloc(32), providers: { facebook: meta }, http });
    expect(await s.callback(M, "good", "state-1")).toEqual({ projectId: "p1", kind: "meta", ok: false });
    expect(asked).toEqual([]);
  });
  it("choosing what it reads is refused as connecting it is, and nothing is queued; disconnecting it still works", async () => {
    const queries: string[] = [];
    const db: { query: (t: string) => Promise<unknown>; tx: (fn: (t: unknown) => Promise<unknown>) => Promise<unknown> } = { query: async (text: string) => { queries.push(text);
      return /^SELECT kind, status, candidates/.test(text) ? { rows: [{ kind: "meta", status: "choose", candidates: [{ id: "act_1", name: "Shop", uri: "", match: "exact" }] }], rowCount: 1 }
        : /^SELECT kind, secret_ref/.test(text) ? { rows: [{ kind: "meta", secret_ref: null }], rowCount: 1 } : { rows: [], rowCount: 0 }; },
      tx: async (fn: (t: unknown) => Promise<unknown>) => fn(db) };
    const p = { ...projects, db: () => db } as unknown as Projects;
    const s = new Sources(p, { master: Buffer.alloc(32), providers: { facebook: vendor("facebook") }, http });
    expect(await refusal(() => s.choose("m1", "p1", S, "act_1"))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(queries.filter(q => !q.startsWith("SELECT"))).toEqual([]);
    await s.disconnect("m1", "p1", S);
    expect(queries.filter(q => !q.startsWith("SELECT")).map(q => q.split(" ").slice(0, 3).join(" "))).toEqual(["UPDATE source SET", "INSERT INTO job"]);
  });
  it("syncing it now is refused as connecting it is, and nothing is queued", async () => {
    const queries: string[] = [];
    const db = { query: async (text: string) => { queries.push(text); return /^SELECT kind FROM source/.test(text) ? { rows: [{ kind: "meta" }], rowCount: 1 } : { rows: [], rowCount: 0 }; } };
    const p = { ...projects, db: () => db } as unknown as Projects;
    const s = new Sources(p, { master: Buffer.alloc(32), providers: { facebook: vendor("facebook") }, http });
    expect(await refusal(() => s.recheck("m1", "p1", S))).toEqual({ status: 409, message: IN_CLOUD_HOW });
    expect(queries.filter(q => !q.startsWith("SELECT"))).toEqual([]);
  });
});
