/**
 * Starts a worker for each region it is given (EU and US locally; one region per deployment in production). Each
 * polls its region's queue every few seconds; the leader of the region also queues the schedule. Stops cleanly on
 * SIGTERM after the job in hand.
 */
import { hostname } from "node:os";
import { createClient } from "@clickhouse/client";
import pg from "pg";
import { installHosts } from "@nextanalytica/core/hosts";
import { JobQueue, tick } from "@nextanalytica/db/jobs";
import { masterKey } from "@nextanalytica/db/secrets";
import { mailerFromEnv } from "@nextanalytica/auth/mailers";
import { handlers, schedulesWith } from "./schedule.ts";
import { OPEN_WORKER, type WorkerEe } from "./ee.ts";
import { billingEnforced } from "@nextanalytica/core/features";
import { Kafka, logLevel } from "kafkajs";
import { collect, serveMetrics, type RegionHandle } from "./metrics.ts";
import { checkDisk } from "./disk.ts";
import { leaseAlerts, parseMetrics, scrape, watch, type Sample, type Snapshot } from "./watchdog.ts";
import { dlqSamples } from "./dlq.ts";
import { scrubText } from "@nextanalytica/platform/logger";
import { captureError, captureMessage, flushErrors, initErrors } from "@nextanalytica/platform/errors";
import { checkEnv, describeEnv } from "@nextanalytica/platform/config";
import { loadEe } from "@nextanalytica/platform/ee";

// the error tracker (E2.8): SENTRY_DSN set, unexpected errors go there scrubbed; unset, nothing is sent
initErrors("worker");
// settings checked before anything connects (E2.3): in production, every missing or wrong one is named at once
checkEnv("worker");
// ee/ (billing) when this install has it; without it every job runs and only the events are counted
const ee = (await loadEe<WorkerEe>("worker")) ?? OPEN_WORKER;
console.log(JSON.stringify({ level: "info", msg: "starting", ...describeEnv("worker") }));
process.on("unhandledRejection", e => { console.error(JSON.stringify({ level: "error", msg: "unhandled rejection", error: scrubText(String((e as Error)?.message ?? e)).slice(0, 300) })); captureError(e); });
process.on("uncaughtException", e => { console.error(JSON.stringify({ level: "error", msg: "uncaught exception", error: scrubText(e.message) })); captureError(e); void flushErrors(2000).finally(() => process.exit(1)); });

const env = (k: string, d: string) => process.env[k] ?? d;
const regions = env("REGIONS", "eu,us").split(",").map(r => r.trim()).filter(Boolean);
// Two Postgres roles per region (E2.5): `scheduler` for the queue and the schedule, `retention` for deleting.
const local = (role: string, db: string) => `postgres://${role}:dev-only@127.0.0.1:15432/${db}`;
const urls: Record<string, { pg: string; retention: string; sync: string; ch: string }> = {
  eu: { pg: env("PG_EU_URL", local("scheduler", "na_eu")), retention: env("PG_EU_RETENTION_URL", local("retention", "na_eu")), sync: env("PG_EU_SYNC_URL", local("sync", "na_eu")), ch: env("CLICKHOUSE_EU_URL", "http://na_worker:dev-only@127.0.0.1:18123/nextanalytica") },
  us: { pg: env("PG_US_URL", local("scheduler", "na_us")), retention: env("PG_US_RETENTION_URL", local("retention", "na_us")), sync: env("PG_US_SYNC_URL", local("sync", "na_us")), ch: env("CLICKHOUSE_US_URL", "http://na_worker:dev-only@127.0.0.1:18123/nextanalytica_us") },
};
const pollMs = Number(env("POLL_MS", "5000"));
// who is on each project (the runner order) and the secrets store's master key, for waking runners (E10.2)
const global = new pg.Pool({ connectionString: env("PG_GLOBAL_URL", "postgres://scheduler:dev-only@127.0.0.1:15432/na_global"), max: 2 });
const master = masterKey();
const tagHost = installHosts(process.env).tagHost; // TAG_HOST: a bad value stops the start, as in the API
const mailer = mailerFromEnv(), appUrl = env("APP_URL", "http://localhost:5173"); // the short emails link to the web app
const worker = `${hostname()}:${process.pid}`;
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

// the disk filling up (disk.ts): measured every 10 minutes, an error under DISK_FREE_MIN_PCT (10) free
const diskTimer = setInterval(() => void checkDisk("/", Number(env("DISK_FREE_MIN_PCT", "10"))).then(w => {
  if (!w) return;
  console.error(JSON.stringify({ level: "error", msg: w.msg, ...w.extra }));
  captureError(new Error(w.msg), w.extra);
}).catch(() => undefined), 10 * 60_000);

const handles: RegionHandle[] = [];
// the scraper's endpoint (E14.1): only with METRICS_TOKEN
const metricsServer = process.env.METRICS_TOKEN ? serveMetrics(Number(env("METRICS_PORT", "9464")), process.env.METRICS_TOKEN, handles) : null;

// the watchdog (watchdog.ts): every 5 minutes the worker holding the `watchdog` lease checks the runbook's alerts and
// sends each firing one to Sentry, once an hour while it fires. Its sources: our own metrics; the App API's and the MCP
// server's (WATCHDOG_SCRAPE, a comma list of /metrics URLs, read with METRICS_TOKEN); the dead-letter topic (KAFKA_BROKERS).
const WATCH_MS = 5 * 60_000;
const scrapeUrls = env("WATCHDOG_SCRAPE", "").split(",").map(u => u.trim()).filter(Boolean);
const kafka = process.env.KAFKA_BROKERS ? new Kafka({ clientId: "nextanalytica-watchdog", brokers: process.env.KAFKA_BROKERS.split(","), logLevel: logLevel.NOTHING, connectionTimeout: 5000, retry: { retries: 1 } }) : null;
const watchSources: Record<string, () => Promise<Sample[]>> = {
  worker: async () => parseMetrics((await collect(handles)).render()),
  ...(scrapeUrls.length && process.env.METRICS_TOKEN ? { services: () => scrape(scrapeUrls, process.env.METRICS_TOKEN!) } : {}),
  ...(kafka ? { dlq: async () => { const a = kafka.admin(); await a.connect(); try { return await dlqSamples(a, env("KAFKA_DLQ", "events-dlq")); } finally { await a.disconnect(); } } } : {}),
};
let watched: Snapshot | null = null, watching = false;
const watchTimer = setInterval(() => {
  if (watching || !handles[0]) return;
  watching = true;
  const lead = handles[0];
  void (async () => {
    if (!(await lead.q.lead("watchdog", worker, 3 * WATCH_MS))) return;
    watched = await watch({ sources: watchSources, prev: watched, log: leaseAlerts(lead.db), send: a => captureMessage(`${a.title} (${a.key}): ${a.detail}`,
      { level: a.level, fingerprint: ["alert", a.rule, a.key], tags: { alert: a.rule }, extra: { runbook: "docs/RUNBOOK.md, Alerts" } }) });
  })().catch(e => { console.error(JSON.stringify({ level: "error", msg: "watchdog failed", error: scrubText((e as Error).message) })); captureError(e); })
    .finally(() => { watching = false; });
}, WATCH_MS);
await Promise.all(regions.map(async region => {
  const u = urls[region];
  if (!u) throw new Error(`unknown region ${region}`);
  const db = new pg.Pool({ connectionString: u.pg, max: 4 }), retention = new pg.Pool({ connectionString: u.retention, max: 2 }), sync = new pg.Pool({ connectionString: u.sync, max: 2 });
  const ch = createClient({ url: u.ch });
  const q = new JobQueue(db);
  handles.push({ region, db, q, ch });
  const h = handlers({ scheduler: db, retention, sync, global, master, mailer, appUrl, tagHost, billing: ee.billing(global, { enforce: billingEnforced(process.env) }), sources: ee.sources, scheduledSkills: ee.scheduledSkills }, ch, q);
  // ee/'s schedules among core's, placed once at start: a place that names nothing stops the start
  const run = { schedules: schedulesWith(ee.scheduledSkills.schedules), handlers: h };
  console.log(JSON.stringify({ level: "info", msg: "worker started", region, worker }));
  while (!stopping) {
    try { if (!(await tick(q, { worker, region, ...run, stop: () => stopping }))) await new Promise(r => setTimeout(r, pollMs)); }
    catch (e) { console.error(JSON.stringify({ level: "error", msg: "worker tick failed", region, error: scrubText((e as Error).message) })); captureError(e, { region }); await new Promise(r => setTimeout(r, pollMs)); }
  }
  await db.end(); await retention.end(); await sync.end(); await ch.close();
}));
await global.end();
clearInterval(diskTimer);
clearInterval(watchTimer);
metricsServer?.close();
