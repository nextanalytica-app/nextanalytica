/**
 * What a region's leader queues, and the handlers every worker runs (BACKLOG E2.7, E13).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import type { JobQueue, Schedule } from "@nextanalytica/db/jobs";
import { connectorRevoke, purgeDeletedProjects, purgeOld, purgePeople, recountCohorts, syncSkills, tagChecks } from "./lifecycle.ts";
import { markPurged } from "@nextanalytica/db/erasures";
import { applyRetention, extendRetentionRows } from "./retention.ts";
import { buildRollups, rebuildOneDay, rebuildProject } from "./rollups.ts";
import { refreshFx } from "@nextanalytica/data";
import { purgeSource, sweepDisconnected, syncSource, syncSources, type PurgeJob } from "./sources/sync.ts";
import { historySources } from "./sources/history.ts";
import { sendNotices } from "./notices.ts";
import { sendApprovalNotices } from "./approvals.ts";
import type { Mailer } from "@nextanalytica/auth";
import { pgWeeklyStore, sendWeekly } from "./weekly/send.ts";
import { syncGate, type WorkerBilling, type WorkerJob, type WorkerScheduledSkills, type WorkerSources } from "./ee.ts";
import { countUsage } from "./usage.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export const SCHEDULES: Schedule[] = [
  { name: "purge_people", kind: "purge_people", everyMs: DAY },          // erasures on request, batched daily (E13.3)
  { name: "purge_projects", kind: "purge_projects", everyMs: DAY },      // deleted projects, well within 30 days (E13.2)
  { name: "sweep_sources", kind: "sweep_sources", everyMs: DAY },        // a disconnected source whose purge was lost or died, queued again
  { name: "purge_old", kind: "purge_old", everyMs: DAY },                // logs and findings past 12 months (E13.1)
  { name: "purge_oauth", kind: "purge_oauth", everyMs: DAY },            // expired OAuth requests and codes, unused clients
  { name: "purge_steering", kind: "purge_steering", everyMs: DAY },      // agents' calls after 30 days, steering answers and requests after 90
  { name: "recount_cohorts", kind: "recount_cohorts", everyMs: HOUR },   // saved cohorts (E7.10)
  { name: "prune_jobs", kind: "prune_jobs", everyMs: DAY },              // the queue's own finished jobs
  { name: "sync_skills", kind: "sync_skills", everyMs: DAY },            // built-in skills in step with our code (E9.3)
  { name: "rollups", kind: "rollups", everyMs: 10 * MINUTE },            // today and yesterday when their event count moved; yesterday closed at 03:00 and its rules run (§7.4, §7.14)
  { name: "sync_sources", kind: "sync_sources", everyMs: HOUR },         // each connected source's copy (E8.1)
  { name: "source_history", kind: "source_history", everyMs: 5 * MINUTE }, // GA4 and Search Console history, a step each (sources/history.ts)
  { name: "fx", kind: "fx", everyMs: 6 * HOUR },                         // the ECB's rates into fx_daily (E8.2)
  { name: "usage", kind: "usage", everyMs: HOUR },                       // events per project this month, Free's limit (usage.ts)
  { name: "tag_checks", kind: "tag_checks", everyMs: DAY },             // each site's tag line and CSP (E4.2, A21)
  { name: "notices", kind: "notices", everyMs: 5 * MINUTE },             // "Your agent found something on …" (E10.6)
  { name: "approval_notices", kind: "approval_notices", everyMs: MINUTE }, // an agent waits for an owner's or admin's yes (steering §4)
  { name: "weekly_email", kind: "weekly_email", everyMs: 15 * MINUTE },  // last week's numbers, Monday from 08:00 in each project's zone (weekly/send.ts)
];

/**
 * What the leader queues with ee/'s schedules: each right after the core schedule its `after` names (several with the
 * same `after` in the order given), so a build with ee/ queues them in the order it always did.
 */
export function schedulesWith(own?: readonly (Schedule & { after: string })[]): Schedule[] {
  if (!own?.length) return SCHEDULES;
  for (const s of own) if (SCHEDULES.some(x => x.name === s.name)) throw new Error(`ee/ schedule ${s.name} is core's`);
  for (const s of own) if (!SCHEDULES.some(x => x.name === s.after)) throw new Error(`worker: no schedule "${s.after}" for ee's to follow`);
  return SCHEDULES.flatMap(x => [x, ...own.filter(s => s.after === x.name).map(({ after: _, ...s }) => s)]);
}

/**
 * The OAuth server's leftovers on the global layer. Anyone can start an authorization or register a client without
 * signing in, so expired requests (and their sign-in links) and codes go, and so do DCR and CIMD clients registered or
 * last fetched over 30 days ago that no token, request or code still names. Either region's worker may run it.
 */
export async function purgeOAuth(global: pg.Pool) {
  const requests = (await global.query("DELETE FROM oauth_request WHERE expires_at < now()")).rowCount ?? 0;
  const codes = (await global.query("DELETE FROM oauth_code WHERE expires_at < now()")).rowCount ?? 0;
  const clients = (await global.query(
    `DELETE FROM oauth_client c WHERE coalesce(c.fetched_at, c.created_at) < now() - interval '30 days'
       AND NOT EXISTS (SELECT 1 FROM oauth_token t WHERE t.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM oauth_request q WHERE q.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM oauth_code k WHERE k.client_id = c.client_id)`)).rowCount ?? 0;
  return { requests, codes, clients };
}

/**
 * Agentic steering's records on the global layer (spec 2026-11-20 agentic-steering §3): a connection's calls after 30
 * days, its steering answers and requests for a yes after 90, its clients once it has been quiet for 30. Incidents and
 * freezes stay. Either region's worker may run it. By age only, through na_purge_steering() (global 0029): the worker
 * reads no connection's calls.
 */
export async function purgeSteering(global: pg.Pool) {
  const r = (await global.query<{ calls: number; events: number; clients: number; approvals: number }>("SELECT * FROM na_purge_steering()")).rows[0]!;
  return { calls: r.calls, events: r.events, clients: r.clients, approvals: r.approvals };
}

/**
 * The handlers, each on its own role (E2.5): deleting runs as `retention`, the rest as `scheduler`, the role the
 * queue itself uses. Firing due schedules is ee/'s (`scheduledSkills`), each of its jobs right after the core kind it
 * names. `billing` (main.ts) is billing's check: money sources and scheduled skills of a project without Business wait
 * (billing design 2026-11-30); without it, as in most tests, nothing is checked.
 */
export const handlers = (db: WorkerDeps, ch: ClickHouseClient, q: JobQueue, now = () => new Date()) => {
  const jobs = db.sources?.jobs?.({ ch, now }), core = Object.keys(build(db, ch, q, now, undefined));
  const own = db.scheduledSkills?.jobs({ scheduler: db.scheduler, global: db.global, master: db.master, mailer: db.mailer, appUrl: db.appUrl, now, billing: db.billing, q }) ?? [];
  // a build's job of core's name would replace it or be lost, by its side of the spread: fail at start instead
  for (const kind of [...Object.keys(jobs ?? {}), ...own.map(j => j.kind)]) if (core.includes(kind)) throw new Error(`ee/ job kind ${kind} is core's`);
  // and an own job's kind is new against the kinds placed before it: the sources' and the other own jobs'
  const seen = new Set(Object.keys(jobs ?? {}));
  for (const { kind } of own) { if (seen.has(kind)) throw new Error(`ee/ job kind ${kind} is given twice`); seen.add(kind); }
  return placed(build(db, ch, q, now, jobs), own);
};

type WorkerDeps = { scheduler: pg.Pool; retention: pg.Pool; global: pg.Pool; master: Buffer; mailer: Mailer; appUrl: string; tagHost?: string; sync?: pg.Pool; http?: typeof fetch; bases?: Partial<Record<string, string>>; billing?: WorkerBilling; sources?: WorkerSources; scheduledSkills?: WorkerScheduledSkills };

type Handler = (payload: Record<string, unknown>, job: { id: string }) => Promise<unknown>;

/** The handlers with each of ee/'s jobs right after the kind its `after` names (several with the same `after` in the order given). */
function placed<T extends object>(h: T, own: WorkerJob[]): T & Record<string, Handler> {
  if (!own.length) return h as T & Record<string, Handler>;
  for (const j of own) if (!Object.hasOwn(h, j.after)) throw new Error(`worker: no job kind "${j.after}" for ee's to follow`);
  const out: Record<string, unknown> = {};
  for (const [kind, f] of Object.entries(h)) {
    out[kind] = f;
    for (const j of own) if (j.after === kind) out[j.kind] = (p: Record<string, unknown>, job: { id: string }) => j.run(p, job);
  }
  return out as T & Record<string, Handler>;
}

const build = (db: WorkerDeps, ch: ClickHouseClient, q: JobQueue, now: () => Date, jobs: ReturnType<NonNullable<WorkerSources["jobs"]>> | undefined) => ({
  purge_people: async () => {
    const r = await purgePeople(ch, now());
    await markPurged(db.retention, r.people);
    // the closed days they had events on are rebuilt without them, one job a day (a day of several people, once)
    for (const d of r.days) await q.enqueue("rebuild_day", d, { dedupe: `${d.projectId}:${d.day}` });
    return { purged: r.purged, days: r.days.length };
  },
  purge_projects: () => purgeDeletedProjects(db.retention, ch),
  sweep_sources: () => sweepDisconnected(db.retention, q),
  purge_old: () => purgeOld(db.retention),
  purge_oauth: () => purgeOAuth(db.global),
  purge_steering: () => purgeSteering(db.global),
  recount_cohorts: () => recountCohorts(db.scheduler, ch, now()),
  sync_skills: () => syncSkills(db.scheduler),
  // locally, test projects often name someone else's site: the daily read runs in production or with TAG_CHECKS=on
  tag_checks: () => (process.env.NODE_ENV === "production" || process.env.TAG_CHECKS === "on" ? tagChecks(db.scheduler, { tagHost: db.tagHost }) : Promise.resolve({ checked: 0, blocked: 0, unreachable: 0 })),
  // the ECB's public file; locally only with FX=on, like the tag checks
  fx: () => (process.env.NODE_ENV === "production" || process.env.FX === "on" ? refreshFx(ch, { now: now() }) : Promise.resolve({ days: 0, rates: 0 })),
  sync_sources: () => (db.sync ? syncSources({ sync: db.sync, scheduler: db.scheduler, ch, master: db.master, http: db.http, bases: db.bases, gate: syncGate(db.billing), adapters: db.sources?.adapters, keep: db.sources?.keep, google: { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID, secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET }, now: now() }) : Promise.resolve({ synced: 0, failed: 0, rows: 0 })),
  source_history: () => (db.sync ? historySources({ sync: db.sync, scheduler: db.scheduler, ch, master: db.master, http: db.http, bases: db.bases, google: { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID, secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET }, now: now() }) : Promise.resolve({ stepped: 0 })),
  source_sync: async (p: Record<string, unknown>) => ({ rows: db.sync ? (await syncSource({ sync: db.sync, ch, master: db.master, http: db.http, bases: db.bases, gate: syncGate(db.billing), adapters: db.sources?.adapters, keep: db.sources?.keep, google: { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID, secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET }, now: now() }, String(p.projectId), String(p.sourceId))) ?? 0 : 0 }),
  source_purge: (p: Record<string, unknown>) => purgeSource(db.retention, ch, p as PurgeJob, { adapters: db.sources?.adapters, own: db.sources?.purge }),
  // job kinds of the build's own (ee/'s), at this place in the list
  ...jobs,
  connector_revoke: (p: Record<string, unknown>) => connectorRevoke(db.scheduler, db.global, db.master, p as { projectId: string; secretRef: string; oauth: boolean }),
  tag_check: (p: Record<string, unknown>) => tagChecks(db.scheduler, { projectId: String(p.projectId ?? ""), tagHost: db.tagHost }),
  usage: async () => {
    const enforce = db.billing?.enforced === true, at = now(); // one clock: the count and the meters are for the same day
    const { events, ...counted } = await countUsage({ db: db.scheduler, ch, now: at, money: db.billing?.money, enforce });
    return { ...counted, ...(db.billing ? await db.billing.afterCount({ scheduler: db.scheduler, ch, mailer: db.mailer, appUrl: db.appUrl, now: at, events }) : { meters: 0, emails: 0 }) };
  },
  rollups: () => buildRollups(db.scheduler, ch, now()),
  notices: () => sendNotices({ db: db.scheduler, global: db.global, mailer: db.mailer, appUrl: db.appUrl, now: now() }),
  weekly_email: () => sendWeekly({ store: pgWeeklyStore({ db: db.scheduler, global: db.global, ch, now }), mailer: db.mailer, appUrl: db.appUrl, key: db.master, now: now() }),
  approval_notices: () => sendApprovalNotices({ global: db.global, mailer: db.mailer, appUrl: db.appUrl, now: now() }),
  rebuild_project: (payload: Record<string, unknown>) => rebuildProject(db.scheduler, ch, String(payload.projectId ?? ""), now()),
  set_retention: (p: Record<string, unknown>) => applyRetention(db.scheduler, ch, String(p.projectId ?? "")),
  extend_retention: (p: Record<string, unknown>) => extendRetentionRows(ch, p.days as number),
  rebuild_day: (p: Record<string, unknown>) => rebuildOneDay(db.scheduler, ch, String(p.projectId ?? ""), String(p.day ?? "")),
  prune_jobs: async () => ({ pruned: await q.prune(14) }),
});
