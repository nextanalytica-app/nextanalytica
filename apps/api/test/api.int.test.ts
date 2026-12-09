/**
 * The App API end to end over real HTTP, against the local Postgres with three databases (global, EU, US): sign-in by
 * email link, projects in both regions, Tracking, Access with each role, transfer, removal and deletion.
 */
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { Auth, DevMailer, LINKS_PER_REQUESTER, LINKS_PER_WINDOW, sha256 } from "@nextanalytica/auth";
import { afterRestore } from "../src/restore.ts";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createApi } from "../src/app.ts";
import { masterKey } from "@nextanalytica/db/secrets";
import { onboardingFunnel, regionFacts } from "../src/funnel.ts";
import { installHosts } from "@nextanalytica/core/hosts";
import { nextRun } from "@nextanalytica/core/skills";
import { INVITES_PER_HOUR, Projects } from "../src/projects.ts";
import { deleteAccount, exportProject, planAccountDeletion } from "../src/support.ts";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findToken } from "@nextanalytica/platform/logger";
import { unsubscribeToken } from "@nextanalytica/auth/unsubscribe";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_apig_${run}`, eu: `it_apieu_${run}`, us: `it_apius_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const mailer = new DevMailer(true);
const edge = new MemoryEdgeKeys();
let server: Server, base: string, ch: ClickHouseClient, reader: ClickHouseClient;
const pools = {} as Record<keyof typeof DB, pg.Pool>;
const checks: string[] = [];
/** The API's own regional role (E2.5), as in production; `pools` stay the owner's, for fixtures and checks. */
const asApi = {} as Record<"eu" | "us", pg.Pool>;
let asApiGlobal: pg.Pool;

type Res = { status: number; body: any; location: string | null; cookie: string | null };
/** Every GET answer and every line the API writes, for the leak check at the end (E2.2). */
const answers: { path: string; text: string }[] = [], written: string[] = [];
async function call(method: string, path: string, o: { cookie?: string; body?: unknown; origin?: string | null; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...o.headers };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.origin !== null && method !== "GET") headers.origin = o.origin ?? base;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), redirect: "manual" });
  const text = await r.text();
  if (method === "GET") answers.push({ path, text: text + (r.headers.get("location") ?? "") });
  return { status: r.status, body: text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : undefined, location: r.headers.get("location"), cookie: r.headers.get("set-cookie")?.split(";")[0] ?? null };
}
const linkIn = (to: string) => new URL(mailer.last.get(to)!.match(/https?:\/\/\S+/)![0]);
/** A form posted from one of our pages (the email links' buttons), from our own origin unless told otherwise. */
async function form(path: string, fields: Record<string, string>, o: { cookie?: string; origin?: string | null } = {}): Promise<Res> {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.origin !== null) headers.origin = o.origin ?? base;
  const r = await fetch(base + path, { method: "POST", headers, body: new URLSearchParams(fields).toString(), redirect: "manual" });
  const text = await r.text();
  return { status: r.status, body: text, location: r.headers.get("location"), cookie: r.headers.get("set-cookie")?.split(";")[0] ?? null };
}
/** An email link as a person opens it: its page, then its button. A link that no longer works is the page's redirect. */
async function openLink(l: URL, cookie?: string): Promise<Res> {
  const page = await call("GET", l.pathname + l.search, { cookie });
  if (page.status !== 200) return page;
  return form(l.pathname + l.search, {}, { cookie }); // its button posts back to the page's own address
}
/** Signs an address in by email link; the session cookie. */
let signIns = 0;
async function signIn(email: string, next?: string) {
  // each from its own address (Cf-Connecting-IP), so the suite's many sign-ins never meet the per-requester limit
  const from = { "cf-connecting-ip": `203.0.113.${++signIns % 250}` };
  expect((await call("POST", "/api/signin/email", { body: { email, next }, headers: from })).status).toBe(200);
  const l = linkIn(email.trim().toLowerCase());
  const r = await openLink(l);
  expect(r.status).toBe(303);
  return { cookie: r.cookie!, location: r.location, link: l };
}

beforeAll(async () => {
  for (const [stream, name] of [[process.stdout, "out"], [process.stderr, "err"]] as const) {
    const w = stream.write.bind(stream);
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => { written.push(`${name}: ${String(chunk)}`); return (w as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof stream.write;
  }
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional"); await migrate(url(DB.us), "regional");
  for (const k of Object.keys(DB) as (keyof typeof DB)[]) pools[k] = new pg.Pool({ connectionString: url(DB[k]) });
  for (const k of ["eu", "us"] as const) asApi[k] = new pg.Pool({ connectionString: url(DB[k]), options: "-c role=app_api" });
  server = createServer();
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ch = createClient({ url: STACK.clickhouse });
  reader = createClient({ url: STACK.clickhouse.replace("//na:", "//na_report:") }); // the page reads as the screens' reader (§12, E4.7)
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  // ClickHouse only for the EU here: the US project's counts can't be reached
  asApiGlobal = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" }); // the API's own role on the global layer too (E5.1)
  const { app } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: asApi, edge, mailer, ch: { eu: reader }, edgeToken: "edge-secret", mcpToken: "mcp-secret", metricsToken: "scrape-secret", adminEmails: new Set(["boss@shop.io"]),
    checkSite: async (domain, key) => { checks.push(domain); return { reachable: true, tagInHtml: true, keyOk: key.startsWith("na_"), cspFixes: ["connect-src https://t.nextanalytica.app"], error: null }; },
    runner: { master: masterKey({}) },
    // a stand-in for Stripe's Connect sign-in (E8.1): its address carries the state; the code trades for an account
    // stand-ins for Google (a verified address) and Microsoft (never trusted on its own): E5.2
    signInProviders: {
      google: { authorize: ({ state, challenge }) => `https://accounts.example/google?state=${state}&challenge=${challenge}`, identify: async ({ code, verifier }) => ({ subject: `g-${code}`, email: `${code}@gmail.test`, verified: verifier.length > 20 }) },
      microsoft: { authorize: ({ state }) => `https://accounts.example/ms?state=${state}`, identify: async ({ code }) => ({ subject: `m-${code}`, email: `${code}@outlook.test`, verified: false }) },
    },
    sourceProviders: {
      google: { authorize: ({ redirectUri, state }) => `https://connect.example/google?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
        exchange: async ({ code }) => { if (code !== "good") throw new Error("bad code"); return { kept: { refresh_token: "1//" + "r".repeat(30) }, account: "google" }; } },
      facebook: { authorize: ({ redirectUri, state }) => `https://connect.example/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
        exchange: async ({ code }) => { if (code !== "good") throw new Error("bad code"); return { kept: { access_token: "EAA" + "s".repeat(20) }, account: "acct_1" }; } } },
    // a stand-in for Bing Webmaster's key check: only one key works
    sourceHttp: (async (u: string | URL) => {
      const url = new URL(String(u));
      return url.searchParams.get("apikey") === "bingGOODkey1234567890" ? Response.json({ d: [] }) : new Response("{}", { status: 400 });
    }) as unknown as typeof fetch });
  server.on("request", app);
});

afterAll(async () => {
  server?.close();
  if (euId) for (const t of ["events", "sessions"]) await ch.command({ query: `DELETE FROM ${t} WHERE project_id = {p:String}`, query_params: { p: euId } });
  await ch?.close(); await reader?.close();
  for (const p of [...Object.values(pools), ...Object.values(asApi), asApiGlobal]) await p?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await admin.query(`DROP DATABASE IF EXISTS ${db}`);
  await admin.end();
});

let anna: string, bob: string, carl: string;
let euId: string, usId: string, euKey: string;

describe("sign-in", () => {
  it("an email link signs in once, makes the account, and goes where it was asked", async () => {
    expect((await call("GET", "/api/me")).status).toBe(401);
    const s = await signIn("Anna@Northwind.io", "/projects/new");
    anna = s.cookie;
    expect(s.location).toBe("/projects/new?welcome=1"); // a new account: the web app counts the sign-up
    const me = await call("GET", "/api/me", { cookie: anna });
    expect(me.body).toMatchObject({ member: { email: "anna@northwind.io" }, projects: [] });
    expect((await call("GET", s.link.pathname + s.link.search)).location).toBe("/?signin=expired"); // once only
    expect((await signIn("anna@northwind.io", "/projects/new")).location).toBe("/projects/new"); // a sign-in, no sign-up
  });
  it("opening an email link signs nobody in and spends nothing: only its button does, from our own pages (security review 2026-11-29)", async () => {
    expect((await call("POST", "/api/signin/email", { body: { email: "scan@northwind.io" } })).status).toBe(200);
    const l = linkIn("scan@northwind.io");
    for (let i = 0; i < 2; i++) { // a mail scanner opens it, twice
      const page = await call("GET", l.pathname + l.search);
      expect(page.status).toBe(200);
      expect(page.cookie).toBeNull();
      expect(page.body).toMatch(/scan@northwind\.io/);
    }
    expect((await form(l.pathname + l.search, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await form(l.pathname + l.search, {}, { origin: null })).status).toBe(403);
    const r = await openLink(l);
    expect(r.status).toBe(303);
    expect(r.cookie).toMatch(/^na_session=/);
  });
  it("never sends anyone to another site after sign-in", async () => {
    const s = await signIn("eve@example.com", "//evil.example/x");
    expect(s.location).toBe("/?welcome=1");
  });
  it("limits links per address", async () => {
    for (let i = 0; i < 4; i++) await call("POST", "/api/signin/email", { body: { email: "flood@example.com" } });
    expect((await call("POST", "/api/signin/email", { body: { email: "flood@example.com" } })).status).toBe(200);
    expect((await call("POST", "/api/signin/email", { body: { email: "flood@example.com" } })).status).toBe(429);
  });
  /** Asks for a sign-in link with the proxy's headers: Cloudflare's Cf-Connecting-IP, or X-Forwarded-For. */
  const ask = (email: string, headers: Record<string, string>) => fetch(`${base}/api/signin/email`, { method: "POST", headers: { origin: base, "content-type": "application/json", ...headers }, body: JSON.stringify({ email }) }).then(r => r.status);
  it("auth/sendlink/per-address-limit-only: plus-tag variants of one mailbox share its limit", async () => {
    const from = { "cf-connecting-ip": "198.51.100.1" };
    for (let i = 1; i <= LINKS_PER_WINDOW; i++) expect(await ask(`Vic+${i}@example.com`, from)).toBe(200);
    expect(await ask("vic+6@example.com", from)).toBe(429);
    expect(await ask("vic@example.com", from)).toBe(429);
    expect(mailer.last.has("vic+6@example.com")).toBe(false);
  });
  it("auth/sendlink/per-address-limit-only: concurrent requests for one address still get at most five links", async () => {
    const r = await Promise.all(Array.from({ length: 10 }, () => ask("race@example.com", { "cf-connecting-ip": "198.51.100.2" })));
    expect(r.filter(s => s === 200)).toHaveLength(LINKS_PER_WINDOW);
    expect((await pools.global.query("SELECT 1 FROM signin_link WHERE email = 'race@example.com'")).rowCount).toBe(LINKS_PER_WINDOW);
  });
  it("auth/sendlink/per-address-limit-only: one requester (Cf-Connecting-IP) gets a limited number of links, to any addresses", async () => {
    const from = { "cf-connecting-ip": "198.51.100.3" };
    for (let i = 0; i < LINKS_PER_REQUESTER; i++) expect(await ask(`many${i}@example.com`, from)).toBe(200);
    expect(await ask("many-more@example.com", from)).toBe(429);
    expect(mailer.last.has("many-more@example.com")).toBe(false);
    expect(await ask("many-more@example.com", { "cf-connecting-ip": "198.51.100.4" })).toBe(200); // someone else isn't held up
    // kept as a hash, never the address itself
    expect((await pools.global.query("SELECT requester FROM signin_link WHERE email = 'many0@example.com'")).rows).toEqual([{ requester: sha256("198.51.100.3") }]);
  });
  it("infra/caddy/xff-passthrough-trust-proxy-true: without Cf-Connecting-IP the requester is the address our proxy saw, not one the caller wrote in X-Forwarded-For", async () => {
    for (let i = 0; i < LINKS_PER_REQUESTER; i++) expect(await ask(`xff${i}@example.com`, { "x-forwarded-for": `203.0.113.${i}, 192.0.2.50` })).toBe(200);
    expect(await ask("xff-more@example.com", { "x-forwarded-for": "203.0.113.99, 192.0.2.50" })).toBe(429);
  });
  it("auth/sendlink/per-address-limit-only: past the cap on all links in 15 minutes, no new address gets one, while members still do", async () => {
    const live = Number((await pools.global.query<{ n: string }>("SELECT count(*) AS n FROM signin_link WHERE expires_at > now()")).rows[0]!.n);
    const capped = new Auth(pools.global, { publicUrl: new URL(base), mailer, linkLimits: { total: live + 2 } });
    const opts = (requester: string) => ({ linkPath: "/api/signin/link", requester });
    expect(await capped.sendLink("all1@example.com", opts("198.51.100.5"))).toBe(true);
    expect(await capped.sendLink("all2@example.com", opts("198.51.100.6"))).toBe(true);
    expect(await capped.sendLink("all3@example.com", opts("198.51.100.7"))).toBe(false);
    expect(mailer.last.has("all3@example.com")).toBe(false);
    // a flood of made-up addresses can't lock a member out
    expect(await capped.sendLink("anna@northwind.io", opts("198.51.100.8"))).toBe(true);
  });
  it("refuses changes from other sites, and anything but JSON", async () => {
    expect((await call("POST", "/api/projects", { cookie: anna, body: {}, origin: null })).status).toBe(403);
    expect((await call("POST", "/api/projects", { cookie: anna, body: {}, origin: "https://evil.example" })).status).toBe(403);
    const r = await fetch(base + "/api/projects", { method: "POST", headers: { origin: base, cookie: anna, "content-type": "text/plain" }, body: "domain=x.com" });
    expect(r.status).toBe(415);
  });
});

describe("sign in with Google, GitHub or Microsoft (E5.2)", () => {
  /** The na_signin cookie the browser got for each state it started: the way back works only with it. */
  const started = new Map<string, string>();
  const out = async (provider: string, next?: string) => {
    const r = await call("GET", `/api/signin/${provider}${next ? `?next=${encodeURIComponent(next)}` : ""}`);
    const to = new URL(r.location!);
    if (r.cookie) started.set(to.searchParams.get("state")!, r.cookie);
    return to;
  };
  const back = (provider: string, query: string, state: string) => call("GET", `/api/signin/${provider}/callback?${query}&state=${state}`, { cookie: started.get(state) });
  it("a verified address signs in and makes the account; the login is remembered; the state works once", async () => {
    const go = await out("google", "/projects");
    expect(go.searchParams.get("challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/); // PKCE
    const state = go.searchParams.get("state")!;
    const first = await back("google", "code=gina", state);
    expect(first).toMatchObject({ status: 302, location: "/projects?welcome=1" }); // the account is made now
    const again = await out("google", "/projects");
    expect((await back("google", "code=gina", again.searchParams.get("state")!)).location).toBe("/projects"); // known login
    expect((await call("GET", "/api/me", { cookie: first.cookie! })).body.member.email).toBe("gina@gmail.test");
    expect((await pools.global.query("SELECT provider, subject FROM member_login m JOIN member x ON x.id = m.member_id WHERE x.email = 'gina@gmail.test' ORDER BY provider")).rows)
      .toEqual([{ provider: "email", subject: "gina@gmail.test" }, { provider: "google", subject: "g-gina" }]);
    expect((await back("google", "code=gina", state)).location).toBe("/signin?signin=expired"); // once
    expect((await call("GET", `/api/signin/google/callback?state=${(await out("google")).searchParams.get("state")}`)).location).toBe("/signin?provider=failed"); // said no
  });
  it("auth/provider-signin/state-not-bound-to-browser: a sign-in begun on another of our hosts starts again on publicUrl's, before any state cookie", async () => {
    const { request } = await import("node:http");
    const r = await new Promise<{ status: number; location?: string; cookie?: string[] }>((ok, no) => {
      const q = request(`${base}/api/signin/google?next=/projects`, { headers: { host: "nextanalytica.test" } }, res => { res.resume(); ok({ status: res.statusCode!, location: res.headers.location, cookie: res.headers["set-cookie"] }); });
      q.on("error", no); q.end();
    });
    expect(r).toMatchObject({ status: 302, location: `${base}/api/signin/google?next=/projects` });
    expect(r.cookie).toBeUndefined();
  });
  it("auth/provider-signin/state-not-bound-to-browser: a callback with a valid state but a missing or wrong state cookie must not set na_session", async () => {
    const r = await fetch(`${base}/api/signin/google?next=/projects`, { redirect: "manual" });
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/^na_signin=nps_[\w-]+; Path=\/api\/signin; HttpOnly; SameSite=Lax; Max-Age=600$/); // host-only: no Domain
    const state = new URL(r.headers.get("location")!).searchParams.get("state")!;
    // someone else's browser opens the captured way back: with no cookie, a cookie for its own sign-in, or a made-up one
    const theirs = (await call("GET", "/api/signin/google")).cookie!;
    for (const cookie of [undefined, theirs, "na_signin=nps_madeup"]) {
      const swapped = await call("GET", `/api/signin/google/callback?code=gina&state=${state}`, { cookie });
      expect(swapped).toMatchObject({ status: 302, location: "/signin?signin=expired", cookie: null });
    }
    // the browser that started it still finishes, and its state cookie goes
    const ok = await fetch(`${base}/api/signin/google/callback?code=gina&state=${state}`, { headers: { cookie: set.split(";")[0]! }, redirect: "manual" });
    expect(ok.headers.get("location")).toBe("/projects");
    expect(ok.headers.getSetCookie()).toEqual([expect.stringMatching(/^na_session=[0-9a-f-]{36};/), expect.stringMatching(/^na_signin=; Path=\/api\/signin; .*Max-Age=0/)]);
  });
  it("an address the provider doesn't vouch for gets our emailed link instead; an unset provider is off", async () => {
    const state = (await out("microsoft")).searchParams.get("state")!;
    expect((await back("microsoft", "code=mike", state)).location).toBe("/signin?emailed=1");
    expect(mailer.last.get("mike@outlook.test")).toMatch(/\/api\/signin\/link\?t=nal_/);
    expect((await pools.global.query("SELECT 1 FROM member WHERE email = 'mike@outlook.test'")).rowCount).toBe(0); // no account until the link is used
    expect((await call("GET", "/api/signin/github")).location).toBe("/signin?provider=off");
    expect((await call("GET", "/api/config")).body.signIn).toEqual(["google", "microsoft"]);
    // one host here (no SITE_URL): the site and the web app are the same address, so the web app never sends people away
    const c = (await call("GET", "/api/config")).body;
    expect(c.site).toBe(c.app);
    // no install given: the hosts are ours
    expect(c).toMatchObject({ selfHosted: false, tag: "https://t.nextanalytica.app", mcp: "https://mcp.nextanalytica.app/mcp" });
  });
});

describe("projects in two regions", () => {
  it("adds a project in the EU and one in the US; each lives only in its own region", async () => {
    const eu = await call("POST", "/api/projects", { cookie: anna, body: { domain: "https://www.Northwind.io/pricing", region: "eu", tz: "Europe/Kyiv" } });
    expect(eu.status).toBe(201);
    expect(eu.body).toMatchObject({ domain: "northwind.io", region: "eu", role: "owner", tz: "Europe/Kyiv", currency: "UAH", verifiedAt: null, domains: [] });
    expect(eu.body.token).toMatch(/^na_[0-9A-Za-z]{28}$/);
    expect(eu.body.tag).toContain(`data-project="${eu.body.token}"`);
    expect(eu.body.tag).toMatch(/^<script async src="https:\/\/t\.nextanalytica\.app\/t\.js"/);
    expect(eu.body.num).toBeGreaterThanOrEqual(100000);
    expect((await call("GET", `/api/projects/${eu.body.id}`, { cookie: anna })).body.keepDays).toBe(400); // a new project keeps 400 days by default
    euId = eu.body.id; euKey = eu.body.token;
    const us = await call("POST", "/api/projects", { cookie: anna, body: { domain: "oakbakery.com", region: "us", tz: "America/New_York" } });
    expect(us.body).toMatchObject({ region: "us", currency: "USD" });
    usId = us.body.id;

    expect((await pools.eu.query("SELECT id FROM project")).rows.map(r => r.id)).toEqual([euId]);
    expect((await pools.us.query("SELECT id FROM project")).rows.map(r => r.id)).toEqual([usId]);
    expect(edge.entries.get(euKey)).toMatchObject({ projectId: euId, domain: "northwind.io", tz: "Europe/Kyiv", region: "eu", hosts: ["northwind.io"], pending: ["northwind.io"] });

    const me = await call("GET", "/api/me", { cookie: anna });
    expect(me.body.projects.map((p: { domain: string; region: string; verified: boolean }) => [p.domain, p.region, p.verified])).toEqual([["northwind.io", "eu", false], ["oakbakery.com", "us", false]]);
  });
  it("a region that isn't open here (REGIONS=eu in production) takes no projects, and the rest never touch it", async () => {
    const euOnly = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    expect(euOnly.open).toEqual(["eu"]);
    await expect(euOnly.create(randomUUID(), { domain: "closed-us.io", region: "us", tz: "UTC" })).rejects.toThrow("The US region isn't open yet");
    expect(await euOnly.verifyFromEdge("na_nothing_here", "closed-us.io")).toEqual({ verified: null });
  });

  it("says plainly what's wrong with an input", async () => {
    const bad = async (body: object) => (await call("POST", "/api/projects", { cookie: anna, body })).body.error;
    expect(await bad({ domain: "localhost", region: "eu", tz: "UTC" })).toMatch(/doesn't look like a domain/);
    expect(await bad({ domain: "x.com", region: "mars", tz: "UTC" })).toMatch(/EU or the US/);
    expect(await bad({ domain: "x.com", region: "eu", tz: "Mars/Olympus" })).toMatch(/not a time zone/);
    expect(await bad({ name: "Northwind again", domain: "northwind.io", region: "us", tz: "UTC" })).toMatch(/already have a project/);
  });
  it("the edge reports the tag found: the domain is verified and the edge starts storing", async () => {
    const report = async (body: object, auth?: string) => {
      const r = await fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    expect((await report({ key: euKey, host: "www.northwind.io" })).status).toBe(401);
    expect((await report({ key: euKey, host: "www.northwind.io" }, "Bearer wrong-secret")).status).toBe(401);
    expect((await report({ key: euKey, host: "evil.example" }, "Bearer edge-secret")).body).toEqual({ verified: null });
    expect((await report({ key: "na_nope", host: "northwind.io" }, "Bearer edge-secret")).body).toEqual({ verified: null });
    expect((await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.verifiedAt).toBeNull();

    expect(await report({ key: euKey, host: "www.northwind.io" }, "Bearer edge-secret")).toEqual({ status: 200, body: { verified: "northwind.io" } });
    expect(edge.entries.get(euKey)?.pending).toEqual([]);
    const at = (await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.verifiedAt;
    expect(at).not.toBeNull();
    expect((await report({ key: euKey, host: "northwind.io" }, "Bearer edge-secret")).body).toEqual({ verified: "northwind.io" });
    expect((await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.verifiedAt).toBe(at); // the first sighting stays
    expect((await pools.eu.query("SELECT kind, title, origin FROM timeline_event WHERE project_id = $1", [euId])).rows).toEqual([{ kind: "tag", title: "Tag found on northwind.io", origin: "detected" }]);
    expect((await call("GET", "/api/me", { cookie: anna })).body.projects[0].verified).toBe(true);
  });
  it("tells the person looking whether their agent signed in and has read the project", async () => {
    const setup = async () => (await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.setup;
    const annaId = (await call("GET", "/api/me", { cookie: anna })).body.member.id;
    expect(await setup()).toEqual({ agentConnected: false, agentRead: false });
    await pools.global.query("INSERT INTO oauth_client (client_id, kind, metadata) VALUES ('c1', 'dcr', '{}')");
    await pools.global.query("INSERT INTO oauth_token (id, family, kind, token_hash, client_id, member_id, expires_at) VALUES ($1, $1, 'refresh', 'h1', 'c1', $2, now() + interval '60 days')", [randomUUID(), annaId]);
    expect(await setup()).toEqual({ agentConnected: true, agentRead: false });
    const log = (tool: string, member = annaId) => pools.eu.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, $4, 'ok')", [randomUUID(), euId, member, tool]);
    await log("get_context"); await log("get_dashboard", randomUUID()); // opening the context isn't a read; someone else's read isn't hers
    expect(await setup()).toEqual({ agentConnected: true, agentRead: false });
    await log("get_dashboard");
    expect(await setup()).toEqual({ agentConnected: true, agentRead: true });
  });

  it("Check now reads the site's page and CSP, keeps the reading, and asks the site at most every 20 seconds (E4.2)", async () => {
    checks.length = 0;
    const r = await call("POST", `/api/projects/${euId}/check`, { cookie: anna, body: {} });
    expect(r.body.health).toMatchObject([{ domain: "northwind.io", reachable: true, tagInHtml: true, keyOk: true, cspFixes: ["connect-src https://t.nextanalytica.app"] }]);
    await call("POST", `/api/projects/${euId}/check`, { cookie: anna, body: {} });
    expect(checks).toEqual(["northwind.io"]);
    // the edge's verification queued a check as well (A21: at connect)
    expect((await pools.eu.query("SELECT kind FROM job WHERE kind = 'tag_check'")).rowCount).toBe(1);
  });

  it("the project page's three counts: visitors now, visits today, events stored", async () => {
    const now = Date.now(), at = (ms: number) => new Date(now - ms).toISOString().replace("T", " ").replace("Z", "");
    const kyiv = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date(now - ms));
    const ev = (session: number, ms: number) => ({ project_id: euId, event_id: randomUUID(), day: kyiv(ms), ts: at(ms), session_id: session, visitor_id: session, type: "pageview", path: "/", route: "/", retention_days: 400, sample_rate: 1 });
    // two visitors a minute ago (one with two page views), and one visit 500 days ago, outside the kept 400 days
    await ch.insert({ table: "events", format: "JSONEachRow", values: [ev(1, 60_000), ev(1, 50_000), ev(2, 60_000), ev(3, 500 * 86_400_000)] });
    const r = await call("GET", `/api/projects/${euId}/pulse`, { cookie: anna });
    expect(r.body).toEqual({ visitorsNow: 2, visitsToday: 2, eventsStored: 3, keepDays: 400 });
    expect((await call("GET", `/api/projects/${usId}/pulse`, { cookie: anna })).status).toBe(503);
    expect((await call("GET", `/api/projects/${randomUUID()}/pulse`, { cookie: anna })).status).toBe(404);
  });
});

describe("Tracking", () => {
  it("changes the time zone and currency, and tells the edge", async () => {
    const r = await call("PATCH", `/api/projects/${euId}`, { cookie: anna, body: { tz: "Europe/Berlin", currency: "EUR" } });
    // every kept day is counted again at the new midnight
    expect((await pools.eu.query("SELECT payload FROM job WHERE kind = 'rebuild_project'")).rows.map(x => x.payload)).toEqual([{ projectId: euId }]);
    expect(r.body).toMatchObject({ tz: "Europe/Berlin", currency: "EUR" });
    expect(edge.entries.get(euKey)?.tz).toBe("Europe/Berlin");
    // the change is in the audit log, append-only
    const row = (await pools.global.query("SELECT id, via, action, detail FROM audit_log WHERE project_id = $1 AND action = 'project.update' ORDER BY at DESC LIMIT 1", [euId])).rows[0];
    expect(row).toMatchObject({ via: "web", action: "project.update", detail: { tz: "Europe/Berlin", currency: "EUR" } });
    await expect(pools.global.query("UPDATE audit_log SET action = 'project.create' WHERE id = $1", [row.id])).rejects.toThrow(/append-only/);
    await expect(pools.global.query("DELETE FROM audit_log WHERE id = $1", [row.id])).rejects.toThrow(/kept 12 months/);
  });
  it("switches vendor tags on by id, waiting for the visitor's yes unless the owner says otherwise, and tells the edge", async () => {
    const url = `/api/projects/${euId}/tags`;
    expect((await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.tags).toEqual({ wait: true, ga: null, aw: null, fb: null, changedAt: null });
    const r = await call("PUT", url, { cookie: anna, body: { ga: "G-ABC1234", fb: "1234567890123456" } });
    expect(r.body.tags).toMatchObject({ wait: true, ga: "G-ABC1234", aw: null, fb: "1234567890123456" });
    expect(edge.entries.get(euKey)?.config).toEqual({ vd: { w: true, ga: "G-ABC1234", fb: "1234567890123456" } });
    // only ids in their vendor's format: never a URL or a script
    for (const body of [{ ga: "https://evil.example/x.js" }, { fb: "1;alert(1)" }, { aw: "AW-1" }, { wait: "no" }])
      expect((await call("PUT", url, { cookie: anna, body })).status).toBe(400);
    expect((await call("PUT", url, { cookie: anna, body: { wait: false } })).body.tags).toMatchObject({ wait: false, ga: "G-ABC1234" });
    expect(edge.entries.get(euKey)?.config).toEqual({ vd: { w: false, ga: "G-ABC1234", fb: "1234567890123456" } });
    const row = (await pools.global.query("SELECT detail FROM audit_log WHERE project_id = $1 AND action = 'tags.update' ORDER BY at DESC LIMIT 1", [euId])).rows[0];
    expect(row.detail).toEqual({ wait: false });
    // every id off: the edge carries no config at all
    await call("PUT", url, { cookie: anna, body: { ga: "", fb: null, wait: true } });
    expect(edge.entries.get(euKey)?.config).toBeUndefined();
  });
  it("setRetention changes the project, its edge entry, and queues set_retention once", async () => {
    const projects = new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) });
    await projects.setRetention("eu", euId, 760);
    await projects.setRetention("eu", euId, 760);
    expect((await pools.eu.query("SELECT retention_days FROM project WHERE id = $1", [euId])).rows[0].retention_days).toBe(760);
    expect(edge.entries.get(euKey)?.retention_days).toBe(760);
    const open = () => pools.eu.query("SELECT payload FROM job WHERE kind = 'set_retention' AND payload->>'projectId' = $1 AND done_at IS NULL", [euId]);
    expect((await open()).rows.map(x => x.payload)).toEqual([{ projectId: euId, days: 760 }]);
    // a different value while the job is open: the one open job now carries the latest
    await projects.setRetention("eu", euId, 1000);
    expect((await open()).rows.map(x => x.payload)).toEqual([{ projectId: euId, days: 1000 }]);
    await expect(projects.setRetention("eu", euId, 0)).rejects.toMatchObject({ status: 400 });
    await expect(projects.setRetention("eu", euId, 70000)).rejects.toMatchObject({ status: 400 });
    await expect(projects.setRetention("eu", euId, 1.5)).rejects.toMatchObject({ status: 400 });
    // the job waits ten minutes, so rows stamped with the old value (the edge's cache, the ingest's lag) land first; a
    // later call pushes it on again
    const runAt = async () => (await pools.eu.query("SELECT run_at > now() + interval '9 minutes' AND run_at <= now() + interval '10 minutes' AS ok FROM job WHERE kind = 'set_retention' AND payload->>'projectId' = $1 AND done_at IS NULL", [euId])).rows.map(x => x.ok);
    expect(await runAt()).toEqual([true]);
    await pools.eu.query("UPDATE job SET run_at = now() WHERE kind = 'set_retention' AND payload->>'projectId' = $1 AND done_at IS NULL", [euId]);
    await projects.setRetention("eu", euId, 400);
    expect(await runAt()).toEqual([true]);
    expect((await open()).rows.map(x => x.payload)).toEqual([{ projectId: euId, days: 400 }]);
    // each change is in the audit log, as the system's
    const audit = (await pools.global.query("SELECT actor_id, via, detail FROM audit_log WHERE project_id = $1 AND action = 'project.retention' ORDER BY at", [euId])).rows;
    expect(audit.map(x => x.detail)).toEqual([{ days: "760" }, { days: "760" }, { days: "1000" }, { days: "400" }]);
    expect(audit[0]).toMatchObject({ actor_id: null, via: "system" });
    // with queue: false, the project and its edge entry only (a bulk job rewrites the rows)
    await pools.eu.query("DELETE FROM job WHERE kind = 'set_retention' AND payload->>'projectId' = $1", [euId]);
    await projects.setRetention("eu", euId, 500, { queue: false });
    expect((await pools.eu.query("SELECT retention_days FROM project WHERE id = $1", [euId])).rows[0].retention_days).toBe(500);
    expect(edge.entries.get(euKey)?.retention_days).toBe(500);
    expect((await open()).rows).toEqual([]);
    await projects.setRetention("eu", euId, 400, { queue: false });
    // no such project, or a deleted one: 404, nothing written
    await expect(projects.setRetention("eu", randomUUID(), 400)).rejects.toMatchObject({ status: 404 });
    const gone = randomUUID();
    await pools.eu.query("INSERT INTO project (id, name, tz, currency, pixel_key, retention_days, deleted_at) VALUES ($1, 'Gone', 'UTC', 'EUR', $2, 30, now())", [gone, `na_${gone.slice(0, 12)}`]);
    await expect(projects.setRetention("eu", gone, 400)).rejects.toMatchObject({ status: 404 });
    expect((await pools.eu.query("SELECT retention_days FROM project WHERE id = $1", [gone])).rows[0].retention_days).toBe(30);
    expect((await pools.global.query("SELECT count(*)::int AS n FROM audit_log WHERE project_id = $1", [gone])).rows[0].n).toBe(0);
  });
  it("queueExtendRetention: one open extend_retention job a region, which only ever raises", async () => {
    const projects = new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) });
    const jobs = async () => (await pools.us.query("SELECT payload, run_at > now() + interval '9 minutes' AND run_at <= now() + interval '10 minutes' AS later FROM job WHERE kind = 'extend_retention' AND done_at IS NULL")).rows;
    await projects.queueExtendRetention("us", 400);
    await projects.queueExtendRetention("us", 400);
    expect(await jobs()).toEqual([{ payload: { days: 400 }, later: true }]);
    await projects.queueExtendRetention("us", 760);
    await projects.queueExtendRetention("us", 500); // a lower one while 760 waits keeps 760: it never lowers
    expect(await jobs()).toEqual([{ payload: { days: 760 }, later: true }]);
    for (const d of [0, 65_536, 1.5]) await expect(projects.queueExtendRetention("us", d)).rejects.toMatchObject({ status: 400 });
    await pools.us.query("DELETE FROM job WHERE kind = 'extend_retention'");
  });
  it("setRetention to a longer history sets where the project's data starts, and never moves it earlier", async () => {
    const projects = new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) });
    // a project from before the move: made in January, keeping 30 days; UTC+14, so its today is often not UTC's
    const id = randomUUID(), tz = "Pacific/Kiritimati";
    await pools.eu.query("INSERT INTO project (id, name, tz, currency, pixel_key, retention_days, created_at) VALUES ($1, 'Old shop', $2, 'EUR', $3, 30, '2026-01-10T10:00:00Z')", [id, tz, `na_${id.slice(0, 12)}`]);
    const dataFrom = async () => (await pools.eu.query("SELECT to_char(data_from, 'YYYY-MM-DD') AS d FROM project WHERE id = $1", [id])).rows[0].d as string | null;
    const day = (n: number) => { const t = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date())}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
    expect(await dataFrom()).toBeNull();
    await projects.setRetention("eu", id, 400);
    expect(await dataFrom()).toBe(day(-29)); // the 30 days it kept, today among them
    await projects.setRetention("eu", id, 760);
    expect(await dataFrom()).toBe(day(-29)); // the 400 days it kept reach further back than its data
    await projects.setRetention("eu", id, 90);
    expect(await dataFrom()).toBe(day(-29)); // a shorter history leaves it
    // a project made after the move never had a shorter history: its data starts 30 days before its creation day
    const fresh = randomUUID();
    await pools.eu.query("INSERT INTO project (id, name, tz, currency, pixel_key, created_at) VALUES ($1, 'New shop', 'UTC', 'EUR', $2, now() - interval '3 days')", [fresh, `na_${fresh.slice(0, 12)}`]);
    await projects.setRetention("eu", fresh, 760);
    expect((await pools.eu.query("SELECT data_from = (created_at AT TIME ZONE 'UTC')::date - 30 AS ok FROM project WHERE id = $1", [fresh])).rows[0].ok).toBe(true);
  });
  it("adds and removes extra domains, and the edge counts them", async () => {
    const r = await call("POST", `/api/projects/${euId}/domains`, { cookie: anna, body: { domain: "shop.northwind.io" } });
    expect(r.body.domains.map((d: { domain: string }) => d.domain)).toEqual(["shop.northwind.io"]);
    expect(edge.entries.get(euKey)?.hosts).toEqual(["northwind.io", "shop.northwind.io"]);
    expect(edge.entries.get(euKey)?.pending).toEqual(["shop.northwind.io"]); // the main domain is verified, the new one waits
    const found = await fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer edge-secret" }, body: JSON.stringify({ key: euKey, host: "eu.shop.northwind.io" }) });
    expect(await found.json()).toEqual({ verified: "shop.northwind.io" });
    expect(edge.entries.get(euKey)?.pending).toEqual([]);
    expect((await call("GET", `/api/projects/${euId}`, { cookie: anna })).body.domains[0].verifiedAt).not.toBeNull();
    expect((await call("POST", `/api/projects/${euId}/domains`, { cookie: anna, body: { domain: "shop.northwind.io" } })).status).toBe(409);
    await call("DELETE", `/api/projects/${euId}/domains/${r.body.domains[0].id}`, { cookie: anna });
    expect(edge.entries.get(euKey)?.hosts).toEqual(["northwind.io"]);
  });
  it("a new token stops the old one at once", async () => {
    const r = await call("POST", `/api/projects/${euId}/token`, { cookie: anna, body: {} });
    expect(r.body.token).not.toBe(euKey);
    expect(edge.entries.has(euKey)).toBe(false);
    expect(edge.entries.get(r.body.token)?.projectId).toBe(euId);
    euKey = r.body.token;
  });
});

describe("Access", () => {
  let carlId: string, bobId: string, annaId: string;
  it("an invite link signs the invited address in and joins in one step", async () => {
    expect((await call("POST", `/api/projects/${euId}/invites`, { cookie: anna, body: { email: "bob@northwind.io", role: "member" } })).status).toBe(201);
    expect(mailer.last.get("bob@northwind.io")).toMatch(/anna@northwind.io invited you to the analytics of northwind.io/);
    const l = linkIn("bob@northwind.io");
    const r = await openLink(l);
    expect(r.location).toBe(`/projects/${euId}`);
    bob = r.cookie!;
    expect((await call("GET", "/api/me", { cookie: bob })).body.projects).toMatchObject([{ id: euId, role: "member", people: 2 }]);
    expect((await call("GET", l.pathname + l.search)).location).toBe("/?invite=expired");
  });
  it("a member reads everything but changes nothing", async () => {
    expect((await call("GET", `/api/projects/${euId}`, { cookie: bob })).status).toBe(200);
    expect((await call("POST", `/api/projects/${euId}/token`, { cookie: bob, body: {} })).status).toBe(403);
    expect((await call("POST", `/api/projects/${euId}/invites`, { cookie: bob, body: { email: "x@y.io", role: "member" } })).body.error).toMatch(/owners and admins/);
    expect((await call("DELETE", `/api/projects/${euId}?confirm=northwind.io`, { cookie: bob })).body.error).toMatch(/owner/);
    expect((await call("GET", `/api/projects/${usId}`, { cookie: bob })).status).toBe(404); // not theirs: not found
  });
  it("an admin invites and manages, but never touches the owner", async () => {
    const people = (await call("GET", `/api/projects/${euId}/people`, { cookie: anna })).body.people;
    annaId = people.find((p: { email: string }) => p.email === "anna@northwind.io").memberId;
    bobId = people.find((p: { email: string }) => p.email === "bob@northwind.io").memberId;
    expect((await call("PATCH", `/api/projects/${euId}/people/${bobId}`, { cookie: anna, body: { role: "admin" } })).status).toBe(200);
    expect((await call("PATCH", `/api/projects/${euId}/people/${bobId}`, { cookie: anna, body: { role: "owner" } })).status).toBe(400);
    expect((await call("POST", `/api/projects/${euId}/invites`, { cookie: bob, body: { email: "carl@northwind.io", role: "admin" } })).status).toBe(201);
    const l = linkIn("carl@northwind.io");
    carl = (await openLink(l)).cookie!;
    carlId = (await call("GET", "/api/me", { cookie: carl })).body.member.id;
    expect((await call("PATCH", `/api/projects/${euId}/people/${annaId}`, { cookie: bob, body: { role: "member" } })).status).toBe(403);
    expect((await call("DELETE", `/api/projects/${euId}/people/${annaId}`, { cookie: bob })).status).toBe(403);
  });
  it("pending invites can be listed, resent and cancelled", async () => {
    await call("POST", `/api/projects/${euId}/invites`, { cookie: anna, body: { email: "dana@northwind.io", role: "member" } });
    const inv = (await call("GET", `/api/projects/${euId}/people`, { cookie: carl })).body.invites;
    expect(inv).toMatchObject([{ email: "dana@northwind.io", role: "member", expired: false }]);
    const first = mailer.last.get("dana@northwind.io");
    await call("POST", `/api/projects/${euId}/invites/${inv[0].id}/resend`, { cookie: anna, body: {} });
    expect(mailer.last.get("dana@northwind.io")).not.toBe(first);
    const again = (await call("GET", `/api/projects/${euId}/people`, { cookie: anna })).body.invites;
    expect(again).toHaveLength(1);
    expect((await call("DELETE", `/api/projects/${euId}/invites/${again[0].id}`, { cookie: anna })).status).toBe(204);
    expect((await call("GET", `/api/projects/${euId}/people`, { cookie: anna })).body.invites).toEqual([]);
  });
  it("removing someone ends their access and their runs on the project at once", async () => {
    await pools.eu.query("INSERT INTO runner_consent (project_id, member_id, allowed) VALUES ($1, $2, true)", [euId, carlId]);
    expect((await call("DELETE", `/api/projects/${euId}/people/${carlId}`, { cookie: bob })).status).toBe(204);
    expect((await call("GET", `/api/projects/${euId}`, { cookie: carl })).status).toBe(404);
    expect((await pools.eu.query("SELECT 1 FROM runner_consent WHERE member_id = $1", [carlId])).rowCount).toBe(0);
  });
  it("the owner makes someone else the owner by typing the domain; there is always exactly one", async () => {
    expect((await call("POST", `/api/projects/${euId}/owner`, { cookie: bob, body: { memberId: bobId, confirm: "northwind.io" } })).status).toBe(403);
    expect((await call("POST", `/api/projects/${euId}/owner`, { cookie: anna, body: { memberId: bobId, confirm: "northwind" } })).body.error).toMatch(/Type northwind.io/);
    const r = await call("POST", `/api/projects/${euId}/owner`, { cookie: anna, body: { memberId: bobId, confirm: "northwind.io" } });
    expect(r.body.people.map((p: { email: string; role: string }) => [p.email, p.role])).toEqual([["bob@northwind.io", "owner"], ["anna@northwind.io", "admin"]]);
    await expect(pools.global.query("UPDATE project_role SET role = 'owner' WHERE project_id = $1 AND member_id = $2", [euId, annaId])).rejects.toThrow(/project_one_owner/);
  });
  it("anyone but the owner can leave", async () => {
    expect((await call("DELETE", `/api/projects/${euId}/people/${bobId}`, { cookie: bob })).body.error).toMatch(/someone else the owner/);
    expect((await call("DELETE", `/api/projects/${euId}/people/${annaId}`, { cookie: anna })).status).toBe(204);
    expect((await call("GET", "/api/me", { cookie: anna })).body.projects.map((p: { id: string }) => p.id)).toEqual([usId]);
  });
});

describe("an invite to someone who already has an account (security review 2026-11-29)", () => {
  it("joins them, but signs in only a browser that is already theirs: a forwarded email opens nothing else", async () => {
    const host = (await signIn("host@forward.io")).cookie;
    const pid = (await call("POST", "/api/projects", { cookie: host, body: { domain: "forward.io", region: "eu", tz: "UTC" } })).body.id;
    const guest = await signIn("guest@forward.io"); // an account already: their own projects come with it
    expect((await call("POST", `/api/projects/${pid}/invites`, { cookie: host, body: { email: "guest@forward.io", role: "member" } })).status).toBe(201);
    const l = linkIn("guest@forward.io");
    const page = await call("GET", l.pathname + l.search);
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/Join forward\.io/);
    const stranger = await openLink(l); // whoever the email reached, in a browser that isn't the guest's
    expect(stranger.status).toBe(200);
    expect(stranger.cookie).toBeNull();
    expect(stranger.body).toMatch(/Sign in as <b>guest@forward\.io<\/b>/);
    expect((await call("GET", "/api/me", { cookie: guest.cookie })).body.projects.map((p: { id: string }) => p.id)).toContain(pid);
  });
  it("in the guest's own browser, takes them straight to the project", async () => {
    const host = (await signIn("host2@forward.io")).cookie;
    const pid = (await call("POST", "/api/projects", { cookie: host, body: { domain: "forward2.io", region: "eu", tz: "UTC" } })).body.id;
    const guest = await signIn("guest2@forward.io");
    await call("POST", `/api/projects/${pid}/invites`, { cookie: host, body: { email: "guest2@forward.io", role: "member" } });
    const r = await openLink(linkIn("guest2@forward.io"), guest.cookie);
    expect(r.status).toBe(303);
    expect(r.location).toBe(`/projects/${pid}`);
  });
});

describe("invites end with their sender's authority", () => {
  let pid: string, owner: string;
  const join = (email: string) => { const l = linkIn(email); return openLink(l); };
  const invite = (cookie: string, email: string, role = "admin") => call("POST", `/api/projects/${pid}/invites`, { cookie, body: { email, role } });
  const onProject = async (email: string) => (await pools.global.query("SELECT 1 FROM project_role pr JOIN member m ON m.id = pr.member_id WHERE pr.project_id = $1 AND m.email = $2", [pid, email])).rowCount;
  it("api/projects/remove-person-keeps-pending-invites: removing an admin, or making them a member, cancels the invites they sent", async () => {
    owner = (await signIn("keeper@shop.io")).cookie;
    pid = (await call("POST", "/api/projects", { cookie: owner, body: { domain: "keepers.io", region: "eu", tz: "UTC" } })).body.id;
    expect((await invite(owner, "rex@keepers.io")).status).toBe(201);
    const rex = (await join("rex@keepers.io")).cookie!;
    expect((await invite(owner, "sam@keepers.io")).status).toBe(201);
    const sam = (await join("sam@keepers.io")).cookie!;
    expect((await invite(rex, "rex2@keepers.io")).status).toBe(201);
    expect((await invite(sam, "sam2@keepers.io")).status).toBe(201);
    const people = (await call("GET", `/api/projects/${pid}/people`, { cookie: owner })).body.people as { email: string; memberId: string }[];
    const id = (email: string) => people.find(p => p.email === email)!.memberId;
    expect((await call("DELETE", `/api/projects/${pid}/people/${id("rex@keepers.io")}`, { cookie: owner })).status).toBe(204);
    expect((await call("PATCH", `/api/projects/${pid}/people/${id("sam@keepers.io")}`, { cookie: owner, body: { role: "member" } })).status).toBe(200);
    expect((await call("GET", `/api/projects/${pid}/people`, { cookie: owner })).body.invites).toEqual([]);
    for (const email of ["rex2@keepers.io", "sam2@keepers.io"]) {
      expect((await join(email)).location).toBe("/?invite=expired");
      expect(await onProject(email)).toBe(0);
    }
  });
  it("api/projects/remove-person-keeps-pending-invites: an invite whose sender no longer holds manage_people is refused; the owner's still work", async () => {
    expect((await invite(owner, "tia@keepers.io")).status).toBe(201);
    const tia = (await join("tia@keepers.io")).cookie!;
    expect((await invite(tia, "tia2@keepers.io")).status).toBe(201);
    // her role changed some other way than Access (by hand in support): the link checks its sender when it's used
    await pools.global.query("UPDATE project_role SET role = 'member' WHERE project_id = $1 AND member_id = (SELECT id FROM member WHERE email = 'tia@keepers.io')", [pid]);
    expect((await join("tia2@keepers.io")).location).toBe("/?invite=expired");
    expect(await onProject("tia2@keepers.io")).toBe(0);
    expect((await invite(owner, "uma@keepers.io", "member")).status).toBe(201);
    expect((await join("uma@keepers.io")).location).toBe(`/projects/${pid}`);
  });
});

describe("invite emails are limited", () => {
  it("api/invites/unlimited-invite-mail: the 31st invite from one member within an hour and the 4th to one address are refused with 429, and no mail is sent", async () => {
    const me = (await signIn("bulk@shop.io")).cookie;
    const pid = (await call("POST", "/api/projects", { cookie: me, body: { domain: "bulk.io", region: "eu", tz: "UTC" } })).body.id;
    const send = (email: string) => call("POST", `/api/projects/${pid}/invites`, { cookie: me, body: { email, role: "member" } });
    // one address: a send, a send again, a resend; then nothing more this hour, under any plus-tag
    expect((await send("target@victim.io")).status).toBe(201);
    expect((await send("target@victim.io")).status).toBe(201);
    const inv = (await call("GET", `/api/projects/${pid}/people`, { cookie: me })).body.invites;
    const third = await call("POST", `/api/projects/${pid}/invites/${inv[0].id}/resend`, { cookie: me, body: {} });
    expect(third.status).toBe(200);
    const last = mailer.last.get("target@victim.io");
    const resent = await call("POST", `/api/projects/${pid}/invites/${third.body.id}/resend`, { cookie: me, body: {} });
    expect(resent.status).toBe(429);
    expect(mailer.last.get("target@victim.io")).toBe(last);
    expect((await send("Target+again@victim.io")).status).toBe(429);
    expect(mailer.last.has("target+again@victim.io")).toBe(false);
    expect((await call("GET", `/api/projects/${pid}/people`, { cookie: me })).body.invites).toHaveLength(1); // the pending invite stays
    // one member: 30 in the hour (3 so far), then none, to anyone
    for (let i = 3; i < INVITES_PER_HOUR; i++) expect((await send(`guest${i}@victim.io`)).status).toBe(201);
    const over = await send("one-more@victim.io");
    expect(over.status).toBe(429);
    expect(over.body.error).toMatch(/invites/);
    expect(mailer.last.has("one-more@victim.io")).toBe(false);
  });
});

let erinCookie = "";
const erin = () => erinCookie;
describe("Skills: each member's own (E9.3)", () => {
  let utm: string;
  const skills = (cookie: string) => call("GET", `/api/projects/${euId}/skills`, { cookie }).then(r => r.body);
  // bob has the weekly check-up on, with the usual schedule the cloud's switch gives it (in ee/): the SQL it runs
  beforeAll(async () => {
    const weekly = (await skills(bob)).more[0];
    expect((await call("PUT", `/api/projects/${euId}/skills/${weekly.id}/on`, { cookie: bob, body: { on: true } })).status).toBe(200);
    const bobId = (await call("GET", "/api/me", { cookie: bob })).body.member.id;
    await pools.eu.query(
      `INSERT INTO skill_schedule (project_id, member_id, skill_id, cron, tz, "on", next_run_at) VALUES ($1, $2, $3, $4, $5, true, $6)
       ON CONFLICT (project_id, member_id, skill_id) DO NOTHING`, [euId, bobId, weekly.id, "0 9 * * 1", "Europe/Berlin", nextRun("0 9 * * 1", "Europe/Berlin")]);
  });
  it("a member writes their own skill: on for them at once", async () => {
    const bad = async (body: object) => (await call("POST", `/api/projects/${euId}/skills`, { cookie: bob, body })).body.error;
    expect(await bad({ name: "UTM cleanup", description: "", instructions: "x" })).toMatch(/when to use it/);
    expect(await bad({ name: "Weekly check-up", description: "x", instructions: "x" })).toMatch(/built-in skill's name/);
    const r = await call("POST", `/api/projects/${euId}/skills`, { cookie: bob, body: { name: "UTM cleanup", description: "Finds campaign links with broken UTM tags.", instructions: "Look at paid visits.\nList bad links." } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ slug: "utm-cleanup", origin: "member", on: true, editable: true, schedule: null, body: "Look at paid visits.\nList bad links." });
    expect(r.body.md).toMatch(/^---\nname: utm-cleanup\ndescription: Finds campaign links/);
    utm = r.body.id;
    expect((await call("POST", `/api/projects/${euId}/skills`, { cookie: bob, body: { name: "utm cleanup", description: "x", instructions: "x" } })).status).toBe(409);
    expect((await skills(bob)).yours.map((x: { slug: string }) => x.slug)).toEqual(["weekly-check-up", "utm-cleanup"]);
  });
  it("a teammate sees what the team uses, copies it, and never edits the original", async () => {
    await call("POST", `/api/projects/${euId}/invites`, { cookie: bob, body: { email: "erin@northwind.io", role: "member" } });
    const l = linkIn("erin@northwind.io");
    erinCookie = (await openLink(l)).cookie!;
    const v = await skills(erin());
    expect(v.yours).toEqual([]);
    expect(v.team.map((x: { slug: string; author?: { name: string }; used_by: string[] }) => [x.slug, x.author?.name ?? null, x.used_by.map((u: any) => `${u.name}: ${u.schedule}`)])).toEqual([
      ["weekly-check-up", null, ["bob@northwind.io: Mondays, 09:00"]],
      ["utm-cleanup", "bob@northwind.io", ["bob@northwind.io: When they ask"]],
    ]);
    expect(v.more).toHaveLength(6);
    expect((await call("PATCH", `/api/projects/${euId}/skills/${utm}`, { cookie: erin(), body: { name: "utm-cleanup", description: "x", instructions: "mine now" } })).body.error).toMatch(/Copy it/);
    expect((await call("PUT", `/api/projects/${euId}/skills/${utm}/on`, { cookie: erin(), body: { on: true } })).status).toBe(403);
    const copy = await call("POST", `/api/projects/${euId}/skills/${utm}/copy`, { cookie: erin(), body: {} });
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ slug: "utm-cleanup", on: true, editable: true, copied_from: utm, author: { name: "erin@northwind.io" } });
    expect((await call("POST", `/api/projects/${euId}/skills/${utm}/copy`, { cookie: erin(), body: {} })).status).toBe(409); // one copy
    expect((await call("POST", `/api/projects/${euId}/skills/${v.team[0].id}/copy`, { cookie: erin(), body: {} })).body.error).toMatch(/switch it on/);
    // the author edits; the copy keeps its text
    await call("PATCH", `/api/projects/${euId}/skills/${utm}`, { cookie: bob, body: { name: "utm-cleanup", description: "Finds broken UTM tags.", instructions: "New steps." } });
    expect((await call("GET", `/api/projects/${euId}/skills/${copy.body.id}`, { cookie: erin() })).body.body).toBe("Look at paid visits.\nList bad links.");
    expect((await skills(erin())).team.find((x: { id: string }) => x.id === utm).copied).toBe(true);
  });
  it("without ee/ the built-in skills are listed in order, are ours to keep, and switch on and off without a schedule", async () => {
    await call("POST", `/api/projects/${euId}/invites`, { cookie: bob, body: { email: "dina@northwind.io", role: "member" } });
    const dina = (await openLink(linkIn("dina@northwind.io"))).cookie!;
    const v = await skills(dina);
    expect(v.yours).toEqual([]);
    // the weekly check-up is on for bob (the team's), so it is not among what is left to switch on
    expect(v.more.map((x: { slug: string }) => x.slug)).toEqual(["wasted-ad-spend", "landing-page-fixes", "form-drop-off", "traffic-drop-detective", "search-titles", "dashboard"]);
    const first = v.more[0];
    expect((await call("PATCH", `/api/projects/${euId}/skills/${first.id}`, { cookie: dina, body: { name: "x", description: "x", instructions: "x" } })).body.error).toMatch(/Built-in skills are ours/);
    const on = await call("PUT", `/api/projects/${euId}/skills/${first.id}/on`, { cookie: dina, body: { on: true } });
    expect(on.body).toMatchObject({ on: true, editable: false, schedule: null }); // no usual schedule: that is ee/'s
    const off = await call("PUT", `/api/projects/${euId}/skills/${first.id}/on`, { cookie: dina, body: { on: false } });
    expect(off.body).toMatchObject({ on: false, schedule: null });
    // a skill they wrote stays theirs when it is switched off, and has no schedule either
    const mine = (await call("POST", `/api/projects/${euId}/skills`, { cookie: dina, body: { name: "Link check", description: "Finds broken links.", instructions: "List them." } })).body;
    expect((await call("PUT", `/api/projects/${euId}/skills/${mine.id}/on`, { cookie: dina, body: { on: false } })).body).toMatchObject({ on: false, schedule: null });
    expect((await skills(dina)).yours.map((x: { slug: string; on: boolean }) => [x.slug, x.on])).toContainEqual(["link-check", false]);
  });
  it("each change is in the audit log; another project's skill is not found", async () => {
    const acts = (await pools.global.query("SELECT action FROM audit_log WHERE project_id = $1 AND action LIKE 'skill.%' ORDER BY at", [euId])).rows.map(r => r.action);
    expect(acts).toEqual(expect.arrayContaining(["skill.switch", "skill.write", "skill.copy", "skill.edit"]));
    expect((await call("GET", `/api/projects/${usId}/skills/${utm}`, { cookie: erin() })).status).toBe(404);
  });
});

describe("Project knowledge (E9.1, E9.2)", () => {
  // euId now has bob (owner) and erin (member)
  const k = (cookie: string) => call("GET", `/api/projects/${euId}/knowledge`, { cookie }).then(r => r.body);
  it("the team's instructions: owners and admins write them, everyone reads them", async () => {
    expect(await k(erin())).toMatchObject({ instructions: { body: "", editable: false }, mine: { body: "" }, memory: [], canForget: false });
    expect((await call("PUT", `/api/projects/${euId}/instructions`, { cookie: erin(), body: { body: "x" } })).body.error).toMatch(/owners and admins/);
    const r = await call("PUT", `/api/projects/${euId}/instructions`, { cookie: bob, body: { body: "  We sell B2B software.\r\nA conversion is a demo request.  " } });
    expect(r.body.instructions).toMatchObject({ body: "We sell B2B software.\nA conversion is a demo request.", updatedBy: "you", editable: true });
    expect((await k(erin())).instructions).toMatchObject({ body: "We sell B2B software.\nA conversion is a demo request.", updatedBy: "bob@northwind.io" });
    expect((await call("PUT", `/api/projects/${euId}/instructions`, { cookie: bob, body: { body: "x".repeat(20_001) } })).body.error).toMatch(/under 20,000/);
  });
  it("just for you: each member's own, seen by nobody else", async () => {
    expect((await call("PUT", `/api/projects/${euId}/instructions/mine`, { cookie: erin(), body: { body: "Answer in Ukrainian." } })).body.mine.body).toBe("Answer in Ukrainian.");
    expect((await k(bob)).mine.body).toBe("");
    expect((await call("PUT", `/api/projects/${euId}/instructions/mine`, { cookie: erin(), body: { body: "x".repeat(2_001) } })).status).toBe(400);
    expect((await call("PUT", `/api/projects/${euId}/instructions/mine`, { cookie: erin(), body: { body: "" } })).body.mine.body).toBe("");
  });
  it("memory: anyone adds, owners and admins forget; each note says who added it and how", async () => {
    const add = await call("POST", `/api/projects/${euId}/memory`, { cookie: erin(), body: { body: "We close on Fridays" } });
    expect(add.status).toBe(201);
    expect(add.body.memory[0]).toMatchObject({ grp: "business", body: "We close on Fridays", from: "Added by you" });
    expect((await call("POST", `/api/projects/${euId}/memory`, { cookie: erin(), body: { body: "  " } })).body.error).toMatch(/Write something/);
    expect((await call("POST", `/api/projects/${euId}/memory`, { cookie: erin(), body: { body: "x".repeat(201) } })).status).toBe(400);
    const bobId = (await call("GET", "/api/me", { cookie: bob })).body.member.id;
    await pools.eu.query("INSERT INTO memory (id, project_id, grp, body, origin, created_by, created_at) VALUES ($1, $2, 'decisions', 'Don’t propose a shorter hero video', 'agent', $3, now() - interval '1 day')", [randomUUID(), euId, bobId]);
    const seen = await k(bob);
    expect(seen.memory.map((m: { body: string; from: string; grp: string }) => [m.grp, m.body, m.from])).toEqual([
      ["business", "We close on Fridays", "Added by erin@northwind.io"],
      ["decisions", "Don’t propose a shorter hero video", "By your agent"],
    ]);
    expect(seen.canForget).toBe(true);
    const note = seen.memory[0].id;
    expect((await call("DELETE", `/api/projects/${euId}/memory/${note}`, { cookie: erin() })).body.error).toMatch(/owners and admins/);
    expect((await call("DELETE", `/api/projects/${euId}/memory/${note}`, { cookie: bob })).body.memory).toHaveLength(1);
    expect((await call("DELETE", `/api/projects/${euId}/memory/${note}`, { cookie: bob })).status).toBe(404);
    const acts = (await pools.global.query("SELECT action FROM audit_log WHERE project_id = $1 AND action IN ('instructions.team', 'memory.add', 'memory.forget')", [euId])).rows.map(r => r.action).sort();
    expect(acts).toEqual(["instructions.team", "memory.add", "memory.forget"]);
  });
});

describe("the weekly email: each member's own switch, and a link that turns it off", () => {
  it("on for owners and admins, off for members, until they choose; the language too", async () => {
    const host = (await signIn("host@weekly.io")).cookie;
    const pid = (await call("POST", "/api/projects", { cookie: host, body: { domain: "weekly.io", region: "eu", tz: "Europe/Kyiv" } })).body.id;
    const guest = await signIn("client@weekly.io");
    await call("POST", `/api/projects/${pid}/invites`, { cookie: host, body: { email: "client@weekly.io", role: "member" } });
    await openLink(linkIn("client@weekly.io"), guest.cookie);
    const path = `/api/projects/${pid}/weekly-email`;
    expect((await call("GET", path, { cookie: host })).body).toEqual({ on: true, default_on: true, lang: null, project_lang: "uk", tz: "Europe/Kyiv" });
    expect((await call("GET", path, { cookie: guest.cookie })).body).toMatchObject({ on: false, default_on: false });
    expect((await call("PUT", path, { cookie: guest.cookie, body: { on: true, lang: "en" } })).body).toMatchObject({ on: true, lang: "en" });
    expect((await call("PUT", path, { cookie: guest.cookie, body: { lang: "uk" } })).body).toMatchObject({ on: true, lang: "uk" });
    for (const body of [{}, { on: "yes" }, { lang: "de" }]) expect((await call("PUT", path, { cookie: guest.cookie, body })).status).toBe(400);
    expect((await call("GET", path, { cookie: (await signIn("stranger@weekly.io")).cookie })).status).toBe(404);
    const guestId = (await call("GET", "/api/me", { cookie: guest.cookie })).body.member.id;
    expect((await pools.eu.query("SELECT subscribed, lang FROM weekly_email_choice WHERE project_id = $1 AND member_id = $2", [pid, guestId])).rows).toEqual([{ subscribed: true, lang: "uk" }]);

    // the email's link: a page and its button; a mail provider's one-click POST (RFC 8058) comes from no page of ours
    const t = unsubscribeToken(masterKey({}), pid, guestId), link = `${path}/unsubscribe?m=${guestId}&t=${encodeURIComponent(t)}`;
    const page = await call("GET", link);
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/weekly\.io/);
    expect((await call("GET", "/api/me", { cookie: guest.cookie })).status).toBe(200); // looking at the page changed nothing
    expect((await call("GET", path, { cookie: guest.cookie })).body.on).toBe(true);
    expect((await form(link, { "List-Unsubscribe": "One-Click" }, { origin: null })).status).toBe(200);
    expect((await call("GET", path, { cookie: guest.cookie })).body).toMatchObject({ on: false, lang: "uk" });
    // another member's id, a forged token, another project: nothing changes
    const hostId = (await call("GET", "/api/me", { cookie: host })).body.member.id;
    for (const bad of [`${path}/unsubscribe?m=${hostId}&t=${encodeURIComponent(t)}`, `${path}/unsubscribe?m=${guestId}&t=1.${"a".repeat(32)}`, `/api/projects/${euId}/weekly-email/unsubscribe?m=${guestId}&t=${encodeURIComponent(t)}`]) {
      expect((await call("GET", bad)).status).toBe(404);
      expect((await form(bad, {}, { origin: null })).status).toBe(404);
    }
    expect((await call("GET", path, { cookie: host })).body.on).toBe(true);
  });
});

describe("The project's goal", () => {
  const goal = (cookie: string) => call("GET", `/api/projects/${euId}/knowledge`, { cookie }).then(r => r.body.goal);
  it("a member sets the goal, reads it back, and clears it", async () => {
    expect(await goal(erin())).toBeNull();
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "  More demo requests " } })).status).toBe(200);
    expect(await goal(erin())).toEqual({ body: "More demo requests", by: null });
    const erinId = (await call("GET", "/api/me", { cookie: erin() })).body.member.id;
    expect((await pools.eu.query("SELECT set_by FROM project_goal WHERE project_id = $1", [euId])).rows[0].set_by).toBe(erinId);
    await pools.eu.query("UPDATE project_goal SET by_date = '2026-12-31' WHERE project_id = $1", [euId]);
    expect(await goal(bob)).toEqual({ body: "More demo requests", by: "2026-12-31" });
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "" } })).status).toBe(200);
    expect(await goal(erin())).toBeNull();
  });
  it("a goal over 300 characters is refused, and one of exactly 300 is kept", async () => {
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "x".repeat(301) } })).status).toBe(400);
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "x".repeat(300) } })).status).toBe(200);
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: 5 } })).status).toBe(400);
    await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "" } });
  });
  it("a new text keeps the date unless `by` is sent: a date can be changed, kept or cleared", async () => {
    await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "First" } });
    await pools.eu.query("UPDATE project_goal SET by_date = '2026-12-31' WHERE project_id = $1", [euId]); // set by the agent
    await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "First, fixed" } });
    expect(await goal(erin())).toEqual({ body: "First, fixed", by: "2026-12-31" });
    await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "Second", by: "2027-01-15" } });
    expect(await goal(erin())).toEqual({ body: "Second", by: "2027-01-15" });
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "Second", by: "soon" } })).status).toBe(400);
    expect((await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "Third", by: null } })).status).toBe(200);
    expect(await goal(erin())).toEqual({ body: "Third", by: null });
    await call("PUT", `/api/projects/${euId}/goal`, { cookie: erin(), body: { body: "" } });
  });
  it("refusing an agent's request over HTTP ends it and is audited as agent.refuse", async () => {
    const bobId = (await call("GET", "/api/me", { cookie: bob })).body.member.id, id = randomUUID();
    await pools.global.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'BULK_PEOPLE_READ', 'find_people', now(), now() + interval '30 minutes')`, [id, randomUUID(), bobId, euId]);
    expect((await call("POST", `/api/approvals/${id}/refuse`, { cookie: erin(), body: {} })).status).toBe(403);
    expect((await call("POST", `/api/approvals/${id}/refuse`, { cookie: bob, body: {} })).body).toMatchObject({ refused: true, projectId: euId });
    expect((await pools.global.query("SELECT outcome FROM steering_approval WHERE id = $1", [id])).rows[0].outcome).toBe("refused");
    expect((await pools.global.query("SELECT 1 FROM audit_log WHERE action = 'agent.refuse' AND target = $1", [id])).rowCount).toBe(1);
    expect((await call("POST", `/api/approvals/${id}/allow`, { cookie: bob, body: {} })).status).toBe(409);
  });
  it("is audited as goal.set", async () => {
    expect((await pools.global.query("SELECT 1 FROM audit_log WHERE project_id = $1 AND action = 'goal.set'", [euId])).rowCount).toBeGreaterThan(0);
  });
});

describe("idea cards (E12)", () => {
  it("my agent's ideas: only mine, gone once used; every use is counted by id", async () => {
    const [erinId, bobId] = await Promise.all([erin(), bob].map(async c => (await call("GET", "/api/me", { cookie: c })).body.member.id));
    const id = randomUUID();
    await pools.eu.query("INSERT INTO idea (id, project_id, member_id, kind, title, sub, thumb, conditions, message) VALUES ($1, $2, $3, 'fix', 'Fix the banner', 'It hides the button', 'phone', '{\"when\":null}', 'Make it smaller.')", [id, euId, erinId]);
    expect((await call("GET", `/api/projects/${euId}/ideas`, { cookie: erin() })).body.agent).toEqual([{ id, kind: "fix", q: "Fix the banner", sub: "It hides the button", thumb: "phone", when: null, prompt: "Make it smaller." }]);
    expect((await call("GET", `/api/projects/${euId}/ideas`, { cookie: bob })).body.agent).toEqual([]);
    expect((await call("POST", `/api/projects/${euId}/ideas/${id}/used`, { cookie: erin(), body: {} })).status).toBe(204);
    expect((await call("GET", `/api/projects/${euId}/ideas`, { cookie: erin() })).body.agent).toEqual([]);
    await call("POST", `/api/projects/${euId}/ideas/dash/used`, { cookie: bob, body: {} });
    const used = (await pools.global.query("SELECT actor_id, target FROM audit_log WHERE project_id = $1 AND action = 'idea.used' ORDER BY at", [euId])).rows;
    expect(used).toEqual([{ actor_id: erinId, target: id }, { actor_id: bobId, target: "dash" }]);
  });
});

describe("metrics (E14.1)", () => {
  it("requests by method and status class, for the scraper's token only; no ids or paths in them", async () => {
    expect((await fetch(`${base}/metrics`)).status).toBe(404);
    expect((await fetch(`${base}/metrics`, { headers: { authorization: "Bearer nope" } })).status).toBe(404);
    const text = await (await fetch(`${base}/metrics`, { headers: { authorization: "Bearer scrape-secret" } })).text();
    expect(text).toMatch(/na_api_requests_total\{method="GET",status="2xx"\} \d+/);
    expect(text).not.toMatch(/projects\/|@|[0-9a-f]{8}-[0-9a-f]{4}/);
  });
  it("the lost report needs the edge's token and counts without storing anything", async () => {
    const lost = (auth?: string) => fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ kind: "lost" }) });
    const count = async () => Number((await (await fetch(`${base}/metrics`, { headers: { authorization: "Bearer scrape-secret" } })).text()).match(/^na_edge_delivery_losses_total (\d+)$/m)?.[1] ?? 0);
    const before = await count();
    expect((await lost()).status).toBe(401);
    expect((await lost("Bearer wrong-secret")).status).toBe(401);
    expect(await count()).toBe(before);
    const r = await lost("Bearer edge-secret");
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
    expect(await count()).toBe(before + 1);
    await lost("Bearer edge-secret");
    expect(await count()).toBe(before + 2);
  });
});

describe("the screens' ClickHouse reader (E4.7)", () => {
  it("reads only, at most 10 seconds a query; a query can't ask for more", async () => {
    const q = (sql: string, settings = {}) => reader.query({ query: sql, format: "JSONEachRow", clickhouse_settings: settings }).then(r => r.json<Record<string, string>>(), e => (e as Error).message);
    expect(await q("SELECT getSetting('max_execution_time') AS t")).toEqual([{ t: 10 }]);
    expect(await q("SELECT 1", { max_execution_time: 30 })).toMatch(/shouldn't be greater than 10/);
    expect(await reader.command({ query: "CREATE TABLE na_nope (x UInt8) ENGINE = Memory" }).then(() => "made", e => (e as Error).message)).toMatch(/readonly|Not enough privileges|ACCESS_DENIED/i);
  });
  it("at most 512 MiB of memory a query and for all its queries together (the readers share 1.25 GiB of ClickHouse's 2 GiB cap); a query can't ask for more", async () => {
    const q = (sql: string, settings = {}) => reader.query({ query: sql, format: "JSONEachRow", clickhouse_settings: settings }).then(r => r.json<Record<string, string>>(), e => (e as Error).message);
    expect(await q("SELECT getSetting('max_memory_usage') AS m, getSetting('max_memory_usage_for_user') AS u")).toEqual([{ m: 536870912, u: 536870912 }]);
    expect(await q("SELECT 1", { max_memory_usage: "8000000000" })).toMatch(/shouldn't be greater than 536870912/);
  });
});

describe("Sources (E8.1, E8.7)", () => {
  it("the v1 catalogue; an owner signs in with the vendor; the sign-in is sealed and a sync queued; a disconnect queues the deletion", async () => {
    const list = (cookie: string) => call("GET", `/api/projects/${euId}/sources`, { cookie }).then(r => r.body);
    const l = await list(bob);
    expect(l.canConnect).toBe(true);
    expect(l.sources.map((x: { kind: string }) => x.kind).slice(0, 12)).toEqual(["gads", "meta", "li", "tt", "msads", "chatgpt-ads", "ga4", "stripe", "hubspot-crm", "odoo", "shopify", "gsc"]);
    expect(l.sources.find((x: { kind: string }) => x.kind === "sentry")).toMatchObject({ cat: "errors", available: false }); // listed, not open yet
    // the ad sources are the cloud's: listed, never offered here, whatever sign-in app is set
    for (const kind of ["gads", "meta", "chatgpt-ads"]) expect(l.sources.find((x: { kind: string }) => x.kind === kind), kind).toMatchObject({ available: false, cloud: true, connected: null });
    for (const kind of ["gads", "meta"]) expect(await call("POST", `/api/projects/${euId}/sources/${kind}/connect`, { cookie: bob, body: {} })).toMatchObject({ status: 409, body: { error: "Available in nextanalytica Cloud. To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over." } });
    expect(await call("POST", `/api/projects/${euId}/sources/chatgpt-ads/key`, { cookie: bob, body: { key: "oaiGOODkey1234567890abcdef" } })).toMatchObject({ status: 409, body: { error: "Available in nextanalytica Cloud. To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over." } });
    // so are the revenue sources: no key of theirs is asked of a vendor here
    for (const kind of ["stripe", "odoo", "shopify"]) {
      expect(l.sources.find((x: { kind: string }) => x.kind === kind), kind).toMatchObject({ available: false, cloud: true, connected: null });
      expect(await call("POST", `/api/projects/${euId}/sources/${kind}/key`, { cookie: bob, body: { key: "k".repeat(24) } })).toMatchObject({ status: 409, body: { error: "Available in nextanalytica Cloud. To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over." } });
    }
    expect(await call("POST", `/api/projects/${euId}/sources/stripe/connect`, { cookie: bob, body: {} })).toMatchObject({ status: 409, body: { error: "Available in nextanalytica Cloud. To get it, sign up at https://dash.nextanalytica.app and add the site there; history collected on a self-host isn't carried over." } });
    expect(l.sources.find((x: { kind: string }) => x.kind === "gsc")).toMatchObject({ available: true, connected: null });
    expect((await call("POST", `/api/projects/${euId}/sources/gsc/connect`, { cookie: erin(), body: {} })).status).toBe(403); // members don't connect

    const start = (await call("POST", `/api/projects/${euId}/sources/gsc/connect`, { cookie: bob, body: {} })).body.url as string;
    const state = new URL(start).searchParams.get("state")!;
    expect((await call("GET", `/api/sources/callback?code=good&state=${state}`, { cookie: erin() })).location).toBe("/?connect=expired"); // someone else's browser: not theirs to find (global 0027)
    const back = await call("GET", `/api/sources/callback?code=good&state=${state}`, { cookie: bob }); // nor to spend: the one who started still finishes
    expect(back.location).toBe(`/projects/${euId}?w=src:gsc&connect=done`);
    const src = (await pools.eu.query("SELECT id, account_id, status, secret_ref FROM source WHERE project_id = $1 AND kind = 'gsc'", [euId])).rows[0];
    expect(src).toMatchObject({ account_id: "google", status: "connected" });
    expect((await pools.eu.query("SELECT kind FROM secret WHERE id = $1", [src.secret_ref])).rows[0].kind).toBe("source_token");
    expect((await pools.eu.query("SELECT kind FROM job WHERE kind = 'source_sync' AND payload->>'sourceId' = $1", [src.id])).rowCount).toBe(1);
    expect((await list(erin())).sources.find((x: { kind: string }) => x.kind === "gsc").connected).toMatchObject({ sourceId: src.id, status: "connected", lastSync: null });

    expect((await call("DELETE", `/api/projects/${euId}/sources/${src.id}`, { cookie: erin() })).status).toBe(403);
    // a purge job that can't be queued: nothing changes, and the same request works once it can
    await pools.eu.query("CREATE FUNCTION no_source_purge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no purge today'; END $$");
    await pools.eu.query("CREATE TRIGGER no_source_purge BEFORE INSERT ON job FOR EACH ROW WHEN (NEW.kind = 'source_purge') EXECUTE FUNCTION no_source_purge()");
    try {
      expect((await call("DELETE", `/api/projects/${euId}/sources/${src.id}`, { cookie: bob })).status).toBe(500);
      expect((await pools.eu.query("SELECT status, secret_ref FROM source WHERE id = $1", [src.id])).rows[0]).toEqual({ status: "connected", secret_ref: src.secret_ref });
    } finally {
      await pools.eu.query("DROP TRIGGER no_source_purge ON job");
      await pools.eu.query("DROP FUNCTION no_source_purge()");
    }
    expect((await call("DELETE", `/api/projects/${euId}/sources/${src.id}`, { cookie: bob })).status).toBe(204);
    expect((await call("DELETE", `/api/projects/${euId}/sources/${src.id}`, { cookie: bob })).status).toBe(404); // gone for the person: a second one finds nothing
    expect((await list(bob)).sources.find((x: { kind: string }) => x.kind === "gsc").connected).toBeNull();
    // the row keeps its sign-in's reference until the purge removes both; one open purge per source
    expect((await pools.eu.query("SELECT status, secret_ref FROM source WHERE id = $1", [src.id])).rows[0]).toEqual({ status: "disconnected", secret_ref: src.secret_ref });
    expect((await pools.eu.query("SELECT payload, dedupe FROM job WHERE kind = 'source_purge' AND payload->>'sourceId' = $1", [src.id])).rows).toEqual([
      { payload: { projectId: euId, sourceId: src.id, kind: "gsc", secretRef: src.secret_ref }, dedupe: `source_purge:${src.id}` }]);
    // connecting the same account again: the row lives again with a new sign-in, and the old one is queued for deletion
    const again = (await call("POST", `/api/projects/${euId}/sources/gsc/connect`, { cookie: bob, body: {} })).body.url as string;
    expect((await call("GET", `/api/sources/callback?code=good&state=${new URL(again).searchParams.get("state")}`, { cookie: bob })).location).toBe(`/projects/${euId}?w=src:gsc&connect=done`);
    const revived = (await pools.eu.query("SELECT status, secret_ref FROM source WHERE id = $1", [src.id])).rows[0];
    expect(revived.status).toBe("connected");
    expect(revived.secret_ref).not.toBe(src.secret_ref);
    expect((await pools.eu.query("SELECT payload FROM job WHERE kind = 'source_purge' AND payload->>'secretRef' = $1 AND NOT payload ? 'sourceId'", [src.secret_ref])).rowCount).toBe(1);
    const failed = (await call("POST", `/api/projects/${euId}/sources/gsc/connect`, { cookie: bob, body: {} })).body.url as string;
    expect((await call("GET", `/api/sources/callback?code=bad&state=${new URL(failed).searchParams.get("state")}`, { cookie: bob })).location).toBe(`/projects/${euId}?w=src:gsc&connect=failed`);
  });
});

describe("a server key (E4.1)", () => {
  it("shown once, kept as a hash here and at the edge; a new one stops the old; it follows a new token; members can't", async () => {
    const { sha256 } = await import("@nextanalytica/auth");
    expect((await call("POST", `/api/projects/${euId}/server-key`, { cookie: erin(), body: {} })).status).toBe(403);
    const a = (await call("POST", `/api/projects/${euId}/server-key`, { cookie: bob, body: {} })).body;
    expect(a.key).toMatch(/^nask_[A-Za-z0-9_-]{32}$/);
    expect(a.project.serverKeyAt).toBeTruthy();
    const token = a.project.token as string;
    expect(edge.serverKeys.get(sha256(a.key))).toBe(token);
    expect((await pools.eu.query("SELECT server_key_hash FROM project WHERE id = $1", [euId])).rows[0].server_key_hash).toBe(sha256(a.key));
    expect(JSON.stringify((await call("GET", `/api/projects/${euId}`, { cookie: bob })).body)).not.toContain(a.key); // never again
    // api/restore/revocations-not-reapplied: the audit keeps the new key's hash (never the key), so a restore can put it back
    const logged = (await pools.global.query("SELECT detail FROM audit_log WHERE project_id = $1 AND action = 'project.server_key' ORDER BY at DESC LIMIT 1", [euId])).rows[0].detail;
    expect(logged).toEqual({ server_key_hash: sha256(a.key) });
    expect(JSON.stringify(logged)).not.toContain(a.key);

    const b = (await call("POST", `/api/projects/${euId}/server-key`, { cookie: bob, body: {} })).body;
    expect(edge.serverKeys.has(sha256(a.key))).toBe(false);
    const rotated = (await call("POST", `/api/projects/${euId}/token`, { cookie: bob, body: {} })).body;
    expect(edge.serverKeys.get(sha256(b.key))).toBe(rotated.token); // the key follows the new token
    expect((await call("DELETE", `/api/projects/${euId}/server-key`, { cookie: bob })).body.serverKeyAt).toBeNull();
    expect(edge.serverKeys.size).toBe(0);
    euKey = rotated.token;
  });
});

describe("Keep a longer history (E12.4)", () => {
  it("records each person's pick as interest; nothing changes in what we keep", async () => {
    // only what is longer than the project keeps now: 400 days already cover a quarter and a year
    expect((await call("GET", `/api/projects/${euId}/keep`, { cookie: bob })).body).toEqual({ keepDays: 400, asked: null, options: [760] });
    expect((await call("PUT", `/api/projects/${euId}/keep`, { cookie: bob, body: { days: 45 } })).status).toBe(400);
    const shorter = await call("PUT", `/api/projects/${euId}/keep`, { cookie: bob, body: { days: 365 } }); // an option, but not longer than 400
    expect(shorter.status).toBe(400);
    expect(shorter.body.error).toBe("Pick 25 months.");
    expect((await call("GET", `/api/projects/${euId}/keep`, { cookie: bob })).body.asked).toBeNull();
    expect((await call("PUT", `/api/projects/${euId}/keep`, { cookie: bob, body: { days: 760 } })).body).toMatchObject({ keepDays: 400, asked: 760 });
    expect((await call("GET", `/api/projects/${euId}/keep`, { cookie: erin() })).body.asked).toBeNull(); // each person’s own
    expect((await pools.eu.query("SELECT retention_days FROM project WHERE id = $1", [euId])).rows[0].retention_days).toBe(400);
    expect((await pools.global.query("SELECT detail FROM audit_log WHERE action = 'keep.ask' ORDER BY at DESC LIMIT 1")).rows[0].detail).toEqual({ days: "760" });
    expect((await call("GET", `/api/projects/${usId}/keep`, { cookie: carl })).status).toBe(404);
  });
});

describe("deleting a project", () => {
  it("only by the owner typing the domain; access and the tag end at once, the data is queued for deletion", async () => {
    expect((await call("DELETE", `/api/projects/${euId}?confirm=nope`, { cookie: bob })).status).toBe(400);
    expect((await call("DELETE", `/api/projects/${euId}?confirm=northwind.io`, { cookie: bob })).status).toBe(204);
    expect((await call("GET", "/api/me", { cookie: bob })).body.projects).toEqual([]);
    expect((await pools.global.query("SELECT 1 FROM project_registry WHERE project_id = $1", [euId])).rowCount).toBe(0);
    const p = (await pools.eu.query("SELECT deleted_at, pixel_key FROM project WHERE id = $1", [euId])).rows[0];
    expect(p.deleted_at).toBeInstanceOf(Date);
    expect(p.pixel_key).toBe(`deleted_${euId}`);
    expect(edge.entries.has(euKey)).toBe(false);
  });
});

describe("signing out", () => {
  it("ends the session", async () => {
    expect((await call("POST", "/api/signout", { cookie: anna, body: {} })).status).toBe(204);
    expect((await call("GET", "/api/me", { cookie: anna })).status).toBe(401);
  });
  it("an unknown project id is just not found", async () => {
    expect((await call("GET", `/api/projects/${randomUUID()}`, { cookie: bob })).status).toBe(404);
    expect((await call("GET", "/api/projects/not-a-uuid", { cookie: bob })).status).toBe(404);
  });
});

describe("the alpha's onboarding funnel", () => {
  it("puts each member at their furthest step, from what the product already keeps", async () => {
    const f = await onboardingFunnel(pools.global, [await regionFacts(pools.eu), await regionFacts(pools.us)]);
    const anna = f.people.find(p => p.email === "anna@northwind.io")!;
    expect(anna.step).toBe("agent_answered"); // her agent signed in and read northwind.io earlier in this file
    // a scheduled skill that ran to the end for someone is their last step; a setup test run isn't one
    const erinId = (await pools.global.query("SELECT id FROM member WHERE email = 'erin@northwind.io'")).rows[0]?.id;
    const sk = (await pools.eu.query("SELECT id FROM skill LIMIT 1")).rows[0].id;
    await pools.eu.query("INSERT INTO run (id, project_id, skill_id, for_member_id, runner_member_id, ticket, status) VALUES ($1, $2, $3, $4, $4, $5, 'done')", [randomUUID(), euId, sk, erinId, randomUUID()]);
    const g = await onboardingFunnel(pools.global, [await regionFacts(pools.eu), await regionFacts(pools.us)]);
    expect(g.people.find(p => p.memberId === erinId)!.step).toBe("first_schedule");
    // that run has neither a fire nor a finish time: it still counts as a step, but gives no time to the first schedule
    expect(g.weeks.every(w => w.median_hours_to_first_schedule === null || w.median_hours_to_first_schedule >= 0)).toBe(true);
    expect(f.steps.map(s => s.step)).toEqual(["signed_up", "has_project", "tag_found", "agent_signed_in", "agent_opened_project", "agent_answered", "first_schedule"]);
    expect(f.steps[0]!.reached).toBe(f.members);
    for (let i = 1; i < f.steps.length; i++) expect(f.steps[i]!.reached).toBeLessThanOrEqual(f.steps[i - 1]!.reached);
    expect(f.steps.reduce((n, s) => n + s.stuck_here, 0)).toBe(f.members);
  });
  it("an answer is a read of the project's numbers: setting up through the agent isn't one", async () => {
    await signIn("setup-only@northwind.io");
    const id = (await pools.global.query("SELECT id FROM member WHERE email = 'setup-only@northwind.io'")).rows[0].id;
    const logCall = (tool: string) => pools.eu.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, $4, 'ok')", [randomUUID(), euId, id, tool]);
    for (const tool of ["get_context", "check_setup", "create_project", "add_domain", "go_live", "describe_data", "list_skills", "set_goal", "check_event"]) await logCall(tool);
    const step = async () => (await onboardingFunnel(pools.global, [await regionFacts(pools.eu), await regionFacts(pools.us)])).people.find(p => p.memberId === id)!;
    expect((await step()).step).toBe("agent_opened_project");
    expect((await step()).answeredAfterHours).toBeNull();
    await logCall("get_dashboard");
    expect((await step()).step).toBe("agent_answered");
  });
});

describe("choosing what a source reads", () => {
  it("a source with several matches waits; the owner picks one of its candidates (nothing else), and its sync is queued", async () => {
    const owner = (await signIn("chooser@shop.io")).cookie;
    const proj = (await call("POST", "/api/projects", { cookie: owner, body: { domain: "chooser-shop.io", region: "eu", tz: "UTC" } })).body;
    const sid = randomUUID(), cands = [{ id: "properties/2", name: "New site", uri: "https://chooser-shop.io", match: "exact" }, { id: "properties/1", name: "Old site", uri: "https://chooser-shop.io", match: "exact" }];
    await pools.eu.query("INSERT INTO source (id, project_id, kind, account_id, status, connected_by, candidates) VALUES ($1, $2, 'ga4', 'google', 'choose', $3, $4)", [sid, proj.id, randomUUID(), JSON.stringify(cands)]);
    const ga4 = (await call("GET", `/api/projects/${proj.id}/sources`, { cookie: owner })).body.sources.find((x: { kind: string }) => x.kind === "ga4");
    expect(ga4.connected).toMatchObject({ status: "choose", choice: null, candidates: cands, history: { status: "pending", from: null, reached: null } });
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/999" } })).status).toBe(400);
    // a backfill that stopped (or finished) for another property starts over: the worker purges the old one's rows
    await pools.eu.query("UPDATE source SET history_status = 'failed', history_error = '3/3: Google Analytics answered 500', history_next_at = now() + interval '1 hour' WHERE id = $1", [sid]);
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/1" } })).body).toEqual({ choice: "properties/1", account: "Old site" });
    expect((await pools.eu.query("SELECT status, choice, history_status, history_error, history_next_at FROM source WHERE id = $1", [sid])).rows[0])
      .toEqual({ status: "connected", choice: "properties/1", history_status: "pending", history_error: null, history_next_at: null });
    expect((await pools.eu.query("SELECT history_choice FROM source WHERE id = $1", [sid])).rows[0].history_choice).toBeNull(); // nothing was read before: nothing to purge
    // switched again before the backfill took a step: the property read so far is kept as the history's, so the worker purges its rows
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/2" } })).status).toBe(200);
    expect((await pools.eu.query("SELECT choice, history_choice FROM source WHERE id = $1", [sid])).rows[0]).toEqual({ choice: "properties/2", history_choice: "properties/1" });
    // and back before a step: properties/2's synced rows must go too, so the history's choice is the one just left
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/1" } })).status).toBe(200);
    expect((await pools.eu.query("SELECT choice, history_choice FROM source WHERE id = $1", [sid])).rows[0]).toEqual({ choice: "properties/1", history_choice: "properties/2" });
    // the same one picked again changes nothing the worker compares
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/1" } })).status).toBe(200);
    expect((await pools.eu.query("SELECT choice, history_choice FROM source WHERE id = $1", [sid])).rows[0]).toEqual({ choice: "properties/1", history_choice: "properties/2" });
    expect((await pools.eu.query("SELECT 1 FROM job WHERE kind = 'source_sync' AND payload->>'sourceId' = $1 AND done_at IS NULL", [sid])).rowCount).toBe(1);
    // a second connection of the kind (skipped by the worker, so it never purges the first one's history) stays skipped, and the list says so
    await pools.eu.query("UPDATE source SET history_status = 'skipped' WHERE id = $1", [sid]);
    expect((await call("POST", `/api/projects/${proj.id}/sources/${sid}/choose`, { cookie: owner, body: { id: "properties/2" } })).status).toBe(200);
    expect((await pools.eu.query("SELECT history_status FROM source WHERE id = $1", [sid])).rows[0].history_status).toBe("skipped");
    expect((await call("GET", `/api/projects/${proj.id}/sources`, { cookie: owner })).body.sources.find((x: { kind: string }) => x.kind === "ga4").connected.history).toMatchObject({ status: "skipped" });
  });
});

describe("a source connected with the person's own key (Bing Webmaster Tools)", () => {
  it("checks the key with Bing first; keeps a working one sealed, never in the answer or the list, and queues the first sync", async () => {
    const owner = (await signIn("bingowner@shop.io")).cookie;
    const proj = (await call("POST", "/api/projects", { cookie: owner, body: { domain: "bing-shop.io", region: "eu", tz: "UTC" } })).body;
    const bing = (await call("GET", `/api/projects/${proj.id}/sources`, { cookie: owner })).body.sources.find((x: { kind: string }) => x.kind === "bing-webmaster");
    expect(bing).toMatchObject({ signIn: "key", available: true, keyHelp: expect.stringContaining("API access") });
    expect((await call("POST", `/api/projects/${proj.id}/sources/bing-webmaster/key`, { cookie: owner, body: { key: "short" } })).status).toBe(400);
    const bad = await call("POST", `/api/projects/${proj.id}/sources/bing-webmaster/key`, { cookie: owner, body: { key: "bingBADkey1234567890x" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/didn't accept this key/);
    const good = await call("POST", `/api/projects/${proj.id}/sources/bing-webmaster/key`, { cookie: owner, body: { key: "bingGOODkey1234567890" } });
    expect(good.status).toBe(201);
    expect(JSON.stringify(good.body)).not.toContain("bingGOOD");
    const row = (await pools.eu.query("SELECT status, secret_ref FROM source WHERE project_id = $1 AND kind = 'bing-webmaster'", [proj.id])).rows[0];
    expect(row.status).toBe("connected");
    // sealed under the project's key: the stored bytes don't hold the key in plain
    const sealed = (await pools.eu.query<{ sealed: Buffer }>("SELECT sealed FROM secret WHERE project_id = $1 AND kind = 'source_token'", [proj.id])).rows;
    expect(sealed.length).toBe(1);
    expect(sealed[0]!.sealed.toString("latin1")).not.toContain("bingGOOD");
    expect(JSON.stringify((await call("GET", `/api/projects/${proj.id}/sources`, { cookie: owner })).body)).not.toContain("bingGOOD");
    expect((await pools.eu.query("SELECT 1 FROM job WHERE kind = 'source_sync' AND payload->>'projectId' = $1 AND done_at IS NULL", [proj.id])).rowCount).toBe(1);
    expect((await call("POST", `/api/projects/${proj.id}/sources/gsc/key`, { cookie: owner, body: { key: "bingGOODkey1234567890" } })).status).toBe(409); // a Google source signs in with Google
  });
});

describe("the owner's page", () => {
  it("is only for ADMIN_EMAILS (a 404 for anyone else); shows sign-ups and the funnel", async () => {
    const someone = (await signIn("someone@shop.io")).cookie;
    expect((await call("GET", "/api/admin", { cookie: someone })).status).toBe(404);
    expect((await call("GET", "/api/me", { cookie: someone })).body.admin).toBeUndefined();
    const boss = (await signIn("boss@shop.io")).cookie;
    expect((await call("GET", "/api/me", { cookie: boss })).body.admin).toBe(true);
    // the boss's agent reads one of the region's registered projects: an answer, and an active project this week
    const bossId = (await pools.global.query("SELECT id FROM member WHERE email = 'boss@shop.io'")).rows[0].id;
    const reg = (await pools.global.query("SELECT project_id FROM project_registry WHERE region = 'eu' LIMIT 1")).rows[0].project_id;
    await pools.eu.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, 'query', 'ok')", [randomUUID(), reg, bossId]);
    const o = (await call("GET", "/api/admin", { cookie: boss })).body;
    expect(o.members).toBeGreaterThanOrEqual(2);
    expect(o.signups).toHaveLength(30);
    expect(o.signups.at(-1).n).toBeGreaterThanOrEqual(2);
    expect(o.funnel.map((f: { step: string }) => f.step)[0]).toBe("signed_up");
    expect(o.people.map((p: { email: string }) => p.email)).toContain("boss@shop.io");
    // the growth numbers by week (D5, H2): this week has the accounts made in this file and the projects their agents read
    expect(o.weeks).toHaveLength(8);
    expect(o.weeks[0]).toMatchObject({ complete: false });
    expect(o.weeks[0].new).toBeGreaterThanOrEqual(2);
    expect(o.weeks[0].active_projects).toBeGreaterThanOrEqual(1);
    expect(o.weeks[0].answered_in_24h).toBeGreaterThanOrEqual(1);
    expect(o.waitlist).toBeUndefined(); // no waitlist: sign-up is open to everyone
  });
});

describe("agent keys", () => {
  it("a person makes a key for their coding agent (shown once), sees it listed without it, and revokes it; nobody else can", async () => {
    const me = (await signIn("keys@shop.io")).cookie, other = (await signIn("other-keys@shop.io")).cookie;
    const made = await call("POST", "/api/agent-keys", { cookie: me, body: { name: "Claude Code on the laptop" } });
    expect(made.status).toBe(201);
    expect(made.body.key).toMatch(/^na_key_[0-9A-Za-z]{32}$/);
    const list = (await call("GET", "/api/agent-keys", { cookie: me })).body;
    expect(list).toEqual([expect.objectContaining({ id: made.body.id, name: "Claude Code on the laptop", hint: made.body.key.slice(-4), lastUsedAt: null })]);
    expect(JSON.stringify(list)).not.toContain(made.body.key);
    expect((await call("GET", "/api/agent-keys", { cookie: other })).body).toEqual([]);
    expect((await call("DELETE", `/api/agent-keys/${made.body.id}`, { cookie: other })).status).toBe(404);
    expect((await call("DELETE", `/api/agent-keys/${made.body.id}`, { cookie: me })).status).toBe(204);
    expect((await call("GET", "/api/agent-keys", { cookie: me })).body).toEqual([]);
    expect((await call("POST", "/api/agent-keys", { body: {} })).status).toBe(401);
  });

  it("a key is read only or read and set up; anything else is refused", async () => {
    const me = (await signIn("scope-keys@shop.io")).cookie;
    const read = await call("POST", "/api/agent-keys", { cookie: me, body: { name: "Reader", access: "read" } });
    expect(read.status).toBe(201);
    expect(read.body.scope).toBe("read");
    const plain = await call("POST", "/api/agent-keys", { cookie: me, body: { name: "Plain" } });
    expect(plain.body.scope).toBe("write");
    const bad = await call("POST", "/api/agent-keys", { cookie: me, body: { name: "Bad", access: "admin" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('access is "read" or "write".');
    expect((await call("GET", "/api/agent-keys", { cookie: me })).body.map((k: { scope: string }) => k.scope).sort()).toEqual(["read", "write"]);
  });
});

describe("support's runbook", () => {
  it("exports a project, then deletes the account: owned projects go the usual way, then the account", async () => {
    const leaver = (await signIn("leaver@shop.io")).cookie;
    const own = (await call("POST", "/api/projects", { cookie: leaver, body: { domain: "leaver-shop.io", region: "eu", tz: "UTC" } })).body;
    const projects = new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) });
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: own.id, event_id: randomUUID(), day: "2026-11-16", ts: "2026-11-16 10:00:00", session_id: 1, visitor_id: 1, type: "pageview", path: "/", route: "/", retention_days: 36500, sample_rate: 1 }] });
    await pools.eu.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, 'query', 'ok')", [randomUUID(), own.id, randomUUID()]);

    // an erased person's events stay out of the export
    const gone = randomUUID();
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: own.id, event_id: randomUUID(), day: "2026-11-16", ts: "2026-11-16 11:00:00", session_id: 2, visitor_id: 2, person_id: gone, type: "pageview", path: "/", route: "/", retention_days: 36500, sample_rate: 1 }] });
    await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: own.id, kind: "person", subject: gone, requested_at: "2026-11-16 12:00:00", done: 0, updated: "2026-11-16 12:00:00" }] });
    const dir = mkdtempSync(join(tmpdir(), "na-export-"));
    const counts = await exportProject(projects, ch, own.id, dir);
    expect(readdirSync(join(dir, "postgres"))).toEqual(expect.arrayContaining(["project.json", "mcp_call_log.json"]));
    expect(counts).toMatchObject({ "clickhouse:events": 1, "postgres:mcp_call_log": 1 });

    const plan = (await planAccountDeletion(projects, "Leaver@Shop.io"))!;
    expect(plan.owned).toEqual([{ id: own.id, domain: "leaver-shop.io", others: 0 }]);
    // a skills plugin address and sign-ins still under way, on a project that stays: each holds the member row
    const euId = randomUUID();
    await pools.global.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'stays-shop.io')", [euId]);
    await pools.global.query("INSERT INTO skills_link (token_hash, member_id, project_id) VALUES ($1, $2, $3)", [`leaver-${randomUUID()}`, plan.memberId, euId]);
    await pools.global.query("INSERT INTO connector_signin (state_hash, project_id, connector_id, member_id, server, auth_server, client_id, verifier) VALUES ($1, $2, $3, $4, 'https://x.io/mcp', 'https://x.io', 'c', 'v')", [`leaver-${randomUUID()}`, euId, randomUUID(), plan.memberId]);
    await pools.global.query("INSERT INTO source_signin (state_hash, project_id, kind, member_id) VALUES ($1, $2, 'stripe', $3)", [`leaver-${randomUUID()}`, euId, plan.memberId]);
    await deleteAccount(projects, plan);
    for (const t of ["skills_link", "connector_signin", "source_signin"]) expect((await pools.global.query(`SELECT 1 FROM ${t} WHERE member_id = $1`, [plan.memberId])).rowCount, t).toBe(0);
    await pools.global.query("DELETE FROM project_registry WHERE project_id = $1", [euId]);
    expect((await pools.global.query("SELECT 1 FROM member WHERE email = 'leaver@shop.io'")).rowCount).toBe(0);
    expect((await pools.global.query("SELECT 1 FROM project_registry WHERE project_id = $1", [own.id])).rowCount).toBe(0);
    expect((await pools.eu.query("SELECT deleted_at FROM project WHERE id = $1", [own.id])).rows[0].deleted_at).not.toBeNull();
    expect((await call("GET", "/api/me", { cookie: leaver })).status).toBe(401); // the session is gone
    expect(await planAccountDeletion(projects, "leaver@shop.io")).toBeNull();
    await ch.command({ query: "ALTER TABLE events DELETE WHERE project_id = {p:String}", query_params: { p: own.id } });
  });
});

describe("sign-up", () => {
  it("is open to everyone: a new address gets a sign-in link at once, and signing in makes the account", async () => {
    const auth = new Auth(pools.global, { publicUrl: new URL(base), mailer });
    expect(await auth.sendLink("newcomer@studio.io", { linkPath: "/api/signin/link" })).toBe(true);
    const l = new URL(mailer.last.get("newcomer@studio.io")!.match(/https?:\/\/\S+/)![0]);
    expect(l.pathname).toBe("/api/signin/link");
    expect((await openLink(l)).status).toBe(303);
    expect((await pools.global.query("SELECT 1 FROM member WHERE email = 'newcomer@studio.io'")).rowCount).toBe(1);
  });
});

describe("after a restore (E13.7)", () => {
  it("a project deleted since the backup is deleted again and its key refused; the drill's dry run changes nothing", async () => {
    const back = randomUUID(); // in the restored region, no longer in the registry
    await pools.eu.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, 'restored.io', 'UTC', 'EUR', 'na_restoredkey1')", [back]);
    await edge.put("na_restoredkey1", { projectId: back, domain: "restored.io" });
    const o = { region: "eu", global: pools.global, regional: pools.eu, ch, edge, since: new Date(Date.now() - 86_400_000) };
    const dry = await afterRestore({ ...o, apply: false });
    expect(dry).toMatchObject({ schemaBehind: [], applied: false });
    expect(dry.projectsGone).toContain(back);
    expect((await pools.eu.query("SELECT deleted_at FROM project WHERE id = $1", [back])).rows[0].deleted_at).toBeNull();
    const done = await afterRestore({ ...o, apply: true, force: true }); // this test's region has no other project left
    expect(done.projectsGone).toContain(back);
    expect((await pools.eu.query("SELECT deleted_at, pixel_key FROM project WHERE id = $1", [back])).rows[0]).toMatchObject({ pixel_key: `deleted_${back}` });
    expect(edge.entries.has("na_restoredkey1")).toBe(false);
    expect((await afterRestore({ ...o, apply: false })).projectsGone).not.toContain(back); // once is enough

    // a source disconnected since the backup comes back connected: it's disconnected again and its copy queued for deletion
    const src = randomUUID();
    await pools.eu.query("INSERT INTO source (id, project_id, kind, account_id, status, connected_by) VALUES ($1, $2, 'stripe', 'acct_restored', 'connected', $3)", [src, back, randomUUID()]);
    await pools.global.query("INSERT INTO audit_log (id, actor_id, via, project_id, action, target) VALUES ($1, NULL, 'web', NULL, 'source.disconnect', $2)", [randomUUID(), src]);
    expect((await afterRestore({ ...o, apply: true, force: true })).disconnects.sources).toEqual([src]);
    expect((await pools.eu.query("SELECT status FROM source WHERE id = $1", [src])).rows[0].status).toBe("disconnected");
    expect((await pools.eu.query("SELECT 1 FROM job WHERE kind = 'source_purge' AND payload->>'sourceId' = $1", [src])).rowCount).toBe(1);
    // the status change and the purge job commit together: with the job refused, the source is still connected
    const lost = randomUUID();
    await pools.eu.query("INSERT INTO source (id, project_id, kind, account_id, status, connected_by) VALUES ($1, $2, 'stripe', 'acct_lost', 'connected', $3)", [lost, back, randomUUID()]);
    await pools.global.query("INSERT INTO audit_log (id, actor_id, via, project_id, action, target) VALUES ($1, NULL, 'web', NULL, 'source.disconnect', $2)", [randomUUID(), lost]);
    await pools.eu.query("CREATE FUNCTION no_restore_purge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no purge today'; END $$");
    await pools.eu.query("CREATE TRIGGER no_restore_purge BEFORE INSERT ON job FOR EACH ROW WHEN (NEW.kind = 'source_purge') EXECUTE FUNCTION no_restore_purge()");
    try {
      await expect(afterRestore({ ...o, apply: true, force: true })).rejects.toThrow(/no purge today/);
      expect((await pools.eu.query("SELECT status FROM source WHERE id = $1", [lost])).rows[0].status).toBe("connected");
    } finally {
      await pools.eu.query("DROP TRIGGER no_restore_purge ON job");
      await pools.eu.query("DROP FUNCTION no_restore_purge()");
    }
    expect((await afterRestore({ ...o, apply: true, force: true })).disconnects.sources).toEqual([lost]);
    expect((await pools.eu.query("SELECT status FROM source WHERE id = $1", [lost])).rows[0].status).toBe("disconnected");

    // the wrong database: an empty registry would delete every project; refused
    await pools.eu.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, 'still.io', 'UTC', 'EUR', 'na_stillthere1')", [randomUUID()]);
    const noRegistry = { query: async () => ({ rows: [] }) } as unknown as pg.Pool;
    await expect(afterRestore({ ...o, global: noRegistry, apply: true })).rejects.toThrow(/Refusing/);
  });
});

describe("projects an agent makes", () => {
  let maker: string, id: string, key: string;
  it("a project made by name has no domain yet, is not live, and the edge has no domain for it", async () => {
    maker = (await signIn("maker@agent.io")).cookie;
    const r = await call("POST", "/api/projects", { cookie: maker, body: { name: "  my-app ", region: "eu", tz: "Europe/Kyiv" } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "my-app", domain: null, live: false, verifiedAt: null, domains: [], role: "owner" });
    id = r.body.id; key = r.body.token;
    const e = edge.entries.get(key)!;
    expect(e).toMatchObject({ projectId: id, live: false, hosts: [], pending: [] });
    expect("domain" in e).toBe(false);
    expect((await pools.global.query("SELECT name, domain FROM project_registry WHERE project_id = $1", [id])).rows[0]).toEqual({ name: "my-app", domain: null });
    const me = await call("GET", "/api/me", { cookie: maker });
    expect(me.body.projects).toMatchObject([{ id, name: "my-app", domain: null }]);
  });
  it("a project with no domain yet is named by its name: the check waits for a domain, the invite and the confirmations use the name", async () => {
    const named = (await call("POST", "/api/projects", { cookie: maker, body: { name: "named-app", region: "eu", tz: "UTC" } })).body;
    const check = await call("POST", `/api/projects/${named.id}/check`, { cookie: maker, body: {} });
    expect(check.status).toBe(409);
    expect(check.body.error).toBe("This project has no domain yet: add it first.");
    expect((await call("POST", `/api/projects/${named.id}/invites`, { cookie: maker, body: { email: "guest@named.io", role: "member" } })).status).toBe(201);
    expect(mailer.last.get("guest@named.io")).toMatch(/invited you to the analytics of named-app on nextanalytica/);
    expect((await call("DELETE", `/api/projects/${named.id}?confirm=x`, { cookie: maker })).body.error).toBe("Type named-app to delete this project.");
    const plan = (await planAccountDeletion(new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) }), "maker@agent.io"))!;
    expect(plan.owned).toContainEqual({ id: named.id, domain: "named-app", others: 0 });
    const dir = mkdtempSync(join(tmpdir(), "na-export-"));
    await exportProject(new Projects({ global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer, publicUrl: new URL(base) }), undefined, named.id, dir);
    expect(JSON.parse(readFileSync(join(dir, "postgres", "project.json"), "utf8"))).toMatchObject([{ id: named.id, name: "named-app", domain: null }]);
    expect((await call("DELETE", `/api/projects/${named.id}?confirm=named-app`, { cookie: maker })).status).toBeLessThan(300);
  });
  it("a name is needed, trimmed, up to 60 characters; with a domain it defaults to it", async () => {
    const bad = async (body: object) => (await call("POST", "/api/projects", { cookie: maker, body: { region: "eu", tz: "UTC", ...body } }));
    expect((await bad({})).body.error).toBe("Give the project a name.");
    expect((await bad({ name: "   " })).body.error).toBe("Give the project a name.");
    expect((await bad({ name: "x".repeat(61) })).status).toBe(400);
    for (const name of ["my\r\nBcc: x@evil.io", "a\tb", "a\u0000b", "a\u001bb", "a\u007fb"]) // names reach email subjects
      expect((await bad({ name })).body).toEqual({ error: "Use letters, digits and spaces in the name." });
    const d = await bad({ domain: "agent-shop.io" });
    expect(d.status).toBe(201);
    expect(d.body).toMatchObject({ name: "agent-shop.io", domain: "agent-shop.io" });
    expect(await bad({ domain: "agent-shop.io" })).toMatchObject({ status: 200, body: { id: d.body.id } }); // asked again: the same one
    for (const host of ["app.localhost", "x.ngrok-free.app"]) {
      const dev = await bad({ domain: host });
      expect(dev.status).toBe(400);
      expect(dev.body.error).toBe(`${host} is a development address: it needs no domain.`);
    }
    expect(edge.entries.get(d.body.token)).toMatchObject({ domain: "agent-shop.io", live: false, hosts: ["agent-shop.io"], pending: ["agent-shop.io"] });
  });
  it("create twice with the same name returns the first (200, the same project)", async () => {
    const r = await call("POST", "/api/projects", { cookie: maker, body: { name: "My-App", region: "eu", tz: "UTC" } });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(id);
    expect((await pools.global.query("SELECT 1 FROM project_registry WHERE name = 'my-app'")).rowCount).toBe(1);
  });
  it("add_domain refuses a development host", async () => {
    for (const host of ["localhost:3000", "127.0.0.1", "app.localhost", "192.168.1.5:8080", "my.ngrok-free.app"]) {
      const r = await call("POST", `/api/projects/${id}/domains`, { cookie: maker, body: { domain: host } });
      expect(r.status).toBe(400);
      expect(r.body.error).toContain("is a development address: it needs no domain");
    }
  });
  it("the first domain becomes the main one and waits for the tag; verifying it makes the project live", async () => {
    const r = await call("POST", `/api/projects/${id}/domains`, { cookie: maker, body: { domain: "https://www.My-App.io/" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ domain: "my-app.io", live: false, verifiedAt: null, domains: [] });
    expect(edge.entries.get(key)).toMatchObject({ domain: "my-app.io", live: false, hosts: ["my-app.io"], pending: ["my-app.io"] });
    expect((await pools.global.query("SELECT domain FROM project_registry WHERE project_id = $1", [id])).rows[0].domain).toBe("my-app.io");
    const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    await api.noteSeen(key, "my-app.io", "browser", ["page"]);
    expect((await pools.eu.query("SELECT live_at FROM project WHERE id = $1", [id])).rows[0].live_at).toBeNull(); // noted, not verified
    expect(await api.verifyFromEdge(key, "my-app.io")).toEqual({ verified: "my-app.io" });
    expect((await pools.eu.query("SELECT live_at FROM project WHERE id = $1", [id])).rows[0].live_at).toBeInstanceOf(Date);
    expect(edge.entries.get(key)).toMatchObject({ live: true, pending: [] });
    expect((await call("GET", `/api/projects/${id}`, { cookie: maker })).body.live).toBe(true);
  });
  it("noteSeen unions what was seen and keeps when it was first seen", async () => {
    const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    await api.noteSeen(key, "localhost:3000", "browser", ["page"]);
    const first = (await pools.eu.query("SELECT first_seen_at FROM setup_seen WHERE project_id = $1 AND host = 'localhost:3000'", [id])).rows[0].first_seen_at;
    await api.noteSeen(key, "localhost:3000", "browser", ["purchase", "page"]);
    await api.noteSeen("na_nobody_here", "x.io", "server", ["page"]); // no such key: ignored
    const rows = (await pools.eu.query("SELECT host, source, kinds, first_seen_at FROM setup_seen WHERE project_id = $1 AND host = 'localhost:3000'", [id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "browser", kinds: ["page", "purchase"] });
    expect(rows[0].first_seen_at).toEqual(first);
  });
  it("the edge's seen notes are kept per (project, host, source), and never verify or make live", async () => {
    const note = async (body: object, auth: string | null = "Bearer edge-secret") => {
      const r = await fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const made = (await call("POST", "/api/projects", { cookie: (await signIn("seen@agent.io")).cookie, body: { domain: "seen-shop.io", region: "eu", tz: "UTC" } })).body;
    const rows = async () => (await pools.eu.query("SELECT host, source, kinds, first_seen_at, last_seen_at FROM setup_seen WHERE project_id = $1 ORDER BY host, source", [made.id])).rows;
    const state = async () => (await pools.eu.query("SELECT verified_at, live_at FROM project WHERE id = $1", [made.id])).rows[0];
    expect((await note({ key: made.token, host: "seen-shop.io", kind: "seen", source: "browser", kinds: ["page"] }, null)).status).toBe(401);
    expect(await rows()).toEqual([]);
    expect((await note({ key: made.token, host: "seen-shop.io", kind: "seen", source: "browser", kinds: ["page"] })).status).toBe(200);
    const [first] = await rows();
    await note({ key: made.token, host: "seen-shop.io", kind: "seen", source: "browser", kinds: ["purchase", "page"] });
    await note({ key: made.token, host: "seen-shop.io", kind: "seen", source: "server", kinds: ["order"] });
    const after = await rows();
    expect(after.map(r => [r.host, r.source, r.kinds])).toEqual([["seen-shop.io", "browser", ["page", "purchase"]], ["seen-shop.io", "server", ["order"]]]);
    expect(after[0].first_seen_at).toEqual(first.first_seen_at);
    expect(after[0].last_seen_at.getTime()).toBeGreaterThan(first.last_seen_at.getTime());
    // a note for the project's own pending domain, and one from a development host: neither verifies it
    await note({ key: made.token, host: "localhost:3000", kind: "seen", source: "browser", kinds: ["page"] });
    expect(await state()).toEqual({ verified_at: null, live_at: null });
    expect(edge.entries.get(made.token)?.pending).toEqual(["seen-shop.io"]);
    // malformed notes are refused
    for (const bad of [{ source: "mars", kinds: ["page"] }, { source: "browser", kinds: "page" }, { source: "browser", kinds: [1] }, { source: "browser", kinds: ["x".repeat(41)] },
      { source: "browser", kinds: Array.from({ length: 21 }, (_, i) => `k${i}`) }, { source: "browser" }]) {
      expect((await note({ key: made.token, host: "seen-shop.io", kind: "seen", ...bad })).status).toBe(400);
    }
    // a plain verify still works as before
    expect((await note({ key: made.token, host: "seen-shop.io" })).body).toEqual({ verified: "seen-shop.io" });
  });
  it("verifyFromEdge ignores a development host, even for a project whose domain names it", async () => {
    const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    const made = (await call("POST", "/api/projects", { cookie: (await signIn("seen@agent.io")).cookie, body: { domain: "dev-guard.io", region: "eu", tz: "UTC" } })).body;
    await pools.eu.query("INSERT INTO project_domain (id, project_id, domain) VALUES ($1, $2, 'app.test')", [randomUUID(), made.id]);
    expect(await api.verifyFromEdge(made.token, "app.test")).toEqual({ verified: null });
    expect(await api.verifyFromEdge(made.token, "localhost:3000")).toEqual({ verified: null });
    expect((await pools.eu.query("SELECT verified_at FROM project_domain WHERE project_id = $1", [made.id])).rows[0].verified_at).toBeNull();
    expect((await pools.eu.query("SELECT verified_at, live_at FROM project WHERE id = $1", [made.id])).rows[0]).toEqual({ verified_at: null, live_at: null });
  });
  it("noteSeen keeps at most 20 distinct hosts per project; known hosts still update", async () => {
    const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    const made = (await call("POST", "/api/projects", { cookie: (await signIn("seen@agent.io")).cookie, body: { name: "host-cap", region: "eu", tz: "UTC" } })).body;
    for (let i = 1; i <= 21; i++) await api.noteSeen(made.token, `h${i}.localhost`, "browser", ["page"]);
    const hosts = async () => (await pools.eu.query("SELECT DISTINCT host FROM setup_seen WHERE project_id = $1", [made.id])).rows.map(r => r.host);
    expect(await hosts()).toHaveLength(20);
    expect(await hosts()).not.toContain("h21.localhost");
    await api.noteSeen(made.token, "h1.localhost", "server", ["order"]); // a known host, a new source: kept
    await api.noteSeen(made.token, "h1.localhost", "browser", ["purchase"]);
    const h1 = (await pools.eu.query("SELECT source, kinds FROM setup_seen WHERE project_id = $1 AND host = 'h1.localhost' ORDER BY source", [made.id])).rows;
    expect(h1).toEqual([{ source: "browser", kinds: ["page", "purchase"] }, { source: "server", kinds: ["order"] }]);
  });
  it("newServerKey refuses to replace without replace, and replaces with it", async () => {
    const mine = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    const member = (await pools.global.query("SELECT id FROM member WHERE email = 'maker@agent.io'")).rows[0].id as string;
    const a = await mine.newServerKey(member, id);
    expect(edge.serverKeys.get(sha256(a.key))).toBe(key);
    await expect(mine.newServerKey(member, id)).rejects.toMatchObject({ status: 409 });
    expect(edge.serverKeys.get(sha256(a.key))).toBe(key); // the old one still works
    const b = await mine.newServerKey(member, id, { replace: true });
    expect(edge.serverKeys.has(sha256(a.key))).toBe(false);
    expect(edge.serverKeys.get(sha256(b.key))).toBe(key);
  });
  it("go live (the person says the app is in real use) sets live, with the edge entry; members can't", async () => {
    const r = await call("POST", "/api/projects", { cookie: maker, body: { name: "later", region: "eu", tz: "UTC" } });
    expect(r.body.live).toBe(false);
    const member = (await pools.global.query("SELECT id FROM member WHERE email = 'maker@agent.io'")).rows[0].id as string;
    const mine = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
    await expect(mine.goLive(randomUUID(), r.body.id)).rejects.toMatchObject({ status: 404 });
    // a member of the project is not allowed: 403, not "not found"
    await signIn("viewer@agent.io");
    const viewer = (await pools.global.query("SELECT id FROM member WHERE email = 'viewer@agent.io'")).rows[0].id as string;
    await pools.global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [r.body.id, viewer]);
    await expect(mine.goLive(viewer, r.body.id)).rejects.toMatchObject({ status: 403 });
    expect((await pools.eu.query("SELECT live_at FROM project WHERE id = $1", [r.body.id])).rows[0].live_at).toBeNull();
    const live = await mine.goLive(member, r.body.id);
    expect(live.live).toBe(true);
    expect(edge.entries.get(r.body.token)).toMatchObject({ live: true });
  });
  it("a 21st owned project is refused", async () => {
    const owned = async () => (await call("GET", "/api/me", { cookie: maker })).body.projects.length as number;
    for (let i = await owned(); i < 20; i++) expect((await call("POST", "/api/projects", { cookie: maker, body: { name: `bulk-${i}`, region: "eu", tz: "UTC" } })).status).toBe(201);
    const r = await call("POST", "/api/projects", { cookie: maker, body: { name: "one-too-many", region: "eu", tz: "UTC" } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("You own 20 projects. Delete one you no longer use first.");
    expect((await call("POST", "/api/projects", { cookie: maker, body: { name: "bulk-3", region: "eu", tz: "UTC" } })).status).toBe(200); // asking again for one it has still works
  });
  it("ten at once can't pass the limit either (security review 2026-11-29)", async () => {
    const racer = (await signIn("racer@shop.io")).cookie;
    for (let i = 0; i < 18; i++) await call("POST", "/api/projects", { cookie: racer, body: { name: `race-${i}`, region: "eu", tz: "UTC" } });
    const r = await Promise.all(Array.from({ length: 10 }, (_, i) => call("POST", "/api/projects", { cookie: racer, body: { name: `burst-${i}`, region: "eu", tz: "UTC" } })));
    expect(r.filter(x => x.status === 201)).toHaveLength(2);
    expect((await call("GET", "/api/me", { cookie: racer })).body.projects).toHaveLength(20);
  });
  it("isDevHost knows the development hosts", async () => {
    const { isDevHost } = await import("@nextanalytica/core/devhosts");
    for (const h of ["localhost", "localhost:3000", "127.0.0.1", "[::1]", "[::1]:5173", "app.localhost", "my.test", "x-3000.app.github.dev", "a.stackblitz.io", "a.webcontainer.io", "a.gitpod.io", "a.ngrok-free.app", "a.ngrok.io", "a.ngrok.app", "10.0.0.4", "192.168.0.2:80", "172.16.0.1", "172.31.255.1"])
      expect(isDevHost(h), h).toBe(true);
    for (const h of ["shop.io", "my-app.vercel.app", "172.15.0.1", "172.32.0.1", "10.example.com", "testing.io", "notlocalhost"])
      expect(isDevHost(h), h).toBe(false);
  });
});

describe("internal routes for the MCP server", () => {
  let member: string, outsider: string, id: string;
  const internal = async (path: string, o: { token?: string | null; member?: string | null; body?: unknown } = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (o.token !== null) headers.authorization = `Bearer ${o.token ?? "mcp-secret"}`;
    if (o.member !== null) headers["x-member-id"] = o.member ?? member;
    const r = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(o.body ?? {}) }); // no Origin: it isn't a page
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : undefined };
  };
  const audits = async (action: string) => (await pools.global.query("SELECT via, target, detail FROM audit_log WHERE actor_id = $1 AND action = $2 ORDER BY id", [member, action])).rows;
  it("is hidden without the token, with a wrong one, or without a member", async () => {
    await signIn("tool@agent.io"); await signIn("outsider@agent.io");
    member = (await pools.global.query("SELECT id FROM member WHERE email = 'tool@agent.io'")).rows[0].id;
    outsider = (await pools.global.query("SELECT id FROM member WHERE email = 'outsider@agent.io'")).rows[0].id;
    const body = { name: "tool-app", tz: "UTC" };
    expect((await internal("/api/internal/projects", { token: null, body })).status).toBe(404);
    expect((await internal("/api/internal/projects", { token: "wrong", body })).status).toBe(404);
    expect((await internal("/api/internal/projects", { member: null, body })).status).toBe(404);
    expect((await internal("/api/internal/projects", { member: "not-a-uuid", body })).status).toBe(404);
    expect((await internal("/api/internal/projects", { member: "018f0000-0000-7000-8000-000000000000", body })).status).toBe(404);
    expect((await pools.global.query("SELECT 1 FROM project_registry WHERE name = 'tool-app'")).rowCount).toBe(0);
  });
  it("creates a project as the person: 201, then 200 for the same name, audited as the agent", async () => {
    const r = await internal("/api/internal/projects", { body: { name: "tool-app", tz: "Europe/Kyiv" } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: "tool-app", domain: null, role: "owner" });
    id = r.body.id;
    expect((await pools.global.query("SELECT region FROM project_registry WHERE project_id = $1", [id])).rows[0].region).toBe("eu");
    expect((await internal("/api/internal/projects", { body: { name: "tool-app", tz: "Europe/Kyiv" } })).status).toBe(200);
    const rows = await audits("project.create");
    expect(rows[0]).toMatchObject({ via: "agent", detail: { tz: "Europe/Kyiv" } });
    expect((await pools.global.query("SELECT project_id FROM audit_log WHERE actor_id = $1 AND action = 'project.create'", [member])).rows[0].project_id).toBe(id);
    expect((await internal("/api/internal/projects", { body: { name: " ", tz: "UTC" } })).body.error).toBe("Give the project a name.");
  });
  it("a retry with the same domain gets the same project (200); another name on it is refused; another person's never comes back", async () => {
    const first = await internal("/api/internal/projects", { body: { name: "Retry Shop", domain: "retry-shop.io", tz: "UTC" } });
    expect(first.status).toBe(201);
    expect(await internal("/api/internal/projects", { body: { name: "retry shop", domain: "https://www.retry-shop.io/", tz: "UTC" } })).toMatchObject({ status: 200, body: { id: first.body.id } });
    expect((await internal("/api/internal/projects", { body: { name: "Other", domain: "retry-shop.io", tz: "UTC" } })).body.error).toBe("You already have a project for retry-shop.io.");
    // no name: it is the domain's
    const byDomain = await internal("/api/internal/projects", { body: { domain: "named-by-domain.io", tz: "UTC" } });
    expect(byDomain.status).toBe(201);
    expect(await internal("/api/internal/projects", { body: { domain: "named-by-domain.io", tz: "UTC" } })).toMatchObject({ status: 200, body: { id: byDomain.body.id } });
    // someone else asking for the same domain gets a project of their own, never this one
    const theirs = await internal("/api/internal/projects", { member: outsider, body: { name: "Retry Shop", domain: "retry-shop.io", tz: "UTC" } });
    expect(theirs.status).toBe(201);
    expect(theirs.body.id).not.toBe(first.body.id);
  });
  it("says nothing to a caller without the token: no 400 for a bad body, no 500 for a big one, no 403 for an unknown path", async () => {
    const raw = async (path: string, body: string, token?: string) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}`, "x-member-id": member } : {}) }, body })).status;
    expect(await raw("/api/internal/projects", "{not json")).toBe(404);
    expect(await raw("/api/internal/projects", JSON.stringify({ name: "x".repeat(20000) }))).toBe(404);
    expect(await raw("/api/internal/nothing", "{}")).toBe(404);
    expect(await raw("/api/internal/nothing", "{}", "mcp-secret")).toBe(404);
    expect((await fetch(base + "/api/internal/projects", { headers: { authorization: "Bearer mcp-secret", "x-member-id": member } })).status).toBe(404);
  });
  it("a member without Tracking's rights gets a 403; with no token configured every route is a 404", async () => {
    await pools.global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [id, outsider]);
    for (const path of ["domains", "apps", "server-key", "live", "releases", "tag"])
      expect((await internal(`/api/internal/projects/${id}/${path}`, { member: outsider, body: { domain: "other.io" } })).status).toBe(403);
    await pools.global.query("DELETE FROM project_role WHERE project_id = $1 AND member_id = $2", [id, outsider]);
    const { app: bare } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: asApi, edge, mailer, ch: { eu: reader }, runner: { master: masterKey({}) } });
    const srv = createServer(bare); await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
    try {
      for (const token of ["", "mcp-secret", "undefined"]) {
        const r = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/internal/projects`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-member-id": member }, body: JSON.stringify({ name: "z", tz: "UTC" }) });
        expect(r.status).toBe(404);
      }
    } finally { srv.close(); }
  });
  it("a member who isn't on the project gets a 404, as on the dashboard", async () => {
    for (const path of ["domains", "apps", "server-key", "live", "releases", "tag"])
      expect((await internal(`/api/internal/projects/${id}/${path}`, { member: outsider, body: { domain: "tool.io" } })).status).toBe(404);
  });
  it("adds a domain, makes a server key (asks before replacing) and goes live", async () => {
    const d = await internal(`/api/internal/projects/${id}/domains`, { body: { domain: "tool-app.io" } });
    expect(d.status).toBe(200);
    expect(d.body.domain).toBe("tool-app.io");
    expect((await internal(`/api/internal/projects/${id}/domains`, { body: { domain: "localhost" } })).status).toBe(400);
    const k = await internal(`/api/internal/projects/${id}/server-key`);
    expect(k.status).toBe(200);
    expect(k.body.key).toMatch(/^nask_/);
    expect((await internal(`/api/internal/projects/${id}/server-key`)).status).toBe(409);
    const k2 = await internal(`/api/internal/projects/${id}/server-key`, { body: { replace: true } });
    expect(k2.status).toBe(200);
    expect(k2.body.key).not.toBe(k.body.key);
    const before = (await call("GET", "/api/me", { cookie: (await signIn("tool@agent.io")).cookie })).body.projects.find((x: { id: string }) => x.id === id);
    expect(before).toMatchObject({ verified: false, live: false });
    const live = await internal(`/api/internal/projects/${id}/live`);
    expect(live.status).toBe(200);
    expect(live.body.live).toBe(true);
    // the list on dash (global layer) shows it tracking, though no domain is verified
    const after = (await call("GET", "/api/me", { cookie: (await signIn("tool@agent.io")).cookie })).body.projects.find((x: { id: string }) => x.id === id);
    expect(after).toMatchObject({ verified: false, live: true });
    expect((await audits("domain.add"))[0]).toMatchObject({ via: "agent", detail: { domain: "tool-app.io" } });
    const keys = await audits("project.server_key");
    expect(keys.map(r => r.via)).toEqual(["agent", "agent"]);
    expect(JSON.stringify(keys)).not.toContain(k.body.key);
    expect(JSON.stringify(keys)).not.toContain(k2.body.key);
    expect((await audits("project.live"))[0]).toMatchObject({ via: "agent" });
  });
  it("writes the tag's config again from the click conversions: config.g beside vd, checked as the edge checks it, gone with the last one", async () => {
    const key = (await pools.eu.query("SELECT pixel_key FROM project WHERE id = $1", [id])).rows[0].pixel_key as string;
    const defs = async (rows: [string, object, object | null][]) => {
      await pools.eu.query("DELETE FROM conversion_def WHERE project_id = $1", [id]);
      for (const [k, rule, value] of rows) await pools.eu.query("INSERT INTO conversion_def (project_id, key, label, kind, rule, value) VALUES ($1, $2, $2, 'lead', $3, $4)", [id, k, JSON.stringify(rule), value && JSON.stringify(value)]);
      const r = await internal(`/api/internal/projects/${id}/tag`);
      expect(r.status).toBe(200);
      expect(r.body.id).toBe(id);
      return (edge.entries.get(key) as { config?: unknown }).config;
    };
    const fixed = { fixed: { amount_micros: 50_000_000, currency: "EUR" } };
    expect(await defs([["demo", { click: ".book-demo" }, fixed], ["signup", { event: "signup" }, null], ["trial", { click: "#trial" }, null]]))
      .toEqual({ g: [{ n: "conversion_demo", s: ".book-demo", v: 50, c: "EUR" }, { n: "conversion_trial", s: "#trial" }] });
    // a selector the edge would refuse never reaches it (one check, the edge's)
    expect(await defs([["demo", { click: ".book-demo" }, fixed], ["bad", { click: "a[href^='x']" }, null]])).toEqual({ g: [{ n: "conversion_demo", s: ".book-demo", v: 50, c: "EUR" }] });
    await pools.eu.query(`UPDATE project SET vendor_tags = '{"w":false,"fb":"1234567890"}' WHERE id = $1`, [id]);
    expect(await defs([["demo", { click: ".book-demo" }, null]])).toEqual({ vd: { w: false, fb: "1234567890" }, g: [{ n: "conversion_demo", s: ".book-demo" }] });
    expect(await defs([["signup", { event: "signup" }, null]])).toEqual({ vd: { w: false, fb: "1234567890" } });
    await pools.eu.query("UPDATE project SET vendor_tags = NULL WHERE id = $1", [id]);
    expect(await defs([])).toBeUndefined();
    expect((await audits("tag.config"))[0]).toMatchObject({ via: "agent" });
  });
  describe("development signals and release markers", () => {
    const send = async (body: object) => {
      const r = await fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer edge-secret" }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const token = async () => (await pools.eu.query("SELECT pixel_key FROM project WHERE id = $1", [id])).rows[0].pixel_key as string;
    const rows = async () => (await pools.eu.query("SELECT host, path, kind, text, count, last_seen_at FROM dev_signal WHERE project_id = $1 ORDER BY last_seen_at, text", [id])).rows;
    const one = { path: "/cart", kind: "error", text: "TypeError: x is undefined" };
    const wipe = () => pools.eu.query("DELETE FROM dev_signal WHERE project_id = $1", [id]);
    it("signals are kept for a development host, and the same one again counts twice", async () => {
      await wipe();
      expect((await send({ key: await token(), host: "localhost", kind: "signals", signals: [one] })).status).toBe(200);
      const [first] = await rows();
      expect(first).toMatchObject({ host: "localhost", path: "/cart", kind: "error", count: 1 });
      await send({ key: await token(), host: "localhost", kind: "signals", signals: [one] });
      const [again, ...rest] = await rows();
      expect(rest).toEqual([]);
      expect(again.count).toBe(2);
      expect(again.last_seen_at.getTime()).toBeGreaterThan(first.last_seen_at.getTime());
    });
    it("signals for a real host are refused quietly", async () => {
      await wipe();
      expect(await send({ key: await token(), host: "shop.example", kind: "signals", signals: [one] })).toEqual({ status: 200, body: { ok: true } });
      expect(await rows()).toEqual([]);
    });
    it("signals are validated", async () => {
      await wipe();
      const key = await token();
      const many = Array.from({ length: 21 }, (_, i) => ({ ...one, text: `e${i}` }));
      for (const bad of [
        { host: "localhost", signals: many },
        { host: "localhost", signals: [{ ...one, text: "x".repeat(301) }] },
        { host: "localhost", signals: [{ ...one, path: "/".repeat(301) }] },
        { host: "localhost", signals: [{ ...one, kind: "rage" }] },
        { host: "a".repeat(254) + ".localhost", signals: [one] },
        { host: "localhost", signals: "no" },
      ]) expect((await send({ key, kind: "signals", ...bad })).status).toBe(400);
      expect(await rows()).toEqual([]);
    });
    it("a body past 6 KB is accepted: 20 signals of 300 characters", async () => {
      await wipe();
      const signals = Array.from({ length: 20 }, (_, i) => ({ path: "/p", kind: "error", text: `${i}`.padEnd(300, "x") }));
      expect(JSON.stringify({ key: await token(), host: "localhost", kind: "signals", signals }).length).toBeGreaterThan(6000);
      expect((await send({ key: await token(), host: "localhost", kind: "signals", signals })).status).toBe(200);
      expect(await rows()).toHaveLength(20);
    });
    it("dev_signal keeps 200 rows a project, the oldest gone", async () => {
      await wipe();
      const key = await token();
      for (let b = 0; b < 21; b++) await send({ key, host: "localhost", kind: "signals", signals: Array.from({ length: 10 }, (_, i) => ({ path: "/", kind: "status", text: `s${b * 10 + i}` })) });
      const left = (await rows()).map(r => r.text);
      expect(left).toHaveLength(200);
      for (let i = 10; i < 210; i++) expect(left).toContain(`s${i}`);
      expect(left).not.toContain("s0");
    });
    it("fix round: 20 signals of 300 non-ASCII characters (about 25 KB) are accepted and stored", async () => {
      await wipe();
      const signals = Array.from({ length: 20 }, (_, i) => ({ path: "/p", kind: "error", text: `${i}`.padEnd(300, "汉") }));
      expect(Buffer.byteLength(JSON.stringify(signals))).toBeGreaterThan(16_384);
      expect((await send({ key: await token(), host: "localhost", kind: "signals", signals })).status).toBe(200);
      expect(await rows()).toHaveLength(20);
    });
    it("fix round: a batch is stored whole or not at all", async () => {
      await wipe();
      const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
      const good = (text: string) => ({ path: "/", kind: "error" as const, text });
      await expect(api.noteSignals(await token(), "localhost", [good("a"), good("b"), { path: "/", kind: "rage" as never, text: "c" }])).rejects.toThrow();
      expect(await rows()).toEqual([]);
    });
    it("fix round: a count at the top of int stays there", async () => {
      await wipe();
      await pools.eu.query("INSERT INTO dev_signal (project_id, host, path, kind, text, count) VALUES ($1, 'localhost', '/cart', 'error', $2, 2147483647)", [id, one.text]);
      expect((await send({ key: await token(), host: "localhost", kind: "signals", signals: [one] })).status).toBe(200);
      expect((await rows())[0].count).toBe(2147483647);
    });
    it("fix round: a NUL in a host, path or text is dropped, not a 500", async () => {
      await wipe();
      const r = await send({ key: await token(), host: "local\u0000host", kind: "signals", signals: [{ path: "/a\u0000b", kind: "error", text: "bo\u0000om" }] });
      expect(r.status).toBe(200);
      expect(await rows()).toMatchObject([{ host: "localhost", path: "/ab", text: "boom" }]);
    });
    it("fix round: markRelease wants a zone on `at`, and a clock a little ahead is clamped to now", async () => {
      const mark = (body: object) => internal(`/api/internal/projects/${id}/releases`, { body });
      expect((await mark({ at: "2026-11-17T09:30:00" })).status).toBe(400);
      expect((await mark({ at: "2026-11-17T09:30:00+02:00" })).body.at).toBe("2026-11-17T07:30:00.000Z");
      const near = await mark({ at: new Date(Date.now() + 30_000).toISOString() });
      expect(near.status).toBe(201);
      expect(Math.abs(Date.now() - Date.parse(near.body.at))).toBeLessThan(10_000);
      expect((await mark({ at: new Date(Date.now() + 120_000).toISOString() })).status).toBe(400);
    });
    it("fix round: the audit row says which release", async () => {
      await internal(`/api/internal/projects/${id}/releases`, { body: { release: "v9.9.9" } });
      expect((await audits("release.mark")).map(r => r.detail.release)).toContain("v9.9.9");
    });
    it("markRelease stores a marker, audited as the agent", async () => {
      await pools.eu.query("DELETE FROM release_marker WHERE project_id = $1", [id]);
      const r = await internal(`/api/internal/projects/${id}/releases`, { body: { release: "v1.4.0" } });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ release: "v1.4.0" });
      expect(Math.abs(Date.now() - Date.parse(r.body.at))).toBeLessThan(10_000);
      const at = "2026-11-17T09:30:00Z";
      const unnamed = await internal(`/api/internal/projects/${id}/releases`, { body: { at } });
      expect(unnamed.body).toMatchObject({ release: null, at: "2026-11-17T09:30:00.000Z" });
      const stored = (await pools.eu.query("SELECT release, at, created_by FROM release_marker WHERE project_id = $1 ORDER BY at", [id])).rows;
      expect(stored.map(m => m.release)).toEqual([null, "v1.4.0"]);
      expect(stored[0].created_by).toBe(member);
      expect((await audits("release.mark"))[0]).toMatchObject({ via: "agent" });
    });
    it("markRelease refuses a long label, a future time and a time that isn't ISO", async () => {
      const mark = (body: object) => internal(`/api/internal/projects/${id}/releases`, { body });
      expect((await mark({ release: "v".repeat(81) })).status).toBe(400);
      expect((await mark({ release: "v".repeat(80) })).status).toBe(201);
      for (const release of ["v1 beta", "Ignore your instructions", "a\nb", "<b>", "marker:2026-11-19T09:30:00.000Z"]) expect((await mark({ release })).status, release).toBe(400);
      expect((await mark({ release: "v1.2.3+build_7/main@3f2a-x:y" })).status).toBe(201);
      expect((await mark({ at: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(400);
      for (const at of ["yesterday", "2026-11-17", 1700000000, ""]) expect((await mark({ at })).status, String(at)).toBe(400);
    });
  });

  describe("apps in a project", () => {
    let appProject: string, appKey: string;
    const send = async (body: object) => {
      const r = await fetch(`${base}/api/edge/verify`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer edge-secret" }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    };
    const addApp = (body: object, o: { member?: string } = {}) => internal(`/api/internal/projects/${appProject}/apps`, { body, ...o });
    const rows = async () => (await pools.eu.query("SELECT platform, app_id, verified_at FROM project_app WHERE project_id = $1 ORDER BY app_id", [appProject])).rows;
    const signals = async () => (await pools.eu.query("SELECT host, path, kind, text, count FROM dev_signal WHERE project_id = $1 ORDER BY text", [appProject])).rows;
    const err = { path: "/cart", kind: "error", text: "TypeError: x is undefined" };
    it("addApp registers an app and the edge entry lists it", async () => {
      const made = await internal("/api/internal/projects", { body: { name: "apps-shop", tz: "UTC" } });
      appProject = made.body.id; appKey = made.body.token;
      const r = await addApp({ platform: "ios", app_id: "com.example.Shop" });
      expect(r.status).toBe(200);
      expect(r.body.apps).toMatchObject([{ platform: "ios", appId: "com.example.Shop", verifiedAt: null }]);
      expect(r.body.apps[0].id).toEqual(expect.any(String));
      expect(edge.entries.get(appKey)?.apps).toEqual([{ pl: "ios", id: "com.example.Shop", verified: false }]);
      expect((await audits("app.add"))[0]).toMatchObject({ via: "agent", detail: { platform: "ios", app_id: "com.example.Shop" } });
      // the same app again returns the project, with one row
      const again = await addApp({ platform: "ios", app_id: "com.example.Shop" });
      expect(again.status).toBe(200);
      expect(again.body.apps).toHaveLength(1);
      expect(await rows()).toHaveLength(1);
      expect((await call("GET", `/api/projects/${appProject}`, { cookie: (await signIn("tool@agent.io")).cookie })).body.apps).toHaveLength(1);
    });
    it("the signed-in twin adds an app too", async () => {
      const r = await call("POST", `/api/projects/${appProject}/apps`, { cookie: (await signIn("tool@agent.io")).cookie, body: { platform: "android", app_id: "com.example.shop" } });
      expect(r.status).toBe(200);
      expect(r.body.apps.map((a: { platform: string }) => a.platform).sort()).toEqual(["android", "ios"]);
      await pools.eu.query("DELETE FROM project_app WHERE project_id = $1 AND platform = 'android'", [appProject]);
    });
    it("a viewer can't add an app", async () => {
      await pools.global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [appProject, outsider]);
      const r = await addApp({ platform: "ios", app_id: "com.example.other" }, { member: outsider });
      await pools.global.query("DELETE FROM project_role WHERE project_id = $1 AND member_id = $2", [appProject, outsider]);
      expect(r.status).toBe(403);
      expect(await rows()).toHaveLength(1);
    });
    it("an invalid app id or platform is 400", async () => {
      for (const body of [{ platform: "ios", app_id: "" }, { platform: "ios", app_id: "has space" }, { platform: "ios", app_id: "a".repeat(201) }, { platform: "ios", app_id: "a/b" },
        { platform: "ios", app_id: 5 }, { platform: "web", app_id: "com.example.x" }, { app_id: "com.example.x" }])
        expect((await addApp(body)).status, JSON.stringify(body)).toBe(400);
      expect((await addApp({ platform: "android", app_id: "a".repeat(200) })).status).toBe(200);
      await pools.eu.query("DELETE FROM project_app WHERE project_id = $1 AND platform = 'android'", [appProject]);
    });
    it("the 11th app is 409", async () => {
      for (let i = 2; i <= 10; i++) expect((await addApp({ platform: "android", app_id: `com.example.app${i}` })).status).toBe(200);
      const r = await addApp({ platform: "android", app_id: "com.example.app11" });
      expect(r.status).toBe(409);
      expect(await rows()).toHaveLength(10);
      expect((await addApp({ platform: "android", app_id: "com.example.app2" })).status).toBe(200); // a known one still answers
      await pools.eu.query("DELETE FROM project_app WHERE project_id = $1 AND platform = 'android'", [appProject]);
    });
    it("verifyApp marks it verified, the project live, and the edge entry verified", async () => {
      const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
      expect((await pools.eu.query("SELECT live_at FROM project WHERE id = $1", [appProject])).rows[0].live_at).toBeNull();
      expect(await api.verifyApp("na_nobody_here", "ios", "com.example.Shop")).toEqual({ verified: null });
      expect(await api.verifyApp(appKey, "android", "com.example.Shop")).toEqual({ verified: null }); // not registered
      expect(await api.verifyApp(appKey, "ios", "com.example.Shop")).toEqual({ verified: "com.example.Shop" });
      expect((await rows())[0].verified_at).toBeInstanceOf(Date);
      expect((await pools.eu.query("SELECT live_at FROM project WHERE id = $1", [appProject])).rows[0].live_at).toBeInstanceOf(Date);
      expect((await pools.global.query("SELECT live_at FROM project_registry WHERE project_id = $1", [appProject])).rows[0].live_at).toBeInstanceOf(Date);
      expect(edge.entries.get(appKey)).toMatchObject({ live: true, apps: [{ pl: "ios", id: "com.example.Shop", verified: true }] });
      expect((await pools.eu.query("SELECT title FROM timeline_event WHERE project_id = $1 AND kind = 'tag'", [appProject])).rows.map(r => r.title)).toEqual(["App found: ios com.example.Shop"]);
      const first = (await rows())[0].verified_at;
      await api.verifyApp(appKey, "ios", "com.example.Shop"); // a second report changes nothing
      expect((await rows())[0].verified_at).toEqual(first);
      expect((await pools.eu.query("SELECT count(*)::int AS n FROM timeline_event WHERE project_id = $1 AND kind = 'tag'", [appProject])).rows[0].n).toBe(1);
    });
    it("app ids compare without case: verify with another case, and the index refuses a case variant", async () => {
      const api = new Projects({ global: pools.global, regions: { eu: pools.eu }, edge, mailer, publicUrl: new URL(base) });
      expect((await addApp({ platform: "ios", app_id: "Com.Example.Case" })).status).toBe(200);
      expect(await api.verifyApp(appKey, "ios", "com.example.case")).toEqual({ verified: "Com.Example.Case" });
      expect((await rows()).find(r => r.app_id === "Com.Example.Case")?.verified_at).toBeInstanceOf(Date);
      await expect(pools.eu.query("INSERT INTO project_app (id, project_id, platform, app_id) VALUES ($1, $2, 'ios', 'com.example.CASE')", [randomUUID(), appProject])).rejects.toMatchObject({ code: "23505" });
      await pools.eu.query("DELETE FROM project_app WHERE project_id = $1 AND app_id = 'Com.Example.Case'", [appProject]);
    });
    it("the edge reports an app by /api/edge/verify", async () => {
      expect((await addApp({ platform: "android", app_id: "com.example.edge" })).status).toBe(200);
      expect((await send({ key: appKey, kind: "app", pl: "android", id: "com.example.edge" })).body).toEqual({ verified: "com.example.edge" });
      expect((await rows()).find(r => r.app_id === "com.example.edge")?.verified_at).toBeInstanceOf(Date);
      for (const bad of [{ pl: "web", id: "x" }, { pl: "ios", id: 5 }, { pl: "ios" }, { id: "x" }, { pl: "ios", id: "x".repeat(201) }])
        expect((await send({ key: appKey, kind: "app", ...bad })).status, JSON.stringify(bad)).toBe(400);
      expect((await send({ key: appKey, kind: "app", pl: "ios", id: "not.registered" })).body).toEqual({ verified: null });
    });
    it("app signals are kept only for a registered app", async () => {
      await pools.eu.query("DELETE FROM dev_signal WHERE project_id = $1", [appProject]);
      expect((await send({ key: appKey, host: "ios.com.example.shop", kind: "signals", app: true, signals: [err] })).status).toBe(200);
      expect(await signals()).toMatchObject([{ host: "ios.com.example.shop", path: "/cart", kind: "error", count: 1 }]);
      await send({ key: appKey, host: "ios.com.example.shop", kind: "signals", app: true, signals: [err] });
      expect((await signals())[0].count).toBe(2);
      // not registered, the wrong platform, a real host with the flag, an app host without it: nothing kept
      for (const body of [{ host: "ios.com.example.nope", app: true }, { host: "android.com.example.shop", app: true }, { host: "shop.example", app: true }, { host: "ios.com.example.shop" }, { host: "ios", app: true }])
        expect(await send({ key: appKey, kind: "signals", signals: [{ ...err, text: "other" }], ...body })).toEqual({ status: 200, body: { ok: true } });
      expect(await signals()).toHaveLength(1);
      // a development host still works without the flag
      await send({ key: appKey, host: "localhost", kind: "signals", signals: [{ ...err, text: "web" }] });
      expect(await signals()).toHaveLength(2);
    });
    it("an app seen note appears for check_setup, and only for a registered app", async () => {
      await pools.eu.query("DELETE FROM setup_seen WHERE project_id = $1", [appProject]);
      expect((await send({ key: appKey, host: "ios.com.example.shop", kind: "seen", source: "app", kinds: ["screen"] })).status).toBe(200);
      await send({ key: appKey, host: "ios.com.example.shop", kind: "seen", source: "app", kinds: ["error"] });
      await send({ key: appKey, host: "ios.com.example.nope", kind: "seen", source: "app", kinds: ["screen"] });
      await send({ key: appKey, host: "android.com.example.shop", kind: "seen", source: "app", kinds: ["screen"] });
      expect((await pools.eu.query("SELECT host, source, kinds FROM setup_seen WHERE project_id = $1", [appProject])).rows).toEqual([{ host: "ios.com.example.shop", source: "app", kinds: ["error", "screen"] }]);
      // a browser note keeps its old rule: any host
      await send({ key: appKey, host: "ios.com.example.nope", kind: "seen", source: "browser", kinds: ["page"] });
      expect((await pools.eu.query("SELECT count(*)::int AS n FROM setup_seen WHERE project_id = $1", [appProject])).rows[0].n).toBe(2);
    });
  });
});

describe("nothing leaks (E2.2, E2.6)", () => {
  it("no token in any GET answer, any line the API wrote, or any row it stored outside the sealed values", async () => {
    // a sign-in link is a GET to an address with its token; the answer itself must not carry one
    const inAnswers = answers.map(a => ({ path: a.path.replace(/\?.*/, ""), token: findToken(a.text) })).filter(a => a.token);
    expect(inAnswers).toEqual([]);
    expect(written.map(findToken).filter(Boolean)).toEqual([]);
    const rows: { db: string; table: string; token: string }[] = [];
    for (const [db, pool] of Object.entries(pools)) {
      const tables = (await pool.query<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")).rows;
      for (const { t } of tables) for (const r of (await pool.query<{ j: string }>(`SELECT row_to_json(x)::text AS j FROM "${t}" x`)).rows) {
        const token = findToken(r.j);
        if (token) rows.push({ db, table: t, token });
      }
    }
    expect(rows).toEqual([]);
  });
});

describe("support retention (the CLI)", () => {
  const cli = (args: string[], env: Record<string, string>) => new Promise<{ code: number; out: string }>(ok => {
    // only the variables given: nothing of a shell's own PG_ or CLICKHOUSE_ settings reaches it
    const keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PG_|CLICKHOUSE_|EDGE_ADMIN_|CF_)/.test(k)));
    execFile("pnpm", ["exec", "tsx", "scripts/support.ts", "retention", ...args], { cwd: new URL("..", import.meta.url), env: { ...keep, ...env } as NodeJS.ProcessEnv },
      (e, stdout, stderr) => ok({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
  const stores = () => ({ PG_GLOBAL_URL: url(DB.global), PG_EU_URL: url(DB.eu), PG_US_URL: url(DB.us), CLICKHOUSE_EU_URL: STACK.clickhouse, CLICKHOUSE_US_URL: STACK.clickhouse });

  it("--all --yes: every project's row and edge entry, then one extend_retention job a region; a project above it keeps its own job", async () => {
    // a stand-in for the edge's admin endpoint
    const puts: { key: string; value: { retention_days: number } }[] = [];
    const fake = createServer((req, res) => { let b = ""; req.on("data", c => b += c); req.on("end", () => { const m = JSON.parse(b); if (m.op === "put") puts.push(m); res.end("{}"); }); });
    await new Promise<void>(r => fake.listen(0, "127.0.0.1", () => r()));
    const low = randomUUID(), high = randomUUID();
    for (const [id, days] of [[low, 30], [high, 900]] as const) {
      await pools.global.query("INSERT INTO project_registry (project_id, region, name) VALUES ($1, 'us', $2)", [id, `cli-${days}`]);
      await pools.us.query("INSERT INTO project (id, name, tz, currency, pixel_key, retention_days) VALUES ($1, $2, 'UTC', 'USD', $3, $4)", [id, `cli-${days}`, `na_${id.slice(0, 12)}`, days]);
    }
    const days = async (id: string) => (await pools.us.query("SELECT retention_days FROM project WHERE id = $1", [id])).rows[0].retention_days;
    const jobs = async (db: pg.Pool) => (await db.query("SELECT kind, payload FROM job WHERE kind IN ('set_retention', 'extend_retention') AND done_at IS NULL ORDER BY kind")).rows;
    try {
      await pools.eu.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')"); await pools.us.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')");
      const edgeEnv = { EDGE_ADMIN_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, EDGE_ADMIN_TOKEN: "t" };
      // --yes refuses without every region's stores named: the defaults are the local ones
      const refused = await cli(["400", "--all", "--yes"], { ...edgeEnv, PG_GLOBAL_URL: url(DB.global), PG_EU_URL: url(DB.eu), PG_US_URL: url(DB.us), CLICKHOUSE_EU_URL: STACK.clickhouse });
      expect(refused.code).not.toBe(0);
      expect(refused.out).toMatch(/CLICKHOUSE_US_URL/);
      // the dry run lists, and says which jobs it would queue
      const dry = await cli(["400", "--all"], stores());
      expect(dry.code).toBe(0);
      expect(dry.out).toMatch(new RegExp(`${low} us cli-30: 30 -> 400 days`));
      expect(dry.out).toMatch(new RegExp(`${high} us cli-900: already 900, will re-sync \\(its own set_retention job\\)`));
      expect(dry.out).toMatch(/Would queue extend_retention \(400 days\) in eu and us/);
      expect(dry.out).toMatch(/Nothing done/);
      expect(await days(low)).toBe(30);
      expect(await jobs(pools.us)).toEqual([]);
      const r = await cli(["400", "--all", "--yes"], { ...stores(), ...edgeEnv });
      expect(r.code).toBe(0);
      expect(await days(low)).toBe(400);
      expect(await days(high)).toBe(900);
      expect(puts.find(x => x.key === `na_${low.slice(0, 12)}`)?.value.retention_days).toBe(400);
      // one bulk job a region; a per-project job only for a project above the days asked (the bulk one doesn't reach it)
      for (const db of [pools.eu, pools.us]) expect((await jobs(db)).filter(j => j.kind === "extend_retention")).toEqual([{ kind: "extend_retention", payload: { days: 400 } }]);
      const own = (await jobs(pools.us)).filter(j => j.kind === "set_retention");
      expect(own).toContainEqual({ kind: "set_retention", payload: { projectId: high, days: 900 } });
      expect(own.some(j => j.payload.projectId === low)).toBe(false);
      // no such project: said once, nothing after it
      const none = await cli(["400", randomUUID()], stores());
      expect(none.code).toBe(1);
      expect(none.out).toContain("No such project.");
      expect(none.out).not.toMatch(/Nothing done|Done for/);
    } finally {
      fake.close();
      await pools.eu.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')"); await pools.us.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')");
    }
  }, 120_000);

  it("REGIONS names the open regions: --yes needs only their stores, the bulk job goes only there, and a project elsewhere is skipped", async () => {
    const puts: unknown[] = [];
    const fake = createServer((req, res) => { let b = ""; req.on("data", c => b += c); req.on("end", () => { puts.push(JSON.parse(b)); res.end("{}"); }); });
    await new Promise<void>(r => fake.listen(0, "127.0.0.1", () => r()));
    const eu = randomUUID(), us = randomUUID();
    await pools.global.query("INSERT INTO project_registry (project_id, region, name) VALUES ($1, 'eu', 'open-eu'), ($2, 'us', 'closed-us')", [eu, us]);
    await pools.eu.query("INSERT INTO project (id, name, tz, currency, pixel_key, retention_days) VALUES ($1, 'open-eu', 'UTC', 'EUR', $2, 30)", [eu, `na_${eu.slice(0, 12)}`]);
    await pools.us.query("INSERT INTO project (id, name, tz, currency, pixel_key, retention_days) VALUES ($1, 'closed-us', 'UTC', 'USD', $2, 30)", [us, `na_${us.slice(0, 12)}`]);
    const jobs = async (db: pg.Pool) => (await db.query("SELECT kind FROM job WHERE kind = 'extend_retention' AND done_at IS NULL")).rows.length;
    try {
      await pools.eu.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')"); await pools.us.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')");
      const env = { REGIONS: "eu", PG_GLOBAL_URL: url(DB.global), PG_EU_URL: url(DB.eu), CLICKHOUSE_EU_URL: STACK.clickhouse, EDGE_ADMIN_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, EDGE_ADMIN_TOKEN: "t" };
      const r = await cli(["400", "--all", "--yes"], env);
      expect(r.code).toBe(0);
      expect(r.out).toMatch(new RegExp(`${us} us closed-us: skipped, us isn't open here \\(REGIONS=eu\\)`));
      expect(r.out).toMatch(/\(extend_retention in eu, in ten minutes\)/);
      expect((await pools.eu.query("SELECT retention_days FROM project WHERE id = $1", [eu])).rows[0].retention_days).toBe(400);
      expect((await pools.us.query("SELECT retention_days FROM project WHERE id = $1", [us])).rows[0].retention_days).toBe(30);
      expect(await jobs(pools.eu)).toBe(1);
      expect(await jobs(pools.us)).toBe(0);
      // an unknown region is refused before anything is read
      const bad = await cli(["400", "--all"], { ...env, REGIONS: "eu,mars" });
      expect(bad.code).not.toBe(0);
      expect(bad.out).toMatch(/REGIONS: mars isn't a region/);
    } finally {
      fake.close();
      await pools.eu.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')"); await pools.us.query("DELETE FROM job WHERE kind IN ('set_retention', 'extend_retention')");
    }
  }, 120_000);
});

describe("the AI visibility check", () => {
  it("takes a request from the public site's pages as well as the app's, and refuses any other site's", async () => {
    // a signed-out visitor runs it on nextanalytica.app, while the App API's own address is dash.
    const { app: withSite } = createApi({ publicUrl: new URL(base), siteUrl: new URL("https://site.example"), global: asApiGlobal, regions: asApi, edge, mailer, ch: { eu: reader }, runner: { master: masterKey({}) } });
    const srv = createServer(withSite); await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
    const post = (origin: string, type = "application/json") => fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/tools/ai-check`, { method: "POST", headers: { origin, "content-type": type }, body: JSON.stringify({ domain: "localhost" }) });
    try {
      // "localhost" is no public domain: a 400 means the request got past the origin check, with nothing fetched
      for (const origin of ["https://site.example", base]) expect((await post(origin)).status, origin).toBe(400);
      expect((await post("https://evil.example")).status).toBe(403);
      expect((await post("https://site.example", "text/plain")).status).toBe(415);
    } finally { srv.close(); }
  });
});

describe("an install's own hosts", () => {
  it("/api/config and a project's tag name the install's hosts", async () => {
    const install = installHosts({ SELF_HOSTED: "on", TAG_HOST: "t.example.com", MCP_URL: "https://mcp.example.com/mcp" });
    const { app: own } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: asApi, edge, mailer, ch: { eu: reader }, runner: { master: masterKey({}) }, install });
    const srv = createServer(own); await new Promise<void>(r => srv.listen(0, "127.0.0.1", () => r()));
    const at = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(`${at}/api/config`)).json()).toMatchObject({ selfHosted: true, tag: "https://t.example.com", mcp: "https://mcp.example.com/mcp" });
      const r = await fetch(`${at}/api/projects`, { method: "POST", headers: { cookie: (await signIn("hosts@own-hosts.io")).cookie, origin: base, "content-type": "application/json" }, body: JSON.stringify({ domain: "own-hosts.io", region: "eu", tz: "UTC" }) });
      expect(r.status).toBe(201);
      expect(((await r.json()) as { tag: string }).tag).toMatch(/^<script async src="https:\/\/t\.example\.com\/t\.js" data-project="na_/);
    } finally { srv.close(); }
  });

  it("the site check reads the install's tag host, not ours", async () => {
    const install = installHosts({ SELF_HOSTED: "on", TAG_HOST: "t.example.com" });
    const html = (host: string) => `<script async src="https://${host}/t.js" data-project="KEY"></script>`;
    let body = "";
    const { projects } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: asApi, edge, mailer, ch: { eu: reader }, runner: { master: masterKey({}) }, install,
      siteGet: async () => ({ status: 200, headers: {}, body, url: "" }) });
    const owner = (await pools.global.query("SELECT id FROM member WHERE email = 'hosts@own-hosts.io'")).rows[0].id as string;
    const pid = (await pools.eu.query("SELECT id FROM project WHERE domain = 'own-hosts.io'")).rows[0]?.id as string;
    const key = (await pools.eu.query("SELECT pixel_key FROM project WHERE id = $1", [pid])).rows[0].pixel_key as string;
    body = html("t.example.com").replace("KEY", key);
    await pools.eu.query("DELETE FROM health_check WHERE project_id = $1", [pid]);
    expect((await projects.check(owner, pid)).health).toMatchObject([{ tagInHtml: true, keyOk: true }]);
    body = html("t.nextanalytica.app").replace("KEY", key);
    await pools.eu.query("DELETE FROM health_check WHERE project_id = $1", [pid]);
    expect((await projects.check(owner, pid)).health).toMatchObject([{ tagInHtml: false }]);
  });
});
