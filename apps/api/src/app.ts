/**
 * The App API (DATA-ARCHITECTURE §4, §8.2; BACKLOG M2): JSON over HTTPS for the web app, signed in with the `na_session`
 * cookie. Same origin as the web app in production (`dash.nextanalytica.app/api/...`).
 *
 * Every change (any method but GET) must come from our own pages: its `Origin` is one we serve, and its body is JSON. With
 * the cookie's SameSite=Lax that keeps other sites from acting for a signed-in person.
 */
import { OUR_HOSTS } from "@nextanalytica/core/hosts";
import { createHash, timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { Auth, normalizeEmail, safeNext, validEmail, type ProviderId, type Session, type SignInProvider } from "@nextanalytica/auth";
import { createAgentKey, listAgentKeys, revokeAgentKey } from "@nextanalytica/auth/agentkeys";
import { confirmPage, esc } from "@nextanalytica/auth/confirm";
import { adminOverview, factsFromRegions, regionFactsOf } from "./admin.ts";
import { ApiError, APP_ID, APP_PLATFORMS, Projects, SIGNAL_KINDS, type ProjectsOptions } from "./projects.ts";
import { Skills } from "./skills.ts";
import { Knowledge } from "./knowledge.ts";
import { Ideas } from "./ideas.ts";
import { Security } from "./security.ts";
import { Connectors } from "./connectors.ts";
import { Sources } from "./sources.ts";
import { aiCheckService, normalizeDomain } from "./aicheck.ts";
import { WeeklyEmail } from "./weekly.ts";
import { OPEN_API, type ApiEe } from "./ee.ts";
import { canScrape, Metrics } from "@nextanalytica/platform/metrics";
import { accessLine, redact, scrubText } from "@nextanalytica/platform/logger";
import { captureError } from "@nextanalytica/platform/errors";
import { uuidv7 } from "@nextanalytica/db/ids";

export interface ApiOptions extends ProjectsOptions {
  /** The secrets store's master key (the runner's setup, in ee/, seals with it too). */
  runner: { master: Buffer };
  /** The edge Worker's secret for reporting a found tag (`POST /api/edge/verify`); without it the route doesn't exist. */
  edgeToken?: string;
  /** The MCP server's secret for acting as a person (`/api/internal/*`, MCP_SERVICE_TOKEN); without it those routes don't exist. */
  mcpToken?: string;
  /** The scraper's bearer for /metrics (METRICS_TOKEN); without it /metrics doesn't exist. */
  metricsToken?: string;
  /** Tests connect to an MCP server on loopback over http. */
  connectorLoopback?: boolean;
  /** The vendors' sign-in apps for sources (E8.1); from the environment in main.ts, fakes in tests. */
  sourceProviders?: ConstructorParameters<typeof Sources>[1]["providers"];
  /** Kinds listed but kept closed though their sign-in app is set; given, it replaces what the build's entry closes. */
  closedSources?: readonly string[];
  /** For the vendors' token endpoints; tests use loopback. */
  sourceHttp?: typeof fetch;
  /** Who sees the owner's page (ADMIN_EMAILS): signups and the onboarding funnel. */
  adminEmails?: Set<string>;
  /** SIGNUP_EMAILS: who may make an account on a self-hosted install; absent, anyone. */
  signupEmails?: ReadonlySet<string>;
  /** The public site's address (SITE_URL), when it isn't the web app's own: the web app sends people between the two. */
  siteUrl?: URL;
  /** What is published, for the install choices the web app offers (TAG_PACKAGE_PUBLISHED, TAG_WIZARD_PUBLISHED). */
  published?: { tagPackage?: boolean; wizard?: boolean };
  /** Origins allowed to send changes, besides publicUrl's own (the Vite dev server, locally). */
  origins?: string[];
  cookieDomain?: string;
  /** Google, GitHub and Microsoft sign-in, where this environment has an app (E5.2). */
  signInProviders?: Partial<Record<ProviderId, SignInProvider>>;
  /**
   * Which routes this server answers (docs/superpowers/specs/2026-11-18-regional-hosts-design.md): `global` on dash
   * (sign-in, the project list, Admin; no regional database), `region` on eu. or us. (its own projects only), `all`
   * locally and in tests (everything, one host).
   */
  role?: "all" | "global" | "region";
  /** The regional APIs inside the network, for the global API's Admin (`REGION_API_EU`, `REGION_API_US`). */
  regionApis?: Partial<Record<"eu" | "us", string>>;
  /** ee/ (billing, the ad and revenue sources and the Shopify app), as main.ts loaded it; absent, the open default (ee.ts): every feature open, no billing routes, no source kind added, no Shopify app routes. */
  ee?: ApiEe;
  /** Billing is enforced (BILLING_ENFORCE=on); off, the default, every feature is open and no trial starts (the beta). */
  billingEnforce?: boolean;
}

/**
 * Routes only the global API answers, and routes only a regional API answers; `all` answers both. Agent keys are on
 * both (global layer only), since the project pages on eu. copy the setup message with one. Case-insensitive and with or
 * without a trailing slash, as Express itself matches.
 */
const GLOBAL_ONLY = /^\/api\/(signin|invites)(\/|$)|^\/api\/admin\/?$/i;
const REGION_ONLY = /^\/api\/(projects|sources\/callback|connectors\/callback|edge\/verify|internal|admin\/region|shopify)(\/|$)/i;

type Handler = (req: Request, res: Response, s: Session) => Promise<unknown>;

export function createApi(o: ApiOptions) {
  const auth = new Auth(o.global, { publicUrl: o.publicUrl, mailer: o.mailer, cookieDomain: o.cookieDomain, providers: o.signInProviders, http: o.sourceHttp, signupEmails: o.signupEmails });
  const ee = o.ee ?? OPEN_API;
  const entitlements = ee.entitlements(o.global, { enforce: o.billingEnforce === true });
  const projects = new Projects({ ...o, entitlements, survey: ee.conversionSurvey });
  const scheduled = ee.scheduledSkills(projects, { master: o.runner.master });
  const skills = new Skills(projects, { switchedOn: scheduled.switchedOn });
  const knowledge = new Knowledge(projects);
  const ideas = new Ideas(projects);
  const security = new Security(o.global); // agentic steering's incidents and rules: the global layer only
  const connectors = new Connectors(projects, { master: o.runner.master, loopback: o.connectorLoopback, extras: ee.stackConnectors });
  const sources = new Sources(projects, { master: o.runner.master, providers: o.sourceProviders, http: o.sourceHttp, closed: o.closedSources, kinds: ee.sources(projects) });
  const weekly = new WeeklyEmail(projects, o.runner.master);
  const billing = ee.billing(projects, { enforce: o.billingEnforce === true, admins: o.adminEmails });
  const shopifyApp = ee.shopifyApp(projects, { master: o.runner.master, mailer: o.mailer, http: o.sourceHttp });
  const allowed = new Set([o.publicUrl.origin, ...(o.origins ?? [])]);
  const allowedHosts = new Set([...allowed].map(x => new URL(x).hostname));
  const app = express();
  // one proxy in front (Caddy): req.ip is the address it saw, never an X-Forwarded-For entry the caller wrote
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  // requests by method and status class (E14.1); never by path, which holds ids
  const metrics = new Metrics();
  app.use((req, res, next) => { res.on("finish", () => metrics.inc("na_api_requests_total", "App API requests by method and status class", { method: req.method, status: `${Math.floor(res.statusCode / 100)}xx` })); next(); });
  // each role answers only its own routes; the others are routes that aren't there
  const role = o.role ?? "all";
  if (role !== "all") app.use((req, res, next) => (role === "global" ? REGION_ONLY : GLOBAL_ONLY).test(req.path) ? void res.status(404).json({ error: "No such endpoint." }) : next());
  // a regional API takes changes from dash's pages too (Add a project there), with the session cookie
  const appOrigin = role === "region" && o.hosts?.app ? new URL(o.hosts.app).origin : null;
  if (appOrigin) {
    allowed.add(appOrigin);
    app.use("/api", (req, res, next) => {
      if (req.get("origin") !== appOrigin) return next();
      res.set({ "Access-Control-Allow-Origin": appOrigin, "Access-Control-Allow-Credentials": "true", Vary: "Origin" });
      if (req.method !== "OPTIONS") return next();
      res.set({ "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "600" }).status(204).end();
    });
  }

  app.get("/metrics", (req, res) => canScrape(req.get("authorization"), o.metricsToken) ? void res.type("text/plain; version=0.0.4").send(metrics.render()) : void res.status(404).end());

  // The Shopify app's page and webhooks (ee/), not pages of ours: before the page checks below.
  shopifyApp.mountRaw(app);

  // The payment provider's webhooks (ee/), not a page: read raw for its signature check, so before the page checks below.
  billing.mountRaw(app);

  // The edge Worker, not a page: it reports a found tag with its own secret, so it skips the page checks below.
  app.post("/api/edge/verify", express.json({ limit: "64kb" }), async (req, res, next) => {
    try {
      const got = Buffer.from(req.get("authorization") ?? ""), want = Buffer.from(`Bearer ${o.edgeToken ?? ""}`);
      if (!o.edgeToken || got.length !== want.length || !timingSafeEqual(got, want)) return void res.status(401).json({ error: "Not the edge." });
      // the edge gave up on a batch it could not hand to Kafka: counted for the watchdog, nothing stored, no label
      if (req.body?.kind === "lost") {
        metrics.inc("na_edge_delivery_losses_total", "Reports that the edge could not hand events to Kafka (at most one a minute per edge instance)");
        return void res.json({ ok: true });
      }
      // a setup note ("seen"), not a verification: kept apart, and it never reaches the verify logic
      if (req.body?.kind === "seen") {
        const { key, host, source, kinds } = req.body;
        const ok = typeof key === "string" && typeof host === "string" && (source === "browser" || source === "server" || source === "check" || source === "app")
          && Array.isArray(kinds) && kinds.length <= 20 && kinds.every((k: unknown) => typeof k === "string" && k.length <= 40);
        if (!ok) return void res.status(400).json({ error: "Not a setup note." });
        await projects.noteSeen(key, host, source, kinds);
        return void res.json({ ok: true });
      }
      // a development host's signals (errors, failing requests, statuses, vitals): kept briefly, apart from the events
      if (req.body?.kind === "signals") {
        const { key, host, signals, app } = req.body;
        const ok = typeof key === "string" && typeof host === "string" && host.length <= 253 && Array.isArray(signals) && signals.length <= 20
          && signals.every((s: any) => s && typeof s.path === "string" && s.path.length <= 300 && typeof s.text === "string" && s.text.length <= 300 && SIGNAL_KINDS.includes(s.kind));
        if (!ok) return void res.status(400).json({ error: "Not signals." });
        await projects.noteSignals(key, host, signals, app === true);
        return void res.json({ ok: true });
      }
      // an app's first release batch: its platform and id, as registered
      if (req.body?.kind === "app") {
        const { key, pl, id } = req.body;
        if (typeof key !== "string" || !APP_PLATFORMS.includes(pl) || typeof id !== "string" || !APP_ID.test(id)) return void res.status(400).json({ error: "Not an app." });
        return void res.json(await projects.verifyApp(key, pl, id));
      }
      res.json(await projects.verifyFromEdge(req.body?.key, req.body?.host));
    } catch (e) { next(e); }
  });

  // The MCP server acts as the person (setup by their agent): its own secret and the person's id, no page or cookie, so
  // before the page checks below. The guard runs before the body is read, and everything else under the prefix is a
  // route that isn't there: nothing tells a caller without the token that these routes exist.
  app.use("/api/internal", async (req, res, next) => {
    try {
      const got = Buffer.from(req.get("authorization") ?? ""), want = Buffer.from(`Bearer ${o.mcpToken ?? ""}`);
      const memberId = req.get("x-member-id") ?? "";
      const known = !!o.mcpToken && got.length === want.length && timingSafeEqual(got, want) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memberId)
        && (await o.global.query("SELECT 1 FROM member WHERE id = $1", [memberId])).rowCount === 1;
      if (!known) return void res.status(404).json({ error: "No such endpoint." });
      res.locals.memberId = memberId;
      next();
    } catch (e) { next(e); }
  });
  const internal = (h: (req: Request, memberId: string, res: Response) => Promise<unknown>, action: string) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const memberId = String(res.locals.memberId);
      const out = await h(req, memberId, res);
      await audit({ memberId }, action, req, out, "agent");
      res.json(out);
    } catch (e) { next(e); }
  };
  const json = express.json({ limit: "8kb" });
  app.post("/api/internal/projects", json, internal(async (req, memberId, res) => {
    const again = await projects.createdBefore(memberId, req.body ?? {});
    if (!again) res.status(201);
    return again ?? projects.create(memberId, { ...req.body, region: "eu" });
  }, "project.create"));
  app.post("/api/internal/projects/:id/domains", json, internal((req, memberId) => projects.addDomain(memberId, String(req.params.id), req.body?.domain), "domain.add"));
  app.post("/api/internal/projects/:id/apps", json, internal((req, memberId) => projects.addApp(memberId, String(req.params.id), req.body), "app.add"));
  app.post("/api/internal/projects/:id/server-key", json, internal((req, memberId) => projects.newServerKey(memberId, String(req.params.id), { replace: req.body?.replace === true }), "project.server_key"));
  app.post("/api/internal/projects/:id/live", json, internal((req, memberId) => projects.goLive(memberId, String(req.params.id)), "project.live"));
  app.post("/api/internal/projects/:id/tag", json, internal((req, memberId) => projects.syncTag(memberId, String(req.params.id)), "tag.config"));
  ee.conversionSurvey.mountInternal(app, { internal, json, projects });
  app.post("/api/internal/projects/:id/releases", json, internal(async (req, memberId, res) => {
    const out = await projects.markRelease(memberId, String(req.params.id), { release: req.body?.release, at: req.body?.at });
    res.status(201);
    return out;
  }, "release.mark"));
  app.use("/api/internal", (_req, res) => void res.status(404).json({ error: "No such endpoint." }));

  // The two email links (a sign-in, an invite) land on a page and act only on its button, a form POST from that page
  // (security review 2026-11-29): a mail scanner that opens links spends nothing, and a link someone else sent can't
  // sign this browser in unnoticed. A POST from another site is refused, as every other change is.
  const linkPost = [express.urlencoded({ extended: false, limit: "4kb" }), (req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "no-store");
    if (!allowed.has(req.get("origin") ?? "")) return void res.status(403).send(confirmPage({ title: "Not allowed", heading: "Open the link from your email", text: "This request didn't come from nextanalytica." }));
    next();
  }];
  app.post("/api/signin/link", ...linkPost, async (req, res, next) => {
    try {
      const link = await auth.useLink(String(req.query.t ?? ""));
      if (!link) return res.redirect(303, "/?signin=expired");
      res.setHeader("Set-Cookie", auth.sessionCookie(await auth.startSession(link.memberId)));
      res.redirect(303, safeNext(link.next) ?? "/");
    } catch (e) { next(e); }
  });
  /**
   * Joining from an invite. Someone new gets their account and is signed in: it holds only this project. Someone who
   * already has an account joins, but is signed in only if this browser is already theirs: an invite email that was
   * forwarded, or opened in a shared inbox, must not open every project they're on.
   */
  app.post("/api/invites/accept", ...linkPost, async (req, res, next) => {
    try {
      const t = String(req.query.t ?? "");
      const inv = await projects.peekInvite(t);
      if (!inv) return res.redirect(303, "/?invite=expired");
      const [s, had] = await Promise.all([auth.sessionOf(req.headers.cookie), auth.hasAccount(inv.email)]);
      const joined = await projects.acceptInvite(t, email => auth.memberFor(email));
      if (!joined) return res.redirect(303, "/?invite=expired");
      if (s?.memberId === joined.memberId) return res.redirect(303, `/projects/${joined.projectId}`);
      if (had) return void res.send(confirmPage({ title: "Joined", heading: `You joined ${inv.label}`, text: `Sign in as <b>${esc(inv.email)}</b> to open it.`, link: { href: "/signin", label: "Sign in" } }));
      res.setHeader("Set-Cookie", auth.sessionCookie(await auth.startSession(joined.memberId)));
      res.redirect(303, `/projects/${joined.projectId}`);
    } catch (e) { next(e); }
  });

  /**
   * The weekly email's unsubscribe link (weekly.ts): its page says what it does and does it on its button. The POST
   * also takes a mail provider's one-click unsubscribe (RFC 8058, List-Unsubscribe-Post), which comes from no page of
   * ours, so it isn't held to our origin: its token is for one member and one project, and it only turns that
   * member's email off.
   */
  const unsubscribe = "/api/projects/:id/weekly-email/unsubscribe";
  const linkOf = (req: Request) => [String(req.params.id), String(req.query.m ?? ""), String(req.query.t ?? "")] as const;
  const badLink = () => confirmPage({ title: "Link not valid", heading: "This link doesn't work", text: "Turn the weekly email off in the project's Agent window instead." });
  app.get(unsubscribe, async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const r = await weekly.peek(...linkOf(req));
      if (!r) return void res.status(404).send(badLink());
      res.send(confirmPage({ title: "Weekly email", heading: `Stop the weekly email for ${r.label}?`,
        text: `You won't get Monday's email about <b>${esc(r.label)}</b> any more. You can turn it back on in the project's Agent window.`, form: { button: "Turn it off" } }));
    } catch (e) { next(e); }
  });
  app.post(unsubscribe, express.urlencoded({ extended: false, limit: "1kb" }), async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const r = await weekly.unsubscribe(...linkOf(req));
      if (!r) return void res.status(404).send(badLink());
      res.send(confirmPage({ title: "Weekly email off", heading: "The weekly email is off", text: `No more Monday emails about <b>${esc(r.label)}</b>. You can turn it back on in the project's Agent window.`,
        link: { href: `/projects/${String(req.params.id)}?w=agent`, label: "Open the project" } }));
    } catch (e) { next(e); }
  });

  // The free AI visibility check (aicheck.ts, /tools/ai-visibility-check): anyone, signed in or not. A signed-out visitor
  // stays on the public site's host (lib/hosts.ts in the web app), so its origin is let in here as well as ours, before
  // the check below that keeps every change to the app's own hosts. Nothing here reads a session or anything of ours:
  // only the site the visitor named. Its refusals are sentences for the page.
  const aiChecks = aiCheckService();
  const checkOrigins = new Set([...allowed, ...(o.siteUrl ? [o.siteUrl.origin] : [])]);
  app.post("/api/tools/ai-check", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!checkOrigins.has(req.get("origin") ?? "")) return void res.status(403).json({ error: "This request didn't come from nextanalytica." });
    if (!req.is("application/json")) return void res.status(415).json({ error: "Send JSON." });
    next();
  }, express.json({ limit: "1kb" }), async (req, res) => {
    const domain = normalizeDomain(req.body?.domain);
    if (!domain) return void res.status(400).json({ error: "Type a domain, like example.com." });
    try {
      const out = await aiChecks.run(domain, req.get("cf-connecting-ip") ?? req.ip ?? "");
      if (!out) return void res.status(429).json({ error: "That's 10 checks in 10 minutes. Try again in a few minutes." });
      res.json(out);
    } catch (e) { res.status(422).json({ error: (e as Error).message.slice(0, 300) }); }
  });

  app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "GET" || req.method === "HEAD") return next();
    if (!allowed.has(req.get("origin") ?? "")) return void res.status(403).json({ error: "This request didn't come from nextanalytica." });
    if (req.method !== "DELETE" && !req.is("application/json")) return void res.status(415).json({ error: "Send JSON." });
    next();
  }, express.json({ limit: "64kb" }));

  /**
   * A change that went through goes into `audit_log` (E13.5): who, which project, what, and only the settings it set
   * (time zone, currency, platform, domain, role, a schedule), never an address or a token.
   */
  // allowed, blocked and policy are the new state of a consent, a block or the team's rules: a restore from a backup puts
  // them back as they were (apps/api/src/restore.ts)
  // ga, aw, fb and wait: the vendor tags' ids (public on every page that loads them) and whether they wait for a yes;
  // on: the post-conversion survey switched on or off
  const AUDITED_FIELDS = ["state", "minutes", "release", "tz", "currency", "platform", "domain", "app_id", "role", "cron", "days", "policy", "ga", "aw", "fb"];
  const AUDITED_FLAGS = ["allowed", "blocked", "wait", "on"];
  const audit = async (s: { memberId: string }, action: string, req: Request, out: unknown, via: "web" | "agent" = "web") => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const detail: Record<string, unknown> = Object.fromEntries(AUDITED_FIELDS.filter(k => typeof body[k] === "string" || typeof body[k] === "number").map(k => [k, String(body[k]).slice(0, 100)]));
    for (const k of AUDITED_FLAGS) if (typeof body[k] === "boolean") detail[k] = body[k];
    if ((out as { self?: unknown } | undefined)?.self === true) detail.self = true; // a person released or revoked their own agent
    // a new server key: its hash (already kept in the project row and at the edge), never the key, so a restore can
    // put the live key back instead of the one the backup holds
    const key = (out as { key?: unknown } | undefined)?.key;
    if (action === "project.server_key" && typeof key === "string") detail.server_key_hash = createHash("sha256").update(key).digest("hex");
    const projectId = req.params.id ?? (out as { projectId?: string } | undefined)?.projectId ?? (out as { id?: string } | undefined)?.id ?? null;
    const target = req.params.incidentId ?? req.params.approvalId ?? req.params.rule ?? req.params.domainId ?? req.params.inviteId ?? req.params.memberId ?? req.params.skillId ?? req.params.memoryId ?? req.params.ideaId ?? req.params.connectorId ?? req.params.sourceId ?? (out as { slug?: string } | undefined)?.slug ?? (typeof body.memberId === "string" ? body.memberId : null);
    await o.global.query("INSERT INTO audit_log (id, actor_id, via, project_id, action, target, detail) VALUES ($1, $2, $7, $3, $4, $5, $6)",
      [uuidv7(), s.memberId, projectId, action, target, JSON.stringify(redact(detail)), via]).catch(e => console.error(JSON.stringify({ level: "error", msg: "audit write failed", action, error: scrubText((e as Error).message) })));
  };

  /** Signed in or 401; errors become `{ error }` with their status. With an action, a change that succeeds is audited. */
  const signedIn = (h: Handler, action?: string) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const s = await auth.sessionOf(req.headers.cookie);
      if (!s) return void res.status(401).json({ error: "Sign in first." });
      // the access log (docs/RUNBOOK.md): a person reading a project, one line with its answer; the route's pattern, not its values
      // (read now: an error's way out through next() takes the route's params with it)
      if (req.method === "GET" && req.params.id) {
        const read = { via: "web", route: req.route?.path, project_id: String(req.params.id).slice(0, 64), member_id: s.memberId } as const;
        res.once("finish", () => console.log(accessLine({ ...read, result: res.statusCode < 400 ? "ok" : res.statusCode >= 500 ? "error" : "refused" })));
      }
      const out = await h(req, res, s);
      if (action && res.statusCode < 400) await audit(s, action, req, out);
      if (res.headersSent) return;
      if (out === undefined) res.status(204).end(); else res.json(out);
    } catch (e) { next(e); }
  };
  const p = (req: Request, k: string) => String(req.params[k]);

  // ---- sign-in

  app.post("/api/signin/email", async (req, res, next) => {
    try {
      const email = normalizeEmail(req.body?.email);
      if (!validEmail(email)) return void res.status(400).json({ error: "That doesn't look like an email address." });
      // the requester: the visitor's address as Cloudflare saw it, or as our proxy did
      const requester = req.get("cf-connecting-ip") ?? req.ip;
      if (!(await auth.sendLink(email, { linkPath: "/api/signin/link", next: safeNext(req.body?.next), requester })))
        return void res.status(429).json({ error: "We sent several sign-in links in the last 15 minutes. Use the newest one, or try again later." });
      res.json({ sent: true });
    } catch (e) { next(e); }
  });

  // sign in with Google, GitHub or Microsoft (E5.2): out to the provider, and back
  const PROVIDERS = new Set(["google", "github", "microsoft"]);
  /**
   * The sign-in's state, kept in the browser that started it too: the way back signs in only that browser. This host
   * only, for the sign-in's ten minutes, and only sent to /api/signin.
   */
  const STATE_COOKIE = "na_signin";
  const stateCookie = (state: string, maxAge = 600) => `${STATE_COOKIE}=${state}; Path=/api/signin; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${auth.secure ? "; Secure" : ""}`;
  app.get("/api/signin/:provider", async (req, res, next) => {
    try {
      const pr = String(req.params.provider);
      if (!PROVIDERS.has(pr)) return next(); // /api/signin/link and the rest are their own routes
      // the provider comes back to publicUrl, and the browser's state cookie is host-only: begun on another of our
      // hosts (the bare domain before the web app moved to dash), it starts again on publicUrl's host
      if (!allowedHosts.has(req.hostname)) return void res.redirect(new URL(req.originalUrl, o.publicUrl).href);
      const out = await auth.providerStart(pr as ProviderId, `/api/signin/${pr}/callback`, typeof req.query.next === "string" ? req.query.next : undefined);
      if (!out) return void res.redirect("/signin?provider=off");
      res.setHeader("Set-Cookie", stateCookie(out.state));
      res.redirect(out.url);
    } catch (e) { next(e); }
  });
  app.get("/api/signin/:provider/callback", async (req, res, next) => {
    try {
      const pr = String(req.params.provider);
      if (!PROVIDERS.has(pr) || typeof req.query.state !== "string") return void res.redirect("/signin?signin=expired");
      if (typeof req.query.code !== "string") return void res.redirect("/signin?provider=failed"); // the person said no at the provider
      const browserState = (req.headers.cookie ?? "").split(/;\s*/).find(c => c.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1);
      const r = await auth.providerFinish(pr as ProviderId, `/api/signin/${pr}/callback`, "/api/signin/link", req.query.state, req.query.code, browserState);
      if (r.kind === "unbound") return void res.redirect("/signin?signin=expired"); // not this browser's sign-in: no cookie set or cleared
      if (r.kind === "session") {
        res.setHeader("Set-Cookie", [auth.sessionCookie(await auth.startSession(r.memberId)), stateCookie("", 0)]);
        return void res.redirect(safeNext(r.next) ?? "/");
      }
      res.setHeader("Set-Cookie", stateCookie("", 0));
      res.redirect(r.kind === "emailed" ? "/signin?emailed=1" : r.kind === "expired" ? "/signin?signin=expired" : "/signin?provider=failed");
    } catch (e) { next(e); }
  });

  /** The sign-in link's page: whom it signs in; the button posts it (above). Opening it spends nothing. */
  app.get("/api/signin/link", async (req, res, next) => {
    try {
      const t = String(req.query.t ?? "");
      const link = await auth.peekLink(t);
      if (!link) return res.redirect("/?signin=expired");
      res.send(confirmPage({ title: "Sign in", heading: "Sign in to nextanalytica", text: `As <b>${esc(link.email)}</b>. If you didn't ask for this link, close this page.`,
        form: { button: "Sign in" } }));
    } catch (e) { next(e); }
  });

  app.post("/api/signout", async (req, res, next) => {
    try {
      const s = await auth.sessionOf(req.headers.cookie);
      if (s) await auth.endSession(s.sid);
      res.setHeader("Set-Cookie", auth.clearCookie());
      res.status(204).end();
    } catch (e) { next(e); }
  });

  /** The invite link's page: which project, as what and for whom; the button joins (above). Opening it spends nothing. */
  app.get("/api/invites/accept", async (req, res, next) => {
    try {
      const t = String(req.query.t ?? "");
      const inv = await projects.peekInvite(t);
      if (!inv) return res.redirect("/?invite=expired");
      res.send(confirmPage({ title: "Join", heading: `Join ${inv.label}`, text: `As ${inv.role === "admin" ? "an admin" : "a member"}, for <b>${esc(inv.email)}</b>. If this isn't you, close this page.`,
        form: { button: "Join" } }));
    } catch (e) { next(e); }
  });

  // ---- the signed-in person and their projects

  app.get("/api/me", signedIn(async (_req, _res, s) => ({
    member: { id: s.memberId, email: s.email, name: s.name },
    projects: await projects.list(s.memberId),
    ...(admins.has(s.email.toLowerCase()) ? { admin: true } : {}),
  })));

  // ---- agent keys: the person's own keys for coding agents (Claude Code, Cursor, Codex); the key is in the answer once
  const keyAudit = (s: Session, action: string, target: string) => o.global.query("INSERT INTO audit_log (id, actor_id, via, action, target) VALUES ($1, $2, 'web', $3, $4)", [uuidv7(), s.memberId, action, target])
    .catch(e => console.error(JSON.stringify({ level: "error", msg: "audit write failed", action, error: scrubText((e as Error).message) })));
  app.get("/api/agent-keys", signedIn((_req, _res, s) => listAgentKeys(o.global, s.memberId)));
  app.post("/api/agent-keys", signedIn(async (req, res, s) => {
    const name = typeof req.body?.name === "string" ? req.body.name : "Agent";
    const access = req.body?.access ?? "write";
    if (access !== "read" && access !== "write") throw new ApiError(400, 'access is "read" or "write".');
    try {
      const k = await createAgentKey(o.global, s.memberId, name, access);
      await keyAudit(s, "agent_key.create", k.id);
      res.status(201); return k;
    } catch (e) { if ((e as { status?: number }).status === 409) throw new ApiError(409, (e as Error).message); throw e; }
  }));
  app.delete("/api/agent-keys/:keyId", signedIn(async (req, _res, s) => {
    if (!(await revokeAgentKey(o.global, s.memberId, p(req, "keyId")))) throw new ApiError(404, "No such key.");
    await keyAudit(s, "agent_key.revoke", p(req, "keyId"));
  }));

  // ---- the owner's page: only for ADMIN_EMAILS; anyone else gets the 404 of a route that isn't there
  const admins = o.adminEmails ?? new Set<string>();
  const ownerOnly = (h: Handler) => signedIn(async (req, res, s) => { if (!admins.has(s.email.toLowerCase())) throw new ApiError(404, "Not found."); return h(req, res, s); });
  // the funnel's regional facts: each region's own, merged on dash (fetched from each regional API with the owner's cookie)
  app.get("/api/admin", ownerOnly(async req => adminOverview(o.global,
    role === "global" ? await factsFromRegions(o.regionApis ?? {}, req.headers.cookie ?? "") : [await regionFactsOf(o.global, o.regions)])));
  app.get("/api/admin/region", ownerOnly(() => regionFactsOf(o.global, o.regions)));

  app.post("/api/projects", signedIn(async (req, res, s) => {
    const again = await projects.createdBefore(s.memberId, req.body ?? {});
    if (!again) res.status(201);
    return again ?? projects.create(s.memberId, req.body ?? {});
  }, "project.create"));
  app.get("/api/projects/:id", signedIn((req, _res, s) => projects.get(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/check", signedIn((req, _res, s) => projects.check(s.memberId, p(req, "id"))));
  app.get("/api/projects/:id/pulse", signedIn((req, _res, s) => projects.pulse(s.memberId, p(req, "id"))));
  app.get("/api/projects/:id/keep", signedIn((req, _res, s) => projects.keep(s.memberId, p(req, "id"))));
  app.put("/api/projects/:id/keep", signedIn((req, _res, s) => projects.askKeep(s.memberId, p(req, "id"), req.body ?? {}), "keep.ask"));
  app.patch("/api/projects/:id", signedIn((req, _res, s) => projects.update(s.memberId, p(req, "id"), req.body ?? {}), "project.update"));
  app.delete("/api/projects/:id", signedIn(async (req, _res, s) => {
    await projects.access(s.memberId, p(req, "id"));
    const after = await billing.beforeDelete(p(req, "id")); // what billing ends with it, once it is deleted
    await projects.remove(s.memberId, p(req, "id"), req.query.confirm);
    await after();
  }, "project.delete"));
  app.put("/api/projects/:id/tags", signedIn((req, _res, s) => projects.setTags(s.memberId, p(req, "id"), req.body ?? {}), "tags.update"));
  ee.conversionSurvey.mount(app, { signedIn, p, projects });
  app.post("/api/projects/:id/token", signedIn((req, _res, s) => projects.rotateToken(s.memberId, p(req, "id")), "project.rotate_key"));
  app.post("/api/projects/:id/server-key", signedIn((req, _res, s) => projects.newServerKey(s.memberId, p(req, "id"), { replace: true }), "project.server_key"));
  app.delete("/api/projects/:id/server-key", signedIn((req, _res, s) => projects.removeServerKey(s.memberId, p(req, "id")), "project.server_key_remove"));
  app.post("/api/projects/:id/domains", signedIn((req, _res, s) => projects.addDomain(s.memberId, p(req, "id"), req.body?.domain), "domain.add"));
  app.post("/api/projects/:id/apps", signedIn((req, _res, s) => projects.addApp(s.memberId, p(req, "id"), req.body), "app.add"));
  app.delete("/api/projects/:id/domains/:domainId", signedIn((req, _res, s) => projects.removeDomain(s.memberId, p(req, "id"), p(req, "domainId")), "domain.remove"));

  // ---- the project's plan and the account's (ee/): its Plan section in Site, Studio, the provider's manage page
  billing.mount(app, { signedIn, p });

  // ---- Access

  app.get("/api/projects/:id/people", signedIn((req, _res, s) => projects.people(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/invites", signedIn(async (req, res, s) => { res.status(201); return projects.invite(s.memberId, p(req, "id"), req.body ?? {}, s.email); }, "invite.send"));
  app.post("/api/projects/:id/invites/:inviteId/resend", signedIn((req, _res, s) => projects.resendInvite(s.memberId, p(req, "id"), p(req, "inviteId"), s.email), "invite.resend"));
  app.delete("/api/projects/:id/invites/:inviteId", signedIn(async (req, _res, s) => { await projects.cancelInvite(s.memberId, p(req, "id"), p(req, "inviteId")); }, "invite.cancel"));
  app.patch("/api/projects/:id/people/:memberId", signedIn((req, _res, s) => projects.changeRole(s.memberId, p(req, "id"), p(req, "memberId"), req.body?.role), "role.change"));
  app.delete("/api/projects/:id/people/:memberId", signedIn(async (req, _res, s) => { await projects.removePerson(s.memberId, p(req, "id"), p(req, "memberId")); }, "person.remove"));
  app.post("/api/projects/:id/owner", signedIn((req, _res, s) => projects.transfer(s.memberId, p(req, "id"), String(req.body?.memberId ?? ""), req.body?.confirm), "owner.transfer"));

  // ---- Skills: each member's own (E9.3, E9.6)

  app.get("/api/projects/:id/skills", signedIn((req, _res, s) => skills.list(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/skills", signedIn(async (req, res, s) => { res.status(201); return skills.write(s.memberId, p(req, "id"), req.body ?? {}); }, "skill.write"));
  app.get("/api/projects/:id/skills/:skillId", signedIn((req, _res, s) => skills.get(s.memberId, p(req, "id"), p(req, "skillId"))));
  app.patch("/api/projects/:id/skills/:skillId", signedIn((req, _res, s) => skills.edit(s.memberId, p(req, "id"), p(req, "skillId"), req.body ?? {}), "skill.edit"));
  app.post("/api/projects/:id/skills/:skillId/copy", signedIn(async (req, res, s) => { res.status(201); return skills.copy(s.memberId, p(req, "id"), p(req, "skillId")); }, "skill.copy"));
  app.put("/api/projects/:id/skills/:skillId/on", signedIn((req, _res, s) => skills.setOn(s.memberId, p(req, "id"), p(req, "skillId"), req.body?.on), "skill.switch"));
  scheduled.mountSchedule(app, { signedIn, p, skills }); // a skill's schedule (in ee/)

  // ---- Project knowledge: instructions and memory (E9.1, E9.2)

  app.get("/api/projects/:id/knowledge", signedIn((req, _res, s) => knowledge.get(s.memberId, p(req, "id"))));
  app.put("/api/projects/:id/instructions", signedIn((req, _res, s) => knowledge.setInstructions(s.memberId, p(req, "id"), req.body?.body), "instructions.team"));
  app.put("/api/projects/:id/goal", signedIn((req, _res, s) => knowledge.setGoal(s.memberId, p(req, "id"), req.body?.body, req.body?.by), "goal.set"));
  app.put("/api/projects/:id/instructions/mine", signedIn((req, _res, s) => knowledge.setMine(s.memberId, p(req, "id"), req.body?.body)));
  app.post("/api/projects/:id/memory", signedIn(async (req, res, s) => { res.status(201); return knowledge.remember(s.memberId, p(req, "id"), req.body?.body); }, "memory.add"));
  app.delete("/api/projects/:id/memory/:memoryId", signedIn((req, _res, s) => knowledge.forget(s.memberId, p(req, "id"), p(req, "memoryId")), "memory.forget"));

  // ---- The weekly email: each member's own switch and language (weekly.ts)

  app.get("/api/projects/:id/weekly-email", signedIn((req, _res, s) => weekly.get(s.memberId, p(req, "id"))));
  app.put("/api/projects/:id/weekly-email", signedIn((req, _res, s) => weekly.set(s.memberId, p(req, "id"), req.body ?? {}), "weekly_email.set"));

  // ---- Schedules run on: the runner's setup (in ee/)

  scheduled.mountRunner(app, { signedIn, p });

  // ---- idea cards (E12)

  // Security (agentic steering): frozen agents, release and revoke, an agent's requests for a yes, the project's steering rules
  app.get("/api/projects/:id/security", signedIn((req, _res, s) => security.view(s.memberId, p(req, "id"))));
  app.post("/api/incidents/:incidentId/release", signedIn((req, _res, s) => security.release(s.memberId, p(req, "incidentId"), (req.body ?? {}) as { minutes?: unknown; confirm?: unknown }), "agent.release"));
  app.post("/api/incidents/:incidentId/revoke", signedIn((req, _res, s) => security.revoke(s.memberId, p(req, "incidentId"), (req.body ?? {}) as { confirm?: unknown }), "agent.revoke"));
  app.post("/api/approvals/:approvalId/allow", signedIn((req, _res, s) => security.allow(s.memberId, p(req, "approvalId")), "agent.allow"));
  app.post("/api/approvals/:approvalId/refuse", signedIn((req, _res, s) => security.refuse(s.memberId, p(req, "approvalId")), "agent.refuse"));
  app.post("/api/approvals/:approvalId/freeze", signedIn((req, _res, s) => security.freeze(s.memberId, p(req, "approvalId")), "agent.freeze"));
  app.put("/api/projects/:id/steering-rules/:rule", signedIn((req, _res, s) => security.setRule(s.memberId, p(req, "id"), p(req, "rule"), (req.body as { state?: unknown } | undefined)?.state), "steering.rule"));
  app.get("/api/projects/:id/ideas", signedIn((req, _res, s) => ideas.mine(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/ideas/:ideaId/used", signedIn(async (req, _res, s) => { await ideas.used(s.memberId, p(req, "id"), p(req, "ideaId")); }, "idea.used"));

  // ---- Connectors (E11): connected once for the project by an owner or admin

  /** The tool sends the person back here after its sign-in: a page address, so it answers with a redirect. */
  app.get("/api/connectors/callback", async (req, res, next) => {
    try {
      const s = await auth.sessionOf(req.headers.cookie);
      const r = await connectors.callback(s?.memberId ?? null, req.query.code, req.query.state);
      res.redirect(`/projects/${r.projectId}?w=connectors${r.error ? `&connect=failed` : `&connect=done`}`);
    } catch (e) {
      if (e instanceof ApiError) return void res.redirect(`/?connect=${e.status === 403 ? "elsewhere" : "expired"}`);
      next(e);
    }
  });
  /** The vendor sends the person back here after its sign-in (E8.1): a page address, so it answers with a redirect. */
  app.get("/api/sources/callback", async (req, res, next) => {
    try {
      const s = await auth.sessionOf(req.headers.cookie);
      const r = await sources.callback(s?.memberId ?? null, req.query.code, req.query.state, req.query.error);
      res.redirect(`/projects/${r.projectId}?w=src:${r.kind}&connect=${r.ok ? "done" : "failed"}`);
    } catch (e) {
      if (e instanceof ApiError) return void res.redirect(`/?connect=${e.status === 403 ? "elsewhere" : "expired"}`);
      next(e);
    }
  });
  app.get("/api/projects/:id/sources", signedIn((req, _res, s) => sources.list(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/sources/:kind/connect", signedIn((req, _res, s) => sources.connect(s.memberId, p(req, "id"), p(req, "kind")), "source.connect"));
  app.post("/api/projects/:id/sources/:kind/key", signedIn((req, res, s) => { res.status(201); return sources.connectKey(s.memberId, p(req, "id"), p(req, "kind"), req.body?.key, { url: req.body?.url, db: req.body?.db, shop: req.body?.shop, client_id: req.body?.client_id }); }, "source.connect"));
  shopifyApp.mount(app, { signedIn, p });
  app.post("/api/projects/:id/sources/:sourceId/sync", signedIn((req, _res, s) => sources.recheck(s.memberId, p(req, "id"), p(req, "sourceId")), "source.sync"));
  app.post("/api/projects/:id/sources/:sourceId/choose", signedIn((req, _res, s) => sources.choose(s.memberId, p(req, "id"), p(req, "sourceId"), req.body?.id), "source.choose"));
  app.delete("/api/projects/:id/sources/:sourceId", signedIn(async (req, _res, s) => { await sources.disconnect(s.memberId, p(req, "id"), p(req, "sourceId")); }, "source.disconnect"));
  app.get("/api/projects/:id/connectors", signedIn((req, _res, s) => connectors.list(s.memberId, p(req, "id"))));
  app.post("/api/projects/:id/connectors", signedIn((req, _res, s) => connectors.add(s.memberId, p(req, "id"), req.body ?? {}), "connector.add"));
  app.post("/api/projects/:id/connectors/:connectorId/reconnect", signedIn((req, _res, s) => connectors.reconnect(s.memberId, p(req, "id"), p(req, "connectorId")), "connector.reconnect"));
  app.delete("/api/projects/:id/connectors/:connectorId", signedIn((req, _res, s) => connectors.disconnect(s.memberId, p(req, "id"), p(req, "connectorId")), "connector.disconnect"));
  app.put("/api/projects/:id/connectors/:connectorId/block", signedIn((req, _res, s) => connectors.block(s.memberId, p(req, "id"), p(req, "connectorId"), req.body?.blocked), "connector.block"));
  app.put("/api/projects/:id/connector-rules", signedIn((req, _res, s) => connectors.rules(s.memberId, p(req, "id"), req.body?.policy), "connector.rules"));

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));
  // what the web app may offer: an install path that leads nowhere is hidden until it's published (E3.3, E3.4)
  const install = o.install ?? OUR_HOSTS;
  app.get("/api/config", (_req, res) => void res.json({ selfHosted: install.selfHosted, tag: install.tag, mcp: install.mcp, tagPackage: !!o.published?.tagPackage, wizard: !!o.published?.wizard, signIn: Object.keys(o.signInProviders ?? {}), regions: (["eu", "us"] as const).filter(r => o.regions[r]),
    hosts: Object.fromEntries((["eu", "us"] as const).filter(r => o.hosts?.[r]).map(r => [r, new URL(o.hosts![r]!).origin])),
    site: (o.siteUrl ?? o.publicUrl).origin, app: o.hosts?.app ? new URL(o.hosts.app).origin : o.publicUrl.origin }));
  app.use("/api", (_req, res) => void res.status(404).json({ error: "No such endpoint." }));

  app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (e instanceof ApiError) return void res.status(e.status).json({ ...e.extra, error: e.message });
    if ((e as { type?: string }).type === "entity.too.large") return void res.status(413).json({ error: "That request is too big." });
    if ((e as { type?: string }).type === "entity.parse.failed") return void res.status(400).json({ error: "That JSON doesn't parse." });
    console.error(JSON.stringify({ level: "error", msg: "api: unexpected error", error: scrubText((e as Error).message) })); // the message only, scrubbed
    captureError(e, { service: "api" });
    res.status(500).json({ error: "Something went wrong on our side. Try again in a minute." });
  });

  return { app, auth, projects };
}
