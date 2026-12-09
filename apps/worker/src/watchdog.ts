/**
 * The watchdog (docs/RUNBOOK.md "Alerts"): nothing scrapes our `/metrics`, so the worker that leads reads the same
 * numbers every few minutes and checks the runbook's alerts itself, with the runbook's thresholds. Each firing alert goes
 * to Sentry as a message with a fingerprint of its own (one issue per alert and region, however often it fires), at
 * most once an hour while it fires. The hour is kept in Postgres (`job_lease`, `alert:<rule>:<key>`), so a restart or a
 * new leader doesn't send it again; once the alert clears its row goes, and the next time it fires it is sent at once.
 *
 * Its sources: the worker's own metrics (`collect`), the App API's and the MCP server's `/metrics` on the internal
 * network (counters, so their rates are taken between two checks), and the dead-letter topic's size (dlq.ts). A source it
 * can't read is an alert of its own; the rules that need it are neither fired nor cleared that round.
 */
import type pg from "pg";
import { scrubText } from "@nextanalytica/platform/logger";

export type Sample = { name: string; labels: Record<string, string>; value: number };
/** Each source's last good read. */
export type Snapshot = { sources: Record<string, { at: number; samples: Sample[] }> };
export type Level = "error" | "warning";
export type Alert = { rule: string; key: string; title: string; level: Level; detail: string };
type Firing = { key: string; detail: string };
type Prev = { samples: Sample[]; seconds: number };
export type Rule = { id: string; title: string; level: Level; source: string; check(now: Sample[], prev?: Prev): Firing[] };

/** The Prometheus text format, as `Metrics.render` writes it (label values never hold a quote), plus labels of our own. */
export function parseMetrics(text: string, extra: Record<string, string> = {}): Sample[] {
  const out: Sample[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^([a-zA-Z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)$/);
    if (!m) continue;
    const labels: Record<string, string> = {};
    for (const l of (m[2] ?? "").matchAll(/(\w+)="([^"]*)"/g)) labels[l[1]!] = l[2]!;
    out.push({ name: m[1]!, labels: { ...labels, ...extra }, value: Number(m[3]) });
  }
  return out;
}

/** The services' `/metrics` (the App API's, the MCP server's) on the internal network, each sample labelled with its host. */
export async function scrape(urls: string[], token: string, f: typeof fetch = fetch): Promise<Sample[]> {
  const texts = await Promise.all(urls.map(async url => {
    const r = await f(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (r.status !== 200) throw new Error(`${url} answered ${r.status}`);
    return parseMetrics(await r.text(), { instance: new URL(url).hostname });
  }));
  return texts.flat();
}

const of = (samples: Sample[], name: string, where: (l: Record<string, string>) => boolean = () => true) =>
  samples.filter(x => x.name === name && where(x.labels));
/** The samples of a metric summed per region. */
const perRegion = (samples: Sample[], name: string, where?: (l: Record<string, string>) => boolean) => {
  const m = new Map<string, number>();
  for (const x of of(samples, name, where)) m.set(x.labels.region ?? "", (m.get(x.labels.region ?? "") ?? 0) + x.value);
  return m;
};
/** Over 0, one alert a region. */
const anyOver0 = (name: string, say: (n: number) => string) => (now: Sample[]) =>
  [...perRegion(now, name)].filter(([, n]) => n > 0).map(([key, n]) => ({ key, detail: say(n) }));
/** "Rising": more than at the previous check; nothing on the first. */
const rising = (name: string, where: (l: Record<string, string>) => boolean, say: (n: number, was: number) => string) => (now: Sample[], prev?: Prev) => {
  if (!prev) return [];
  const was = perRegion(prev.samples, name, where);
  return [...perRegion(now, name, where)].filter(([r, n]) => n > (was.get(r) ?? 0)).map(([key, n]) => ({ key, detail: say(n, was.get(key) ?? 0) }));
};
/** A counter's increase between two checks, summed over its series; a series that went down was restarted (its value is the increase). */
const increase = (now: Sample[], prev: Prev, name: string, where?: (l: Record<string, string>) => boolean) => {
  const before = new Map(of(prev.samples, name, where).map(x => [JSON.stringify(x.labels), x.value]));
  return of(now, name, where).reduce((sum, x) => {
    const b = before.get(JSON.stringify(x.labels)) ?? 0;
    return sum + (x.value >= b ? x.value - b : x.value);
  }, 0);
};
const perSecond = (name: string, over: number, key: string, say: (rate: number) => string) => (now: Sample[], prev?: Prev) => {
  if (!prev || prev.seconds <= 0) return [];
  const rate = increase(now, prev, name) / prev.seconds;
  return rate > over ? [{ key, detail: say(rate) }] : [];
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const listKinds = (samples: Sample[], name: string, region: string, keep: (x: Sample) => boolean) =>
  of(samples, name, l => l.region === region).filter(keep).map(x => `${x.labels.kind} ${x.value}`).join(", ");

/** Events in the same hour yesterday under which a quiet ten minutes is normal, not the ingest stopping. */
export const INGEST_TRAFFIC_MIN = 60;
/** Ten-minute windows of that hour (of 6) that had events: a small site's traffic comes in bursts, so ten quiet
 *  minutes are odd only when every ten minutes of the same hour yesterday had an event. */
export const INGEST_WINDOWS_MIN = 6;
/** Events the same hour yesterday's rate would have brought in the silence (yesterday * seconds / 3600), at least: a
 *  silence fires only once it is as long as 50 typical gaps between events, so a small site's quiet minutes don't. */
export const INGEST_SILENT_EVENTS = 50;
/** Growth step 1's triggers (docs/ARCHITECTURE.md, "Growth steps"): ClickHouse's tracked memory (what its cap is
 *  enforced against) as a share of that cap,
 *  above this at two checks in a row; its data on disk above this. */
export const CLICKHOUSE_CAP_RATIO = 0.7;
export const CLICKHOUSE_DATA_MAX = 50 * 1024 ** 3;
const BAD_RUNS = new Set(["failed", "missed", "stalled"]);

/** The runbook's table, in its order, with its thresholds. */
export const RULES: Rule[] = [
  { id: "dead_jobs", title: "Dead jobs", level: "error", source: "worker",
    check: now => [...perRegion(now, "na_jobs_dead_24h")].filter(([, n]) => n > 0)
      .map(([key, n]) => ({ key, detail: `${n} jobs ran out of attempts in the last day: ${listKinds(now, "na_jobs_dead_24h", key, x => x.value > 0)}` })) },
  { id: "queue_behind", title: "Queue behind", level: "error", source: "worker",
    check: now => {
      const late = (x: Sample) => x.value > (x.labels.kind === "fire_due" ? 120 : 900);
      return [...new Set(of(now, "na_jobs_oldest_wait_seconds").filter(late).map(x => x.labels.region ?? ""))]
        .map(key => ({ key, detail: `oldest due job waiting, in seconds: ${listKinds(now, "na_jobs_oldest_wait_seconds", key, late)}` }));
    } },
  { id: "days_not_closed", title: "Days not closed", level: "warning", source: "worker",
    check: anyOver0("na_rollup_days_late", n => `${n} projects' yesterday not closed by 05:00 their time`) },
  { id: "runs_failing", title: "Runs failing", level: "warning", source: "worker",
    check: rising("na_runs_last_hour", l => BAD_RUNS.has(l.status ?? ""), (n, was) => `${n} runs failed, missed or stalled in the last hour (${was} at the previous check)`) },
  { id: "runners_down", title: "Runners down", level: "warning", source: "worker",
    check: rising("na_runners", l => l.status !== "ok", (n, was) => `${n} runners not ok (${was} at the previous check)`) },
  { id: "token_guessing", title: "Token guessing", level: "warning", source: "services",
    check: perSecond("na_mcp_unauthorized_total", 0.5, "mcp", r => `${round2(r)} refused tokens a second at /mcp since the previous check`) },
  { id: "agents_over_limit", title: "Agents over their limit", level: "warning", source: "services",
    check: perSecond("na_mcp_limited_total", 0.2, "mcp", r => `${round2(r)} calls a second refused for the per-member limit since the previous check`) },
  { id: "project_sends_a_lot", title: "A project sends a lot", level: "warning", source: "worker",
    check: anyOver0("na_projects_over_events_alert", n => `${n} projects over EVENTS_A_DAY_ALERT today`) },
  // billing design 2026-11-30: Free's limit is soft in beta; the owner hears of it, the project's events all stay
  { id: "free_over_limit", title: "Free projects over their limit", level: "warning", source: "worker",
    check: anyOver0("na_free_projects_over_limit", n => `${n} Free projects over 1,000,000 events this month (ingest goes on)`) },
  { id: "ingest_stopped", title: "Ingest stopped", level: "error", source: "worker",
    check: now => [...perRegion(now, "na_events_hour_yesterday")].flatMap(([key, yesterday]) => {
      if (yesterday < INGEST_TRAFFIC_MIN) return [];
      if ((of(now, "na_events_windows_hour_yesterday", l => l.region === key)[0]?.value ?? 0) < INGEST_WINDOWS_MIN) return [];
      const age = of(now, "na_events_newest_age_seconds", l => l.region === key)[0]?.value;
      if (age !== undefined && (age <= 600 || yesterday * age / 3600 < INGEST_SILENT_EVENTS)) return [];
      return [{ key, detail: `${age === undefined ? "no event since yesterday" : `no new event for ${age} s`}; ${yesterday} came in the same hour yesterday` }];
    }) },
  { id: "rollups_behind", title: "Rollups behind", level: "error", source: "worker",
    check: now => of(now, "na_jobs_last_done_seconds", l => l.kind === "rollups").filter(x => x.value > 1800)
      .map(x => ({ key: x.labels.region ?? "", detail: `rollups last finished ${x.value} s ago` })) },
  { id: "rollup_pass_slow", title: "Rollup pass slow", level: "warning", source: "worker",
    check: now => [...perRegion(now, "na_rollup_pass_seconds")].filter(([, n]) => n > 300).map(([key, n]) => ({ key, detail: `the rollup pass took ${n} s, or has run that long` })) },
  { id: "rollups_failing", title: "Rollups failing", level: "error", source: "worker",
    check: anyOver0("na_rollup_failed", n => `${n} projects' rollups failed in the last pass; their days keep the numbers of their last good build until the next pass`) },
  { id: "sources_not_syncing", title: "Sources not syncing", level: "warning", source: "worker",
    check: (now, prev) => {
      const errors = rising("na_sources", l => l.status === "error", (n, was) => `${n} sources in error (${was} at the previous check)`)(now, prev);
      const stale = anyOver0("na_sources_stale", n => `${n} sources with no good sync in three hours`)(now);
      const keys = [...new Set([...stale, ...errors].map(f => f.key))];
      return keys.map(key => ({ key, detail: [...stale, ...errors].filter(f => f.key === key).map(f => f.detail).join("; ") }));
    } },
  { id: "connectors_failing", title: "Connectors failing", level: "warning", source: "worker",
    check: rising("na_connectors", l => l.status === "error", (n, was) => `${n} connectors in error (${was} at the previous check)`) },
  { id: "api_errors", title: "API errors", level: "error", source: "services",
    check: (now, prev) => {
      if (!prev) return [];
      const bad = increase(now, prev, "na_api_requests_total", l => l.status === "5xx"), all = increase(now, prev, "na_api_requests_total");
      return bad >= 5 && bad / all > 0.05 ? [{ key: "api", detail: `${bad} of ${all} App API requests answered 5xx since the previous check` }] : [];
    } },
  { id: "events_not_delivered", title: "Events not delivered", level: "error", source: "services",
    check: (now, prev) => {
      if (!prev) return [];
      const n = increase(now, prev, "na_edge_delivery_losses_total");
      return n > 0 ? [{ key: "edge", detail: `${n} reports since the previous check that the edge could not hand events to Kafka (the capture or edge log has "events not delivered to Kafka")` }] : [];
    } },
  { id: "dlq", title: "Events in the dead-letter topic", level: "warning", source: "dlq",
    check: now => of(now, "na_dlq_messages_24h").filter(x => x.value > 0)
      .map(x => ({ key: x.labels.topic ?? "", detail: `${x.value} events the ingest couldn't store in the last day (infra/redpanda/dlq.sh list)` })) },
  { id: "wal_archive_failing", title: "Postgres WAL archive failing", level: "error", source: "worker",
    check: anyOver0("na_pg_wal_archive_failing", () => "the last WAL segment Postgres tried to archive to R2 failed: point-in-time recovery has a gap") },
  { id: "clickhouse_near_cap", title: "ClickHouse near its memory cap", level: "warning", source: "worker",
    check: (now, prev) => {
      if (!prev) return [];
      const was = perRegion(prev.samples, "na_clickhouse_memory_ratio");
      return [...perRegion(now, "na_clickhouse_memory_ratio")].filter(([key, r]) => r > CLICKHOUSE_CAP_RATIO && (was.get(key) ?? 0) > CLICKHOUSE_CAP_RATIO)
        .map(([key, r]) => ({ key, detail: `memory in use ${Math.round(r * 100)}% of its cap at two checks in a row: growth step 1 (ClickHouse on its own server)` }));
    } },
  { id: "clickhouse_data_large", title: "ClickHouse data large", level: "warning", source: "worker",
    check: now => [...perRegion(now, "na_clickhouse_data_bytes")].filter(([, b]) => b > CLICKHOUSE_DATA_MAX)
      .map(([key, b]) => ({ key, detail: `${Math.round(b / 1024 ** 3)} GB of data: growth step 1 (ClickHouse on its own server)` })) },
];

/** The alerts that fire, and the rules that could be checked (their source was read). */
export function evaluate(now: Snapshot, prev: Snapshot | null, rules = RULES): { alerts: Alert[]; evaluated: string[] } {
  const alerts: Alert[] = [], evaluated: string[] = [];
  for (const r of rules) {
    const src = now.sources[r.source];
    if (!src) continue;
    evaluated.push(r.id);
    const before = prev?.sources[r.source];
    const p = before && before.at < src.at ? { samples: before.samples, seconds: (src.at - before.at) / 1000 } : undefined;
    for (const f of r.check(src.samples, p)) alerts.push({ rule: r.id, key: f.key, title: r.title, level: r.level, detail: f.detail });
  }
  return { alerts, evaluated };
}

/** Which alerts were sent within their hour, and which cleared. */
export interface AlertLog {
  /** True when `name` wasn't sent within `ms`, and marks it sent now. */
  claim(name: string, ms: number): Promise<boolean>;
  /** Clears the alerts of these rules that no longer fire; returns their names. */
  resolve(rules: string[], firing: string[]): Promise<string[]>;
}

/** The alert log in the region's `job_lease` (the `scheduler` role reads and writes it): a row per alert sent, until its hour is up. */
export const leaseAlerts = (db: pg.Pool): AlertLog => ({
  async claim(name, ms) {
    const r = await db.query(
      `INSERT INTO job_lease (name, holder, until) VALUES ($1, 'watchdog', now() + ($2 || ' milliseconds')::interval)
       ON CONFLICT (name) DO UPDATE SET until = EXCLUDED.until WHERE job_lease.until < now() RETURNING name`, [name, String(ms)]);
    return (r.rowCount ?? 0) > 0;
  },
  async resolve(rules, firing) {
    const r = await db.query<{ name: string }>(
      `DELETE FROM job_lease WHERE name LIKE 'alert:%' AND split_part(name, ':', 2) = ANY($1::text[]) AND NOT (name = ANY($2::text[])) RETURNING name`, [rules, firing]);
    return r.rows.map(x => x.name);
  },
});

const HOUR = 60 * 60_000;
const alertName = (a: Pick<Alert, "rule" | "key">) => `alert:${a.rule}:${a.key}`;

/**
 * One round: read every source, check the rules, send what fires (once an hour each), clear what stopped. Returns the
 * snapshot for the next round's rates: a source that failed keeps its last good read.
 */
export async function watch(o: {
  sources: Record<string, () => Promise<Sample[]>>; prev: Snapshot | null; log: AlertLog; send: (a: Alert) => void;
  line?: (l: Record<string, unknown>) => void; now?: () => number; everyMs?: number;
}): Promise<Snapshot> {
  const now = o.now ?? Date.now, line = o.line ?? (l => console.log(JSON.stringify(l)));
  const read: Snapshot = { sources: {} }, failed: Alert[] = [];
  await Promise.all(Object.entries(o.sources).map(async ([name, get]) => {
    try { read.sources[name] = { at: now(), samples: await get() }; }
    catch (e) { failed.push({ rule: "watchdog", key: name, title: "Watchdog can't read a source", level: "warning", detail: scrubText((e as Error).message).slice(0, 300) }); }
  }));
  const { alerts, evaluated } = evaluate(read, o.prev);
  const all = [...alerts, ...failed];
  for (const a of all) {
    line({ level: a.level === "error" ? "error" : "warn", msg: "alert", alert: `${a.rule}:${a.key}`, detail: a.detail });
    if (await o.log.claim(alertName(a), o.everyMs ?? HOUR)) o.send(a);
  }
  for (const name of await o.log.resolve([...evaluated, "watchdog"], all.map(alertName)))
    line({ level: "info", msg: "alert resolved", alert: name.slice("alert:".length) });
  return { sources: { ...o.prev?.sources, ...read.sources } };
}
