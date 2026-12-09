/**
 * The App API split by role (docs/superpowers/specs/2026-11-18-regional-hosts-design.md): a global API for dash (sign-in,
 * the project list, Admin) with no regional database, and a regional API per region (eu.) that serves only its own
 * projects. Three servers on one global layer: `all` (for fixtures, as locally), `global` and `region` (EU).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { DevMailer } from "@nextanalytica/auth";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { masterKey } from "@nextanalytica/db/secrets";
import { createApi, type ApiOptions } from "../src/app.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_rgg_${run}`, eu: `it_rgeu_${run}`, us: `it_rgus_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const mailer = new DevMailer(true);
const edge = new MemoryEdgeKeys();
const US = "https://us.example";
const pools = {} as Record<keyof typeof DB, pg.Pool>;
const asApi = {} as Record<keyof typeof DB, pg.Pool>;
const servers: Server[] = [];
let all: string, glob: string, eu: string;

async function listen(): Promise<[Server, string]> {
  const server = createServer();
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return [server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`];
}
function attach(server: Server, base: string, o: Partial<ApiOptions> & Pick<ApiOptions, "regions">) {
  const { app } = createApi({ publicUrl: new URL(base), global: asApi.global, edge, mailer, edgeToken: "edge-secret", adminEmails: new Set(["boss@shop.io"]),
    checkSite: async () => ({ reachable: true, tagInHtml: true, keyOk: true, cspFixes: [], error: null }), runner: { master: masterKey({}) }, ...o });
  server.on("request", app);
}

type Res = { status: number; body: any; headers: Headers };
async function call(base: string, method: string, path: string, o: { cookie?: string; body?: unknown; origin?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = {};
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== "GET" && method !== "OPTIONS") headers.origin = o.origin ?? base;
  else if (o.origin) headers.origin = o.origin;
  if (method === "OPTIONS") { headers["access-control-request-method"] = "POST"; headers["access-control-request-headers"] = "content-type"; }
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(base + path, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body), redirect: "manual" });
  const text = await r.text();
  return { status: r.status, body: text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : undefined, headers: r.headers };
}
async function signIn(email: string) {
  expect((await call(all, "POST", "/api/signin/email", { body: { email } })).status).toBe(200);
  const l = new URL(mailer.last.get(email)!.match(/https?:\/\/\S+/)![0]);
  // the link's page, then its button: a form posted back to the page's own address, from our origin
  const r = await fetch(all + l.pathname + l.search, { method: "POST", redirect: "manual", headers: { origin: all, "content-type": "application/x-www-form-urlencoded" }, body: "" });
  return r.headers.get("set-cookie")!.split(";")[0]!;
}

let boss: string, euId: string, usId: string;
beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional"); await migrate(url(DB.us), "regional");
  for (const k of Object.keys(DB) as (keyof typeof DB)[]) {
    pools[k] = new pg.Pool({ connectionString: url(DB[k]) });
    asApi[k] = new pg.Pool({ connectionString: url(DB[k]), options: "-c role=app_api" });
  }
  const [sAll, bAll] = await listen(), [sEu, bEu] = await listen(), [sGlob, bGlob] = await listen();
  all = bAll; eu = bEu; glob = bGlob;
  attach(sAll, all, { regions: { eu: asApi.eu, us: asApi.us } });
  // the regional API knows dash's address (APP_URL); dash knows each region's host and the regional API inside
  attach(sEu, eu, { role: "region", regions: { eu: asApi.eu }, hosts: { app: glob, eu, us: US } });
  attach(sGlob, glob, { role: "global", regions: {}, hosts: { app: glob, eu, us: US }, regionApis: { eu } });

  boss = await signIn("boss@shop.io");
  const us = await call(all, "POST", "/api/projects", { cookie: boss, body: { domain: "shop.us", region: "us", tz: "America/New_York" } });
  expect(us.status).toBe(201);
  usId = us.body.id;
});

afterAll(async () => {
  for (const s of servers) s.close();
  for (const p of [...Object.values(pools), ...Object.values(asApi)]) await p.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await admin.query(`DROP DATABASE IF EXISTS ${db}`);
  await admin.end();
});

describe("a project is added on its region's server, from dash", () => {
  it("answers dash's preflight with dash's origin and credentials, and no other origin", async () => {
    const ok = await call(eu, "OPTIONS", "/api/projects", { origin: glob });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe(glob);
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    const other = await call(eu, "OPTIONS", "/api/projects", { origin: "https://evil.example" });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("creates the EU project through the EU API, sent from dash", async () => {
    const r = await call(eu, "POST", "/api/projects", { cookie: boss, origin: glob, body: { domain: "shop.eu", region: "eu", tz: "Europe/Berlin" } });
    expect(r.status).toBe(201);
    expect(r.headers.get("access-control-allow-origin")).toBe(glob);
    euId = r.body.id;
    expect((await pools.global.query("SELECT region FROM project_registry WHERE project_id = $1", [euId])).rows[0].region).toBe("eu");
  });
});

describe("each role answers only its own routes", () => {
  it("the global API has no project routes", async () => {
    expect((await call(glob, "GET", `/api/projects/${euId}`, { cookie: boss })).status).toBe(404);
    expect((await call(glob, "POST", "/api/projects", { cookie: boss, body: { domain: "x.eu", region: "eu", tz: "Europe/Berlin" } })).status).toBe(404);
  });
  it("the regional API has no sign-in, invites or Admin overview, however the path is written", async () => {
    expect((await call(eu, "POST", "/api/signin/email", { body: { email: "a@shop.io" } })).status).toBe(404);
    expect((await call(eu, "GET", "/api/admin", { cookie: boss })).status).toBe(404);
    expect((await call(eu, "GET", "/api/admin/", { cookie: boss })).status).toBe(404);
    expect((await call(eu, "GET", "/API/invites/accept?t=x")).status).toBe(404);
    expect((await call(glob, "GET", `/API/projects/${euId}`, { cookie: boss })).status).toBe(404);
  });
  it("agent keys work on both: a project page on eu. copies the setup message with a key", async () => {
    for (const b of [glob, eu]) expect((await call(b, "GET", "/api/agent-keys", { cookie: boss })).status).toBe(200);
  });
  it("both answer who is signed in", async () => {
    for (const b of [glob, eu]) expect((await call(b, "GET", "/api/me", { cookie: boss })).body.projects).toHaveLength(2);
  });
  it("the EU API sends a US project to its host", async () => {
    const r = await call(eu, "GET", `/api/projects/${usId}`, { cookie: boss });
    expect(r.status).toBe(421);
    expect(r.body.host).toBe(US);
  });
  it("config names the region hosts, and dash as the app on every host", async () => {
    expect((await call(glob, "GET", "/api/config")).body.hosts).toEqual({ eu, us: US });
    const onEu = (await call(eu, "GET", "/api/config")).body;
    expect(onEu.app).toBe(glob);
    expect(onEu.hosts).toEqual({ eu, us: US });
  });
});

describe("what dash shows comes from the global layer", () => {
  it("a tag found through the EU API shows as live in dash's list", async () => {
    const key = (await pools.eu.query("SELECT pixel_key FROM project WHERE id = $1", [euId])).rows[0].pixel_key;
    const v = await fetch(`${eu}/api/edge/verify`, { method: "POST", headers: { authorization: "Bearer edge-secret", "content-type": "application/json" }, body: JSON.stringify({ key, host: "shop.eu" }) });
    expect(((await v.json()) as { verified: string }).verified).toBe("shop.eu");
    const me = (await call(glob, "GET", "/api/me", { cookie: boss })).body;
    expect(me.projects.find((p: { id: string }) => p.id === euId).verified).toBe(true);
    expect(me.projects.find((p: { id: string }) => p.id === usId).verified).toBe(false);
  });
  it("an invite sent on the EU API links to dash, where invites are accepted", async () => {
    expect((await call(eu, "POST", `/api/projects/${euId}/invites`, { cookie: boss, body: { email: "ann@shop.io", role: "member" } })).status).toBe(201);
    expect(new URL(mailer.last.get("ann@shop.io")!.match(/https?:\/\/\S+/)![0]).origin).toBe(glob);
  });
  it("Admin on dash merges what each region knows, for the owner only", async () => {
    const facts = await call(eu, "GET", "/api/admin/region", { cookie: boss });
    expect(facts.status).toBe(200);
    expect(facts.body.verified.map(([id]: [string, string]) => id)).toContain(euId);
    const a = await call(glob, "GET", "/api/admin", { cookie: boss });
    expect(a.status).toBe(200);
    expect(a.body.people.find((p: { email: string }) => p.email === "boss@shop.io").step).toBe("tag_found");
  });
});
