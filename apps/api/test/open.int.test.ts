/**
 * The App API without ee/ (billing), with BILLING_ENFORCE on: billing's and the survey's routes aren't there, every money
 * feature is open, no trial starts, and a project still deletes.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { DevMailer } from "@nextanalytica/auth";
import { migrate } from "@nextanalytica/db";
import { masterKey } from "@nextanalytica/db/secrets";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createApi } from "../src/app.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_openg_${run}`, eu: `it_openeu_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const pools = {} as Record<keyof typeof DB, pg.Pool>;
const servicePools: pg.Pool[] = [];
let api: Server, base: string, owner: string, P: string, memberId: string, pixelKey: string;
const edge = new MemoryEdgeKeys();
const mailer = new DevMailer(true);

async function signIn(email: string) {
  await fetch(`${base}/api/signin/email`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) });
  const link = new URL(mailer.last.get(email)!.match(/https?:\/\/\S+/)![0]);
  const r = await fetch(base + link.pathname + link.search, { method: "POST", redirect: "manual", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "" });
  return r.headers.get("set-cookie")!.split(";")[0]!;
}
const call = async (method: string, path: string, cookie: string, body?: unknown) => {
  if (method === "POST") body ??= {}; // the web app sends JSON with every change
  const r = await fetch(base + path, { method, headers: { cookie, origin: base, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const t = await r.text(); return { status: r.status, body: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : undefined };
};
/** The MCP server's call for the signed-in owner: its token and member id, JSON, no Origin (it isn't a page). */
const internal = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method, headers: { authorization: "Bearer mcp-secret", "x-member-id": memberId, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const t = await r.text(); return { status: r.status, body: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : undefined };
};

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional");
  for (const k of Object.keys(DB) as (keyof typeof DB)[]) pools[k] = new pg.Pool({ connectionString: url(DB[k]) });
  api = createServer(); await new Promise<void>(r => api.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const asApi = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=app_api" }); servicePools.push(asApi);
  const asApiGlobal = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" }); servicePools.push(asApiGlobal);
  // no ee: the open default
  const { app } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: { eu: asApi }, edge, mailer, mcpToken: "mcp-secret", runner: { master: masterKey({}) }, billingEnforce: true });
  api.on("request", app);
  owner = await signIn("owner@open.io");
  const made = (await call("POST", "/api/projects", owner, { domain: "open.io", region: "eu", tz: "Europe/Berlin" })).body;
  P = made.id; pixelKey = made.token;
  memberId = (await pools.global.query("SELECT id FROM member WHERE email = 'owner@open.io'")).rows[0].id;
});
afterAll(async () => {
  api?.close();
  for (const p of [...Object.values(pools), ...servicePools]) await p.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db); await admin.end();
});

describe("the App API without ee/", () => {
  it("without ee/, billing's routes are routes that aren't there", async () => {
    const none = { status: 404, body: { error: "No such endpoint." } };
    expect(await call("GET", `/api/projects/${P}/plan`, owner)).toEqual(none);
    expect(await call("PUT", `/api/projects/${P}/plan/limits`, owner, { orders: 5 })).toEqual(none);
    expect(await call("POST", `/api/projects/${P}/plan/checkout`, owner)).toEqual(none);
    expect(await call("GET", "/api/billing", owner)).toEqual(none);
    expect(await call("POST", "/api/billing/manage", owner)).toEqual(none);
    // the provider's webhook, unsigned and with no session (sent as JSON from our origin, so the page checks let it by)
    expect(await call("POST", "/api/billing/webhook", "")).toEqual(none);
  });

  it("without ee/, every money feature is open, no trial starts and the survey route is not there", async () => {
    const never = await call("PUT", `/api/projects/${P}/no-such-part`, owner, { on: true });
    expect(await call("PUT", `/api/projects/${P}/survey`, owner, { on: true })).toEqual(never);
    expect(never).toMatchObject({ status: 404, body: { error: "No such endpoint." } });
    // the MCP server's route too: as an internal address that never was
    expect(await internal("POST", `/api/internal/projects/${P}/survey`, { on: true })).toEqual(await internal("POST", `/api/internal/projects/${P}/no-such-part`, { on: true }));
    expect((await pools.global.query("SELECT 1 FROM project_plan WHERE project_id = $1", [P])).rowCount).toBe(0);
  });

  it("a project with survey_at set, in a build without the survey: no survey in its output, no sv for the tag", async () => {
    await pools.eu.query("UPDATE project SET survey_at = now() WHERE id = $1", [P]);
    // a conversion saved through the API, so the edge is told again
    expect((await internal("POST", `/api/internal/projects/${P}/tag`)).status).toBe(200);
    expect((await call("GET", `/api/projects/${P}`, owner)).body).not.toHaveProperty("survey");
    expect((edge.entries.get(pixelKey)?.config as { sv?: unknown } | undefined)?.sv).toBeUndefined();
    expect((await call("GET", `/api/projects/${P}`, owner)).status).toBe(200);
  });

  it("deleting a project without ee/ still deletes it", async () => {
    expect((await call("DELETE", `/api/projects/${P}?confirm=open.io`, owner)).status).toBe(204);
  });
});
