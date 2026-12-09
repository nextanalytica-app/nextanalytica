/**
 * The App API without ee/ (scheduled skills): skills stay and switch on and off, no schedule is written, and the
 * schedule and runner routes are addresses that never were.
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
const DB = { global: `it_schog_${run}`, eu: `it_schoeu_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const pools = {} as Record<keyof typeof DB, pg.Pool>;
const servicePools: pg.Pool[] = [];
let api: Server, base: string, owner: string, id: string;
const mailer = new DevMailer(true);

async function signIn(email: string) {
  await fetch(`${base}/api/signin/email`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) });
  const link = new URL(mailer.last.get(email)!.match(/https?:\/\/\S+/)![0]);
  const r = await fetch(base + link.pathname + link.search, { method: "POST", redirect: "manual", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "" });
  return r.headers.get("set-cookie")!.split(";")[0]!;
}
const call = async (method: string, path: string, cookie: string, body?: unknown) => {
  if (method === "POST") body ??= {}; // the web app sends JSON with every change
  if (method === "GET") body = undefined; // a GET carries no body
  const r = await fetch(base + path, { method, headers: { cookie, origin: base, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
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
  const { app } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: { eu: asApi }, edge: new MemoryEdgeKeys(), mailer, runner: { master: masterKey({}) } });
  api.on("request", app);
  owner = await signIn("owner@skills.io");
  id = (await call("POST", "/api/projects", owner, { domain: "skills.io", region: "eu", tz: "Europe/Berlin" })).body.id;
});
afterAll(async () => {
  api?.close();
  for (const p of [...Object.values(pools), ...servicePools]) await p.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db); await admin.end();
});

describe("scheduled skills", () => {
  it("the App API without ee/: skills stay, schedules and the runner are addresses that never were", async () => {
    const weekly = (await call("GET", `/api/projects/${id}/skills`, owner)).body.more.find((s: { slug: string }) => s.slug === "weekly-check-up");
    const on = await call("PUT", `/api/projects/${id}/skills/${weekly.id}/on`, owner, { on: true });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ on: true, schedule: null });
    expect((await pools.eu.query("SELECT 1 FROM skill_schedule WHERE project_id = $1", [id])).rowCount).toBe(0);
    for (const [method, path] of [["PUT", `/skills/${weekly.id}/schedule`], ["GET", "/runner"], ["PUT", "/runner/consent"], ["POST", "/runner"], ["POST", "/runner/quick"], ["DELETE", "/runner"]] as const) {
      const r = await call(method, `/api/projects/${id}${path}`, owner, {});
      expect([r.status, r.body], `${method} ${path}`).toEqual([404, { error: "No such endpoint." }]);
    }
    // switching it off again still clears, and answers
    expect((await call("PUT", `/api/projects/${id}/skills/${weekly.id}/on`, owner, { on: false })).body).toMatchObject({ on: false });
  });
});
