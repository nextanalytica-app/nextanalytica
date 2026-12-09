/**
 * Sources in the App API (BACKLOG E8.1, E8.7; §4 Sync workers; prototype `srcBody`, `srcStage`): an owner or admin
 * signs in with the vendor once for the project, read-only. The sign-in is sealed in the secrets store at once; only
 * the worker's `sync` role opens it, for one sync. Disconnecting unlinks it at once and queues the deletion of the
 * sign-in and of every row we copied (`source_purge`, the `retention` role).
 *
 * Each vendor's sign-in is an OAuth app of ours, set in the environment (GOOGLE_OAUTH_CLIENT_ID and _SECRET). A source
 * whose app isn't set is listed, not offered. Bing connects with the person's own key (KEY_CHECKS). The build's entry may
 * add kinds of its own, with their sign-in apps, scopes, key checks and key shapes.
 */
import { randomBytes } from "node:crypto";
import { sha256 } from "@nextanalytica/auth";
import { can } from "@nextanalytica/core/policy";
import { IN_CLOUD_HOW } from "@nextanalytica/core/cloud";
import { CLOUD_SOURCES, SOURCE_CATEGORIES, SOURCE_RECOMMENDED, SOURCES, sourceByKind, sourceReads, type CatalogSource } from "@nextanalytica/core/sources";
import { uuidv7 } from "@nextanalytica/db/ids";
import { asMember } from "@nextanalytica/db/scope";
import { putSecret } from "@nextanalytica/db/secrets";
import { scrubText } from "@nextanalytica/platform/logger";
import { publicFetch } from "@nextanalytica/platform/publicfetch";
import { NO_SOURCE_KINDS, type ApiSourceKinds } from "./ee.ts";
import { no, type Projects } from "./projects.ts";

const SIGNIN_TTL_MS = 10 * 60_000;
type Env = Record<string, string | undefined>;

/** A vendor's OAuth app: where to send the person, how to trade the code, and which account it signed in to. */
export interface Provider {
  /** `scope`: the kind's own, where the build that implements the kind gives one; else the provider's. */
  authorize(o: { redirectUri: string; state: string; kind: string; scope?: string }): string;
  exchange(o: { code: string; redirectUri: string }, http: typeof fetch): Promise<{ kept: Record<string, unknown>; account: string; accountName?: string | null }>;
}

/** Google's read-only scopes per source. */
const GOOGLE_SCOPES: Record<string, string> = {
  gsc: "https://www.googleapis.com/auth/webmasters.readonly",
  ga4: "https://www.googleapis.com/auth/analytics.readonly",
};

const form = async (http: typeof fetch, url: string, body: Record<string, string>) => {
  const r = await http(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok || j.error) throw new Error(scrubText(String(j.error_description ?? j.error ?? `answered ${r.status}`)));
  return j;
};

/** What a key sign-in keeps besides the key: the address of the person's own server and its database (Odoo), or the shop and its app (Shopify). */
export type KeyExtra = { url?: string; db?: string; shop?: string; client_id?: string };
/**
 * A source that connects with the person's own API key: one call that only answers a working key. It returns what is
 * kept with the key (normalised) and the account to show.
 */
export type KeyCheck = (key: string, http: typeof fetch, extra: KeyExtra) => Promise<{ kept?: KeyExtra; account?: string }>;
export const KEY_CHECKS: Record<string, KeyCheck> = {
  "bing-webmaster": async (key, http) => {
    const r = await http(`https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?${new URLSearchParams({ apikey: key })}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(r.status >= 500 ? "Bing didn't answer. Try again in a minute." : "Bing didn't accept this key. Copy it again from Bing Webmaster Tools: Settings, API access.");
    return {};
  },
};

/** The providers this environment has apps for. */
export function providersFromEnv(env: Env = process.env): Partial<Record<CatalogSource["signIn"], Provider>> {
  const out: Partial<Record<CatalogSource["signIn"], Provider>> = {};
  if (env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET) out.google = {
    authorize: ({ redirectUri, state, kind, scope }) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID!, redirect_uri: redirectUri, response_type: "code", scope: scope ?? GOOGLE_SCOPES[kind] ?? "", state,
      access_type: "offline", prompt: "consent", include_granted_scopes: "false" })}`,
    exchange: async ({ code, redirectUri }, http) => {
      const t = await form(http, "https://oauth2.googleapis.com/token", { code, client_id: env.GOOGLE_OAUTH_CLIENT_ID!, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET!, redirect_uri: redirectUri, grant_type: "authorization_code" });
      if (!t.refresh_token) throw new Error("Google sent no refresh token");
      return { kept: { refresh_token: t.refresh_token }, account: "google" }; // the account (customer, property, site) is chosen on the first sync
    },
  };
  return out;
}

type Candidate = { id: string; name: string; uri: string; match: "exact" | "sub" | "other" };
type Row = { id: string; kind: string; account_id: string; account_name: string | null; status: string; choice: string | null; candidates: Candidate[] | null; last_success_at: Date | null; last_error: string | null; h_status: string | null; h_target: string | null; h_reached: string | null };

export class Sources {
  constructor(readonly projects: Projects, readonly o: { master: Buffer; providers?: Partial<Record<CatalogSource["signIn"], Provider>>; http?: typeof fetch; closed?: readonly string[]; kinds?: ApiSourceKinds }) {}
  private get kinds() { return this.o.kinds ?? NO_SOURCE_KINDS; }
  /** The cloud's rows are implemented only where ee/ says so; every other row is the open code's. */
  private implemented(x: CatalogSource) { return !CLOUD_SOURCES.includes(x.kind) || this.kinds.kinds.includes(x.kind); }
  /** Open: its vendor's sign-in app (or key check) is there, and the build's settings don't keep the kind closed (`closed`). */
  private open(x: CatalogSource) { return this.implemented(x) && (x.signIn === "key" ? !!this.keyChecks[x.kind] : !!this.providers[x.signIn]) && !this.closed.includes(x.kind); }
  // the entry's key checks win over core's; the constructor's providers win over the entry's (main.ts hands core's
  // Google, tests hand stand-ins)
  private get providers(): Partial<Record<CatalogSource["signIn"], Provider>> { return { ...this.kinds.providers, ...this.o.providers }; }
  private get keyChecks(): Record<string, KeyCheck> { return { ...KEY_CHECKS, ...this.kinds.keyChecks }; }
  private get closed() { return this.o.closed ?? this.kinds.closed; }
  private get redirectUri() { return new URL("/api/sources/callback", this.projects.o.publicUrl).href; }

  private async at(memberId: string, projectId: string, manage = false) {
    const a = await this.projects.access(memberId, projectId);
    if (manage && !can(a.role, "manage_sources")) no(403, "Only the project's owners and admins can connect or disconnect sources.");
    return { a, db: this.projects.db(a.region, projectId) };
  }

  /** The Sources window: the catalogue (the v1 sources, then the ones not open yet), what's connected here and how its syncs go. */
  async list(memberId: string, projectId: string) {
    const { a, db } = await this.at(memberId, projectId);
    const rows = (await db.query<Row>(
      `SELECT s.id, s.kind, s.account_id, s.account_name, s.status, s.choice, s.candidates, y.last_success_at, y.last_error, s.history_status AS h_status, to_char(s.history_target, 'YYYY-MM-DD') AS h_target, to_char(s.history_reached, 'YYYY-MM-DD') AS h_reached
       FROM source s LEFT JOIN source_sync y ON y.source_id = s.id WHERE s.project_id = $1 AND s.status <> 'disconnected' ORDER BY s.connected_at`, [projectId])).rows;
    return {
      canConnect: can(a.role, "manage_sources"), recommended: SOURCE_RECOMMENDED, categories: SOURCE_CATEGORIES,
      sources: SOURCES.map(x => {
        const c = rows.find(r => r.kind === x.kind);
        return {
          kind: x.kind, name: x.name, cat: x.cat, desc: x.desc, site: x.site, signIn: x.signIn, reads: sourceReads(x), keyHelp: x.keyHelp ?? null, keyLabel: x.keyLabel ?? null, keyFields: x.keyFields ?? [],
          available: this.open(x),
          ...(this.implemented(x) ? {} : { cloud: true as const }),
          // `choose`: the account has several matching properties (or none): the person picks one; `candidates` also serve Change
          connected: c ? { sourceId: c.id, account: c.account_name, status: c.status === "error" ? "error" : c.status === "choose" ? "choose" : "connected",
            lastSync: c.last_success_at?.toISOString() ?? null, error: c.last_error, choice: c.choice, candidates: c.candidates ?? [],
            // GA4 and Search Console import their history (no state yet is pending); `from` is the oldest day asked for, `reached` the oldest day imported so far; the other sources have none
            history: x.kind === "ga4" || x.kind === "gsc" ? { status: c.h_status ?? "pending", from: c.h_target, reached: c.h_reached } : null } : null,
        };
      }),
    };
  }

  /** Connect: the vendor's sign-in address, with a state kept ten minutes for the way back. */
  async connect(memberId: string, projectId: string, kind: string) {
    const { db } = await this.at(memberId, projectId, true);
    const x = sourceByKind(kind) ?? no(404, "No such source.");
    const p = (this.open(x) && this.providers[x.signIn]) || no(409, this.implemented(x) ? `Connecting ${x.name} isn't open yet.` : IN_CLOUD_HOW);
    await this.kinds.before(db, projectId, x); // ad and revenue sources are Business (billing design 2026-11-30)
    const state = randomBytes(24).toString("base64url");
    const g = asMember(this.projects.o.global, memberId); // the member's own sign-in (global 0027)
    await g.query("DELETE FROM source_signin WHERE created_at < now() - interval '10 minutes'");
    await g.query("INSERT INTO source_signin (state_hash, project_id, kind, member_id) VALUES ($1, $2, $3, $4)", [sha256(state), projectId, kind, memberId]);
    return { url: p.authorize({ redirectUri: this.redirectUri, state, kind, scope: this.kinds.scopes[kind] }) };
  }

  /**
   * Connect with the person's own API key (Bing Webmaster Tools): checked with the vendor at once, then sealed in the
   * secrets store like a sign-in; never shown again, never sent to a model or a browser. A new key replaces the old one.
   */
  async connectKey(memberId: string, projectId: string, kind: string, key: unknown, extra: { url?: unknown; db?: unknown; shop?: unknown; client_id?: unknown } = {}) {
    const { db } = await this.at(memberId, projectId, true);
    const x = sourceByKind(kind) ?? no(404, "No such source.");
    const check = x.signIn === "key" && this.implemented(x) ? this.keyChecks[kind] : undefined;
    if (!check) no(409, this.implemented(x) ? `${x.name} doesn't connect with a key.` : IN_CLOUD_HOW);
    await this.kinds.before(db, projectId, x, "key");
    const k = String(key ?? "").trim();
    const bad = this.kinds.keyShape?.[kind] ? this.kinds.keyShape[kind]!(k) : /^[A-Za-z0-9_-]{16,256}$/.test(k) ? null : "That doesn't look like an API key. Copy it again.";
    if (bad) no(400, bad);
    // a key for the person's own server (Odoo) goes through the fenced fetch: never to a private address
    let got: { kept?: KeyExtra; account?: string } = {};
    try { got = await check!(k, this.o.http ?? (x.keyFields ? publicFetch : fetch), { url: typeof extra.url === "string" ? extra.url : undefined, db: typeof extra.db === "string" ? extra.db : undefined,
      shop: typeof extra.shop === "string" ? extra.shop : undefined, client_id: typeof extra.client_id === "string" ? extra.client_id : undefined }); }
    catch (e) { no(400, scrubText((e as Error).message)); }
    const ref = await putSecret(db, projectId, "source_token", JSON.stringify({ api_key: k, ...got.kept }), this.o.master);
    const before = (await db.query<{ secret_ref: string | null; account_name: string | null }>("SELECT secret_ref, account_name FROM source WHERE project_id = $1 AND kind = $2 AND account_id = 'key'", [projectId, kind])).rows[0];
    const sourceId = (await db.query<{ id: string }>(
      `INSERT INTO source (id, project_id, kind, account_id, account_name, status, secret_ref, connected_by) VALUES ($1, $2, $3, 'key', $6, 'connected', $4, $5)
       ON CONFLICT (project_id, kind, account_id) DO UPDATE SET status = 'connected', secret_ref = EXCLUDED.secret_ref, connected_by = EXCLUDED.connected_by, connected_at = now(),
         account_name = coalesce(EXCLUDED.account_name, source.account_name)
       RETURNING id`, [uuidv7(), projectId, kind, ref, memberId, got.account ?? null])).rows[0]!.id;
    if (before?.secret_ref) await db.query("INSERT INTO job (id, kind, payload) VALUES ($1, 'source_purge', $2)", [uuidv7(), JSON.stringify({ projectId, secretRef: before.secret_ref })]);
    await this.kinds.afterKey?.(db, { projectId, sourceId, kind, before, account: got.account });
    await db.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_sync', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId, sourceId }), `source_sync:${sourceId}`]);
    return { sourceId };
  }

  /** The vendor sent the person back: the state is ours, unused, recent, and this is the person who started. */
  async callback(memberId: string | null, code: unknown, state: unknown, error?: unknown): Promise<{ projectId: string; kind: string; ok: boolean }> {
    // only the member who started it finds it (global 0027): another browser can't finish it, or spend it
    const s = memberId ? (await asMember(this.projects.o.global, memberId).query<{ project_id: string; kind: string; member_id: string; created_at: Date }>(
      "DELETE FROM source_signin WHERE state_hash = $1 RETURNING project_id, kind, member_id, created_at", [sha256(String(state ?? ""))])).rows[0] : undefined;
    if (!s || Date.now() - s.created_at.getTime() > SIGNIN_TTL_MS) no(400, "This sign-in expired, or someone else started it. Connect again from the project, signed in as yourself.");
    if (s!.member_id !== memberId) no(403, "Finish connecting in the browser where you started, signed in as yourself.");
    const { db } = await this.at(memberId!, s!.project_id, true);
    if (error || !code) return { projectId: s!.project_id, kind: s!.kind, ok: false };
    const x = sourceByKind(s!.kind)!;
    // a sign-in started under a build that implemented the kind, back in one that doesn't: failed, and no vendor is asked
    if (!this.implemented(x)) return { projectId: s!.project_id, kind: s!.kind, ok: false };
    const p = this.providers[x.signIn]!;
    try {
      const got = await p.exchange({ code: String(code), redirectUri: this.redirectUri }, this.o.http ?? fetch);
      await this.kinds.before(db, s!.project_id, x, got.account); // now the account is known; a refusal stores nothing (the answer has no place for its sentence: the log has it)
      const ref = await putSecret(db, s!.project_id, "source_token", JSON.stringify(got.kept), this.o.master);
      // signing in again to the same account replaces its sign-in; the old one is deleted
      const before = (await db.query<{ secret_ref: string | null }>("SELECT secret_ref FROM source WHERE project_id = $1 AND kind = $2 AND account_id = $3", [s!.project_id, s!.kind, got.account])).rows[0];
      const sourceId = (await db.query<{ id: string }>(
        `INSERT INTO source (id, project_id, kind, account_id, account_name, status, secret_ref, connected_by) VALUES ($1, $2, $3, $4, $5, 'connected', $6, $7)
         ON CONFLICT (project_id, kind, account_id) DO UPDATE SET status = 'connected', secret_ref = EXCLUDED.secret_ref, connected_by = EXCLUDED.connected_by, connected_at = now()
         RETURNING id`, [uuidv7(), s!.project_id, s!.kind, got.account, got.accountName ?? null, ref, memberId])).rows[0]!.id;
      if (before?.secret_ref) await db.query("INSERT INTO job (id, kind, payload) VALUES ($1, 'source_purge', $2)", [uuidv7(), JSON.stringify({ projectId: s!.project_id, secretRef: before.secret_ref })]);
      await db.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_sync', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId: s!.project_id, sourceId }), `source_sync:${sourceId}`]);
      return { projectId: s!.project_id, kind: s!.kind, ok: true };
    } catch (e) {
      console.warn(JSON.stringify({ level: "warn", msg: "source sign-in failed", kind: s!.kind, error: scrubText((e as Error).message) }));
      return { projectId: s!.project_id, kind: s!.kind, ok: false };
    }
  }

  /** Disconnect: off at once; the worker deletes the sign-in and every row copied from it. */
  /**
   * Which property, site or account a connected source reads: one of the candidates its last sync found. The source is
   * connected again and synced at once from that one, and its history import goes on; changing it later is the same call.
   */
  async choose(memberId: string, projectId: string, sourceId: string, id: unknown) {
    const { db } = await this.at(memberId, projectId, true);
    if (!/^[0-9a-f-]{36}$/i.test(sourceId)) no(404, "No such source.");
    const s = (await db.query<{ kind: string; status: string; candidates: Candidate[] | null }>("SELECT kind, status, candidates FROM source WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'", [projectId, sourceId])).rows[0] ?? no(404, "No such source.");
    // a kind this build doesn't implement (connected under one that did) is refused as connecting it is: no sync to queue
    const x = sourceByKind(s.kind);
    if (x && !this.implemented(x)) no(409, IN_CLOUD_HOW);
    const pickId = String(id ?? ""), c = (s.candidates ?? []).find(x => x.id === pickId) ?? no(400, "That isn't one this sign-in can read. Pick one from the list.");
    // a source waiting here (or errored) isn't counted: choosing makes it a connected one, as new as a connection
    await this.kinds.beforeChoose(db, projectId, s);
    // another property than the one read so far: it becomes the history's choice (read from the row before this update),
    // so the worker sees the change and purges its rows, also when no history step ran yet (apps/worker/src/sources/history.ts)
    // disconnected since the read above: nothing changes (it keeps its sign-in until the purge, and must not come back with it)
    const set = await db.query(`UPDATE source SET choice = $3, status = 'connected', account_name = $4,
      history_choice = CASE WHEN choice IS NOT NULL AND choice <> $3 THEN choice ELSE history_choice END WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'`, [projectId, sourceId, c.id, c.name.slice(0, 200)]);
    if (!set.rowCount) no(404, "No such source.");
    // GA4's and Search Console's history goes on (a stopped one too), or starts over for another property; a second
    // connection of the kind stays skipped (the worker never imports or purges for it)
    await db.query("UPDATE source SET history_status = CASE WHEN history_status = 'skipped' THEN 'skipped' ELSE 'pending' END, history_error = NULL, history_next_at = NULL WHERE project_id = $1 AND id = $2 AND kind IN ('ga4', 'gsc')", [projectId, sourceId]);
    await db.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_sync', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId, sourceId }), `source_sync:${sourceId}`]);
    return { choice: c.id, account: c.name };
  }

  /** Sync now: after the person added their site in the vendor's app, the next sync finds it and, if it's the one match, reads it. */
  async recheck(memberId: string, projectId: string, sourceId: string) {
    const { db } = await this.at(memberId, projectId, true);
    if (!/^[0-9a-f-]{36}$/i.test(sourceId)) no(404, "No such source.");
    const s = (await db.query<{ kind: string }>("SELECT kind FROM source WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'", [projectId, sourceId])).rows[0] ?? no(404, "No such source.");
    // a kind this build doesn't implement (connected under one that did) is refused as connecting it is: no sync to queue
    const x = sourceByKind(s.kind);
    if (x && !this.implemented(x)) no(409, IN_CLOUD_HOW);
    await db.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_sync', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId, sourceId }), `source_sync:${sourceId}`]);
    return { queued: true };
  }

  async disconnect(memberId: string, projectId: string, sourceId: string) {
    const { db } = await this.at(memberId, projectId, true);
    if (!/^[0-9a-f-]{36}$/i.test(sourceId)) no(404, "No such source.");
    // one transaction: the status and the purge job commit together, or neither does. The row keeps its sign-in's
    // reference until the purge removes both; FOR UPDATE makes a second disconnect wait, then find nothing to do.
    await db.tx(async t => {
      const s = (await t.query<{ kind: string; secret_ref: string | null }>("SELECT kind, secret_ref FROM source WHERE project_id = $1 AND id = $2 AND status <> 'disconnected' FOR UPDATE", [projectId, sourceId])).rows[0] ?? no(404, "No such source.");
      await t.query("UPDATE source SET status = 'disconnected' WHERE project_id = $1 AND id = $2", [projectId, sourceId]);
      await t.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_purge', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId, sourceId, kind: s.kind, secretRef: s.secret_ref }), `source_purge:${sourceId}`]);
    });
  }
}
