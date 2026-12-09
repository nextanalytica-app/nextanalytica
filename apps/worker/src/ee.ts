/**
 * The worker's seam to ee/ (billing, the sources it syncs and scheduled skills): what ee/'s worker entry supplies when it
 * is there (main.ts loads it), and the open default when it isn't: every job runs, nobody is marked over Free's limit, no
 * meter is counted, no usage email sent, no sync adapter, redaction, purge or job kind added, no schedule fired or watched.
 */
import type pg from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import type { Mailer } from "@nextanalytica/auth";
import type { Feature, Usage } from "@nextanalytica/core/features";
import type { JobQueue, Schedule } from "@nextanalytica/db/jobs";
import type { EventCount } from "./usage.ts";
import type { Adapter, KeepRows, OwnPurge } from "./sources/sync.ts";

/** What the usage job hands billing after its event count: the meters and the usage emails come next. */
export interface AfterCount { scheduler: pg.Pool; ch: ClickHouseClient; mailer: Mailer; appUrl: string; now: Date; events: EventCount[] }

export interface WorkerBilling {
  /** BILLING_ENFORCE=on: off, every job runs and no project is marked over Free's limit. */
  enforced: boolean;
  /** May this project use this money feature now (a money source's sync, a scheduled skill)? An ad source's sync says its place among the ad accounts: the account exists already, so it adds none. */
  gate(projectId: string, feature: Feature, usage?: Usage): Promise<boolean>;
  /** Which of these projects are on a money plan (the usage count's Free check). */
  money(projects: string[]): Promise<Set<string>>;
  /** After the event count: the four meters into `project_meter`, then the usage emails; the meter rows written and the emails sent. */
  afterCount(d: AfterCount): Promise<{ meters: number; emails: number }>;
}

/** What ee/ adds to syncing sources. */
export interface WorkerSources {
  adapters: Partial<Record<string, Adapter>>;
  /** What of a pull's rows may be written; absent, every row. */
  keep?: KeepRows;
  /** A source's own purge, asked before the common one. */
  purge?: OwnPurge;
  /** Job kinds of its own, each with its handler. */
  jobs?(d: { ch: ClickHouseClient; now: () => Date }): Record<string, (payload: Record<string, unknown>) => Promise<unknown>>;
}

/** A job kind of ee/'s own, placed after the core kind `after` names in the handlers. */
export interface WorkerJob { kind: string; after: string; run(payload: Record<string, unknown>, job: { id: string }): Promise<unknown> }
/** What a job of ee/'s is made with: the worker's own pools and settings. */
export interface JobDeps { scheduler: pg.Pool; global: pg.Pool; master: Buffer; mailer: Mailer; appUrl: string; now: () => Date; billing?: WorkerBilling; q: JobQueue }
/** Scheduled skills, from ee/: the jobs that fire due schedules, watch their runs and tell a member their runner stopped. */
export interface WorkerScheduledSkills {
  /** What the leader also queues, each placed after the core schedule `after` names. */
  schedules: readonly (Schedule & { after: string })[];
  jobs(d: JobDeps): WorkerJob[];
}

export interface WorkerEe {
  billing(global: pg.Pool, o: { enforce: boolean }): WorkerBilling;
  sources: WorkerSources;
  scheduledSkills: WorkerScheduledSkills;
}

/** No ee/: nothing enforced, nothing read, nothing counted or sent. */
export const OPEN_BILLING: WorkerBilling = {
  enforced: false,
  gate: async () => true,
  money: async () => new Set(),
  afterCount: async () => ({ meters: 0, emails: 0 }),
};

/** No ee/: no adapters beyond the open ones. */
export const NO_SOURCES: WorkerSources = { adapters: {} };

/** No ee/: no schedule fires and no run is watched. */
export const NO_SCHEDULED_SKILLS: WorkerScheduledSkills = { schedules: [], jobs: () => [] };

export const OPEN_WORKER: WorkerEe = { billing: () => OPEN_BILLING, sources: NO_SOURCES, scheduledSkills: NO_SCHEDULED_SKILLS };

/** The gate a source sync is given: not enforced, none (nothing of billing runs, not even an ad source's place query). */
export const syncGate = (b?: WorkerBilling): WorkerBilling["gate"] | undefined => (b?.enforced ? b.gate : undefined);
