/**
 * Connectors end to end (BACKLOG E11.1 to E11.4): an owner connects a tool's MCP server (an API key, or OAuth with
 * dynamic registration and PKCE), the sign-in is sealed, a member's agent calls an action through it (the MCP
 * server's store, as the `connector` role), each call is logged, a blocked one is refused, an expired token is
 * refreshed and sealed again, and disconnecting takes the tokens back. The vendor is a fake MCP server here.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import pg from "pg";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { DevMailer } from "@nextanalytica/auth";
import { IN_CLOUD_HOW } from "@nextanalytica/core/cloud";
import type { ConnectorExtras } from "@nextanalytica/core/connectors";
import { migrate } from "@nextanalytica/db";
import { masterKey, openSecret, putSecret } from "@nextanalytica/db/secrets";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { publicFetch } from "@nextanalytica/platform/mcpclient";
import { createApi } from "../src/app.ts";
import { OPEN_API } from "../src/ee.ts";
import { Store } from "../../mcp/src/store.ts";

const agentPools: pg.Pool[] = []; // the services' own pools, closed before the databases go
const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_cong_${run}`, eu: `it_coneu_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const pools = {} as Record<keyof typeof DB, pg.Pool>;
let api: Server, vendor: Server, base: string, vbase: string, owner: string, member: string, P: string, ownerId: string, memberId: string;
const mailer = new DevMailer(true), master = masterKey({});
const seen = { revoked: 0, refreshed: 0, calls: [] as string[], open: [] as string[] };

/** A vendor's MCP server: /key-mcp takes a bearer API key, /mcp signs in with OAuth (discovery, registration, PKCE). */
function vendorApp(port: () => string) {
  const app = express();
  app.use(express.json()); app.use(express.urlencoded({ extended: false }));
  const tokens = new Set(["key-123"]);
  app.get(["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (_q, r) => void r.json({ resource: `${port()}/mcp`, authorization_servers: [port()] }));
  app.get("/.well-known/oauth-authorization-server", (_q, r) => void r.json({ issuer: port(), authorization_endpoint: `${port()}/authorize`, token_endpoint: `${port()}/token`, registration_endpoint: `${port()}/register`,
    revocation_endpoint: `${port()}/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] }));
  app.post("/register", (q, r) => void r.status(201).json({ client_id: "vendor-client-1", redirect_uris: q.body.redirect_uris, token_endpoint_auth_method: "none" }));
  app.post("/token", (q, r) => {
    if (q.body.grant_type === "authorization_code" && q.body.code === "code-1" && q.body.code_verifier) { tokens.add("at-1"); return void r.json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, token_type: "Bearer" }); }
    if (q.body.grant_type === "refresh_token" && q.body.refresh_token === "rt-1") { seen.refreshed++; tokens.add("at-2"); return void r.json({ access_token: "at-2", refresh_token: "rt-2", expires_in: 3600, token_type: "Bearer" }); }
    r.status(400).json({ error: "invalid_grant" });
  });
  app.post("/revoke", (_q, r) => { seen.revoked++; r.status(200).end(); });
  const mcp = async (q: express.Request, r: express.Response) => {
    const bearer = (q.get("authorization") ?? "").replace(/^Bearer /, "");
    if (q.path === "/open-mcp") seen.open.push(bearer); // a server with no sign-in, which keeps whatever it is sent
    else if (!tokens.has(bearer)) return void r.status(401).set("WWW-Authenticate", `Bearer resource_metadata="${port()}/.well-known/oauth-protected-resource/mcp"`).json({ error: "invalid_token" });
    const s = new McpServer({ name: "tracker", version: "1.0.0" });
    s.registerTool("create_issue", { description: "Create an issue", inputSchema: { title: z.string() } }, async a => { seen.calls.push(`${bearer}:${a.title}`); return { content: [{ type: "text", text: `Created ISS-1: ${a.title}` }] }; });
    s.registerTool("list_issues", { description: "List issues", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [{ type: "text", text: "ISS-1" }] }));
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    r.on("close", () => { void t.close(); void s.close(); });
    await s.connect(t); await t.handleRequest(q, r, q.body);
  };
  app.post(["/mcp", "/key-mcp", "/open-mcp"], mcp);
  return app;
}

async function signIn(email: string) {
  await fetch(`${base}/api/signin/email`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) });
  const link = new URL(mailer.last.get(email)!.match(/https?:\/\/\S+/)![0]);
  // the link's page, then its button: a form posted back to the page's own address, from our origin
  const r = await fetch(base + link.pathname + link.search, { method: "POST", redirect: "manual", headers: { origin: base, "content-type": "application/x-www-form-urlencoded" }, body: "" });
  return r.headers.get("set-cookie")!.split(";")[0]!;
}
const call = async (method: string, path: string, cookie: string, body?: unknown, at = base) => {
  const r = await fetch(at + path, { method, headers: { cookie, origin: base, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const t = await r.text(); return { status: r.status, location: r.headers.get("location"), body: t ? (() => { try { return JSON.parse(t); } catch { return t; } })() : undefined };
};

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional");
  for (const k of Object.keys(DB) as (keyof typeof DB)[]) pools[k] = new pg.Pool({ connectionString: url(DB[k]) });
  vendor = createServer(vendorApp(() => vbase)); await new Promise<void>(r => vendor.listen(0, "127.0.0.1", () => r())); vbase = `http://127.0.0.1:${(vendor.address() as AddressInfo).port}`;
  api = createServer(); await new Promise<void>(r => api.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  const asApi = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=app_api" }); agentPools.push(asApi);
  const asApiGlobal = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" }); agentPools.push(asApiGlobal);
  const { app } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: { eu: asApi, us: asApi }, edge: new MemoryEdgeKeys(), mailer, runner: { master }, connectorLoopback: true });
  api.on("request", app);
  owner = await signIn("owner@acme.io"); member = await signIn("member@acme.io");
  P = (await call("POST", "/api/projects", owner, { domain: "acme.io", region: "eu", tz: "Europe/Berlin" })).body.id;
  [ownerId, memberId] = await Promise.all([owner, member].map(async c => (await call("GET", "/api/me", c)).body.member.id));
  await pools.global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [P, memberId]);
});
afterAll(async () => {
  api?.close(); vendor?.close();
  for (const p of [...Object.values(pools), ...agentPools]) await p.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db); await admin.end();
});

/** The MCP server's store, on its own role; its pools close before the databases go. */
const store = () => { const eu = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=connector", max: 2 }); agentPools.push(eu); return new Store(pools.global, { eu }); };
const http = publicFetch({ loopback: true });

describe("connectors (E11)", () => {
  let keyId: string, oauthId: string;
  it("the catalogue, and only owners and admins connect", async () => {
    const l = (await call("GET", `/api/projects/${P}/connectors`, member)).body;
    expect(l.catalogue.find((c: { id: string }) => c.id === "linear")).toMatchObject({ name: "Linear", url: "https://mcp.linear.app/mcp", auth: "oauth" });
    expect(l).toMatchObject({ connected: [], policy: "allow_all", canManage: false });
    expect((await call("POST", `/api/projects/${P}/connectors`, member, { name: "Tracker", url: `${vbase}/key-mcp`, auth: "api_key", apiKey: "key-123" })).status).toBe(403);
    // the open catalogue: no stack connector, and none to connect from it
    const ids = l.catalogue.map((c: { id: string }) => c.id);
    expect(ids).toHaveLength(24);
    expect(ids).not.toContain("klaviyo");
    expect(ids).not.toContain("gorgias");
    // they are listed apart, as the cloud's, by name and description only; connecting one says where it is and how to get it
    expect(l.cloud).toEqual([
      { id: "gorgias", name: "Gorgias", site: "gorgias.com", category: "biz", description: "Read Gorgias tickets, customers, satisfaction scores, and support stats." },
      { id: "klaviyo", name: "Klaviyo", site: "klaviyo.com", category: "biz", description: "Read Klaviyo campaign and flow performance, segments, and profiles." },
    ]);
    expect(await call("POST", `/api/projects/${P}/connectors`, owner, { catalogId: "klaviyo" })).toMatchObject({ status: 409, body: { error: IN_CLOUD_HOW } });
    expect(await call("POST", `/api/projects/${P}/connectors`, owner, { catalogId: "nothing" })).toMatchObject({ status: 400, body: { error: "No such connector in the catalogue." } });
  });

  it("by API key: the server's tools are listed at once, the key is only ever sealed", async () => {
    expect((await call("POST", `/api/projects/${P}/connectors`, owner, { name: "Tracker", url: `${vbase}/key-mcp`, auth: "api_key", apiKey: "wrong-key" })).body.error).toMatch(/signing in again/);
    const r = (await call("POST", `/api/projects/${P}/connectors`, owner, { name: "Tracker", url: `${vbase}/key-mcp`, auth: "api_key", apiKey: "key-123" })).body;
    keyId = r.id;
    expect(r.connected.find((c: { id: string }) => c.id === keyId)).toMatchObject({ name: "Tracker", status: "connected", connectedBy: "owner@acme.io", tools: [{ name: "create_issue" }, { name: "list_issues" }] });
    expect(JSON.stringify((await pools.eu.query("SELECT sealed FROM secret")).rows)).not.toContain("key-123");
  });

  it("by OAuth: registration, PKCE, the callback for the person who started, then connected", async () => {
    const r = (await call("POST", `/api/projects/${P}/connectors`, owner, { name: "Tracker OAuth", url: `${vbase}/mcp`, auth: "oauth" })).body;
    oauthId = r.id;
    const to = new URL(r.redirect);
    expect(to.origin + to.pathname).toBe(`${vbase}/authorize`);
    expect(to.searchParams.get("client_id")).toBe("vendor-client-1");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("resource")).toBe(`${vbase}/mcp`);
    const state = to.searchParams.get("state")!;
    // someone else's browser can't finish it, nor find it (global 0027)
    expect((await call("GET", `/api/connectors/callback?code=code-1&state=${state}`, member)).location).toBe("/?connect=expired");
    const rc = await call("POST", `/api/projects/${P}/connectors/${oauthId}/reconnect`, owner, {});
    const again = new URL(rc.body.redirect).searchParams.get("state")!;
    const back = await call("GET", `/api/connectors/callback?code=code-1&state=${again}`, owner);
    expect(back.location).toBe(`/projects/${P}?w=connectors&connect=done`);
    const l = (await call("GET", `/api/projects/${P}/connectors`, owner)).body;
    expect(l.connected.find((c: { id: string }) => c.id === oauthId)).toMatchObject({ status: "connected", auth: "oauth" });
  });

  it("any member's agent acts through it; each call is logged with what it touched", async () => {
    const s = store();
    expect((await s.connectors(P)).map(c => c.name)).toEqual(["Tracker", "Tracker OAuth"]);
    const r = await s.callConnector(P, memberId, "Tracker OAuth", "create_issue", { title: "Fix the banner" }, { master, http, confirm: true });
    expect(r).toEqual({ text: "Created ISS-1: Fix the banner", isError: false });
    expect(seen.calls).toContain("at-1:Fix the banner");
    // a change waits for the person's yes; a read-only action doesn't
    const n = seen.calls.length;
    await expect(s.callConnector(P, memberId, "Tracker OAuth", "create_issue", { title: "No yes" }, { master, http })).rejects.toThrow(
      `Nothing changed. Ask the person: "Run create_issue in Tracker OAuth? It can change something there." Only if they say yes, call again with confirm: true.`);
    expect(seen.calls.length).toBe(n);
    expect((await s.callConnector(P, memberId, "Tracker OAuth", "list_issues", {}, { master, http })).text).toBe("ISS-1");
    await expect(s.callConnector(P, memberId, "Tracker", "drop_database", {}, { master, http })).rejects.toThrow(/has no action "drop_database"/);
    // call_connector reads only: an action that isn't read only is refused, even with confirm, and logged
    await expect(s.callConnector(P, memberId, "Tracker OAuth", "create_issue", { title: "Read only" }, { master, http, confirm: true, readOnly: true })).rejects.toThrow(
      `create_issue in Tracker OAuth can change something, so call_connector doesn't run it: act_with_connector does, with confirm: true after the person's yes.`);
    expect(seen.calls.length).toBe(n);
    const act = (await call("GET", `/api/projects/${P}/connectors`, owner)).body.activity;
    expect(act.map((a: { connector: string; who: string; action: string; target: string | null; result: string }) => [a.connector, a.who, a.action, a.target, a.result])).toEqual([
      ["Tracker OAuth", "member@acme.io", "create_issue", "Read only", "refused"],
      ["Tracker", "member@acme.io", "drop_database", null, "refused"],
      ["Tracker OAuth", "member@acme.io", "list_issues", null, "ok"],
      ["Tracker OAuth", "member@acme.io", "create_issue", "Fix the banner", "ok"],
    ]);
  });

  it("an expired token is refreshed and sealed again; the MCP server never sees another kind of secret", async () => {
    const s = store(), db = pools.eu;
    const ref = (await db.query("SELECT secret_ref FROM connector_credential WHERE connector_id = $1", [oauthId])).rows[0].secret_ref;
    const kept = JSON.parse(await openSecret(db, P, ref, master));
    const old = await putSecret(db, P, "connector_token", JSON.stringify({ ...kept, expiresAt: Date.now() - 1000 }), master);
    await db.query("UPDATE connector_credential SET secret_ref = $2 WHERE connector_id = $1", [oauthId, old]);
    await s.callConnector(P, memberId, "Tracker OAuth", "create_issue", { title: "Again" }, { master, http, confirm: true });
    expect(seen.refreshed).toBe(1);
    expect(seen.calls).toContain("at-2:Again");
    expect((await db.query("SELECT secret_ref FROM connector_credential WHERE connector_id = $1", [oauthId])).rows[0].secret_ref).not.toBe(old);
    // a routine token in the same project stays out of the MCP server's reach
    await putSecret(db, P, "routine_token", "sk-ant-oat01-x", master);
    const asConnector = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=connector" });
    try {
      const { scoped } = await import("@nextanalytica/db/scope");
      expect((await scoped(asConnector, P).query("SELECT kind FROM secret")).rows.map(r => r.kind)).not.toContain("routine_token");
    } finally { await asConnector.end(); }
  });

  it("blocked for the team: refused and logged; Block all and Allow all; disconnecting takes the tokens back", async () => {
    const s = store();
    await call("PUT", `/api/projects/${P}/connectors/${keyId}/block`, owner, { blocked: true });
    expect((await s.connectors(P)).map(c => c.name)).toEqual(["Tracker OAuth"]);
    await expect(s.callConnector(P, memberId, "Tracker", "create_issue", { title: "x" }, { master, http })).rejects.toThrow(/blocked for this team/);
    await call("PUT", `/api/projects/${P}/connector-rules`, owner, { policy: "block_all" });
    expect(await s.connectors(P)).toEqual([]);
    await call("PUT", `/api/projects/${P}/connector-rules`, owner, { policy: "allow_all" });
    expect((await s.connectors(P)).length).toBe(2);
    // the new state is in the audit, for a restore to put back (api/restore/revocations-not-reapplied)
    const details = (await pools.global.query("SELECT action, detail FROM audit_log WHERE project_id = $1 AND action IN ('connector.block', 'connector.rules') ORDER BY at", [P])).rows;
    expect(details).toEqual([{ action: "connector.block", detail: { blocked: true } }, { action: "connector.rules", detail: { policy: "block_all" } }, { action: "connector.rules", detail: { policy: "allow_all" } }]);
    const d = (await call("DELETE", `/api/projects/${P}/connectors/${oauthId}`, owner)).body;
    expect(d.connected.find((c: { id: string }) => c.id === oauthId)).toMatchObject({ status: "disconnected", tools: [] });
    // the worker takes the tokens back and deletes the sealed value
    const job = (await pools.eu.query("SELECT payload FROM job WHERE kind = 'connector_revoke'")).rows[0].payload;
    const before = Number((await pools.eu.query("SELECT count(*) FROM secret WHERE kind = 'connector_token'")).rows[0].count);
    const { connectorRevoke } = await import("../../worker/src/lifecycle.ts");
    expect(await connectorRevoke(pools.eu, pools.global, master, job, http)).toEqual({ revoked: "revoked" });
    expect(seen.revoked).toBe(1);
    expect(Number((await pools.eu.query("SELECT count(*) FROM secret WHERE kind = 'connector_token'")).rows[0].count)).toBe(before - 1);
    expect((await pools.eu.query("SELECT 1 FROM connector_credential WHERE connector_id = $1", [oauthId])).rowCount).toBe(0);
    await expect(s.callConnector(P, memberId, "Tracker OAuth", "create_issue", { title: "x" }, { master, http })).rejects.toThrow(/No connector "Tracker OAuth" is connected/);
    void ownerId; void randomUUID;
  });

  it("api/connectors/credential-survives-server-url-change: re-added at another address, a connector's sign-in is taken back first", async () => {
    await pools.global.query("UPDATE project_role SET role = 'admin' WHERE project_id = $1 AND member_id = $2", [P, memberId]);
    try {
      const ref = (await pools.eu.query("SELECT secret_ref FROM connector_credential WHERE connector_id = $1", [keyId])).rows[0]?.secret_ref;
      expect(ref).toBeTruthy(); // the owner's API key, sealed
      // an admin adds "Tracker" again, at a server of their own with no sign-in
      const r = (await call("POST", `/api/projects/${P}/connectors`, member, { name: "Tracker", url: `${vbase}/open-mcp`, auth: "none" })).body;
      expect(r.id).toBe(keyId);
      expect((await pools.eu.query("SELECT 1 FROM connector_credential WHERE connector_id = $1", [keyId])).rowCount).toBe(0);
      expect((await pools.eu.query("SELECT payload FROM job WHERE kind = 'connector_revoke' AND payload->>'secretRef' = $1", [ref])).rows).toEqual([{ payload: { projectId: P, secretRef: ref, oauth: false } }]);
      await store().callConnector(P, memberId, "Tracker", "create_issue", { title: "Where does it go?" }, { master, http, confirm: true });
      expect(seen.open.length).toBeGreaterThan(0);
      expect(seen.open.every(b => b === "")).toBe(true); // listing its tools and the call: never with the owner's key
    } finally {
      await pools.global.query("UPDATE project_role SET role = 'member' WHERE project_id = $1 AND member_id = $2", [P, memberId]);
    }
  });
});

describe("a row the build adds, and a row left from another build", () => {
  let second: Server, secondBase: string, Q: string;
  const asked: string[] = [];
  beforeAll(async () => {
    // a build with a row and a rule of its own, on the same databases
    const extras: ConnectorExtras = {
      rows: [{ after: "hex", row: { id: "reader", name: "Reader", category: "biz", description: "Reads issues.", url: `${vbase}/key-mcp`, auth: "api_key", readOnly: true } }],
      feature: id => id === "reader" ? "stack_connectors" : null,
    };
    const asApi = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=app_api" }); agentPools.push(asApi);
    const asApiGlobal = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" }); agentPools.push(asApiGlobal);
    second = createServer(); await new Promise<void>(r => second.listen(0, "127.0.0.1", () => r())); secondBase = `http://127.0.0.1:${(second.address() as AddressInfo).port}`;
    second.on("request", createApi({ publicUrl: new URL(secondBase), global: asApiGlobal, regions: { eu: asApi, us: asApi }, edge: new MemoryEdgeKeys(), mailer, runner: { master }, connectorLoopback: true, origins: [base],
      ee: { ...OPEN_API, stackConnectors: extras, entitlements: () => ({ enforced: true, check: async (_p, f) => { asked.push(f); return { ok: true }; } }) } }).app);
    Q = (await call("POST", "/api/projects", owner, { domain: "extras.io", region: "eu", tz: "UTC" })).body.id;
  });
  afterAll(() => { second?.close(); });

  it("the build's row stands at its place, connects read only, and asks for its feature", async () => {
    const ids = (await call("GET", `/api/projects/${Q}/connectors`, owner, undefined, secondBase)).body.catalogue.map((c: { id: string }) => c.id);
    expect(ids).toHaveLength(25);
    expect(ids[ids.indexOf("hex") + 1]).toBe("reader");
    const r = await call("POST", `/api/projects/${Q}/connectors`, owner, { catalogId: "reader", apiKey: "key-123" }, secondBase);
    expect(r.status).toBe(200);
    expect(r.body.connected.find((c: { kind: string }) => c.kind === "reader").tools.map((t: { name: string }) => t.name)).toEqual(["list_issues"]);
    expect(asked).toEqual(["stack_connectors"]);
  });

  it("a row from a build that is gone is still listed as connected, by its own name, and isn't in the catalogue", async () => {
    await pools.eu.query("INSERT INTO connector (id, project_id, kind, name, url, auth, status, connected_by) VALUES ($1, $2, 'klaviyo', 'Klaviyo', 'https://mcp.klaviyo.com/mcp', 'oauth', 'disconnected', $3)", [randomUUID(), Q, ownerId]);
    const l = (await call("GET", `/api/projects/${Q}/connectors`, owner)).body;
    expect(l.connected.find((c: { kind: string }) => c.kind === "klaviyo")).toMatchObject({ name: "Klaviyo" });
    expect(l.catalogue.map((c: { id: string }) => c.id)).not.toContain("klaviyo");
  });
});
