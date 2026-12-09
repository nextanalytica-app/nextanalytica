/**
 * OAuth for agents end to end, over real HTTP against the local Postgres and ClickHouse: discovery, registration
 * (DCR and CIMD), sign-in by email link, consent, code with PKCE, tokens, the MCP endpoint, refresh rotation and a
 * replayed refresh token revoking its family.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@clickhouse/client";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { createApp } from "../src/app.ts";
import { createAgentKey, listAgentKeys, memberOfAgentKey, revokeAgentKey } from "@nextanalytica/auth/agentkeys";
import { DevMailer } from "../src/oauth/signin.ts";
import { Store } from "../src/store.ts";
import type { PgOAuthProvider } from "../src/oauth/provider.ts";
let provider: PgOAuthProvider;

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_oag_${run}`, regional: `it_oar_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const P = randomUUID(), ANNA = randomUUID();
const mailer = new DevMailer();
let server: Server, docServer: Server, base: string, docBase: string, global: pg.Pool, regional: pg.Pool, asMcp: pg.Pool;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
type Json = Record<string, string>;

const listen = (s: Server) => new Promise<string>(r => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.regional), "regional");
  global = new pg.Pool({ connectionString: url(DB.global) }); regional = new pg.Pool({ connectionString: url(DB.regional) });
  asMcp = new pg.Pool({ connectionString: url(DB.global), options: "-c role=connector" }); // the server's own role (E5.1)
  await global.query("INSERT INTO member (id, email) VALUES ($1, 'anna@northwind.io')", [ANNA]);
  await global.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'northwind.io')", [P]);
  await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'admin')", [P, ANNA]);
  // Anna's project is live: she is set up, so her consent page preselects Read only
  await regional.query("INSERT INTO project (id, domain, tz, currency, pixel_key, live_at) VALUES ($1, 'northwind.io', 'Europe/Berlin', 'EUR', 'na_x', now())", [P]);

  // a client id metadata document, as claude.ai publishes one
  docServer = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const id = `${docBase}${req.url}`;
    res.end(JSON.stringify(req.url === "/wrong.json" ? { client_id: "https://evil.example/client.json", redirect_uris: [REDIRECT] }
      : { client_id: id, client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }));
  });
  docBase = await listen(docServer);

  const placeholder = createServer(); base = await listen(placeholder); placeholder.close();
  const port = Number(new URL(base).port);
  const { app, provider: p } = createApp({ store: new Store(asMcp, { eu: regional }), ch: { eu: createClient({ url: STACK.clickhouse }) }, global: asMcp, publicUrl: new URL(base), mailer, cimd: { allowInsecureLocal: true } });
  provider = p;
  server = await new Promise(r => { const s = app.listen(port, "127.0.0.1", () => r(s)); });
});

afterAll(async () => {
  server?.close(); docServer?.close(); await global.end(); await regional.end(); await asMcp?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db);
  await admin.end();
});

async function register(extra: Record<string, string> = {}) {
  const r = await fetch(new URL("/register", base), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], ...extra }) });
  return await r.json() as Json;
}

/** A browser that keeps one cookie and never follows redirects. */
function browser() {
  let cookie = "";
  return async (path: string, init: RequestInit = {}) => {
    const res = await fetch(new URL(path, base), { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) } });
    const set = res.headers.get("set-cookie"); if (set) cookie = set.split(";")[0];
    return res;
  };
}
const form = (o: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o).toString() });
/** The email link: its page, then its button (a form posted from that page). */
async function follow(b: ReturnType<typeof browser>, link: URL) {
  const page = await b(link.pathname + link.search);
  expect(page.status).toBe(200);
  expect(await page.text()).toMatch(/Sign in to nextanalytica/);
  const f = form({}); // its button posts back to the page's own address
  return b(link.pathname + link.search, { ...f, headers: { ...f.headers, origin: base } });
}

/** The whole dance a client does; returns its tokens. */
async function connect(clientId: string, email = "anna@northwind.io", access?: "read" | "write") {
  const b = browser(), { verifier, challenge } = pkce(), state = randomUUID();
  const auth = new URL("/authorize", base);
  Object.entries({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state, scope: "mcp", resource: `${base}/mcp` })
    .forEach(([k, v]) => auth.searchParams.set(k, v));
  const a = await b(auth.pathname + auth.search);
  expect(a.status).toBe(302);
  const signin = a.headers.get("location")!;
  expect(signin).toMatch(/\/signin\?r=/);
  const r = new URL(signin).searchParams.get("r")!;
  expect(await (await b(`/signin?r=${r}`)).text()).toMatch(/Sign in to nextanalytica/);
  expect((await b("/signin/email", form({ r, email }))).status).toBe(200);
  const link = mailer.last.get(email)!.match(/https?:\/\/\S+/)![0];
  const l = await follow(b, new URL(link));
  expect(l.status).toBe(303);
  const consent = await (await b(`/signin?r=${r}`)).text();
  expect(consent).toMatch(/Allow Claude\?|Allow .*\?/);
  const t = consent.match(/name="t" value="([^"]+)"/)![1];
  const done = await b("/signin/allow", form(access ? { r, t, access } : { r, t }));
  const back = new URL(done.headers.get("location")!);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe(state);
  const tok = await fetch(new URL("/token", base), form({ grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT, resource: `${base}/mcp` }));
  expect(tok.status).toBe(200);
  return { consent, tokens: await tok.json() as { access_token: string; refresh_token: string; scope: string }, browser: b, r };
}

async function tools(access: string) {
  const client = new Client({ name: "it", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  const out = await client.callTool({ name: "list_projects", arguments: {} }) as { content: { text: string }[] };
  await client.close();
  return JSON.parse(out.content[0].text);
}

const READ_ONLY = "This connection is read only. To change anything, sign in again and choose Read and set up (or, with an agent key, make one in Site > For developers > Keys with Read and change). How: https://nextanalytica.app/docs/model-context-protocol/agent-keys#can-my-agent-only-read";
/** The tools a bearer is shown, and what calling create_project answers. */
async function reach(bearer: string) {
  const client = new Client({ name: "it", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
  const names = (await client.listTools()).tools.map(t => t.name);
  const r = await client.callTool({ name: "create_project", arguments: { name: "x" } }) as { content: { text: string }[]; isError?: boolean };
  await client.close();
  return { names, create: { text: r.content[0].text, isError: r.isError } };
}

describe("OAuth for agents", () => {
  it("advertises itself: 401 points to the metadata, which offers DCR, CIMD and S256", async () => {
    const r = await fetch(new URL("/mcp", base), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toMatch(/resource_metadata=/);
    const as = await (await fetch(new URL("/.well-known/oauth-authorization-server", base))).json() as Json;
    expect(as).toMatchObject({ client_id_metadata_document_supported: true, code_challenge_methods_supported: ["S256"] });
    expect(as.registration_endpoint).toBeDefined();
  });

  it("answers the protected resource's metadata at the root address too, as at /mcp's", async () => {
    const atPath = await (await fetch(new URL("/.well-known/oauth-protected-resource/mcp", base))).json() as Json;
    const root = await fetch(new URL("/.well-known/oauth-protected-resource", base));
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual(atPath);
  });

  it("DCR: a client registers as public, signs Anna in by email link, and reads her projects", async () => {
    const reg = await register({ token_endpoint_auth_method: "client_secret_post" });
    expect(reg.client_secret).toBeUndefined();
    expect(reg.token_endpoint_auth_method).toBe("none");
    const { tokens: t, consent } = await connect(reg.client_id, undefined, "write");
    expect(consent).toContain("It can't delete a project, hand it over or change anyone's access.");
    expect(consent).not.toContain("It can't change your website.");
    expect(consent).toMatch(/read the analytics of <b>northwind\.io<\/b>, and of any project you add or join later/);
    expect(consent).toMatch(/The name "Claude" is not verified.*The access goes to <b>claude\.ai<\/b>/);
    expect(await tools(t.access_token)).toEqual([{ project: "northwind.io", id: P, region: "eu", role: "admin" }]);
    // no secret of any kind is stored in plain text
    const raw = JSON.stringify((await global.query("SELECT * FROM oauth_token")).rows);
    expect(raw).not.toContain(t.access_token);
    expect(raw).not.toContain(t.refresh_token);
  });

  it("a token and the token from its refresh carry the same family: one connection for steering", async () => {
    const reg = await register();
    const { tokens: t1 } = await connect(reg.client_id, undefined, "write");
    const r2 = await fetch(new URL("/token", base), form({ grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id: reg.client_id }));
    const t2 = await r2.json() as { access_token: string };
    const f1 = (await provider.verifyAccessToken(t1.access_token)).extra?.family, f2 = (await provider.verifyAccessToken(t2.access_token)).extra?.family;
    expect(f1).toMatch(/^[0-9a-f-]{36}$/);
    expect(f2).toBe(f1);
  });

  it("refresh tokens rotate, and a replayed one revokes the whole family", async () => {
    const reg = await register();
    const { tokens: t1 } = await connect(reg.client_id, undefined, "write");
    const refresh = (rt: string) => fetch(new URL("/token", base), form({ grant_type: "refresh_token", refresh_token: rt, client_id: reg.client_id }));
    const r2 = await refresh(t1.refresh_token);
    expect(r2.status).toBe(200);
    const t2 = await r2.json() as { access_token: string; refresh_token: string };
    expect(t2.refresh_token).not.toBe(t1.refresh_token);
    expect(await tools(t2.access_token)).toHaveLength(1);
    expect((await refresh(t1.refresh_token)).status).toBe(400); // replay
    const dead = await fetch(new URL("/mcp", base), { method: "POST", headers: { authorization: `Bearer ${t2.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(dead.status).toBe(401);
    expect((await refresh(t2.refresh_token)).status).toBe(400);
  });

  it("consent offers Read only and Read and set up; a person whose project is live gets neither preselected and must choose", async () => {
    const reg = await register();
    const { consent } = await connect(reg.client_id, undefined, "read");
    expect(consent).not.toMatch(/name="access" value="(read|write)"[^>]* checked/);
    expect(consent).toMatch(/name="access" value="read" required/);
    expect(consent).toContain("<b>Read only</b>");
    expect(consent).toContain("<b>Read and set up</b>");
    expect(consent).toContain("It can't delete a project, hand it over or change anyone's access.");
    expect(consent).toMatch(/name="t" value=/);
  });

  it("a person whose project isn't set up yet (not live, nothing seen) gets Read and set up preselected; once seen, neither", async () => {
    const B = randomUUID(), Q = randomUUID();
    await global.query("INSERT INTO member (id, email) VALUES ($1, 'builder@shop.io')", [B]);
    await global.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'shop.io')", [Q]);
    await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner')", [Q, B]);
    await regional.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, 'shop.io', 'UTC', 'EUR', 'na_shop')", [Q]);
    const reg = await register();
    const { consent } = await connect(reg.client_id, "builder@shop.io", "write");
    expect(consent).toMatch(/read the analytics of <b>shop\.io<\/b>/);
    expect(consent).toMatch(/name="access" value="write" checked/);
    expect(consent).not.toMatch(/name="access" value="read" checked/);
    await regional.query("INSERT INTO setup_seen (project_id, host, source) VALUES ($1, 'shop.io', 'browser')", [Q]);
    const { consent: after } = await connect(reg.client_id, "builder@shop.io", "read");
    expect(after).not.toMatch(/name="access" value="(read|write)"[^>]* checked/);
  });

  const scopesOf = async (access: string) => (await global.query<{ scopes: string[] }>("SELECT scopes FROM oauth_token WHERE token_hash = $1", [createHash("sha256").update(access).digest("hex")])).rows[0].scopes;

  it("a read sign-in stores [read]; read and set up stores [read, write]; no access field gives read", async () => {
    const reg = await register();
    const r = await connect(reg.client_id, undefined, "read"), w = await connect(reg.client_id, undefined, "write"), n = await connect(reg.client_id);
    expect(await scopesOf(r.tokens.access_token)).toEqual(["read"]);
    expect(await scopesOf(w.tokens.access_token)).toEqual(["read", "write"]);
    expect(await scopesOf(n.tokens.access_token)).toEqual(["read"]);
    expect(r.tokens.scope).toBe("read");
    expect(w.tokens.scope).toBe("read write");
  });

  it("a read token lists no write tools and is refused one by name; a token from before the choice ([mcp]) keeps them", async () => {
    const reg = await register();
    const { tokens: r } = await connect(reg.client_id, undefined, "read");
    const read = await reach(r.access_token);
    expect(read.names).toEqual(expect.arrayContaining(["get_context", "list_projects"]));
    expect(read.names).not.toContain("create_project");
    expect(read.create.isError).toBe(true);
    expect(read.create.text.startsWith(READ_ONLY)).toBe(true); // a steering answer now: the same words, then the tries left
    const { tokens: old } = await connect(reg.client_id, undefined, "write");
    await global.query("UPDATE oauth_token SET scopes = '{mcp}' WHERE token_hash = $1", [createHash("sha256").update(old.access_token).digest("hex")]);
    expect(await scopesOf(old.access_token)).toEqual(["mcp"]);
    const write = await reach(old.access_token);
    expect(write.names).toContain("create_project");
    expect(write.create.text).not.toBe(READ_ONLY);
  });

  it("refreshing keeps the stored scopes, whatever the client asks for", async () => {
    const reg = await register();
    const { tokens: t1 } = await connect(reg.client_id, undefined, "read");
    const refresh = (rt: string, scope: string) => fetch(new URL("/token", base), form({ grant_type: "refresh_token", refresh_token: rt, client_id: reg.client_id, scope }));
    const t2 = await (await refresh(t1.refresh_token, "mcp")).json() as { access_token: string; refresh_token: string };
    expect(await scopesOf(t2.access_token)).toEqual(["read"]);
    const t3 = await (await refresh(t2.refresh_token, "read write")).json() as { access_token: string };
    expect(await scopesOf(t3.access_token)).toEqual(["read"]);
  });

  it("CIMD: a client known by its metadata URL connects without registering; a document that names another client is refused", async () => {
    const { tokens: t, consent } = await connect(`${docBase}/client.json`, undefined, "write");
    expect(consent).toMatch(/Allow Claude \(127\.0\.0\.1\)\?.*Verified by <b>127\.0\.0\.1<\/b>\. The access goes to <b>claude\.ai<\/b>/s);
    expect(consent).not.toMatch(/not verified/);
    expect(await tools(t.access_token)).toHaveLength(1);
    const bad = await fetch(new URL(`/authorize?response_type=code&client_id=${encodeURIComponent(`${docBase}/wrong.json`)}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=x&code_challenge_method=S256`, base), { redirect: "manual" });
    expect(bad.status).toBe(400);
  });

  it("consent-names-client-by-self-asserted-client-name: a DCR client named \"Claude\" with redirect_uri https://evil.example/cb shows evil.example and not verified", async () => {
    const evil = "https://evil.example/cb";
    const reg = await register({ redirect_uris: [evil] } as unknown as Record<string, string>);
    const b = browser(), { challenge } = pkce();
    const a = await b(`/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent(evil)}&code_challenge=${challenge}&code_challenge_method=S256`);
    const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
    // the victim is already signed in
    await b("/signin/email", form({ r, email: "anna@northwind.io" }));
    const link = new URL(mailer.last.get("anna@northwind.io")!.match(/https?:\/\/\S+/)![0]);
    await follow(b, link);
    const consent = await (await b(`/signin?r=${r}`)).text();
    expect(consent).toContain("<b>evil.example</b>");
    expect(consent).toContain("not verified");
  });

  it("the consent form can't be forged, and a sign-in link works once", async () => {
    const reg = await register();
    const b = browser(), { challenge } = pkce();
    const a = await b(`/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256`);
    const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
    await b("/signin/email", form({ r, email: "anna@northwind.io" }));
    const link = new URL(mailer.last.get("anna@northwind.io")!.match(/https?:\/\/\S+/)![0]);
    await follow(b, link);
    expect((await b("/signin/allow", form({ r, t: "forged" }))).status).toBe(403);
    expect((await browser()(link.pathname + link.search)).status).toBe(400); // used
  });

  it("opening the email link signs nobody in and spends nothing; its button does, once; a post from another site is refused (security review 2026-11-29)", async () => {
    const reg = await register();
    const b = browser(), { challenge } = pkce();
    const a = await b(`/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256`);
    const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
    await b("/signin/email", form({ r, email: "anna@northwind.io" }));
    const link = new URL(mailer.last.get("anna@northwind.io")!.match(/https?:\/\/\S+/)![0]);
    const scanner = browser();
    for (let i = 0; i < 2; i++) {
      const opened = await scanner(link.pathname + link.search);
      expect(opened.status).toBe(200);
      expect(opened.headers.get("set-cookie")).toBeNull();
    }
    const f = form({});
    expect((await browser()(link.pathname + link.search, { ...f, headers: { ...f.headers, origin: "https://evil.example" } })).status).toBe(403);
    expect((await browser()(link.pathname + link.search, f)).status).toBe(403); // no origin at all
    expect((await follow(b, link)).status).toBe(303);
    expect((await browser()(link.pathname + link.search)).status).toBe(400); // spent
  });

  it("a new person's first sign-in creates the account, with no projects yet", async () => {
    const reg = await register();
    const { tokens: t, consent } = await connect(reg.client_id, "newcomer@shop.io", "write");
    expect(consent).toMatch(/You have no projects yet/);
    expect(consent).toMatch(/name="access" value="write" checked/);
    expect(consent).not.toMatch(/name="access" value="read" checked/);
    expect(await tools(t.access_token)).toEqual([]);
    expect((await global.query("SELECT 1 FROM member WHERE email = 'newcomer@shop.io'")).rowCount).toBe(1);
  });
});

describe("agent keys", () => {
  it("a person's key connects their coding agent with their own access; a made-up key gets a plain 401 that offers sign-in", async () => {
    const k = await createAgentKey(global, ANNA, "Claude Code on the laptop");
    expect(k.key).toMatch(/^na_key_[0-9A-Za-z]{32}$/);
    expect(k.hint).toBe(k.key.slice(-4));
    // kept only as a hash: the key itself is nowhere in the table
    expect((await global.query("SELECT 1 FROM agent_key WHERE key_hash = $1 OR name = $1", [k.key])).rowCount).toBe(0);
    expect(await tools(k.key)).toEqual([expect.objectContaining({ project: "northwind.io", role: "admin" })]);
    expect((await global.query("SELECT last_used_at FROM agent_key WHERE id = $1", [k.id])).rows[0].last_used_at).not.toBeNull();

    const post = (key: string) => fetch(new URL("/mcp", base), { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const made_up = await post("na_key_" + "x".repeat(32));
    expect(made_up.status).toBe(401);
    // the same answer an OAuth token gets, so a client without a key in its settings goes to sign-in
    expect(made_up.headers.get("www-authenticate")).toMatch(/^Bearer error="invalid_token".*resource_metadata="[^"]+oauth-protected-resource/);
    // the npm bridge takes its key from NEXTANALYTICA_KEY, so its 401 says so
    const fromBridge = await fetch(new URL("/mcp", base), { method: "POST", headers: { authorization: `Bearer na_key_${"y".repeat(32)}`, "user-agent": "nextanalytica-mcp/0.1.0", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(fromBridge.status).toBe(401);
    expect((await fromBridge.json() as { error_description: string }).error_description).toContain("NEXTANALYTICA_KEY");
    expect(await revokeAgentKey(global, randomUUID(), k.id)).toBe(false); // someone else's key isn't theirs to revoke
    expect(await revokeAgentKey(global, ANNA, k.id)).toBe(true);
  });

  it("a key is read only or read and set up; one made without a scope is read and set up", async () => {
    const reader = await createAgentKey(global, ANNA, "Reader", "read");
    const plain = await createAgentKey(global, ANNA, "Plain");
    expect(await memberOfAgentKey(global, reader.key)).toEqual({ memberId: ANNA, scope: "read", keyId: reader.id });
    expect(await memberOfAgentKey(global, plain.key)).toEqual({ memberId: ANNA, scope: "write", keyId: plain.id });
    const listed = await listAgentKeys(global, ANNA);
    expect(listed.find(x => x.id === reader.id)?.scope).toBe("read");
    expect(listed.find(x => x.id === plain.id)?.scope).toBe("write");
    const read = await reach(reader.key), write = await reach(plain.key);
    expect(read.names).not.toContain("create_project");
    expect(read.names).toContain("get_context");
    expect(read.create.isError).toBe(true);
    expect(read.create.text.startsWith(READ_ONLY)).toBe(true); // a steering answer now: the same words, then the tries left
    expect(write.names).toContain("create_project");
    await revokeAgentKey(global, ANNA, reader.id); await revokeAgentKey(global, ANNA, plain.id);
  });

  it("a revoked or expired key, still in a client's settings, opens a session with no data that tells the agent how to reconnect", async () => {
    const rpc = async (key: string, method: string, params: unknown = {}) => {
      const r = await fetch(new URL("/mcp", base), { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const text = await r.text();
      return { status: r.status, body: JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as { result?: Record<string, unknown>; error?: unknown } };
    };
    const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2.1.0" } };
    const k = await createAgentKey(global, ANNA, "Claude Code on the laptop");
    await revokeAgentKey(global, ANNA, k.id);
    const hello = await rpc(k.key, "initialize", init);
    expect(hello.status).toBe(200);
    const said = String(hello.body.result!.instructions);
    expect(said).toMatch(/revoked/);
    expect(said).toContain("claude mcp remove nextanalytica");
    expect(said).toContain("claude mcp add --transport http nextanalytica");
    // one tool, the same words; no project, no numbers
    const list = await rpc(k.key, "tools/list");
    expect((list.body.result!.tools as { name: string }[]).map(t => t.name)).toEqual(["reconnect"]);
    const call = await rpc(k.key, "tools/call", { name: "reconnect", arguments: {} });
    expect(JSON.stringify(call.body.result)).toContain("claude mcp remove nextanalytica");
    expect(JSON.stringify(call.body.result)).not.toContain("northwind.io");
    // a client that listed the tools before the key ended calls them by name: it gets the same words, as an error
    const other = await rpc(k.key, "tools/call", { name: "list_projects", arguments: {} });
    expect(JSON.stringify(other.body)).not.toContain("northwind.io");
    expect(other.body.result).toMatchObject({ isError: true });
    expect(JSON.stringify(other.body.result)).toContain("claude mcp remove nextanalytica");

    const old = await createAgentKey(global, ANNA, "Codex");
    await global.query("UPDATE agent_key SET expires_at = now() - interval '1 day' WHERE id = $1", [old.id]);
    expect(String((await rpc(old.key, "initialize", init)).body.result!.instructions)).toMatch(/expired/);
    // long gone (revoked more than 90 days ago): a plain 401 again
    await global.query("UPDATE agent_key SET revoked_at = now() - interval '91 days' WHERE id = $1", [k.id]);
    expect((await rpc(k.key, "tools/list")).status).toBe(401);
  });
});

describe("limits", () => {
  it("a member's agents share a budget of calls a minute; past it, a plain 429 that says what to do", async () => {
    const member = randomUUID();
    await global.query("INSERT INTO member (id, email) VALUES ($1, 'busy@x.io')", [member]);
    const { app } = createApp({ store: new Store(asMcp, { eu: regional }), ch: {}, global: asMcp, publicUrl: new URL("http://127.0.0.1:1"), mailer, devTokens: new Map([["busy-token", member]]), perMinute: 2 });
    const s: Server = await new Promise(r => { const x = app.listen(0, "127.0.0.1", () => r(x)); });
    const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`;
    const post = () => fetch(at, { method: "POST", headers: { authorization: "Bearer busy-token", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) });
    expect((await post()).status).not.toBe(429);
    expect((await post()).status).not.toBe(429);
    const third = await post();
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBe("60");
    expect(((await third.json()) as { id: number; error: { message: string } })).toMatchObject({ id: 7, error: { message: expect.stringMatching(/More than 2 calls in a minute/) } });
    s.close();
  });
});

describe("the skills plugin for coding agents (E9.5)", () => {
  it("clones with git at the secret address, pulls each change, and stops when the member leaves", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { mkdtempSync, readFileSync, existsSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { newLink } = await import("../src/skillsplugin.ts");
    const git = promisify(execFile), env = { ...process.env, GIT_TERMINAL_PROMPT: "0" }, dir = mkdtempSync(join(tmpdir(), "na-skills-"));
    try {
      const sk = randomUUID();
      await regional.query("INSERT INTO skill (id, project_id, slug, origin, owner_id, md) VALUES ($1, $2, 'pricing-watch', 'member', $3, $4)", [sk, P, ANNA, "---\nname: pricing-watch\ndescription: Watches /pricing.\n---\nCompare demo requests.\n"]);
      await regional.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $3)", [P, ANNA, sk]);
      const token = await newLink(global, ANNA, P), repo = `${base}/skills/${token}/nextanalytica-northwind-io.git`;
      await git("git", ["clone", "-q", repo, "c"], { cwd: dir, env, timeout: 20_000 });
      const c = join(dir, "c");
      expect(JSON.parse(readFileSync(join(c, ".claude-plugin/marketplace.json"), "utf8"))).toMatchObject({ name: "nextanalytica-northwind-io", plugins: [{ name: "northwind-io", source: "./" }] });
      expect(readFileSync(join(c, "skills/pricing-watch/SKILL.md"), "utf8")).toMatch(/^---\nname: pricing-watch/);
      // an edit in the Skills window is a new commit on top
      await regional.query("UPDATE skill SET md = $2 WHERE id = $1", [sk, "---\nname: pricing-watch\ndescription: Watches /pricing.\n---\nCompare demo requests, edited.\n"]);
      await git("git", ["pull", "-q", "--ff-only"], { cwd: c, env, timeout: 20_000 });
      expect(readFileSync(join(c, "skills/pricing-watch/SKILL.md"), "utf8")).toMatch(/edited/);
      const { stdout } = await git("git", ["log", "--oneline"], { cwd: c });
      expect(stdout.trim().split("\n")).toHaveLength(2);
      // switched off: gone from the plugin
      await regional.query("DELETE FROM skill_on WHERE skill_id = $1", [sk]);
      await git("git", ["pull", "-q", "--ff-only"], { cwd: c, env, timeout: 20_000 });
      expect(existsSync(join(c, "skills/pricing-watch"))).toBe(false);
      // a new address revokes the old one; leaving the project stops the new one
      const again = await newLink(global, ANNA, P);
      expect((await fetch(`${repo}/info/refs`)).status).toBe(404);
      expect((await fetch(`${base}/skills/${again}/x.git/info/refs`)).status).toBe(200);
      await global.query("DELETE FROM project_role WHERE member_id = $1", [ANNA]);
      expect((await fetch(`${base}/skills/${again}/x.git/info/refs`)).status).toBe(404);
      await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'admin')", [P, ANNA]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("a project with no address yet: the consent page lists it by its name, and its plugin is named after it", async () => {
    const Q = randomUUID();
    await global.query("INSERT INTO project_registry (project_id, region, name) VALUES ($1, 'eu', 'Fresh App')", [Q]);
    await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner')", [Q, ANNA]);
    await regional.query("INSERT INTO project (id, name, tz, currency, pixel_key) VALUES ($1, 'Fresh App', 'UTC', 'EUR', 'na_fresh')", [Q]);
    try {
      const reg = await register(), b = browser(), { challenge } = pkce();
      const a = await b(`/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${challenge}&code_challenge_method=S256`);
      const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
      await b("/signin/email", form({ r, email: "anna@northwind.io" }));
      const link = new URL(mailer.last.get("anna@northwind.io")!.match(/https?:\/\/\S+/)![0]);
      await follow(b, link);
      const consent = await (await b(`/signin?r=${r}`)).text();
      expect(consent).toContain("<b>Fresh App</b>");
      expect(consent).not.toContain("<b>null</b>");
      const { newLink } = await import("../src/skillsplugin.ts");
      const refs = await fetch(`${base}/skills/${await newLink(global, ANNA, Q)}/nextanalytica-fresh-app.git/info/refs`);
      expect(refs.status).toBe(200);
    } finally { await global.query("DELETE FROM project_role WHERE project_id = $1", [Q]); }
  });
  it("the MCP sign-in keeps to SIGNUP_EMAILS", async () => {
    const closedMail = new DevMailer(true);
    const placeholder = createServer(), closedBase = await listen(placeholder); placeholder.close();
    const { app } = createApp({ store: new Store(asMcp, { eu: regional }), ch: { eu: createClient({ url: STACK.clickhouse }) }, global: asMcp, publicUrl: new URL(closedBase), mailer: closedMail, cimd: { allowInsecureLocal: true }, signupEmails: new Set(["anna@northwind.io"]) });
    const s = await new Promise<Server>(r => { const x = app.listen(Number(new URL(closedBase).port), "127.0.0.1", () => r(x)); });
    try {
      const reg = await (await fetch(new URL("/register", closedBase), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }) })).json() as Json;
      const a = await fetch(new URL(`/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${pkce().challenge}&code_challenge_method=S256`, closedBase), { redirect: "manual" });
      const r = new URL(a.headers.get("location")!, closedBase).searchParams.get("r")!;
      const post = (email: string) => fetch(new URL("/signin/email", closedBase), { ...form({ r, email }) });
      const listed = await post("anna@northwind.io"), other = await post("stranger@northwind.io");
      expect(other.status).toBe(listed.status);
      expect((await other.text()).replace("stranger@northwind.io", "X")).toBe((await listed.text()).replace("anna@northwind.io", "X"));
      expect(closedMail.sent.map(m => m.to)).toEqual(["anna@northwind.io"]);
      expect((await global.query("SELECT 1 FROM member WHERE email = 'stranger@northwind.io'")).rowCount).toBe(0);
    } finally { s.close(); }
  });
});
