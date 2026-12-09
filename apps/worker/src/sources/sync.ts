/**
 * Syncing sources (BACKLOG E8.1, §4 Sync workers): each connected source with an adapter is pulled hourly, and once
 * right after it's connected. The sign-in is opened by the `sync` role for that one sync and held only in memory. Each
 * sync's outcome is kept in `source_sync` (the freshness every answer reports); a refused sign-in marks the source's
 * status `error`, so the Sources window says to connect it again. Errors are scrubbed of tokens.
 *
 * Disconnecting (`source_purge`, the `retention` role) deletes the sealed sign-in and every row we copied from it.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import type { JobQueue } from "@nextanalytica/db/jobs";
import { scoped, type Db } from "@nextanalytica/db/scope";
import { deleteSecret, openSecret, rotateSecret } from "@nextanalytica/db/secrets";
import { SOURCES, sourceByKind } from "@nextanalytica/core/sources";
import { sourceFeature, type Feature, type Usage } from "@nextanalytica/core/features";
import { scrubText } from "@nextanalytica/platform/logger";
import { gsc } from "./gsc.ts";
import { ga4 } from "./ga4.ts";
import { bingWebmaster } from "./bing.ts";
import { publicFetch } from "@nextanalytica/platform/publicfetch";
import { pick, type Candidate } from "./choice.ts";

/** What an adapter is handed for one sync. */
export interface PullContext {
  token: Record<string, unknown>; since: number; http: typeof fetch; day: (d: Date) => string; base?: string;
  /** When this source last synced well (unix seconds), for adapters that read only what changed since (Shopify). */
  lastSuccess?: number;
  /** A token its vendor rotated (the Shopify app's offline token, refreshed): re-sealed in place, same secret. */
  rotateToken?: (value: string) => Promise<void>;
  /** A pull cut short to stay in time: the point it read up to (unix seconds), kept as the source's last success instead of now. */
  setWatermark?: (unix: number) => void;
  /** The project's domain: which Search Console site, GA4 property, ... is this project's; null before it has one. */
  domain: string | null;
  /** Every domain of the project (its own, then the extra ones in Tracking), for matching candidates (choice.ts). */
  domains: string[];
  /** For an adapter with candidates: the one this sync reads (its id and name), chosen as choice.ts says. */
  target?: string; targetName?: string;
  /** A short-lived Google access token from the kept refresh token, held in memory for this sync only. */
  googleAccess: () => Promise<string>;
  /** fetch for a server the customer named (their own Odoo): fenced against private addresses (publicfetch.ts). */
  publicHttp: typeof fetch;
  /** The vendor's account this sync read, shown as "Signed in as". */
  setAccount: (name: string) => void;
  /** The most rows one table may have in one read (the sync's or the history step's): a report stops asking past it. */
  maxRows?: number;
  /** The project's own click ids not yet resolved, by day, from `from` on (day -> gclids), so an ad platform is asked only about visits we have, once; set by the adapter that reads it. */
  gclids?: (fromDay: string) => Promise<Map<string, Set<string>>>;
  /** The click_view days each ad account was already asked about, from `from` on (`<account id>:<day>`), so none is asked twice; set by the adapter that reads it. */
  askedDays?: (fromDay: string) => Promise<Set<string>>;
}
export interface Adapter {
  table: "src_revenue" | "src_search_daily" | "src_bing_daily" | "src_analytics_daily" | "src_analytics_pages_daily" | "src_analytics_geo_daily" | "src_ads_daily" | "src_ads_ad_daily" | "src_gclid_ads" | "src_ads_meta_tags";
  /** What this sign-in can read (sites, properties, accounts), matched to the project's domains; the sync picks one or asks. */
  candidates?(o: PullContext): Promise<Candidate[]>;
  /** Rows in the table's columns; project_id, synced_at, retention_days (and source, where the table has it) are added. */
  pull(o: PullContext): Promise<Record<string, unknown>[]>;
  /** Every table this source writes (the first is `table`), for the purge; just `table` when absent. */
  tables?: string[];
  /** Every table this source fills in a normal sync, each handed to `each` as it's read (so the first is written before the next is asked for); used instead of `pull` when present. An error marked `extra` is of a later table: the earlier ones stay. */
  pullAll?(o: PullContext, each: (t: { table: string; rows: Record<string, unknown>[] }) => Promise<void>): Promise<void>;
  /** More for this kind's pull context, made for each sync: lookups of its own. */
  context?(d: { ch: ClickHouseClient; projectId: string }): Partial<Pick<PullContext, "gclids" | "askedDays">>;
}
/** The sources we can sync today; the others wait for their adapter (their sign-in can still be kept). */
export const ADAPTERS: Partial<Record<string, Adapter>> = { gsc, ga4, "bing-webmaster": bingWebmaster };
/** GA4 and Search Console rows stay while the project exists. 36500 days (100 years): 65535 would overflow ClickHouse's Date in the TTL and delete them. */
export const SOURCE_KEEP_DAYS = 36500;
export const HISTORY_TABLES: ReadonlySet<string> = new Set(["src_analytics_daily", "src_analytics_pages_daily", "src_analytics_geo_daily", "src_search_daily"]);
/** Every table a source kind writes (the adapter's `tables`, else its `table`): what a purge empties. */
export const tablesOf = (kind: string, adapters: Partial<Record<string, Adapter>> = ADAPTERS): string[] => { const a = adapters[kind]; return a ? a.tables ?? [a.table] : []; };
/** The adapters of one sync: the open ones, and the build's own over them. The open map itself when there are none. */
export const adaptersOf = (d: { adapters?: Partial<Record<string, Adapter>> }): Partial<Record<string, Adapter>> => (d.adapters && Object.keys(d.adapters).length ? { ...ADAPTERS, ...d.adapters } : ADAPTERS);
/** Tables with a `source` column (several vendors write there). */
const HAS_SOURCE = new Set(["src_revenue", "src_ads_daily", "src_ads_ad_daily"]);

/** Google's token endpoint: a refresh token for an access token, with our app's credentials. */
export function googleAccess(o: { refresh: string; clientId?: string; secret?: string; http: typeof fetch; url?: string }) {
  let got: { token: string; until: number } | null = null;
  return async () => {
    if (got && got.until > Date.now() + 60_000) return got.token;
    if (!o.clientId || !o.secret) throw new Error("Google sign-in isn't set up on the worker (GOOGLE_OAUTH_CLIENT_ID)");
    const r = await o.http(o.url ?? "https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: o.refresh, client_id: o.clientId, client_secret: o.secret }), signal: AbortSignal.timeout(15_000) });
    const j = await r.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
    if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error === "invalid_grant" ? "Google refused our access: connect it again" : `Google's token endpoint answered ${r.status}`), { auth: j.error === "invalid_grant" });
    got = { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return got.token;
  };
}

/** Every table a source category writes, for the purge of a kind with no adapter in this build. */
const TABLE_OF: Record<string, readonly string[]> = { ads: ["src_ads_daily", "src_ads_ad_daily", "src_gclid_ads", "src_gclid_asked", "src_ads_meta_tags"], search: ["src_search_daily"], analytics: ["src_analytics_daily"], revenue: ["src_revenue"] };

const REPULL_DAYS = 30;

/**
 * One sync's limits. Some servers are the customer's own (Odoo), which choose how slowly and how much they answer, and
 * the region's jobs run one after another: 5 minutes, and at most 500,000 rows a table (Search Console's own most, 20
 * pages of 25,000).
 */
export const SYNC_LIMITS = { ms: 5 * 60_000, rows: 500_000 };

/** A size limit hit (`size`) or a deadline (`deadline`): the error says which, so a caller can ask for less. */
const tooBig = (message: string) => Object.assign(new Error(message), { size: true });
const took = (ms: number) => ms < 120_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minutes`;

/** Every request of one sync cut at its deadline (`cut`), the pull too (`within`), its rows counted; `stop` when it ends. */
export function syncLimit(l = SYNC_LIMITS) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(Object.assign(new Error(`The sync took longer than ${took(l.ms)}: nothing was written`), { deadline: true })), l.ms);
  const late = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(ac.signal.reason), { once: true }));
  late.catch(() => {}); // a sync that never reaches its pull leaves it unread
  return {
    rows: l.rows, ms: l.ms,
    cut: (f: typeof fetch): typeof fetch => ((u: string | URL | Request, init?: RequestInit) => f(u, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal })) as typeof fetch,
    async within<T extends unknown[]>(pull: Promise<T>): Promise<T> {
      const rows = await Promise.race([pull, late]);
      if (rows.length > l.rows) throw tooBig(`It sent more than ${l.rows.toLocaleString("en-US")} rows in one read: nothing was written`);
      return rows;
    },
    stop: () => clearTimeout(timer),
  };
}

const ts = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

/** What of a pull's rows may be written: a source's own redaction leaves rows out or blanks a field. */
export type KeepRows = <T extends { table: string; row: Record<string, unknown> }>(ch: ClickHouseClient, projectId: string, tagged: T[]) => Promise<T[]>;
/** A purge job's payload; a source's own purge may read more of it. */
export type PurgeJob = { projectId: string; sourceId?: string; kind?: string; secretRef?: string | null; [more: string]: unknown };
/** A source's own purge, asked once the old sign-in is gone. An answer ends the purge; null leaves it to the common one. */
export type OwnPurge = (retention: pg.Pool, ch: ClickHouseClient, p: PurgeJob) => Promise<{ rows: number } | null>;

export interface SyncDeps { sync: pg.Pool; ch: ClickHouseClient; master: Buffer; http?: typeof fetch; now?: Date; bases?: Partial<Record<string, string>>;
  /** Our Google app (GOOGLE_OAUTH_CLIENT_ID, _SECRET), for the access tokens of Google sources; `tokenUrl` for tests. */
  google?: { clientId?: string; secret?: string; tokenUrl?: string };
  /** Whether the project may sync this money feature now (billing's entitled(), which starts the trial of a project that never had one, as `workerBilling` does); absent, every source syncs. An ad source's call says its place among the project's ad accounts. */
  gate?: (projectId: string, feature: Feature, usage?: Usage) => Promise<boolean>;
  /** Adapters this build adds to the open ones (ee/'s, from the worker's entry). */
  adapters?: Partial<Record<string, Adapter>>;
  /** What of a pull's rows may be written (the build's own redaction); absent, every row. */
  keep?: KeepRows }

/** What a paused money source says in Sources (billing design 2026-11-30): nothing it synced goes. */
export const PAUSED = "Paused: this project is past its free part or its spending limit for this month. What was synced stays; see Site > Plan to sync again";

const AD_KINDS = SOURCES.filter(x => x.cat === "ads").map(x => x.kind);

type SourceRow = { kind: string; status: string; secret_ref: string | null; account_name: string | null; choice: string | null; tz: string; retention_days: number; domain: string | null };

/** A source's row with its project's settings; none when it's gone or its project is deleted. */
export async function sourceRow(db: Db, projectId: string, sourceId: string): Promise<SourceRow | undefined> {
  return (await db.query<SourceRow>(
    `SELECT s.kind, s.status, s.secret_ref, s.account_name, s.choice, p.tz, p.retention_days, p.domain FROM source s JOIN project p ON p.id = s.project_id
     WHERE s.project_id = $1 AND s.id = $2 AND p.deleted_at IS NULL`, [projectId, sourceId])).rows[0];
}

/** What one pull is handed: the sign-in opened (held in memory only), every request cut at `limit`'s deadline; `account()` is what the pull set as "Signed in as". */
export async function contextFor(d: SyncDeps, db: Db, projectId: string, s: SourceRow, limit: ReturnType<typeof syncLimit>) {
  const now = d.now ?? new Date();
  const token = JSON.parse(await openSecret(db, projectId, s.secret_ref!, d.master)) as Record<string, unknown>;
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: s.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  const http = limit.cut(d.http ?? fetch);
  let account: string | null = null;
  const extra = (await db.query<{ domain: string }>("SELECT domain FROM project_domain WHERE project_id = $1 ORDER BY domain", [projectId])).rows.map(r => r.domain);
  const ctx: PullContext = { ...adaptersOf(d)[s.kind]?.context?.({ ch: d.ch, projectId }), token, since: Math.floor(now.getTime() / 1000) - REPULL_DAYS * 86_400, http, publicHttp: limit.cut(d.http ?? publicFetch), day, base: d.bases?.[s.kind], domain: s.domain, domains: [...(s.domain ? [s.domain] : []), ...extra], maxRows: limit.rows,
    googleAccess: googleAccess({ refresh: String(token.refresh_token ?? ""), clientId: d.google?.clientId, secret: d.google?.secret, url: d.google?.tokenUrl, http }),
    rotateToken: value => rotateSecret(db, projectId, s.secret_ref!, value, d.master),
    setAccount: name => { account = name.slice(0, 200); } };
  return { ctx, account: () => account };
}

/** Rows into their tables, with the project, when they were read and how long they're kept (GA4 and Search Console: SOURCE_KEEP_DAYS). */
export async function writeRows(ch: ClickHouseClient, o: { projectId: string; kind: string; now: Date; retentionDays: number }, tagged: { table: string; row: Record<string, unknown> }[]) {
  for (const table of new Set(tagged.map(t => t.table))) await ch.insert({ table, format: "JSONEachRow", values: tagged.filter(t => t.table === table).map(({ row: r }) => ({
    ...r, ...(r.at instanceof Date ? { at: ts(r.at) } : {}), project_id: o.projectId, ...(HAS_SOURCE.has(table) ? { source: o.kind } : {}),
    synced_at: ts(o.now).slice(0, 19), retention_days: HISTORY_TABLES.has(table) ? SOURCE_KEEP_DAYS : o.retentionDays })) });
}

/** One source's sync; returns how many rows it wrote, or null when it has no adapter yet. */
export async function syncSource(d: SyncDeps, projectId: string, sourceId: string): Promise<number | null> {
  const db = scoped(d.sync, projectId), now = d.now ?? new Date();
  const s = await sourceRow(db, projectId, sourceId);
  const adapter = s && adaptersOf(d)[s.kind];
  if (!s || s.status === "disconnected" || !s.secret_ref || !adapter) return null;
  const record = (sql: string, args: unknown[]) => db.query(sql, args);
  // a money source on a project without Business: not read, and nothing of it deleted; Sources says why
  const money = sourceFeature(sourceByKind(s.kind)?.cat ?? "");
  // an ad account is asked about by its place, oldest first: past the free part or the limit, the oldest keep syncing and only the rest pause
  const place = money === "ad_sources" && d.gate ? Number((await db.query<{ n: string }>(
    `SELECT count(*) + 1 AS n FROM source WHERE project_id = $1 AND status = 'connected' AND kind = ANY($2)
       AND (connected_at, id) < (SELECT connected_at, id FROM source WHERE project_id = $1 AND id = $3)`, [projectId, AD_KINDS, sourceId])).rows[0]!.n) : 0;
  if (money && d.gate && !(await d.gate(projectId, money, place ? { ad_accounts: place } : undefined))) {
    await record(`INSERT INTO source_sync (source_id, project_id, last_error, last_error_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (source_id) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = EXCLUDED.last_error_at`, [sourceId, projectId, PAUSED, now]);
    return 0;
  }
  const limit = syncLimit();
  const keep: KeepRows = d.keep ?? (async (_ch, _p, rows) => rows);
  try {
    const { ctx, account } = await contextFor(d, db, projectId, s, limit);
    // when it last synced well: an adapter that reads only what changed (Shopify) starts an hour before it
    const last = (await db.query<{ t: number | null }>("SELECT extract(epoch FROM last_success_at)::float8 AS t FROM source_sync WHERE project_id = $1 AND source_id = $2", [projectId, sourceId])).rows[0]?.t;
    if (last) ctx.lastSuccess = last;
    let watermark: number | null = null;
    ctx.setWatermark = unix => { watermark = unix; };
    // which site, property or account: kept while it's still there, else the one exact match, else the person chooses
    if (adapter.candidates) {
      const list = await adapter.candidates(ctx);
      const got = pick(list, s.choice);
      await record("UPDATE source SET candidates = $3 WHERE project_id = $1 AND id = $2", [projectId, sourceId, JSON.stringify(list.slice(0, 200))]);
      if (!got.id) {
        if (s.status !== "choose") await record("UPDATE source SET status = 'choose' WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'", [projectId, sourceId]);
        await record(`INSERT INTO source_sync (source_id, project_id, last_error, last_error_at) VALUES ($1, $2, $3, $4)
          ON CONFLICT (source_id) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = EXCLUDED.last_error_at`,
          [sourceId, projectId, got.lost ? "The chosen property isn't readable with this sign-in any more: choose one in Connections" : list.length ? "Choose which one this project reads, in Connections" : "This sign-in can't read anything here: connect another account", now]);
        return 0;
      }
      if (got.id !== s.choice) await record("UPDATE source SET choice = $3 WHERE project_id = $1 AND id = $2", [projectId, sourceId, got.id]);
      ctx.target = got.id; ctx.targetName = list.find(c => c.id === got.id)?.name;
    }
    const write = { projectId, kind: s.kind, now, retentionDays: s.retention_days };
    // disconnected, or connected again with another sign-in (another Shopify shop), while this read: what was read is not the source's now
    const still = async () => { const r = (await db.query<{ status: string; secret_ref: string | null }>("SELECT status, secret_ref FROM source WHERE project_id = $1 AND id = $2", [projectId, sourceId])).rows[0]; return !!r && r.status !== "disconnected" && r.secret_ref === s.secret_ref; };
    let count = 0, written = 0, extraError: string | null = null;
    if (adapter.pullAll) {
      try {
        // the cap is a table's: three tables of a big site may together pass it
        await limit.within(adapter.pullAll(ctx, async t => {
          if (t.rows.length > limit.rows) throw tooBig(`It sent more than ${limit.rows.toLocaleString("en-US")} rows for one table: that table wasn't written`);
          const kept = await keep(d.ch, projectId, t.rows.map(row => ({ table: t.table, row })));
          if (!(await still())) throw Object.assign(new Error("source gone"), { gone: true });
          await writeRows(d.ch, write, kept);
          count += kept.length; written++;
        }).then(() => []));
      } catch (e) {
        if ((e as { gone?: boolean }).gone) throw e; // the person disconnected: no success to record, whatever the adapter made of it
        // a later table failed, or the deadline came while it was read: the earlier tables are in
        const late = (e as { deadline?: boolean }).deadline && written > 0;
        if (!(e as { extra?: boolean }).extra && !late) throw e;
        extraError = late ? `The sync took longer than ${took(limit.ms)}: some of its numbers are in, the rest wait for the next sync` : scrubText((e as Error).message).slice(0, 300);
      }
    } else {
      const tagged = await keep(d.ch, projectId, await limit.within(adapter.pull(ctx).then(rs => rs.map(row => ({ table: adapter.table as string, row })))));
      if (!(await still())) return 0;
      await writeRows(d.ch, write, tagged);
      count = tagged.length;
    }
    const signedIn = account();
    if (signedIn && signedIn !== s.account_name) await record("UPDATE source SET account_name = $3 WHERE project_id = $1 AND id = $2", [projectId, sourceId, signedIn]);
    const yesterday = ctx.day(new Date(now.getTime() - 86_400_000));
    await record(`INSERT INTO source_sync (source_id, project_id, last_success_at, last_complete_day, last_error, last_error_at) VALUES ($1, $2, $3, $4, NULL, NULL)
      ON CONFLICT (source_id) DO UPDATE SET last_success_at = EXCLUDED.last_success_at, last_complete_day = EXCLUDED.last_complete_day, last_error = NULL, last_error_at = NULL`, [sourceId, projectId, watermark !== null ? new Date(watermark * 1000) : now, yesterday]);
    if (s.status === "error" || s.status === "choose") await record("UPDATE source SET status = 'connected' WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'", [projectId, sourceId]);
    // a later table failed (its rows are missing, the earlier ones are in): the sync stays a success, with the reason shown
    if (extraError) await record("UPDATE source_sync SET last_error = $3, last_error_at = $4 WHERE source_id = $1 AND project_id = $2", [sourceId, projectId, extraError, now]);
    return count;
  } catch (e) {
    if ((e as { gone?: boolean }).gone) return 0;
    const why = scrubText((e as Error).message).slice(0, 300);
    await record(`INSERT INTO source_sync (source_id, project_id, last_error, last_error_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (source_id) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = EXCLUDED.last_error_at`, [sourceId, projectId, why, now]);
    if ((e as { auth?: boolean }).auth) await record("UPDATE source SET status = 'error' WHERE project_id = $1 AND id = $2 AND status <> 'disconnected'", [projectId, sourceId]);
    throw e;
  } finally { limit.stop(); }
}

/** The hourly pass: every connected source with an adapter, one after another; one failing doesn't stop the rest. */
export async function syncSources(d: SyncDeps & { scheduler: pg.Pool }) {
  // the list across projects comes from the scheduler's role; each sync then runs as `sync`, scoped to its project
  const all = (await d.scheduler.query<{ id: string; project_id: string; kind: string }>(
    "SELECT s.id, s.project_id, s.kind FROM source s JOIN project p ON p.id = s.project_id WHERE s.status <> 'disconnected' AND p.deleted_at IS NULL ORDER BY s.connected_at")).rows;
  let synced = 0, failed = 0, rows = 0;
  const adapters = adaptersOf(d);
  for (const s of all.filter(x => adapters[x.kind])) {
    try { rows += (await syncSource(d, s.project_id, s.id)) ?? 0; synced++; }
    catch { failed++; }
  }
  return { synced, failed, rows };
}

/**
 * After a disconnect (or a sign-in replaced): the sealed sign-in goes, and for a disconnected source every row copied
 * from it, unless another connected source of the same kind still writes there (with no adapter for the kind, a table
 * without a `source` column waits for every source of its category), then the source row itself.
 */
export async function purgeSource(retention: pg.Pool, ch: ClickHouseClient, p: PurgeJob, o?: { adapters?: Partial<Record<string, Adapter>>; own?: OwnPurge }): Promise<{ rows: number }> {
  const adapters = adaptersOf({ adapters: o?.adapters });
  const now = p.sourceId ? (await retention.query<{ status: string; secret_ref: string | null }>("SELECT status, secret_ref FROM source WHERE project_id = $1 AND id = $2", [p.projectId, p.sourceId])).rows[0] : undefined;
  // the old sign-in goes in any case, never the one a live source uses now; a disconnected row's own goes too (it keeps its reference until here)
  const disconnected = now?.status === "disconnected";
  if (p.secretRef && (disconnected || p.secretRef !== now?.secret_ref)) await deleteSecret(retention, p.projectId, p.secretRef);
  if (disconnected && now?.secret_ref && now.secret_ref !== p.secretRef) await deleteSecret(retention, p.projectId, now.secret_ref);
  const done = await o?.own?.(retention, ch, p);
  if (done) return done;
  if (!p.sourceId || !p.kind) return { rows: 0 };
  // connected again before this ran (the same account keeps its row): its copy is the new connection's, kept
  if (now && now.status !== "disconnected") return { rows: 0 };
  // the source's own tables first (Bing and Search Console are both "search", in different tables), else every table of its category
  const cat = sourceByKind(p.kind)?.cat, adapter = adapters[p.kind];
  const tables = adapter ? tablesOf(p.kind, adapters) : cat && TABLE_OF[cat] ? [...TABLE_OF[cat]] : [];
  const live = (kinds: string[]) => retention.query("SELECT 1 FROM source WHERE project_id = $1 AND kind = ANY($2) AND id <> $3 AND status <> 'disconnected'", [p.projectId, kinds, p.sourceId]).then(r => !!r.rowCount);
  const others = await live([p.kind]);
  // a table without a `source` column can't tell one source's rows from another's: with no adapter, it is kept while any source of the category is left
  const shared = adapter ? others : await live(SOURCES.filter(x => x.cat === cat).map(x => x.kind));
  let emptied = 0;
  for (const table of tables) {
    if (HAS_SOURCE.has(table) ? others : shared) continue;
    await ch.command({ query: `ALTER TABLE ${table} DELETE WHERE project_id = {p:String}${HAS_SOURCE.has(table) ? " AND source = {k:String}" : ""}`, query_params: { p: p.projectId, k: p.kind }, clickhouse_settings: { mutations_sync: "1" } });
    emptied++;
  }
  await retention.query("DELETE FROM source_sync WHERE project_id = $1 AND source_id = $2", [p.projectId, p.sourceId]);
  // the row goes only if it still holds the sign-in this purge read at its start (already deleted above): a reconnect and a second disconnect while this ran leave a changed row, disconnected, for the sweep to purge in full
  await retention.query("DELETE FROM source WHERE project_id = $1 AND id = $2 AND status = 'disconnected' AND secret_ref IS NOT DISTINCT FROM $3", [p.projectId, p.sourceId, now?.secret_ref ?? null]);
  return { rows: emptied ? 1 : 0 };
}

/**
 * Queues the purge of every disconnected source of a live project that has none open, as `purgeDeletedProjects` does for
 * projects: the row is the memory. With the disconnect's transaction, "disconnected and no open purge" means the job was
 * lost or died. Reads as `retention` (it alone reads `secret_ref`), queues through `q` (`scheduler`).
 */
export async function sweepDisconnected(retention: pg.Pool, q: JobQueue): Promise<{ queued: number }> {
  const rows = (await retention.query<{ id: string; project_id: string; kind: string; secret_ref: string | null }>(
    `SELECT s.id, s.project_id, s.kind, s.secret_ref FROM source s JOIN project p ON p.id = s.project_id
      WHERE s.status = 'disconnected' AND p.deleted_at IS NULL ORDER BY s.connected_at`)).rows;
  if (!rows.length) return { queued: 0 };
  // jobs queued before the key existed have none: open ones are found by their payload too
  const open = new Set((await q.db.query<{ id: string }>(
    "SELECT DISTINCT payload->>'sourceId' AS id FROM job WHERE kind = 'source_purge' AND done_at IS NULL AND dead_at IS NULL AND payload->>'sourceId' = ANY($1)", [rows.map(r => r.id)])).rows.map(r => r.id));
  let queued = 0;
  for (const r of rows) {
    if (open.has(r.id)) continue;
    if (await q.enqueue("source_purge", { projectId: r.project_id, sourceId: r.id, kind: r.kind, secretRef: r.secret_ref }, { dedupe: `source_purge:${r.id}` })) queued++;
  }
  return { queued };
}
