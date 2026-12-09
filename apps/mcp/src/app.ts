/**
 * The HTTP app: the OAuth authorization server (metadata, DCR, authorize, token, revoke), sign-in and consent, and the
 * MCP endpoint behind bearer auth. One process is both the authorization server and the resource server, on the
 * global layer; one connection serves the member's projects in every region (D9, A35).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createOAuthMetadata, getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { endedAgentKey, isAgentKey, memberOfAgentKey, scopeOf, type Scope } from "@nextanalytica/auth/agentkeys";
import { endedServer, isBridge, unknownKeyWords } from "./ended.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { isIP } from "node:net";
import type pg from "pg";
import type { CimdOptions } from "./oauth/clients.ts";
import { PgOAuthProvider } from "./oauth/provider.ts";
import { Auth, ipKey, type Mailer } from "@nextanalytica/auth";
import { signinRouter } from "./oauth/signin.ts";
import type { Region, Store } from "./store.ts";
import type { Connection } from "@nextanalytica/core/steering";
import type { Entitlements } from "@nextanalytica/core/features";
import { createHash } from "node:crypto";
import { buildServer } from "./tools.ts";
import type { McpFeatures } from "./ee.ts";
import type { InstallHosts } from "@nextanalytica/core/hosts";
import { gateToolCalls } from "./gate.ts";
import type { McpAnalytics } from "@nextanalytica/mcp-analytics";
import type { InternalApi } from "./internal-api.ts";
import { serveSkills } from "./skillsplugin.ts";
import { ReadCache } from "./cache.ts";
import { SteeringStore, steeringKey } from "./steering-store.ts";
import { canScrape, Metrics } from "@nextanalytica/platform/metrics";
import { captureError } from "@nextanalytica/platform/errors";
import { scrubText } from "@nextanalytica/platform/logger";

export interface AppOptions {
  /** Records our own tool calls with the SDK we ship (mcp-analytics.ts); absent, nothing is recorded. */
  mcpAnalytics?: McpAnalytics;
  store: Store;
  /** ClickHouse per region. */
  ch: Partial<Record<Region, ClickHouseClient>>;
  /** The reader user per region (row policy by project); absent, reads use `ch`. */
  chRead?: Partial<Record<Region, ClickHouseClient>>;
  global: pg.Pool;
  publicUrl: URL;
  mailer: Mailer;
  /** The parent domain the session cookie is set for in production, so a web sign-in also counts here. */
  cookieDomain?: string;
  /** Local use and tests only: bearer tokens that stand for a member without OAuth. */
  devTokens?: Map<string, string>;
  cimd?: CimdOptions;
  /** SIGNUP_EMAILS: who may make an account on a self-hosted install; absent, anyone. */
  signupEmails?: ReadonlySet<string>;
  /** The addresses this install hands out in snippets and links; default ours (installHosts(env) in main.ts). */
  install?: InstallHosts;
  /** `@nextanalytica/tag` is on npm: get_tag offers the package and its components too. */
  tagPackage?: boolean;
  /** What a money feature asks (billing, from ee/); absent, every money feature is open. */
  entitlements?: Entitlements;
  /** What ee/ adds to every server; absent, nothing. */
  ee?: McpFeatures;
  /** `@nextanalytica/react-native` is on npm: get_tag offers its install and setup (RN_PACKAGE_PUBLISHED). */
  rnPackage?: boolean;
  /** `@nextanalytica/wizard` is on npm: the setup tools and instructions name its commands (TAG_WIZARD_PUBLISHED). */
  wizard?: boolean;
  /** Calls a member's agents may make in a minute, all clients together (E14.2). Default 120. */
  perMinute?: number;
  /** Refused tokens from one address in a minute before staff hear of it (E7.2). Default 30. */
  refusedAlarm?: number;
  /** The scraper's bearer for /metrics (METRICS_TOKEN); without it /metrics doesn't exist. */
  metricsToken?: string;
  /** The secrets store's master key, for connector calls (E11.3). */
  master?: Buffer;
  /** The App API's internal routes, for the setup tools that write. */
  api?: InternalApi;
}

/** A fixed one-minute window per key, in this process: the counter behind the limits below. */
export function minuteCounter(now: () => number = Date.now) {
  const seen = new Map<string, { start: number; n: number }>();
  return (key: string, by = 1) => {
    const t = now(), w = seen.get(key);
    if (!w || t - w.start >= 60_000) { if (seen.size > 50_000) seen.clear(); seen.set(key, { start: t, n: by }); return by; }
    return w.n += by;
  };
}

/**
 * At most `max` tasks per key at once; the rest wait their turn, and a waiter whose signal aborts gives up its place.
 * A task's release is safe to call twice.
 */
export function slots(max: number) {
  const keys = new Map<string, { n: number; queue: (() => void)[] }>();
  return (key: string, signal: AbortSignal) => new Promise<() => void>((resolve, reject) => {
    const k = keys.get(key) ?? { n: 0, queue: [] };
    keys.set(key, k);
    const start = () => {
      k.n++;
      let done = false;
      resolve(() => {
        if (done) return;
        done = true; k.n--;
        const next = k.queue.shift();
        if (next) next(); else if (!k.n) keys.delete(key);
      });
    };
    if (k.n < max) return start();
    if (signal.aborted) return reject(signal.reason);
    const giveUp = () => { const i = k.queue.indexOf(wait); if (i >= 0) k.queue.splice(i, 1); reject(signal.reason); };
    const wait = () => { signal.removeEventListener("abort", giveUp); start(); };
    k.queue.push(wait);
    signal.addEventListener("abort", giveUp, { once: true });
  });
}

/**
 * The visitor's address: Cf-Connecting-IP, which Cloudflare sets and a client can't, else the address the one proxy
 * in front of us (Caddy) saw. Never an X-Forwarded-For entry a client wrote.
 */
export function clientIp(req: Request): string {
  const cf = req.get("cf-connecting-ip")?.trim() ?? "";
  return isIP(cf) ? cf : req.ip ?? "?";
}

/** A development token's connection (local use and tests): a made-up uuid, the same for the same token. */
export function devConnection(token: string): Connection {
  const h = createHash("sha256").update(`dev:${token}`).digest("hex");
  return { kind: "dev", id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}` };
}

/** The key a per-address limit counts by (an IPv6 address by its /56): shared with the sign-in links' limit. */
export const ipKeyGenerator = ipKey;

/** A member's tool calls running at once, all their agents together: the rest wait (the na_agent pool has 10 sockets). */
const TOOLS_AT_ONCE = 8;

export function createApp(o: AppOptions) {
  const mcpUrl = new URL("/mcp", o.publicUrl);
  const metrics = new Metrics(), toldIdeas = new Map<string, number>(), cache = new ReadCache();
  // agentic steering's state on the global layer: one per process, so its 10 s frozen cache is shared by every request
  const steering = new SteeringStore(o.global, undefined, o.master ? steeringKey(o.master) : undefined);
  const provider = new PgOAuthProvider(o.global, { mcpUrl, publicUrl: o.publicUrl, cimd: o.cimd });
  const app = express();
  // One proxy (Caddy) stands in front of us and sets X-Forwarded-For to the address Cloudflare vouches for: believe its
  // last entry only, never one a client wrote further left.
  app.set("trust proxy", 1);

  // the authorization server's metadata, saying we take client id metadata documents (CIMD) as well as DCR
  app.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({ ...createOAuthMetadata({ provider, issuerUrl: o.publicUrl, scopesSupported: ["mcp"] }), client_id_metadata_document_supported: true });
  });
  // the protected resource's metadata at the root address too: clients that don't read the 401's resource_metadata ask
  // here first (RFC 9728's path form, /.well-known/oauth-protected-resource/mcp, is the SDK's below)
  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json({ resource: mcpUrl.href, authorization_servers: [new URL("/", o.publicUrl).href], scopes_supported: ["mcp"], resource_name: "nextanalytica" });
  });
  // the SDK's per-address limits on /register, /authorize, /token and /revoke, counted by the visitor's real address
  const rateLimit = { keyGenerator: (req: Request) => ipKeyGenerator(clientIp(req)) };
  app.use(mcpAuthRouter({ provider, issuerUrl: o.publicUrl, resourceServerUrl: mcpUrl, scopesSupported: ["mcp"], resourceName: "nextanalytica",
    authorizationOptions: { rateLimit }, clientRegistrationOptions: { rateLimit }, tokenOptions: { rateLimit }, revocationOptions: { rateLimit } }));
  app.use(signinRouter(o.global, provider, new Auth(o.global, { publicUrl: o.publicUrl, mailer: o.mailer, cookieDomain: o.cookieDomain, signupEmails: o.signupEmails }), memberId => o.store.needsSetup(memberId)));

  const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });
  // A burst of refused tokens from one address is someone guessing, or a client stuck on an old token: logged once a
  // minute per address for the error tracker to pick up (E7.2). Each member's agents share a budget of calls (E14.2):
  // every message of a JSON-RPC batch counts, and at most TOOLS_AT_ONCE of their tool calls run at a time.
  const refused = minuteCounter(), calls = minuteCounter(), toolSlots = slots(TOOLS_AT_ONCE);
  const alarmAt = o.refusedAlarm ?? 30, perMinute = o.perMinute ?? 120;
  app.use("/mcp", (req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode !== 401) return;
      metrics.inc("na_mcp_unauthorized_total", "Requests to /mcp refused for their token");
      const from = clientIp(req), n = refused(from);
      if (n === alarmAt) console.error(JSON.stringify({ level: "error", msg: "mcp: burst of refused tokens", from, perMinute: n }));
    });
    next();
  });
  const limited = (req: Request, res: Response, next: NextFunction) => {
    if (calls(String(res.locals.memberId), Array.isArray(req.body) ? Math.max(1, req.body.length) : 1) <= perMinute) return next();
    metrics.inc("na_mcp_limited_total", "Calls refused for the per-member limit");
    res.set("Retry-After", "60").status(429).json({ jsonrpc: "2.0", id: (req.body as { id?: unknown })?.id ?? null, error: { code: -32000, message: `More than ${perMinute} calls in a minute from your agents. Wait a minute, then go on; ask for fewer, larger answers (get_dashboard, query with dimensions).` } });
  };
  const auth = async (req: Request, res: Response, next: NextFunction) => {
    const raw = (req.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const dev = o.devTokens?.get(raw);
    if (dev) { res.locals.memberId = dev; res.locals.scope = "write"; res.locals.connection = devConnection(raw); return next(); }
    // an agent key (`claude mcp add … --header "Authorization: Bearer na_key_…"`): the person's own access, no sign-in
    if (isAgentKey(raw)) {
      try {
        const r = await memberOfAgentKey(o.global, raw);
        if (r) { res.locals.memberId = r.memberId; res.locals.scope = r.scope; res.locals.connection = { kind: "agent_key", id: r.keyId } satisfies Connection; return next(); }
        // a key that ended still opens a session with no data that tells the agent how to reconnect (ended.ts)
        const ended = await endedAgentKey(o.global, raw);
        if (ended) { res.locals.ended = ended; res.locals.memberId = `ended:${raw.slice(-4)}`; return next(); }
        const why = unknownKeyWords(isBridge(req.headers["user-agent"]));
        return void res.set("WWW-Authenticate", `Bearer error="invalid_token", error_description="${why}", resource_metadata="${getOAuthProtectedResourceMetadataUrl(mcpUrl)}"`)
          .status(401).json({ error: "invalid_token", error_description: why });
      } catch (e) { return next(e); }
    }
    bearer(req, res, () => {
      const info = (req as Request & { auth?: AuthInfo }).auth;
      if (info?.resource && info.resource.href !== mcpUrl.href) return void res.status(401).json({ error: "invalid_token", error_description: "token is for another resource" });
      res.locals.memberId = info?.extra?.memberId;
      if (typeof info?.extra?.family === "string") res.locals.connection = { kind: "oauth_family", id: info.extra.family } satisfies Connection;
      res.locals.scope = scopeOf(info?.scopes ?? []); // a token from before the choice ([mcp]) stays read and set up
      next();
    });
  };

  app.post("/mcp", express.json({ limit: "1mb" }), auth, limited, async (req, res) => {
    const memberId = String(res.locals.memberId);
    if (res.locals.ended) metrics.inc("na_mcp_ended_key_total", "Sessions opened with an ended agent key, told how to reconnect");
    // advice only: if it can't be worked out, the normal instructions, never a failed request
    const setup = res.locals.ended ? false : await o.store.needsSetup(memberId).catch(e => {
      console.error(JSON.stringify({ level: "error", msg: "mcp: needsSetup failed", error: scrubText((e as Error)?.message ?? String(e)) }));
      return false;
    });
    const server = res.locals.ended ? endedServer(res.locals.ended as { why: "revoked" | "expired"; at: Date }, mcpUrl, { bridge: isBridge(req.headers["user-agent"]) }) : buildServer({ setup, connection: res.locals.connection as Connection | undefined, steering, store: o.store, ch: o.ch, chRead: o.chRead, memberId, scope: res.locals.scope as Scope | undefined, tagPackage: o.tagPackage, rnPackage: o.rnPackage, wizard: o.wizard, install: o.install, toldIdeas, cache, metrics, publicUrl: o.publicUrl, master: o.master, api: o.api, entitlements: o.entitlements, ee: o.ee });
    // a broken analytics hook never fails the request
    if (o.mcpAnalytics && !res.locals.ended) {
      try { o.mcpAnalytics.track(server); }
      catch (e) { console.error(JSON.stringify({ level: "error", msg: "mcp: analytics track failed", error: scrubText((e as Error)?.message ?? String(e)) })); }
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => { void transport.close(); void server.close(); });
    // each tools/call waits for one of the member's slots (gate.ts)
    await server.connect(gateToolCalls(transport, signal => toolSlots(memberId, signal)));
    await transport.handleRequest(req, res, req.body);
  });
  app.get("/mcp", (_req, res) => void res.status(405).set("Allow", "POST").end());
  // the skills plugin (E9.5): git's dumb protocol at a member's secret address; a wrong or revoked address is a 404
  app.get(/^\/skills\/([^/]+)\/[a-z0-9.-]+\.git\/(.+)$/, async (req, res, next) => {
    try {
      const m = req.params as unknown as Record<string, string>;
      const out = await serveSkills({ global: o.store.global, regions: o.store.regions }, String(m[0]), String(m[1]));
      if (!out) return void res.status(404).end();
      res.set("Cache-Control", "no-store").type(out.type).send(out.body);
    } catch (e) { next(e); }
  });
  // for the scraper only (E14.1): METRICS_TOKEN as a bearer; no token set, no metrics
  app.get("/metrics", (req, res) => canScrape(req.get("authorization"), o.metricsToken) ? void res.type("text/plain; version=0.0.4").send(metrics.render()) : void res.status(404).end());
  app.get("/health", (_req, res) => void res.json({ ok: true }));
  // anything unexpected: the message only, scrubbed, to the log and the error tracker; never a stack to the client
  app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // the client's own mistake, from express.json (a body that isn't JSON, or over 1 MB): its 4xx, not our error
    const client = e as { type?: string; status?: number };
    if (typeof client.type === "string" && client.type.startsWith("entity.") && client.status && client.status >= 400 && client.status < 500) {
      if (res.headersSent) return;
      const message = client.type === "entity.parse.failed" ? "Parse error: the request body isn't valid JSON." : "The request body is too large or can't be read.";
      return void res.status(client.status).json({ jsonrpc: "2.0", id: null, error: { code: client.type === "entity.parse.failed" ? -32700 : -32600, message } });
    }
    console.error(JSON.stringify({ level: "error", msg: "mcp: unexpected error", error: scrubText((e as Error)?.message ?? String(e)) }));
    captureError(e, { service: "mcp" });
    if (!res.headersSent) res.status(500).json({ error: "Something went wrong on our side. Try again in a minute." });
  });
  return { app, provider, mcpUrl };
}
