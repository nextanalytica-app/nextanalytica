/**
 * The agent setup path end to end, in one process (spec 2026-11-18): an agent makes a project by name, the app sends
 * from localhost and from its server, then the agent gives it a domain. The real App API (three databases), the real
 * MCP tools over an in-memory client with the real internal client calling the App API over HTTP, and the edge's own
 * collect and server-event handlers on a map of keys and a fake sink. What a live Claude Code, Codex or Cursor adds
 * (the sign-in, the wizard in a real app) is the owner's checklist: scripts/agent-setup-dry-run.md.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { createTracker } from "@nextanalytica/tracker/core";
import { migrate } from "@nextanalytica/db";
import { DevMailer } from "@nextanalytica/auth";
import { masterKey } from "@nextanalytica/db/secrets";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { createApi } from "../src/app.ts";
import { createAppEnv, VERSION as RN_VERSION } from "../../../packages/react-native/src/env.ts";
import { collect, type ProjectEntry, type Row } from "../../edge/src/collect.ts";
import { serverEvents } from "../../edge/src/server.ts";
import { checkConfig } from "@nextanalytica/tracker/config-check";
import { internalApi } from "../../mcp/src/internal-api.ts";
import { Store } from "../../mcp/src/store.ts";
import { buildServer } from "../../mcp/src/tools.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_e2eg_${run}`, eu: `it_e2eeu_${run}`, us: `it_e2eus_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const MEMBER = randomUUID(), EDGE_TOKEN = "edge-secret", MCP_TOKEN = "mcp-secret";
const SITE = "agent-e2e.example";

const edge = new MemoryEdgeKeys();
const pools = {} as Record<keyof typeof DB, pg.Pool>;
const asApi = {} as Record<"eu" | "us", pg.Pool>;
let asApiGlobal: pg.Pool, server: Server, base: string, call: (name: string, args?: Record<string, unknown>) => Promise<{ error?: string; data?: any }>;
/** What reached ClickHouse's door: every row the edge's sink was given. */
const sink: Row[] = [];
/** The edge's callbacks fire and forget; each send waits for them before the next step looks. */
const pending: Promise<unknown>[] = [];

const tell = (body: unknown) => void pending.push(fetch(`${base}/api/edge/verify`, { method: "POST", headers: { authorization: `Bearer ${EDGE_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()));
const settle = async () => { await Promise.all(pending.splice(0)); };
const lookup = async (key: string) => (edge.entries.get(key) as ProjectEntry | undefined) ?? null;

/** A browser's batch with the project's tag key, from an origin. */
async function browser(key: string, origin: string, events?: Record<string, unknown>[]) {
  const ts = Date.now();
  const b = { k: key, e: events ?? [{ t: "pageview", ts, sid: "s1", vid: "v1", p: "/" }, { t: "click", ts, sid: "s1", vid: "v1", p: "/", n: "go" }] };
  const before = sink.length;
  const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body: JSON.stringify(b), headers: { origin, "content-type": "text/plain" } }), {
    lookup, sink: async rs => void sink.push(...rs), verify: (k, h) => tell({ key: k, host: h }), seen: (k, h, source, kinds) => tell({ key: k, host: h, kind: "seen", source, kinds }),
    signals: (k, h, signals) => tell({ key: k, host: h, kind: "signals", signals }) });
  await settle();
  return { status: r.status, stored: sink.length - before };
}
/** The SDK's User-Agent for an iPhone15,2 on iOS 17.4, written by hand to match device.ts's `userAgent`. */
const APP_UA = `nextanalytica-react-native/${RN_VERSION} (iOS 17.4; iPhone15,2)`;
/**
 * An app's batch as the React Native package makes it: the package's own `Env` (createAppEnv) under the tracker core,
 * with an app context (`ap`) and User-Agent (APP_UA) written by hand to match what device.ts's `appFacts` builds; no
 * Origin and no fetch metadata, as React Native's fetch sends. (The SDK's init() needs react-native's modules; its env
 * and the shared core are what shapes the batch.)
 */
async function fromApp(key: string, o: { dev: boolean; id?: string; events?: (t: ReturnType<typeof createTracker>) => void }) {
  const bodies: string[] = [];
  const phone = createAppEnv({ endpoint: "https://t.nextanalytica.app/e", userAgent: "" });
  const env = { ...phone.env, send: (body: string) => void bodies.push(body) };
  const t = createTracker(key, env, { version: RN_VERSION, cookieless: true,
    app: { id: o.id ?? "com.example.shop", pl: "ios", v: "1.4.0", b: "57", os: "iOS", osv: "17.4", dm: "iPhone15,2", dev: o.dev } });
  (o.events ?? (x => x.pageview("/cart", "", undefined, undefined, { title: "Cart" })))(t);
  t.flush();
  const before = sink.length;
  const statuses: number[] = [];
  for (const body of bodies) {
    const r = await collect(new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": APP_UA } }), {
      lookup, sink: async rs => void sink.push(...rs), ua: APP_UA,
      verifyApp: (k, pl, id) => tell({ key: k, kind: "app", pl, id }), seen: (k, h, source, kinds) => tell({ key: k, host: h, kind: "seen", source, kinds }),
      signals: (k, h, signals, app) => tell({ key: k, host: h, kind: "signals", signals, ...(app ? { app: true } : {}) }) });
    statuses.push(r.status);
  }
  await settle();
  return { sent: bodies.length, statuses, stored: sink.length - before };
}
/** A server event with the server key. */
async function fromServer(serverKey: string) {
  const before = sink.length;
  const r = await serverEvents(new Request("https://t.nextanalytica.app/s", { method: "POST", headers: { authorization: `Bearer ${serverKey}`, "content-type": "application/json" },
    body: JSON.stringify({ events: [{ type: "custom", user_id: "u1", name: "signup" }] }) }), {
    keyFor: async hash => edge.serverKeys.get(hash) ?? null, lookup, sink: async rs => void sink.push(...rs), seen: (k, h, source, kinds) => tell({ key: k, host: h, kind: "seen", source, kinds }) });
  await settle();
  return { status: r.status, stored: sink.length - before };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional"); await migrate(url(DB.us), "regional");
  for (const k of Object.keys(DB) as (keyof typeof DB)[]) pools[k] = new pg.Pool({ connectionString: url(DB[k]) });
  for (const k of ["eu", "us"] as const) asApi[k] = new pg.Pool({ connectionString: url(DB[k]), options: "-c role=app_api" });
  asApiGlobal = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" });
  await pools.global.query("INSERT INTO member (id, email) VALUES ($1, 'agent@e2e.example')", [MEMBER]);
  server = createServer();
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { app } = createApi({ publicUrl: new URL(base), global: asApiGlobal, regions: asApi, edge, mailer: new DevMailer(true), ch: {}, edgeToken: EDGE_TOKEN, mcpToken: MCP_TOKEN, runner: { master: masterKey({}) } });
  server.on("request", app);
  // the MCP tools as the person's agent sees them: the real store (read only), the real internal client to the App API
  const mcp = buildServer({ store: new Store(pools.global, { eu: pools.eu, us: pools.us }), ch: { eu: {} as never }, memberId: MEMBER, api: internalApi(base, MCP_TOKEN) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "e2e-agent", version: "1.0.0" });
  await Promise.all([mcp.connect(a), client.connect(b)]);
  call = async (name, args = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return r.isError ? { error: r.content[0].text } : { data: JSON.parse(r.content[0].text) };
  };
});

afterAll(async () => {
  server?.close();
  for (const p of [...Object.values(pools), ...Object.values(asApi), asApiGlobal]) await p?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await admin.query(`DROP DATABASE IF EXISTS ${db}`);
  await admin.end();
});

describe("an agent sets up a project", () => {
  let id: string, tagKey: string, serverKey: string;

  it("create_project: a name, no domain, not live, a tag key the edge knows", async () => {
    const r = await call("create_project", { name: "e2e-shop" });
    expect(r.error).toBeUndefined();
    expect(r.data).toMatchObject({ name: "e2e-shop", domain: null, live: false });
    id = r.data.id; tagKey = r.data.tag_key;
    expect(tagKey).toMatch(/^na_/);
    expect(edge.entries.get(tagKey)).toMatchObject({ projectId: id });
  });

  it("a localhost batch is noted by the edge (0 rows) and the App API stores the note; check_setup lists localhost", async () => {
    expect(await browser(tagKey, "http://localhost:3000")).toEqual({ status: 204, stored: 0 });
    const r = await call("check_setup", { project: "e2e-shop" });
    expect(r.data.hosts).toEqual([expect.objectContaining({ host: "localhost", source: "browser", kinds: ["pageview", "click"] })]);
    expect(r.data).toMatchObject({ live: false, domains: [] });
    expect(r.data.next_step).toMatch(/add_domain/);
  });

  it("make_server_key: shown once, and a /s event while not live is noted, 0 rows", async () => {
    const r = await call("make_server_key", { project: "e2e-shop" });
    serverKey = r.data.key;
    expect(serverKey).toMatch(/^nask_/);
    expect(r.data.note).toMatch(/git-ignored/);
    expect(await fromServer(serverKey)).toEqual({ status: 202, stored: 0 });
    const seen = (await call("check_setup", { project: "e2e-shop" })).data.hosts;
    expect(seen).toEqual(expect.arrayContaining([expect.objectContaining({ source: "server", kinds: ["custom"] })]));
  });

  it("add_domain: a real domain is pending; a development host still verifies nothing", async () => {
    const r = await call("add_domain", { project: "e2e-shop", domain: SITE });
    expect(r.data).toMatchObject({ domain: SITE, live: false });
    expect(edge.entries.get(tagKey)).toMatchObject({ live: false, pending: [SITE] });
    expect(await browser(tagKey, "http://localhost:3000")).toEqual({ status: 204, stored: 0 });
    expect((await call("check_setup", { project: "e2e-shop" })).data).toMatchObject({ live: false, domains: [{ domain: SITE, status: "pending" }] });
  });

  it("the first batch from the domain verifies it and makes the project live, storing nothing itself", async () => {
    expect(await browser(tagKey, `https://${SITE}`)).toEqual({ status: 204, stored: 0 });
    const r = await call("check_setup", { project: "e2e-shop" });
    expect(r.data).toMatchObject({ live: true, domains: [{ domain: SITE, status: "verified" }], next_step: expect.stringContaining("Domain verified: the tag was seen on it.") });
    expect(edge.entries.get(tagKey)).toMatchObject({ live: true });
    expect(sink).toHaveLength(0);
  });

  it("the next batch is stored, and a server event is stored now", async () => {
    const b = await browser(tagKey, `https://${SITE}`);
    expect(b.status).toBe(204);
    expect(b.stored).toBeGreaterThan(0);
    expect(await fromServer(serverKey)).toMatchObject({ status: 202, stored: 1 });
    expect(new Set(sink.map(r => r.project_id))).toEqual(new Set([id]));
  });

  it("set_conversions with a click rule switches the click on in the tag's config, beside the vendor tags; taking it away switches it off", async () => {
    const served = async () => checkConfig((await lookup(tagKey))?.config); // what the edge serves (config.ts)
    const click = { key: "demo", label: "Book a demo", kind: "lead", rule: { click: ".book-demo" }, value: { fixed: { amount_micros: 50_000_000, currency: "EUR" } } };
    const r = await call("set_conversions", { project: "e2e-shop", conversions: [click], confirm: true });
    expect(r.error).toBeUndefined();
    const g = [{ n: "conversion_demo", s: ".book-demo", v: 50, c: "EUR" }];
    expect(edge.entries.get(tagKey)).toMatchObject({ config: { g } });
    expect(await served()).toEqual({ g }); // the edge's own check keeps it
    // vendor tags set on the dashboard keep the click, and the click keeps the vendor tags
    await pools.eu.query(`UPDATE project SET vendor_tags = '{"w":true,"ga":"G-ABC1234"}' WHERE id = $1`, [id]);
    await call("set_conversions", { project: "e2e-shop", conversions: [click, { key: "signup", label: "Signups", kind: "signup", rule: { event: "signup" } }], confirm: true });
    expect((edge.entries.get(tagKey) as ProjectEntry).config).toEqual({ vd: { w: true, ga: "G-ABC1234" }, g });
    await call("set_conversions", { project: "e2e-shop", conversions: [{ key: "signup", label: "Signups", kind: "signup", rule: { event: "signup" } }], confirm: true });
    expect((edge.entries.get(tagKey) as ProjectEntry).config).toEqual({ vd: { w: true, ga: "G-ABC1234" } });
    await pools.eu.query("UPDATE project SET vendor_tags = NULL WHERE id = $1", [id]);
    await call("set_conversions", { project: "e2e-shop", conversions: [click], confirm: true });
    await call("set_conversions", { project: "e2e-shop", conversions: [], confirm: true });
    expect(edge.entries.get(tagKey)).not.toHaveProperty("config");
    expect(await served()).toEqual({});
  });
});

describe("an extra domain makes a project live", () => {
  it("verifyFromEdge on an extra domain, the main one still pending, sets live_at and the edge stores", async () => {
    const made = await call("create_project", { name: "e2e-extra", domain: "main-extra.example" });
    const key = made.data.tag_key as string;
    expect((await call("add_domain", { project: "e2e-extra", domain: "shop-extra.example" })).error).toBeUndefined();
    expect(edge.entries.get(key)).toMatchObject({ live: false, pending: ["main-extra.example", "shop-extra.example"] });
    expect(await browser(key, "https://shop-extra.example")).toEqual({ status: 204, stored: 0 });
    expect((await pools.eu.query("SELECT live_at IS NOT NULL AS live, verified_at FROM project WHERE id = $1", [made.data.id])).rows[0]).toEqual({ live: true, verified_at: null });
    expect(edge.entries.get(key)).toMatchObject({ live: true, pending: ["main-extra.example"] });
    expect((await pools.global.query("SELECT verified_at, live_at IS NOT NULL AS live FROM project_registry WHERE project_id = $1", [made.data.id])).rows[0]).toEqual({ verified_at: null, live: true });
    expect((await call("check_setup", { project: "e2e-extra" })).data).toMatchObject({ live: true, next_step: expect.stringContaining("Domain verified: the tag was seen on it.") });
  });
});

describe("the agent sees a localhost error", () => {
  it("the error reaches dev_report under its path, with the page-data notice, and nothing is stored", async () => {
    const made = await call("create_project", { name: "e2e-eyes" });
    const ts = Date.now();
    const rows = sink.length;
    expect(await browser(made.data.tag_key, "http://localhost:3000", [
      { t: "pageview", ts, sid: "s1", vid: "v1", p: "/checkout" },
      { t: "error", ts, sid: "s1", vid: "v1", p: "/checkout", err: "TypeError: x is undefined", es: "app/page.tsx:12:5" }])).toEqual({ status: 204, stored: 0 });
    const r = await call("dev_report", { project: "e2e-eyes" });
    expect(r.error).toBeUndefined();
    expect(r.data.page_data_notice).toEqual(expect.any(String));
    expect(r.data.pages).toEqual([expect.objectContaining({ host: "localhost", path: "/checkout", errors: [expect.objectContaining({ text: expect.stringContaining("app/page.tsx:12:5") })] })]);
    expect(sink).toHaveLength(rows);
  });

  it("mark_release goes through the real MCP and App API and stores markers", async () => {
    const id = (await call("create_project", { name: "e2e-eyes-b" })).data.id as string;
    expect((await call("mark_release", { project: "e2e-eyes-b", release: "v1.0.0" })).error).toBeUndefined();
    expect((await call("mark_release", { project: "e2e-eyes-b" })).error).toBeUndefined();
    const stored = (await pools.eu.query("SELECT release FROM release_marker WHERE project_id = $1 ORDER BY release NULLS LAST", [id])).rows;
    expect(stored).toEqual([{ release: "v1.0.0" }, { release: null }]);
  });
});

describe("an app goes from development to release", () => {
  let key: string;
  const appHost = "ios.com.example.shop";

  it("add_app registers the iOS app, pending, and the edge knows it", async () => {
    const made = await call("create_project", { name: "e2e-app" });
    key = made.data.tag_key;
    const r = await call("add_app", { project: "e2e-app", platform: "ios", app_id: "com.example.shop" });
    expect(r.error).toBeUndefined();
    expect(r.data.apps).toEqual([{ platform: "ios", app_id: "com.example.shop", status: "pending" }]);
    expect(edge.entries.get(key)).toMatchObject({ apps: [{ pl: "ios", id: "com.example.shop", verified: false }] });
  });

  it("a development build's JS error reaches dev_report under ios.com.example.shop and nothing is stored", async () => {
    const rows = sink.length;
    const r0 = await fromApp(key, { dev: true, events: t => { t.pageview("/cart", "", undefined, undefined, { title: "Cart" }); t.error("/cart", "TypeError: undefined is not a function", "app/cart.tsx:21:7", "at pay (app/cart.tsx:21:7)"); } });
    expect(r0).toMatchObject({ sent: 1, statuses: [204], stored: 0 });
    const setup = await call("check_setup", { project: "e2e-app" });
    expect(setup.data.hosts).toEqual([expect.objectContaining({ host: appHost, source: "app" })]);
    const r = await call("dev_report", { project: "e2e-app", host: appHost });
    expect(r.error).toBeUndefined();
    expect(r.data.pages).toEqual([expect.objectContaining({ host: appHost, path: "/cart", errors: [expect.objectContaining({ text: expect.stringContaining("TypeError") })] })]);
    expect(sink).toHaveLength(rows);
  });

  it("the first release batch verifies the app and stores nothing", async () => {
    expect(await fromApp(key, { dev: false })).toMatchObject({ statuses: [204], stored: 0 });
    const r = await call("check_setup", { project: "e2e-app" });
    expect(r.data.apps).toEqual([{ platform: "ios", app_id: "com.example.shop", status: "verified" }]);
    expect(edge.entries.get(key)).toMatchObject({ apps: [{ pl: "ios", id: "com.example.shop", verified: true }] });
  });

  it("the next release batch is stored: platform ios, hostname the app id, release 1.4.0+57", async () => {
    const before = sink.length;
    const r = await fromApp(key, { dev: false, id: "COM.Example.Shop" });
    expect(r.stored).toBeGreaterThan(0);
    const rows = sink.slice(before);
    expect(rows.every(x => x.project_id === edge.entries.get(key)!.projectId)).toBe(true);
    expect(rows[0]).toMatchObject({ platform: "ios", app_id: "com.example.shop", hostname: "com.example.shop", release: "1.4.0+57" });
  });
});
