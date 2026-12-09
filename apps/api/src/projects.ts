/**
 * Projects and their people (BACKLOG E5.3 to E5.7): what the web app's Your projects, Add a project, Tracking and Access
 * windows read and change. Access lives in the global layer (`project_registry`, `project_role`, `invite`); everything
 * else about a project lives in its region, reached through the regional database that `project_registry.region` names
 * (E5.4). The only analytics passing through here are the three counts on the project's page (`pulse`).
 *
 * Every method that changes something takes the caller's member id and checks it against the §12 table
 * (`@nextanalytica/core/policy`) before it touches anything.
 *
 * `project_role` has row-level security (global 0029): a read of one's own roles runs as the member (`asMember`), a
 * team's scoped to its project once the caller is known to be on it (`scoped`), and an invite's sender is checked
 * through `na_role_of`, before the invitee is on the project.
 */
import { randomBytes, randomInt } from "node:crypto";
import type pg from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import { tagGoals, getPulse, scopeClient, type ConversionDef } from "@nextanalytica/data";
import { isDevHost } from "@nextanalytica/core/devhosts";
import { can, canManagePerson, GRANTABLE, ROLES, type Action, type Role } from "@nextanalytica/core/policy";
import { mailbox, secret, sha256, SMOKE_EMAIL, type Mailer } from "@nextanalytica/auth";
import type { EdgeKeys } from "@nextanalytica/platform/edge-keys";
import { asMember, asTeammate, scoped, scopeTo, type Db } from "@nextanalytica/db/scope";
import { uuidv7 } from "@nextanalytica/db/ids";
import { syncBuiltinSkills } from "@nextanalytica/db/skills";
import { healthOf, saveCheck } from "@nextanalytica/db/health";
import { OPEN, type Entitlements, type Feature, type Usage } from "@nextanalytica/core/features";
import { OUR_HOSTS, type InstallHosts } from "@nextanalytica/core/hosts";
import type { ProjectSurvey } from "./ee.ts";
import { checkSite, type Page, type SiteCheck } from "@nextanalytica/platform/sitecheck";
import { CONFIG_LIMITS, VENDOR_IDS, type VendorKey, type VendorTags } from "@nextanalytica/tracker/config";
import { checkConfig } from "@nextanalytica/tracker/config-check";
import { RELEASE_LABEL } from "@nextanalytica/tracker/wire-check";

/** The longer histories one can ask for, in days: a quarter, a year, 25 months (E12.4), as people read them. */
const KEEP_OPTIONS = [90, 365, 760] as const;
const KEEP_NAMES: Record<(typeof KEEP_OPTIONS)[number], string> = { 90: "90 days", 365: "1 year", 760: "25 months" };
/** The options longer than what the project keeps now: a shorter one would be no longer history. */
const keepOptions = (keepDays: number) => KEEP_OPTIONS.filter(d => d > keepDays);

export type Region = "eu" | "us";
export const REGIONS: readonly Region[] = ["eu", "us"];

/** An error the web app shows as it is: a plain sentence, and the HTTP status that fits it. */
export class ApiError extends Error {
  /** `extra` goes into the answer beside `error` (the 421's `host`). */
  constructor(readonly status: number, message: string, readonly extra?: Record<string, unknown>) { super(message); }
}
export const SIGNAL_KINDS = ["error", "request", "status", "vital"];
/** An app's id (a bundle id or an application id), as the tracker's app context allows it. */
export const APP_ID = /^[A-Za-z0-9._-]{1,200}$/;
export const APP_PLATFORMS = ["ios", "android"] as const;
const MAX_APPS = 10;
/** What a development host's page did wrong, as the edge sends it (texts already scrubbed and cut there). */
export type DevSignal = { path: string; kind: "error" | "request" | "status" | "vital"; text: string };
export const no = (status: number, message: string, extra?: Record<string, unknown>): never => { throw new ApiError(status, message, extra); };

// ---- inputs

/** A domain as people paste it (`https://www.Shop.com/path`) to the name we keep (`shop.com`). Punycode for other scripts. */
export function normalizeDomain(input: unknown): string {
  let s = String(input ?? "").trim().toLowerCase();
  if (!s) return no(400, "Enter your site's domain, like shop.com.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = `http://${s}`;
  let host: string;
  try { host = new URL(s).hostname; } catch { return no(400, "That doesn't look like a domain. Enter it like shop.com."); }
  host = host.replace(/\.$/, "").replace(/^www\./, "");
  if (host === "localhost" || /^[\d.]+$/.test(host) || host.includes(":") || host.length > 253
    || !/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(xn--[a-z0-9-]{1,59}|[a-z]{2,63})$/.test(host))
    return no(400, "That doesn't look like a domain. Enter it like shop.com.");
  return host;
}

/** The host of what a person pasted, port included (`localhost:3000`), before `normalizeDomain` refuses it. */
function pastedHost(input: unknown): string {
  let s = String(input ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(s)) s = `http://${s}`;
  try { return new URL(s).host; } catch { return ""; }
}

/** A project's name: what its owner calls it, 1 to 60 characters, no control characters (it reaches email subjects). */
export function validName(input: unknown): string {
  const n = typeof input === "string" ? input.trim() : "";
  if (!n) return no(400, "Give the project a name.");
  if (n.length > 60) return no(400, "A project's name can have up to 60 characters.");
  if (/[\u0000-\u001f\u007f]/.test(n)) return no(400, "Use letters, digits and spaces in the name.");
  return n;
}

/** Projects one person may own. */
export const OWNED_PROJECTS_MAX = 20;

export function validTz(tz: unknown): string {
  if (typeof tz !== "string" || !tz) return no(400, "Choose a time zone.");
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return no(400, `"${tz}" is not a time zone we know.`); }
  return tz;
}

const TZ_CURRENCY: [RegExp, string][] = [
  [/^Europe\/(Kyiv|Kiev|Simferopol|Zaporozhye|Uzhgorod)$/, "UAH"], [/^Europe\/London$/, "GBP"], [/^Europe\/Warsaw$/, "PLN"],
  [/^Europe\/Prague$/, "CZK"], [/^Europe\/Stockholm$/, "SEK"], [/^Europe\/Oslo$/, "NOK"], [/^Europe\/Copenhagen$/, "DKK"],
  [/^Europe\/Zurich$/, "CHF"], [/^Europe\/Budapest$/, "HUF"], [/^Europe\/Bucharest$/, "RON"], [/^Europe\/Istanbul$/, "TRY"],
  [/^Europe\//, "EUR"], [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina)$/, "CAD"],
  [/^America\/Mexico_City$/, "MXN"], [/^America\/Sao_Paulo$/, "BRL"], [/^Asia\/Tokyo$/, "JPY"], [/^Asia\/(Kolkata|Calcutta)$/, "INR"],
  [/^Asia\/Singapore$/, "SGD"], [/^Australia\//, "AUD"], [/^Pacific\/Auckland$/, "NZD"],
];
/** The reporting currency we suggest from the time zone; the person can change it in Tracking. */
export const guessCurrency = (tz: string) => TZ_CURRENCY.find(([re]) => re.test(tz))?.[1] ?? "USD";
/** Vendor tags (Settings → Tags): which vendors, by id, and how each id is named to a person who typed it wrong. */
const VENDORS: [VendorKey, string, string][] = [["ga", "Google Analytics 4", "G-XXXXXXX"], ["aw", "Google Ads", "AW-123456789"], ["fb", "Meta Pixel", "a number like 1234567890123456"]];
/** The vendor tags as Settings shows them: waiting for the visitor's yes unless the owner chose otherwise. */
const tagsOf = (v: VendorTags | null, at: Date | null) =>
  ({ wait: v?.w !== false, ga: v?.ga ?? null, aw: v?.aw ?? null, fb: v?.fb ?? null, changedAt: at?.toISOString() ?? null });

const validCurrency = (c: unknown) => (typeof c === "string" && /^[A-Z]{3}$/.test(c) ? c : no(400, "A currency is three letters, like EUR."));

const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** The tag's public key, `na_` and 28 characters: in the page's HTML, so not a secret; rotating it is still a big step. */
export const newPixelKey = () => `na_${Array.from({ length: 28 }, () => B62[randomInt(62)]).join("")}`;
export const tagLine = (key: string, tag = OUR_HOSTS.tag) => `<script async src="${tag}/t.js" data-project="${key}"></script>`;

// ---- the service

export interface ProjectsOptions {
  /** For tests: a stand-in for reading the customer's page. */
  checkSite?: (domain: string, key: string) => Promise<SiteCheck>;
  global: pg.Pool;
  /** The open regions' Postgres: a region without one (the US in production, for now) takes no projects. */
  regions: Partial<Record<Region, pg.Pool>>;
  edge: EdgeKeys;
  mailer: Mailer;
  publicUrl: URL;
  /**
   * The web app's hosts in production (APP_URL, EU_URL, US_URL): dash, where invites are accepted, and each region's,
   * where its projects open. Unset locally: one host.
   */
  hosts?: Partial<Record<"app" | Region, string>>;
  /** ClickHouse per region, for the page's three counts; a region without one answers that the counts can't be reached. */
  ch?: Partial<Record<Region, ClickHouseClient>>;
  /** May a project use a money feature (ee/'s billing, from app.ts); absent, every feature is open. */
  entitlements?: Entitlements;
  /** For tests: a stand-in for the page fetch inside the default site check. */
  siteGet?: (u: URL) => Promise<Page>;
  /** The addresses this install shows (TAG_HOST, MCP_URL, APP_URL); absent, ours. */
  install?: InstallHosts;
  /** The conversion survey's part of a project, from ee/ (apps/api/src/ee.ts); absent, none: no `survey` in the output and no `sv` for the tag. */
  survey?: ProjectSurvey;
}

/** One row of Your projects; `people` is how many have access to it, the caller included. */
/** `verified`: the main domain's tag was found; `live`: the project's events are stored (a verified domain, or go_live). */
export interface ProjectSummary { id: string; num: number; name: string; domain: string | null; region: Region; role: Role; verified: boolean; live: boolean; people: number }
type Registry = { project_id: string; num: number; name: string; domain: string | null; region: Region; role: Role; verified?: boolean; live?: boolean };
type ProjectRow = { id: string; name: string; domain: string | null; tz: string; currency: string; pixel_key: string; platform: string | null; retention_days: number; verified_at: Date | null; live_at: Date | null };

const INVITE_DAYS = 7;
/**
 * Invite emails an hour, at most: from one member, and to one mailbox from anyone. Anyone can add a project for any
 * domain and invite from it, so without these our address would send mail for whoever asks.
 */
export const INVITES_PER_HOUR = 30;
export const INVITES_PER_ADDRESS_HOUR = 3;
/** The roles that may invite (§12): an invite is good only while the person who sent it still holds one. */
const INVITERS = ROLES.filter(r => can(r, "manage_people"));

export class Projects {
  constructor(readonly o: ProjectsOptions) {}

  /** The regions that take projects: those with a database here. */
  get open(): Region[] { return REGIONS.filter(r => this.o.regions[r]); }
  private pool(region: Region): pg.Pool { const p = this.o.regions[region]; if (!p) throw new Error(`region ${region} isn't open here`); return p; }

  /** The region's Postgres, scoped to these projects: row-level security shows nothing else (E2.5). */
  db(region: Region, projects: string | string[]): Db { return scoped(this.pool(region), projects); }

  /** The caller's role on a project, and where it lives; a project they have no role on is "not found", never "forbidden". */
  async access(memberId: string, projectId: string): Promise<Registry> {
    if (!/^[0-9a-f-]{36}$/i.test(projectId)) return no(404, "No such project.");
    const r = (await asMember(this.o.global, memberId).query<Registry>(
      `SELECT r.project_id, r.num, r.name, r.domain, r.region, pr.role FROM project_registry r JOIN project_role pr USING (project_id)
       WHERE r.project_id = $1 AND pr.member_id = $2`, [projectId, memberId])).rows[0];
    if (!r) return no(404, "No such project, or you are not on it.");
    // a project of another region opens on its own host (a regional API has only its region's database)
    if (!this.o.regions[r.region]) no(421, `${r.domain ?? r.name} is kept in the ${r.region.toUpperCase()} region.`, { host: this.o.hosts?.[r.region] ? new URL(this.o.hosts[r.region]!).origin : null });
    return r;
  }
  /** The web app's address on dash (or this host locally): where a refusal sends the person to upgrade. */
  get appOrigin() { return this.o.hosts?.app ? new URL(this.o.hosts.app).origin : this.o.publicUrl.origin; }

  /**
   * A money feature, tried by a person (billing design 2026-11-30): allowed on a money plan, the first try starts the
   * project's 14-day trial, and otherwise a 402 that says which plan unlocks it and where.
   */
  get entitlements(): Entitlements { return this.o.entitlements ?? OPEN; }
  async entitle(projectId: string, feature: Feature, o: { adding?: number; usage?: Usage } = {}) {
    const r = await this.entitlements.check(projectId, feature, { app: this.appOrigin, ...o });
    if (!r.ok) no(402, r.message);
  }

  async need(memberId: string, projectId: string, action: Action) {
    const a = await this.access(memberId, projectId);
    if (!can(a.role, action)) no(403, action === "delete_project" || action === "transfer_ownership" ? "Only the project's owner can do this." : "Only the project's owners and admins can do this.");
    return a;
  }

  async list(memberId: string): Promise<ProjectSummary[]> {
    // all from the global layer, so dash lists projects of every region with no regional database
    const mine = (await asTeammate(this.o.global, memberId).query<Registry & { people: number }>( // their teams, for the count
      `SELECT r.project_id, r.num, r.name, r.domain, r.region, pr.role, r.verified_at IS NOT NULL AS verified, r.live_at IS NOT NULL AS live,
              (SELECT count(*)::int FROM project_role x WHERE x.project_id = pr.project_id) AS people
       FROM project_role pr JOIN project_registry r USING (project_id)
       WHERE pr.member_id = $1 ORDER BY r.created_at`, [memberId])).rows;
    return mine.map(p => ({ id: p.project_id, num: p.num, name: p.name, domain: p.domain, region: p.region, role: p.role, verified: !!p.verified, live: !!p.live, people: p.people }));
  }

  async get(memberId: string, projectId: string) {
    const a = await this.access(memberId, projectId);
    const db = this.db(a.region, projectId);
    const p = (await db.query<ProjectRow & { server_key_at: Date | null; vendor_tags: VendorTags | null; vendor_tags_at: Date | null; survey_at: Date | null }>("SELECT id, name, domain, tz, currency, pixel_key, platform, retention_days, verified_at, live_at, server_key_at, vendor_tags, vendor_tags_at, survey_at FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0]
      ?? no(404, "No such project.");
    const domains = (await db.query<{ id: string; domain: string; verified_at: Date | null }>(
      "SELECT id, domain, verified_at FROM project_domain WHERE project_id = $1 ORDER BY domain", [projectId])).rows;
    const apps = (await db.query<{ id: string; platform: string; app_id: string; verified_at: Date | null }>(
      "SELECT id, platform, app_id, verified_at FROM project_app WHERE project_id = $1 ORDER BY created_at, app_id", [projectId])).rows;
    return {
      id: p.id, num: a.num, name: p.name, domain: p.domain, region: a.region, role: a.role, tz: p.tz, currency: p.currency, platform: p.platform,
      keepDays: p.retention_days, verifiedAt: p.verified_at?.toISOString() ?? null, live: !!p.live_at,
      token: p.pixel_key, tag: tagLine(p.pixel_key, this.o.install?.tag), serverKeyAt: p.server_key_at?.toISOString() ?? null,
      domains: domains.map(d => ({ id: d.id, domain: d.domain, verifiedAt: d.verified_at?.toISOString() ?? null })),
      apps: apps.map(x => ({ id: x.id, platform: x.platform, appId: x.app_id, verifiedAt: x.verified_at?.toISOString() ?? null })),
      tags: tagsOf(p.vendor_tags, p.vendor_tags_at),
      ...this.o.survey?.output(p.survey_at),
      setup: await this.setup(memberId, projectId, db),
      health: await healthOf(db, projectId),
    };
  }

  /**
   * Check now (E4.2): read the main domain's home page for our tag line and its key, and the site's CSP; the result is
   * kept as the domain's last reading, shown in Tracking. Anyone on the project may ask. At most once in 20 seconds.
   */
  async check(memberId: string, projectId: string) {
    const a = await this.access(memberId, projectId);
    const db = this.db(a.region, projectId);
    const p = (await db.query<{ domain: string | null; pixel_key: string }>("SELECT domain, pixel_key FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0] ?? no(404, "No such project.");
    if (!p.domain) return no(409, "This project has no domain yet: add it first.");
    const last = (await db.query<{ checked_at: Date }>("SELECT checked_at FROM health_check WHERE project_id = $1 AND domain = $2", [projectId, p.domain])).rows[0];
    if (!last || Date.now() - last.checked_at.getTime() > 20_000)
      await saveCheck(db, projectId, p.domain, await (this.o.checkSite ?? ((d, k) => checkSite(d, k, { tagHost: this.o.install?.tagHost, get: this.o.siteGet })))(p.domain, p.pixel_key));
    return this.get(memberId, projectId);
  }

  /**
   * The project page's three lines (E7.8): visitors in the last five minutes, visits today in the project's time zone,
   * events stored in the kept window. Anyone on the project may see them.
   */
  async pulse(memberId: string, projectId: string, now = new Date()) {
    const a = await this.access(memberId, projectId);
    const p = (await this.db(a.region, projectId).query<{ tz: string; retention_days: number }>("SELECT tz, retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0]
      ?? no(404, "No such project.");
    const ch = this.o.ch?.[a.region] ?? no(503, "The live numbers can't be reached right now.");
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: p.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    const x = await getPulse(scopeClient(ch, projectId), { projectId, today, keepDays: p.retention_days, conversions: [] }, now);
    return { visitorsNow: x.visitors_now, visitsToday: x.visits_today, eventsStored: x.events_stored, keepDays: x.keep_days };
  }

  /**
   * "Keep a longer history" (E12.4): how long we keep events now, and what this person asked for. There are no prices
   * yet, so asking records interest per member and project and changes nothing; anyone on the project may ask.
   */
  async keep(memberId: string, projectId: string) {
    const a = await this.access(memberId, projectId);
    const db = this.db(a.region, projectId);
    const p = (await db.query<{ retention_days: number }>("SELECT retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0] ?? no(404, "No such project.");
    const asked = (await db.query<{ days: number }>("SELECT days FROM keep_interest WHERE project_id = $1 AND member_id = $2", [projectId, memberId])).rows[0]?.days ?? null;
    return { keepDays: p.retention_days, asked, options: keepOptions(p.retention_days) };
  }

  /** Records the pick; only one of the options `keep` offers the project now, so never one it already keeps. */
  async askKeep(memberId: string, projectId: string, body: { days?: unknown }) {
    const a = await this.access(memberId, projectId);
    const db = this.db(a.region, projectId);
    const p = (await db.query<{ retention_days: number }>("SELECT retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0] ?? no(404, "No such project.");
    const options = keepOptions(p.retention_days);
    if (!options.includes(body.days as never))
      no(400, options.length ? `Pick ${options.map(d => KEEP_NAMES[d]).join(", ").replace(/, ([^,]*)$/, " or $1")}.` : "This project already keeps the longest history there is.");
    await db.query(
      `INSERT INTO keep_interest (project_id, member_id, days) VALUES ($1, $2, $3)
       ON CONFLICT (project_id, member_id) DO UPDATE SET days = EXCLUDED.days, at = now()`, [projectId, memberId, body.days]);
    return this.keep(memberId, projectId);
  }

  /**
   * The setup checklist for the person looking (E7.8): has their agent signed in to us, and has it read this project's
   * numbers yet. Opening the context or fetching the tag isn't a read; a question answered from the data is.
   */
  private async setup(memberId: string, projectId: string, db: Db) {
    const [token, read] = await Promise.all([
      // signed in by the browser (an OAuth token), or connected with an agent key that has been used
      this.o.global.query(`SELECT 1 FROM oauth_token WHERE member_id = $1 AND revoked_at IS NULL AND expires_at > now()
        UNION ALL SELECT 1 FROM agent_key WHERE member_id = $1 AND revoked_at IS NULL AND expires_at > now() AND last_used_at IS NOT NULL LIMIT 1`, [memberId]),
      db.query("SELECT 1 FROM mcp_call_log WHERE project_id = $1 AND member_id = $2 AND result = 'ok' AND tool NOT IN ('get_context', 'get_tag') LIMIT 1", [projectId, memberId]),
    ]);
    const agentRead = !!read.rowCount;
    return { agentConnected: !!token.rowCount || agentRead, agentRead };
  }

  /** The caller's project of this name (case aside), if they own one. */
  private async ownedByName(memberId: string, name: string) {
    return (await this.list(memberId)).find(p => p.role === "owner" && p.name.toLowerCase() === name.toLowerCase());
  }

  /**
   * The project `create` would hand back for this input, or null: the caller's own project of this name (no domain
   * given), or of this domain and name (the name defaults to the domain). An agent that asks again gets the same one.
   */
  async createdBefore(memberId: string, input: { name?: unknown; domain?: unknown }) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (input.domain === undefined || input.domain === null || String(input.domain).trim() === "") {
      const same = name ? await this.ownedByName(memberId, name) : undefined;
      return same ? this.get(memberId, same.id) : null;
    }
    let domain: string;
    try { domain = normalizeDomain(input.domain); } catch { return null; } // create says what's wrong with it
    const want = (name || domain).toLowerCase();
    const same = (await this.list(memberId)).find(p => p.role === "owner" && p.domain === domain && p.name.toLowerCase() === want);
    return same ? this.get(memberId, same.id) : null;
  }

  /**
   * Add a project: the registry row and the owner in the global layer, the project in its region, its key at the edge.
   * A name or a domain is needed: a project made by name has no domain until one is added. The name defaults to the
   * domain. Asking again for a project the owner has (createdBefore: the same name, or the same domain and name) gets
   * that one, so an agent that asks twice gets the same one; the same domain under another name is refused. Up to 20 owned projects. The region is fixed from here on. If a later step fails, the
   * earlier ones are undone, so no half project is left.
   */
  async create(memberId: string, input: { name?: unknown; domain?: unknown; region?: unknown; tz?: unknown; currency?: unknown }) {
    const hasDomain = input.domain !== undefined && input.domain !== null && String(input.domain).trim() !== "";
    const domain = hasDomain ? normalizeDomain(input.domain) : null;
    if (domain && isDevHost(domain)) no(400, `${domain} is a development address: it needs no domain.`);
    const name = input.name !== undefined || !domain ? validName(input.name) : domain;
    const region = REGIONS.includes(input.region as Region) ? (input.region as Region) : no(400, "Choose where the data is kept: the EU or the US.");
    if (!this.o.regions[region]) no(400, "The US region isn't open yet. Choose the EU.");
    const tz = validTz(input.tz);
    const currency = input.currency === undefined ? guessCurrency(tz) : validCurrency(input.currency);
    const mine = await this.list(memberId);
    if (domain && mine.some(p => p.domain === domain && p.role === "owner")) no(409, `You already have a project for ${domain}.`);
    if (!domain) {
      const same = await this.ownedByName(memberId, name);
      if (same) return this.get(memberId, same.id);
    }
    if (mine.filter(p => p.role === "owner").length >= OWNED_PROJECTS_MAX) no(409, `You own ${OWNED_PROJECTS_MAX} projects. Delete one you no longer use first.`);

    const id = uuidv7(), key = newPixelKey();
    let num = 0;
    // as the member, scoped to the new project: its first role is written there (global 0029)
    await asMember(this.o.global, memberId, [id]).tx(async g => {
      // counted again under a lock on this person: requests at once can't pass the limit together (security review 2026-11-29)
      await g.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`project_owned ${memberId}`]);
      const owned = Number((await g.query<{ n: string }>("SELECT count(*) AS n FROM project_role WHERE member_id = $1 AND role = 'owner'", [memberId])).rows[0].n);
      if (owned >= OWNED_PROJECTS_MAX) no(409, `You own ${OWNED_PROJECTS_MAX} projects. Delete one you no longer use first.`);
      for (let i = 0; ; i++) { // a random short id; on the rare clash, draw again
        num = randomInt(100000, 10_000_000);
        const ok = await g.query("INSERT INTO project_registry (project_id, region, name, domain, num) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (num) DO NOTHING", [id, region, name, domain, num]);
        if (ok.rowCount) break;
        if (i > 20) throw new Error("no free project number");
      }
      await g.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner')", [id, memberId]);
    });

    try {
      await this.db(region, id).query("INSERT INTO project (id, name, domain, tz, currency, pixel_key) VALUES ($1, $2, $3, $4, $5, $6)", [id, name, domain, tz, currency, key]);
      await this.syncEdge(region, id);
    } catch (e) {
      await this.db(region, id).query("DELETE FROM project WHERE id = $1", [id]).catch(() => {});
      await scoped(this.o.global, id).query("DELETE FROM project_role WHERE project_id = $1", [id]);
      await this.o.global.query("DELETE FROM project_registry WHERE project_id = $1", [id]);
      throw e;
    }
    // the built-in skills, for the Skills window; if this fails, opening Skills adds them
    await syncBuiltinSkills(this.db(region, id), id).catch(e => console.error(`[skills] ${(e as Error).message}`));
    return this.get(memberId, id);
  }

  /**
   * Changes how many days of history the project keeps: the project, then the edge (new events carry the new value),
   * then the worker's `set_retention` job for the rows already stored. In that order, so rows ingested in between are
   * found by the job. The job waits ten minutes: the edge serves its cached entry for a couple of minutes and the
   * ingest lags behind it, and rows stamped with the old value must land before the job reads them. One open job per
   * project: a second call while it waits carries the latest value into it and pushes it on by ten minutes again.
   * `queue: false` changes the project and its edge entry only, for a move of a whole region that queues one
   * `extend_retention` job for its rows (`queueExtendRetention`). Each change goes into the audit log, as the system's.
   */
  async setRetention(region: Region, projectId: string, days: number, o: { queue?: boolean } = {}): Promise<void> {
    if (!Number.isInteger(days) || days < 1 || days > 65535) return no(400, "Keep between 1 and 65,535 days.");
    const db = this.db(region, projectId);
    // a longer history than before: the data starts where the old one did (the first day it still kept), so answers
    // don't read the days deleted before the move as zeros; set once, never moved earlier, kept when it gets shorter
    const r = await db.query(
      `UPDATE project SET retention_days = $2::int,
         data_from = CASE WHEN $2::int > retention_days
           THEN GREATEST(COALESCE(data_from, (created_at AT TIME ZONE tz)::date - 30), (now() AT TIME ZONE tz)::date - retention_days + 1)
           ELSE data_from END
       WHERE id = $1 AND deleted_at IS NULL`, [projectId, days]);
    if (!r.rowCount) return no(404, "No such project.");
    await this.o.global.query("INSERT INTO audit_log (id, actor_id, via, project_id, action, detail) VALUES ($1, NULL, 'system', $2, 'project.retention', $3)",
      [uuidv7(), projectId, JSON.stringify({ days: String(days) })]).catch(e => console.error(JSON.stringify({ level: "error", msg: "audit write failed", action: "project.retention", error: (e as Error).message })));
    await this.syncEdge(region, projectId);
    if (o.queue === false) return;
    await db.query(
      `INSERT INTO job (id, kind, payload, dedupe, run_at) VALUES ($1, 'set_retention', $2, $3, now() + interval '10 minutes')
       ON CONFLICT (kind, dedupe) WHERE dedupe IS NOT NULL AND done_at IS NULL AND dead_at IS NULL
       DO UPDATE SET payload = EXCLUDED.payload, run_at = EXCLUDED.run_at`,
      [uuidv7(), JSON.stringify({ projectId, days }), `retention:${projectId}`]);
  }

  /**
   * Queues the region's `extend_retention` job: every stored row keeping fewer than `days` is raised to it, one
   * mutation per table (never lowered). For a move of every project in the region, after `setRetention` with
   * `queue: false` for each. One open job a region; a second call while it waits keeps the larger days and pushes it on
   * by ten minutes, like `set_retention`'s.
   */
  async queueExtendRetention(region: Region, days: number): Promise<void> {
    if (!Number.isInteger(days) || days < 1 || days > 65535) return no(400, "Keep between 1 and 65,535 days.");
    await this.pool(region).query(
      `INSERT INTO job (id, kind, payload, dedupe, run_at) VALUES ($1, 'extend_retention', $2, 'extend_retention', now() + interval '10 minutes')
       ON CONFLICT (kind, dedupe) WHERE dedupe IS NOT NULL AND done_at IS NULL AND dead_at IS NULL
       DO UPDATE SET payload = jsonb_build_object('days', GREATEST((job.payload->>'days')::int, (EXCLUDED.payload->>'days')::int)), run_at = EXCLUDED.run_at`,
      [uuidv7(), JSON.stringify({ days })]);
  }

  /** Writes the project's edge entry again after a change to anything the edge reads. */
  async syncEdge(region: Region, projectId: string) {
    const db = this.db(region, projectId);
    const p = (await db.query<ProjectRow & { vendor_tags: VendorTags | null; survey_at: Date | null }>("SELECT id, domain, tz, pixel_key, retention_days, verified_at, live_at, vendor_tags, survey_at FROM project WHERE id = $1", [projectId])).rows[0];
    const extra = (await db.query<{ domain: string; verified_at: Date | null }>("SELECT domain, verified_at FROM project_domain WHERE project_id = $1", [projectId])).rows;
    const apps = (await db.query<{ platform: "ios" | "android"; app_id: string; verified_at: Date | null }>("SELECT platform, app_id, verified_at FROM project_app WHERE project_id = $1 ORDER BY created_at, app_id", [projectId])).rows;
    const pending = [...(p.verified_at || !p.domain ? [] : [p.domain]), ...extra.filter(d => !d.verified_at).map(d => d.domain)];
    // the tracker's config: the vendor tags when one is on, the click conversions as goals (`g`) and, with the survey
    // on, every conversion's trigger (`sv`, the survey's part comes from ee/), each checked as the edge checks it again
    // (config-check.ts), so what the edge would drop never goes; no `config` with nothing in it
    const vd = p.vendor_tags && VENDORS.some(([k]) => p.vendor_tags![k]) ? p.vendor_tags : null;
    const clicks = (await db.query<Pick<ConversionDef, "key" | "rule" | "value">>(
      "SELECT key, rule, value FROM conversion_def WHERE project_id = $1 AND rule ? 'click' ORDER BY created_at, key LIMIT $2", [projectId, CONFIG_LIMITS.goals])).rows;
    const g = checkConfig({ g: tagGoals(clicks.map(c => ({ ...c, value: c.value ?? undefined }))) }).g ?? [];
    const sv = (await this.o.survey?.triggers(db, projectId, p.survey_at)) ?? [];
    const config = { ...(vd ? { vd } : {}), ...(g.length ? { g } : {}), ...(sv.length ? { sv } : {}) };
    await this.o.edge.put(p.pixel_key, { projectId, ...(p.domain ? { domain: p.domain } : {}), live: !!p.live_at, tz: p.tz, retention_days: p.retention_days, region,
      hosts: [...(p.domain ? [p.domain] : []), ...extra.map(d => d.domain)], pending,
      ...(apps.length ? { apps: apps.map(x => ({ pl: x.platform, id: x.app_id, verified: !!x.verified_at })) } : {}),
      ...(Object.keys(config).length ? { config } : {}) });
  }

  /** The tag's config written again after the project's conversions changed (set_conversions, by the MCP server). */
  async syncTag(memberId: string, projectId: string) {
    const a = await this.need(memberId, projectId, "set_conversions");
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  /**
   * The first verified domain or app makes the project live (dash's list reads that from the registry), the edge entry
   * follows, and the sighting goes on the timeline so a later jump in numbers has its reason (§7.16).
   */
  private async found(region: Region, db: Db, projectId: string, title: string): Promise<void> {
    const lit = await db.query("UPDATE project SET live_at = now() WHERE id = $1 AND live_at IS NULL", [projectId]);
    if (lit.rowCount) await this.o.global.query("UPDATE project_registry SET live_at = now() WHERE project_id = $1 AND live_at IS NULL", [projectId]);
    await this.syncEdge(region, projectId);
    const tz = (await db.query<{ tz: string }>("SELECT tz FROM project WHERE id = $1", [projectId])).rows[0]!.tz;
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    await db.query("INSERT INTO timeline_event (id, project_id, at, day, kind, title, origin) VALUES ($1, $2, now(), $3, 'tag', $4, 'detected')",
      [uuidv7(), projectId, day, title]);
  }

  /**
   * The edge saw the tag (§7.16 step 3): a batch with this key from a page on `host`. The project's domain that names
   * the host most closely (itself, or a parent of it) is marked verified, then the edge entry drops it from `pending`,
   * so the next page view is stored. A key or host that matches nothing is ignored; a second report changes nothing.
   */
  async verifyFromEdge(key: unknown, host: unknown): Promise<{ verified: string | null }> {
    const k = String(key ?? ""), h = String(host ?? "").trim().toLowerCase().replace(/^www\./, "");
    if (!k || k.length > 100 || !h || h.length > 253 || isDevHost(h)) return { verified: null };
    for (const region of this.open) {
      const p = (await this.pool(region).query<{ id: string; domain: string | null }>("SELECT id, domain FROM project_by_key($1)", [k])).rows[0];
      if (!p) continue;
      const db = this.db(region, p.id);
      const extra = (await db.query<{ id: string; domain: string }>("SELECT id, domain FROM project_domain WHERE project_id = $1", [p.id])).rows;
      const names = (n: string) => h === n || h.endsWith(`.${n}`);
      const best = [...(p.domain ? [{ id: null as string | null, domain: p.domain }] : []), ...extra].filter(d => names(d.domain)).sort((a, b) => b.domain.length - a.domain.length)[0];
      if (!best) return { verified: null };
      const r = best.id
        ? await db.query("UPDATE project_domain SET verified_at = now() WHERE id = $1 AND verified_at IS NULL", [best.id])
        : await db.query("UPDATE project SET verified_at = now() WHERE id = $1 AND verified_at IS NULL", [p.id]);
      // the project list on dash reads it from the global layer: only that the tag was found, no analytics
      if (r.rowCount && !best.id) await this.o.global.query("UPDATE project_registry SET verified_at = now() WHERE project_id = $1 AND verified_at IS NULL", [p.id]);
      if (r.rowCount) {
        await this.found(region, db, p.id, `Tag found on ${best.domain}`);
        // read the site's CSP now that the tag is on it (A21: at connect, then daily)
        await db.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'tag_check', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId: p.id }), `tag_check:${p.id}`]);
      }
      return { verified: best.domain };
    }
    return { verified: null };
  }

  /**
   * The edge saw an app's first release batch: a batch with this key whose app context names `platform` and `appId`.
   * The registered app is marked verified and the project is live, like a verified domain; a second report changes
   * nothing, and an app that isn't registered is ignored.
   */
  async verifyApp(key: unknown, platform: unknown, appId: unknown): Promise<{ verified: string | null }> {
    const k = String(key ?? "");
    if (!k || k.length > 100 || !APP_PLATFORMS.includes(platform as never) || typeof appId !== "string" || !APP_ID.test(appId)) return { verified: null };
    for (const region of this.open) {
      const p = (await this.pool(region).query<{ id: string }>("SELECT id FROM project_by_key($1)", [k])).rows[0];
      if (!p) continue;
      const db = this.db(region, p.id);
      const app = (await db.query<{ id: string; app_id: string }>("SELECT id, app_id FROM project_app WHERE project_id = $1 AND platform = $2 AND lower(app_id) = lower($3)", [p.id, platform, appId])).rows[0];
      if (!app) return { verified: null };
      const r = await db.query("UPDATE project_app SET verified_at = now() WHERE id = $1 AND verified_at IS NULL", [app.id]);
      if (r.rowCount) {
        await this.found(region, db, p.id, `App found: ${platform} ${app.app_id}`);
      }
      return { verified: app.app_id };
    }
    return { verified: null };
  }

  /** Tracking: the time zone, the currency and the platform hint. A new time zone queues the recount of every kept day. */
  async update(memberId: string, projectId: string, input: { tz?: unknown; currency?: unknown; platform?: unknown }) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const sets: string[] = [], args: unknown[] = [projectId];
    if (input.tz !== undefined) { args.push(validTz(input.tz)); sets.push(`tz = $${args.length}`); }
    if (input.currency !== undefined) { args.push(validCurrency(input.currency)); sets.push(`currency = $${args.length}`); }
    if (input.platform !== undefined) {
      args.push(input.platform === null ? null : /^[a-z0-9-]{1,30}$/.test(String(input.platform)) ? input.platform : no(400, "Unknown platform."));
      sets.push(`platform = $${args.length}`);
    }
    if (sets.length) {
      await this.db(a.region, projectId).query(`UPDATE project SET ${sets.join(", ")} WHERE id = $1`, args);
      if (input.tz !== undefined) {
        await this.syncEdge(a.region, projectId);
        // every kept day is cut at the new midnight: the worker counts them again (§7.4)
        await this.db(a.region, projectId).query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'rebuild_project', $2, $3) ON CONFLICT DO NOTHING",
          [uuidv7(), JSON.stringify({ projectId }), `rebuild:${projectId}`]);
      }
    }
    return this.get(memberId, projectId);
  }

  /**
   * Tags (vendor tags): which standard vendor tags the nextanalytica tag loads, by id only, and whether they wait for
   * the visitor's yes. Owners and admins, as Tracking. An id is checked against its vendor's format; "" or null takes
   * that vendor off. The edge entry follows at once; pages pick it up within minutes (the config's cache).
   */
  async setTags(memberId: string, projectId: string, input: { wait?: unknown; ga?: unknown; aw?: unknown; fb?: unknown }) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const db = this.db(a.region, projectId);
    const now = (await db.query<{ vendor_tags: VendorTags | null }>("SELECT vendor_tags FROM project WHERE id = $1", [projectId])).rows[0]?.vendor_tags ?? {};
    const next: VendorTags = { w: now.w !== false };
    if (input.wait !== undefined) next.w = input.wait === false ? false : input.wait === true ? true : no(400, "Choose whether the tags wait for the visitor's yes.");
    for (const [k, name, example] of VENDORS) {
      const v = input[k] === undefined ? now[k] : input[k] === null ? "" : typeof input[k] === "string" ? input[k].trim() : no(400, `${name}: enter its ID.`);
      if (v && !VENDOR_IDS[k].test(v)) no(400, `That isn't a ${name} ID. It looks like ${example}.`);
      if (v) next[k] = v;
    }
    await db.query("UPDATE project SET vendor_tags = $2, vendor_tags_at = now() WHERE id = $1", [projectId, JSON.stringify(next)]);
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  async addDomain(memberId: string, projectId: string, input: unknown) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const host = pastedHost(input);
    if (host && isDevHost(host)) no(400, `${host} is a development address: it needs no domain.`);
    const domain = normalizeDomain(input);
    if (domain === a.domain) no(409, `${domain} is this project's main domain already.`);
    if (!a.domain) { // a project made by name: its first domain is the main one, and waits for the tag like any other
      await this.db(a.region, projectId).query("UPDATE project SET domain = $2 WHERE id = $1", [projectId, domain]);
      await this.o.global.query("UPDATE project_registry SET domain = $2 WHERE project_id = $1", [projectId, domain]);
      await this.syncEdge(a.region, projectId);
      return this.get(memberId, projectId);
    }
    const n = Number((await this.db(a.region, projectId).query<{ n: string }>("SELECT count(*) AS n FROM project_domain WHERE project_id = $1", [projectId])).rows[0].n);
    if (n >= 50) no(409, "A project can have up to 50 extra domains.");
    const r = await this.db(a.region, projectId).query("INSERT INTO project_domain (id, project_id, domain) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), projectId, domain]);
    if (!r.rowCount) no(409, `${domain} is on this project already.`);
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  /** Registers a mobile app (iOS or Android, by its id) in the project; it waits for its first release batch. Up to 10. */
  async addApp(memberId: string, projectId: string, input: { platform?: unknown; app_id?: unknown } | undefined) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const platform = APP_PLATFORMS.find(x => x === input?.platform) ?? no(400, "Choose ios or android.");
    const appId = typeof input?.app_id === "string" && APP_ID.test(input.app_id) ? input.app_id : no(400, "The app id is letters, digits, dots, dashes and underscores, up to 200 characters.");
    const db = this.db(a.region, projectId);
    // an app's host in signals is its id in lower case, so ids that differ only by case are one app
    if ((await db.query("SELECT 1 FROM project_app WHERE project_id = $1 AND platform = $2 AND lower(app_id) = lower($3)", [projectId, platform, appId])).rowCount) return this.get(memberId, projectId);
    const n = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM project_app WHERE project_id = $1", [projectId])).rows[0].n);
    if (n >= MAX_APPS) no(409, `A project can have up to ${MAX_APPS} apps.`);
    await db.query("INSERT INTO project_app (id, project_id, platform, app_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [uuidv7(), projectId, platform, appId]);
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  /** The person says the app is in real use: the project is live, whatever the tag has seen (needs Tracking's rights). */
  async goLive(memberId: string, projectId: string) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    await this.db(a.region, projectId).query("UPDATE project SET live_at = now() WHERE id = $1 AND live_at IS NULL", [projectId]);
    await this.o.global.query("UPDATE project_registry SET live_at = now() WHERE project_id = $1 AND live_at IS NULL", [projectId]);
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  /**
   * Setup has seen something: a batch with this key from `host`, from the page's tag (`browser`), the site's server
   * (`server`), our own check or a mobile app (`app`, from a registered app only). It is only noted, apart from the stored events: it never verifies a domain or makes a
   * project live. A key that matches nothing is ignored, and so is a new host past 20 for a project.
   */
  async noteSeen(key: string, host: string, source: "browser" | "server" | "check" | "app", kinds: string[]): Promise<void> {
    const h = host.trim().toLowerCase();
    if (!key || key.length > 100 || !h || h.length > 253) return;
    for (const region of this.open) {
      const p = (await this.pool(region).query<{ id: string }>("SELECT id FROM project_by_key($1)", [key])).rows[0];
      if (!p) continue;
      const db = this.db(region, p.id);
      if (source === "app" && !await this.isAppHost(db, p.id, h)) return; // an app's host is `<platform>.<app id>`, and the app is registered
      // at most 20 distinct hosts a project: a new one past that is ignored, known ones still update
      const known = (await db.query<{ host: string }>("SELECT DISTINCT host FROM setup_seen WHERE project_id = $1", [p.id])).rows;
      if (known.length >= 20 && !known.some(r => r.host === h)) return;
      await db.query(
        `INSERT INTO setup_seen (project_id, host, source, kinds) VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, host, source) DO UPDATE
         SET kinds = ARRAY(SELECT DISTINCT k FROM unnest(setup_seen.kinds || EXCLUDED.kinds) k ORDER BY k), last_seen_at = now()`,
        [p.id, h, source, kinds]);
      return;
    }
  }

  /** Whether `host` (lower case) is `<platform>.<app id>` of an app registered in the project. */
  private async isAppHost(db: Db, projectId: string, host: string): Promise<boolean> {
    return (await db.query("SELECT 1 FROM project_app WHERE project_id = $1 AND platform || '.' || lower(app_id) = $2", [projectId, host])).rowCount! > 0;
  }

  /**
   * A development host's signals (errors, failing requests, statuses, vitals): counted per (host, path, kind, text),
   * at most 200 rows a project, the oldest by last_seen_at going first; the worker drops what is older than 48 hours.
   * A real host's signals are refused here too, so only a development address, or a registered app's host
   * (`<platform>.<app id>`, with `app`), ever lands in this table.
   */
  async noteSignals(key: string, host: string, signals: DevSignal[], app = false): Promise<void> {
    const nul = (t: string) => t.replace(/\u0000/g, ""); // Postgres text can't hold a NUL
    const h = nul(host).trim().toLowerCase();
    if (!key || key.length > 100 || !h || h.length > 253 || (!app && !isDevHost(h)) || !signals.length) return;
    // the same signal twice in a batch counts twice, in one row
    const merged = new Map<string, DevSignal & { n: number }>();
    for (const s of signals) {
      const c = { path: nul(s.path), kind: s.kind, text: nul(s.text) };
      const k = JSON.stringify([c.path, c.kind, c.text]);
      merged.set(k, { ...c, n: (merged.get(k)?.n ?? 0) + 1 });
    }
    const all = [...merged.values()];
    for (const region of this.open) {
      const p = (await this.pool(region).query<{ id: string }>("SELECT id FROM project_by_key($1)", [key])).rows[0];
      if (!p) continue;
      if (app && !await this.isAppHost(this.db(region, p.id), p.id, h)) return; // an app's signals: only from a registered app
      // one transaction: a batch is kept whole or not at all, with the trim to 200 rows inside it
      await this.db(region, p.id).tx(async db => {
        await db.query(
          `INSERT INTO dev_signal (project_id, host, path, kind, text, count)
           SELECT $1, $2, path, kind, text, n FROM unnest($3::text[], $4::text[], $5::text[], $6::int[]) AS t(path, kind, text, n)
           ON CONFLICT (project_id, host, path, kind, text)
           DO UPDATE SET count = LEAST(dev_signal.count::bigint + EXCLUDED.count, 2147483647), last_seen_at = now()`,
          [p.id, h, all.map(x => x.path), all.map(x => x.kind), all.map(x => x.text), all.map(x => x.n)]);
        await db.query(
          `DELETE FROM dev_signal WHERE project_id = $1 AND (host, path, kind, text) IN
             (SELECT host, path, kind, text FROM dev_signal WHERE project_id = $1 ORDER BY last_seen_at DESC, first_seen_at DESC OFFSET 200)`, [p.id]);
      });
      return;
    }
  }

  /** The agent deployed: a marker at `at` (default now), labeled `release` or not. Needs Tracking's rights. */
  async markRelease(memberId: string, projectId: string, o: { release?: string; at?: string }): Promise<{ id: string; release: string | null; at: string }> {
    const a = await this.need(memberId, projectId, "edit_tracking");
    if (o.release !== undefined && typeof o.release !== "string") no(400, "A release label is text.");
    const release = o.release?.trim() || null;
    if (release !== null && !RELEASE_LABEL.test(release)) no(400, "A release label is up to 80 characters: letters, digits and . _ : + / @ -, such as a commit or v1.4.0, not starting with marker:.");
    let at = new Date();
    if (o.at !== undefined) {
      const t = typeof o.at === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(o.at) ? Date.parse(o.at) : NaN;
      if (Number.isNaN(t)) no(400, "`at` is an ISO time, such as 2026-11-18T09:30:00Z.");
      if (t > Date.now() + 60_000) no(400, "`at` can't be in the future.");
      at = new Date(Math.min(t, Date.now()));
    }
    const id = uuidv7();
    await this.db(a.region, projectId).query("INSERT INTO release_marker (id, project_id, release, at, created_by) VALUES ($1, $2, $3, $4, $5)", [id, projectId, release, at, memberId]);
    return { id, release, at: at.toISOString() };
  }

  async removeDomain(memberId: string, projectId: string, domainId: string) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const r = await this.db(a.region, projectId).query("DELETE FROM project_domain WHERE id = $1 AND project_id = $2", [domainId, projectId]);
    if (!r.rowCount) no(404, "No such domain on this project.");
    await this.syncEdge(a.region, projectId);
    return this.get(memberId, projectId);
  }

  /** A new tag key: the old one stops counting at once, so the site needs the new line. */
  async rotateToken(memberId: string, projectId: string) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const db = this.db(a.region, projectId);
    const old = (await db.query<{ pixel_key: string }>("SELECT pixel_key FROM project WHERE id = $1", [projectId])).rows[0].pixel_key;
    await db.query("UPDATE project SET pixel_key = $2 WHERE id = $1", [projectId, newPixelKey()]);
    await this.syncEdge(a.region, projectId);
    await this.o.edge.remove(old);
    const sk = (await db.query<{ server_key_hash: string | null; pixel_key: string }>("SELECT server_key_hash, pixel_key FROM project WHERE id = $1", [projectId])).rows[0];
    if (sk?.server_key_hash) await this.o.edge.putServerKey(sk.server_key_hash, sk.pixel_key); // the server key follows the new token
    return this.get(memberId, projectId);
  }

  /**
   * A server key (E4.1): a secret for the site's own servers to send events to `POST https://t.nextanalytica.app/s`.
   * Shown once; only its hash is kept here and at the edge. A new one replaces the old at once, so with a key already
   * made it asks first: without `replace` it refuses and leaves the old one working.
   */
  async newServerKey(memberId: string, projectId: string, o: { replace?: boolean } = {}) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const db = this.db(a.region, projectId);
    const p = (await db.query<{ pixel_key: string; server_key_hash: string | null }>("SELECT pixel_key, server_key_hash FROM project WHERE id = $1", [projectId])).rows[0]!;
    if (p.server_key_hash && !o.replace) no(409, "This project has a server key already. A new one stops the old one at once, so its server would stop sending: ask the person first.");
    const key = `nask_${randomBytes(24).toString("base64url")}`, hash = sha256(key);
    await this.o.edge.putServerKey(hash, p.pixel_key);
    await db.query("UPDATE project SET server_key_hash = $2, server_key_at = now() WHERE id = $1", [projectId, hash]);
    if (p.server_key_hash) await this.o.edge.removeServerKey(p.server_key_hash);
    return { key, project: await this.get(memberId, projectId) };
  }

  async removeServerKey(memberId: string, projectId: string) {
    const a = await this.need(memberId, projectId, "edit_tracking");
    const db = this.db(a.region, projectId);
    const h = (await db.query<{ server_key_hash: string | null }>("SELECT server_key_hash FROM project WHERE id = $1", [projectId])).rows[0]?.server_key_hash;
    await db.query("UPDATE project SET server_key_hash = NULL, server_key_at = NULL WHERE id = $1", [projectId]);
    if (h) await this.o.edge.removeServerKey(h);
    return this.get(memberId, projectId);
  }

  /**
   * Delete a project (owner only, confirmed by typing its domain): access ends and the tag stops counting at once; the
   * data goes within 30 days (the retention job finds the project by `deleted_at`).
   */
  async remove(memberId: string, projectId: string, confirm: unknown) {
    const a = await this.need(memberId, projectId, "delete_project");
    const label = a.domain ?? a.name;
    if (String(confirm ?? "").trim().toLowerCase() !== label.toLowerCase()) no(400, `Type ${label} to delete this project.`);
    const db = this.db(a.region, projectId);
    const { pixel_key: key, server_key_hash: sk } = (await db.query<{ pixel_key: string; server_key_hash: string | null }>("SELECT pixel_key, server_key_hash FROM project WHERE id = $1", [projectId])).rows[0] ?? { pixel_key: undefined, server_key_hash: null };
    await scoped(this.o.global, projectId).tx(async g => {
      await g.query("DELETE FROM invite WHERE project_id = $1", [projectId]);
      await g.query("DELETE FROM project_role WHERE project_id = $1", [projectId]);
      await g.query("DELETE FROM project_registry WHERE project_id = $1", [projectId]);
    });
    await db.query("UPDATE project SET deleted_at = now(), pixel_key = 'deleted_' || id WHERE id = $1", [projectId]);
    if (key) await this.o.edge.remove(key);
    if (sk) await this.o.edge.removeServerKey(sk);
  }

  // ---- people (Access)

  async people(memberId: string, projectId: string) {
    await this.access(memberId, projectId);
    const people = (await scoped(this.o.global, projectId).query<{ member_id: string; email: string; name: string | null; role: Role; since: Date }>(
      `SELECT pr.member_id, m.email, m.name, pr.role, pr.since FROM project_role pr JOIN member m ON m.id = pr.member_id
       WHERE pr.project_id = $1 ORDER BY CASE pr.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.email`, [projectId])).rows;
    const invites = (await this.o.global.query<{ id: string; email: string; role: Role; expires_at: Date }>(
      "SELECT id, email, role, expires_at FROM invite WHERE project_id = $1 AND accepted_at IS NULL ORDER BY email", [projectId])).rows;
    return {
      people: people.map(p => ({ memberId: p.member_id, email: p.email, name: p.name, role: p.role, since: p.since.toISOString(), me: p.member_id === memberId })),
      invites: invites.map(i => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expires_at.toISOString(), expired: i.expires_at < new Date() })),
    };
  }

  /** Invite by email with a role; inviting the same address again sends a fresh link and replaces the old one. */
  async invite(memberId: string, projectId: string, input: { email?: unknown; role?: unknown }, inviterEmail: string) {
    const a = await this.need(memberId, projectId, "manage_people");
    const email = String(input.email ?? "").trim().toLowerCase();
    // the self-host smoke test's reserved member signs in with no link and no invite
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254 || email === SMOKE_EMAIL) no(400, "That doesn't look like an email address.");
    const role = (GRANTABLE as readonly unknown[]).includes(input.role) ? (input.role as Role) : no(400, "Invite as an admin or a member.");
    const on = await scoped(this.o.global, projectId).query("SELECT 1 FROM project_role pr JOIN member m ON m.id = pr.member_id WHERE pr.project_id = $1 AND m.email = $2", [projectId, email]);
    if (on.rowCount) no(409, `${email} is on this project already.`);
    const box = sha256(mailbox(email)), token = secret("nai"), id = uuidv7();
    await this.o.global.query("DELETE FROM invite_sent WHERE sent_at < now() - interval '1 hour'");
    const g = await this.o.global.connect();
    try {
      await g.query("BEGIN");
      // one invite at a time per sender and per mailbox (always in this order), so concurrent ones can't all pass the count
      await g.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`invite_sent sender ${memberId}`]);
      await g.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`invite_sent mailbox ${box}`]);
      const n = (await g.query<{ mine: number; theirs: number }>(
        `SELECT count(*) FILTER (WHERE sender_id = $1)::int AS mine, count(*) FILTER (WHERE mailbox_hash = $2)::int AS theirs
         FROM invite_sent WHERE (sender_id = $1 OR mailbox_hash = $2) AND sent_at > now() - interval '1 hour'`, [memberId, box])).rows[0]!;
      if (n.mine >= INVITES_PER_HOUR) no(429, "You've sent a lot of invites in the last hour. Try again later.");
      if (n.theirs >= INVITES_PER_ADDRESS_HOUR) no(429, `${email} has had several invites in the last hour. Try again later.`);
      await g.query("DELETE FROM invite WHERE project_id = $1 AND email = $2 AND accepted_at IS NULL", [projectId, email]);
      await g.query(
        "INSERT INTO invite (id, project_id, email, role, invited_by, expires_at, token_hash) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [id, projectId, email, role, memberId, new Date(Date.now() + INVITE_DAYS * 86_400_000), sha256(token)]);
      await g.query("INSERT INTO invite_sent (sender_id, mailbox_hash) VALUES ($1, $2)", [memberId, box]);
      await g.query("COMMIT");
    } catch (e) { await g.query("ROLLBACK"); throw e; } finally { g.release(); }
    const url = new URL("/api/invites/accept", this.o.hosts?.app ?? this.o.publicUrl); // accepted on dash
    url.searchParams.set("t", token);
    await this.o.mailer.send(email, `Join ${a.domain ?? a.name} on nextanalytica`,
      `${inviterEmail} invited you to the analytics of ${a.domain ?? a.name} on nextanalytica, as ${role === "admin" ? "an admin" : "a member"}.\nJoin: ${url.href}\nThe link signs you in and works for ${INVITE_DAYS} days.`);
    return { id };
  }

  async resendInvite(memberId: string, projectId: string, inviteId: string, inviterEmail: string) {
    await this.need(memberId, projectId, "manage_people");
    const i = (await this.o.global.query<{ email: string; role: Role }>("SELECT email, role FROM invite WHERE id = $1 AND project_id = $2 AND accepted_at IS NULL", [inviteId, projectId])).rows[0]
      ?? no(404, "No such invite.");
    return this.invite(memberId, projectId, i, inviterEmail);
  }

  async cancelInvite(memberId: string, projectId: string, inviteId: string) {
    await this.need(memberId, projectId, "manage_people");
    const r = await this.o.global.query("DELETE FROM invite WHERE id = $1 AND project_id = $2 AND accepted_at IS NULL", [inviteId, projectId]);
    if (!r.rowCount) no(404, "No such invite.");
  }

  /**
   * An invite link: who it is for, and the project they join. Used once, and only while the person who sent it may still
   * invite there: removing or demoting them cancels their invites, and this check covers a role changed any other way.
   */
  /** An invite that still works, for the page before its button: whom it is for, which project and role. Spends nothing. */
  async peekInvite(token: string): Promise<{ email: string; label: string; role: Role } | undefined> {
    return (await this.o.global.query<{ email: string; label: string; role: Role }>(
      `SELECT i.email, coalesce(r.domain, r.name) AS label, i.role FROM invite i JOIN project_registry r USING (project_id)
       WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.expires_at > now() AND na_role_of(i.project_id, i.invited_by) = ANY($2)`,
      [sha256(token), INVITERS])).rows[0];
  }

  async acceptInvite(token: string, memberFor: (email: string) => Promise<string>): Promise<{ memberId: string; projectId: string } | undefined> {
    const g = await this.o.global.connect();
    try {
      await g.query("BEGIN");
      const i = (await g.query<{ id: string; project_id: string; email: string; role: Role }>(
        `UPDATE invite SET accepted_at = now() WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > now()
         AND project_id IN (SELECT project_id FROM project_registry) AND na_role_of(invite.project_id, invite.invited_by) = ANY($2)
         AND lower(email) <> $3
         RETURNING id, project_id, email, role`, [sha256(token), INVITERS, SMOKE_EMAIL])).rows[0];
      if (!i) { await g.query("ROLLBACK"); return undefined; }
      const memberId = await memberFor(i.email);
      await scopeTo(g, [i.project_id]); // the invite is spent: its project is this transaction's (global 0029)
      await g.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [i.project_id, memberId, i.role]);
      await g.query("COMMIT");
      return { memberId, projectId: i.project_id };
    } catch (e) { await g.query("ROLLBACK"); throw e; } finally { g.release(); }
  }

  private async roleOf(projectId: string, memberId: string) {
    return (await scoped(this.o.global, projectId).query<{ role: Role }>("SELECT role FROM project_role WHERE project_id = $1 AND member_id = $2", [projectId, memberId])).rows[0]?.role
      ?? no(404, "That person is not on this project.");
  }

  async changeRole(memberId: string, projectId: string, targetId: string, role: unknown) {
    const a = await this.access(memberId, projectId);
    const target = await this.roleOf(projectId, targetId);
    if (!canManagePerson(a.role, target, targetId === memberId, "role")) no(403, target === "owner" ? "The owner's role changes only when they make someone else the owner." : "Only the project's owners and admins can change roles.");
    if (!(GRANTABLE as readonly unknown[]).includes(role)) no(400, "A role is admin or member; to make someone the owner, use Make owner.");
    await scoped(this.o.global, projectId).query("UPDATE project_role SET role = $3 WHERE project_id = $1 AND member_id = $2", [projectId, targetId, role]);
    // someone who may no longer invite: the invites they sent go too, or one could bring them back as an admin
    if (!can(role as Role, "manage_people")) await this.cancelInvitesFrom(projectId, targetId);
    return this.people(memberId, projectId);
  }

  private async cancelInvitesFrom(projectId: string, senderId: string) {
    await this.o.global.query("DELETE FROM invite WHERE project_id = $1 AND invited_by = $2 AND accepted_at IS NULL", [projectId, senderId]);
  }

  /**
   * Remove someone from Access, or leave. Their role goes at once, so their agent's next call to this project is refused
   * (the MCP server checks the role on every call), and so do the invites they sent that nobody has used. In the region
   * their skills switched on, schedules, runner consent and runner go too (§12); their own instructions and notes stay
   * with the team's history.
   */
  async removePerson(memberId: string, projectId: string, targetId: string) {
    const a = await this.access(memberId, projectId);
    const target = await this.roleOf(projectId, targetId);
    const self = targetId === memberId;
    if (!canManagePerson(a.role, target, self, "remove")) no(403, target === "owner" ? (self ? "Make someone else the owner before you leave." : "The owner can't be removed.") : "Only the project's owners and admins can remove people.");
    await scoped(this.o.global, projectId).query("DELETE FROM project_role WHERE project_id = $1 AND member_id = $2", [projectId, targetId]);
    await this.cancelInvitesFrom(projectId, targetId);
    const db = this.db(a.region, projectId);
    for (const t of ["skill_schedule", "skill_on", "runner_consent", "runner"])
      await db.query(`DELETE FROM ${t} WHERE project_id = $1 AND member_id = $2`, [projectId, targetId]);
  }

  /** Make someone else the owner (owner only, confirmed by typing the domain): in one transaction, the old owner becomes an admin. */
  async transfer(memberId: string, projectId: string, targetId: string, confirm: unknown) {
    const a = await this.need(memberId, projectId, "transfer_ownership");
    if (targetId === memberId) no(400, "You are the owner already.");
    await this.roleOf(projectId, targetId);
    const label = a.domain ?? a.name;
    if (String(confirm ?? "").trim().toLowerCase() !== label.toLowerCase()) no(400, `Type ${label} to make them the owner.`);
    await scoped(this.o.global, projectId).tx(async g => {
      await g.query("UPDATE project_role SET role = 'admin' WHERE project_id = $1 AND member_id = $2", [projectId, memberId]);
      await g.query("UPDATE project_role SET role = 'owner' WHERE project_id = $1 AND member_id = $2", [projectId, targetId]);
    });
    return this.people(memberId, projectId);
  }
}
