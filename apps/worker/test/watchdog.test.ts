import { describe, expect, it } from "vitest";
import { evaluate, parseMetrics, RULES, scrape, watch, type Alert, type AlertLog, type Sample, type Snapshot } from "../src/watchdog.ts";

const s = (name: string, labels: Record<string, string>, value: number): Sample => ({ name, labels, value });
/** A snapshot with one source read `secondsAgo` before now. */
const snap = (sources: Record<string, Sample[]>, at = 1_000_000_000): Snapshot =>
  ({ sources: Object.fromEntries(Object.entries(sources).map(([k, samples]) => [k, { at, samples }])) });
const fired = (now: Snapshot, prev: Snapshot | null = null) => evaluate(now, prev).alerts.map(a => `${a.rule}:${a.key}`).sort();

describe("parseMetrics", () => {
  it("reads the Prometheus text the services render, and adds labels of its own", () => {
    const text = [
      "# HELP na_jobs_dead_24h Jobs that ran out of attempts in the last day",
      "# TYPE na_jobs_dead_24h gauge",
      'na_jobs_dead_24h{kind="rollups",region="eu"} 2',
      "na_mcp_unauthorized_total 17",
      "",
    ].join("\n");
    expect(parseMetrics(text, { instance: "mcp" })).toEqual([
      s("na_jobs_dead_24h", { kind: "rollups", region: "eu", instance: "mcp" }, 2),
      s("na_mcp_unauthorized_total", { instance: "mcp" }, 17),
    ]);
  });
});

describe("scrape", () => {
  it("reads each service's /metrics with the token, each sample labelled with its host", async () => {
    const asked: string[] = [];
    const f = (async (url: string, init: RequestInit) => {
      asked.push(`${url} ${(init.headers as Record<string, string>).authorization}`);
      return new Response(url.includes("mcp") ? "na_mcp_limited_total 3\n" : 'na_api_requests_total{method="GET",status="2xx"} 9\n');
    }) as unknown as typeof fetch;
    expect(await scrape(["http://api-eu:8790/metrics", "http://mcp:8787/metrics"], "t0k", f)).toEqual([
      s("na_api_requests_total", { method: "GET", status: "2xx", instance: "api-eu" }, 9),
      s("na_mcp_limited_total", { instance: "mcp" }, 3),
    ]);
    expect(asked).toEqual(["http://api-eu:8790/metrics Bearer t0k", "http://mcp:8787/metrics Bearer t0k"]);
  });
  it("a service that doesn't answer 200 fails the read", async () => {
    const f = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    await expect(scrape(["http://mcp:8787/metrics"], "t0k", f)).rejects.toThrow(/mcp:8787.*404/);
  });
});

describe("the alert rules (docs/RUNBOOK.md, Alerts: the same thresholds)", () => {
  it("each rule of the runbook's table is here once", () => {
    expect(RULES.map(r => r.id)).toEqual([
      "dead_jobs", "queue_behind", "days_not_closed", "runs_failing", "runners_down", "token_guessing", "agents_over_limit",
      "project_sends_a_lot", "free_over_limit", "ingest_stopped", "rollups_behind", "rollup_pass_slow", "rollups_failing", "sources_not_syncing", "connectors_failing", "api_errors", "events_not_delivered",
      "dlq", "wal_archive_failing", "clickhouse_near_cap", "clickhouse_data_large",
    ]);
  });

  it("events not delivered: the counter rose since the previous check, an error", () => {
    const w = (n: number) => [s("na_edge_delivery_losses_total", { instance: "api" }, n)];
    expect(fired(snap({ services: w(3) }), snap({ services: w(1) }, 999_700_000))).toEqual(["events_not_delivered:edge"]);
    expect(RULES.find(r => r.id === "events_not_delivered")?.level).toBe("error");
  });
  it("events not delivered: no alert on the first check", () => {
    expect(fired(snap({ services: [s("na_edge_delivery_losses_total", { instance: "api" }, 3)] }))).toEqual([]);
  });
  it("events not delivered: no alert when the counter did not move", () => {
    const w = [s("na_edge_delivery_losses_total", { instance: "api" }, 3)];
    expect(fired(snap({ services: w }), snap({ services: w }, 999_700_000))).toEqual([]);
  });
  it("events not delivered: a restarted API (the counter went down) counts what it reads", () => {
    const w = (n: number) => [s("na_edge_delivery_losses_total", { instance: "api" }, n)];
    expect(fired(snap({ services: w(1) }), snap({ services: w(3) }, 999_700_000))).toEqual(["events_not_delivered:edge"]);
  });
  it("events not delivered: a series that appears for the first time fires", () => {
    const before = [s("na_api_requests_total", { method: "GET", status: "2xx", instance: "api" }, 5)];
    expect(fired(snap({ services: [s("na_edge_delivery_losses_total", { instance: "api" }, 2)] }), snap({ services: before }, 999_700_000))).toEqual(["events_not_delivered:edge"]);
  });

  it("ClickHouse near its cap: above 70% at two checks in a row, a warning", () => {
    const w = (ratio: number) => [s("na_clickhouse_memory_ratio", { region: "eu" }, ratio)];
    expect(fired(snap({ worker: w(0.71) }))).toEqual([]); // no previous check yet
    expect(fired(snap({ worker: w(0.71) }), snap({ worker: w(0.69) }, 999_700_000))).toEqual([]);
    expect(fired(snap({ worker: w(0.7) }), snap({ worker: w(0.9) }, 999_700_000))).toEqual([]);
    expect(fired(snap({ worker: w(0.71) }), snap({ worker: w(0.71) }, 999_700_000))).toEqual(["clickhouse_near_cap:eu"]);
    expect(RULES.find(r => r.id === "clickhouse_near_cap")?.level).toBe("warning");
  });

  it("ClickHouse data large: over 50 GB, a warning", () => {
    const w = (bytes: number) => [s("na_clickhouse_data_bytes", { region: "eu" }, bytes)];
    expect(fired(snap({ worker: w(50 * 1024 ** 3) }))).toEqual([]);
    expect(fired(snap({ worker: w(50 * 1024 ** 3 + 1) }))).toEqual(["clickhouse_data_large:eu"]);
    expect(RULES.find(r => r.id === "clickhouse_data_large")?.level).toBe("warning");
  });

  it("Free projects over their month's events: over 0, a warning (ingest goes on)", () => {
    expect(fired(snap({ worker: [s("na_free_projects_over_limit", { region: "eu" }, 0)] }))).toEqual([]);
    expect(fired(snap({ worker: [s("na_free_projects_over_limit", { region: "eu" }, 2)] }))).toEqual(["free_over_limit:eu"]);
    expect(RULES.find(r => r.id === "free_over_limit")?.level).toBe("warning");
  });

  it("dead jobs: any in the last day, one alert a region", () => {
    expect(fired(snap({ worker: [s("na_jobs_dead_24h", { region: "eu", kind: "rollups" }, 0)] }))).toEqual([]);
    const a = evaluate(snap({ worker: [s("na_jobs_dead_24h", { region: "eu", kind: "rollups" }, 2), s("na_jobs_dead_24h", { region: "eu", kind: "fx" }, 1)] }), null).alerts;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ rule: "dead_jobs", key: "eu", level: "error" });
    expect(a[0]!.detail).toContain("rollups 2");
  });

  it("queue behind: fire_due over 120 s, any other kind over 900 s", () => {
    const wait = (kind: string, v: number) => s("na_jobs_oldest_wait_seconds", { region: "eu", kind }, v);
    expect(fired(snap({ worker: [wait("fire_due", 120), wait("rollups", 900)] }))).toEqual([]);
    expect(fired(snap({ worker: [wait("fire_due", 121)] }))).toEqual(["queue_behind:eu"]);
    expect(fired(snap({ worker: [wait("rollups", 901)] }))).toEqual(["queue_behind:eu"]);
  });

  it("rollup pass slow over 300 s (warning); any failed project an error", () => {
    const pass = (seconds: number, failed: number) => [s("na_rollup_pass_seconds", { region: "eu" }, seconds), s("na_rollup_failed", { region: "eu" }, failed)];
    expect(fired(snap({ worker: pass(300, 0) }))).toEqual([]);
    expect(fired(snap({ worker: pass(301, 0) }))).toEqual(["rollup_pass_slow:eu"]);
    expect(fired(snap({ worker: pass(12, 2) }))).toEqual(["rollups_failing:eu"]);
    expect(RULES.find(r => r.id === "rollup_pass_slow")!.level).toBe("warning");
    expect(RULES.find(r => r.id === "rollups_failing")!.level).toBe("error");
  });

  it("days not closed and a project sending a lot: over 0", () => {
    expect(fired(snap({ worker: [s("na_rollup_days_late", { region: "eu" }, 0), s("na_projects_over_events_alert", { region: "eu" }, 0)] }))).toEqual([]);
    expect(fired(snap({ worker: [s("na_rollup_days_late", { region: "eu" }, 1), s("na_projects_over_events_alert", { region: "eu" }, 1)] })))
      .toEqual(["days_not_closed:eu", "project_sends_a_lot:eu"]);
  });

  it("rising: more failed, missed or stalled runs, or runners not ok, than at the previous check; nothing on the first", () => {
    const runs = (failed: number, missed: number, done: number) => [
      s("na_runs_last_hour", { region: "eu", status: "failed" }, failed), s("na_runs_last_hour", { region: "eu", status: "missed" }, missed),
      s("na_runs_last_hour", { region: "eu", status: "done" }, done)];
    const runners = (paused: number) => [s("na_runners", { region: "eu", status: "ok" }, 4), s("na_runners", { region: "eu", status: "paused" }, paused)];
    expect(fired(snap({ worker: [...runs(3, 1, 0), ...runners(2)] }))).toEqual([]);
    const prev = snap({ worker: [...runs(1, 1, 9), ...runners(1)] }, 999_700_000);
    expect(fired(snap({ worker: [...runs(1, 1, 30), ...runners(1)] }), prev)).toEqual([]);
    expect(fired(snap({ worker: [...runs(2, 1, 0), ...runners(2)] }), prev)).toEqual(["runners_down:eu", "runs_failing:eu"]);
  });

  it("ingest stopped: no event for 10 minutes while every ten minutes of the same hour yesterday had events", () => {
    const w = (age: number | null, yesterday: number, windows = 6) => [
      ...(age === null ? [] : [s("na_events_newest_age_seconds", { region: "eu" }, age)]),
      s("na_events_hour_yesterday", { region: "eu" }, yesterday), s("na_events_windows_hour_yesterday", { region: "eu" }, windows)];
    expect(fired(snap({ worker: w(601, 10) }))).toEqual([]);   // a quiet hour: nothing expected
    expect(fired(snap({ worker: w(600, 500) }))).toEqual([]);
    expect(fired(snap({ worker: w(601, 500) }))).toEqual(["ingest_stopped:eu"]);
    expect(fired(snap({ worker: w(null, 500) }))).toEqual(["ingest_stopped:eu"]); // nothing at all since yesterday
    // 2026-12-01: one visitor's burst of 300 events, then 20 quiet minutes, is normal for a small site, not the ingest stopping
    expect(fired(snap({ worker: w(1442, 300, 3) }))).toEqual([]);
    expect(fired(snap({ worker: w(1442, 300, 5) }))).toEqual([]);
    // 2026-12-09: a small site's quiet minutes are not a stop: the silence must be as long as 50 typical gaps between events
    expect(fired(snap({ worker: w(754, 64) }))).toEqual([]);
    expect(fired(snap({ worker: w(1397, 60) }))).toEqual([]);
    expect(fired(snap({ worker: w(1096, 70) }))).toEqual([]);
    expect(fired(snap({ worker: w(3000, 64) }))).toEqual(["ingest_stopped:eu"]); // 53 events expected in that silence
  });

  it("rollups behind: none done for half an hour", () => {
    expect(fired(snap({ worker: [s("na_jobs_last_done_seconds", { region: "eu", kind: "rollups" }, 1800)] }))).toEqual([]);
    expect(fired(snap({ worker: [s("na_jobs_last_done_seconds", { region: "eu", kind: "rollups" }, 1801), s("na_jobs_last_done_seconds", { region: "eu", kind: "fx" }, 99_999)] })))
      .toEqual(["rollups_behind:eu"]);
  });

  it("sources: any stale, or more in error than before; connectors: more in error than before", () => {
    const w = (stale: number, srcErr: number, conErr: number) => [
      s("na_sources_stale", { region: "eu", kind: "ga4" }, stale), s("na_sources", { region: "eu", kind: "ga4", status: "error" }, srcErr),
      s("na_connectors", { region: "eu", status: "error" }, conErr)];
    const prev = snap({ worker: w(0, 1, 1) }, 999_700_000);
    expect(fired(snap({ worker: w(0, 1, 1) }), prev)).toEqual([]);
    expect(fired(snap({ worker: w(1, 1, 1) }), prev)).toEqual(["sources_not_syncing:eu"]);
    expect(fired(snap({ worker: w(0, 2, 2) }), prev)).toEqual(["connectors_failing:eu", "sources_not_syncing:eu"]);
  });

  it("rates from the services' counters between two checks: token guessing, agents over their limit, API errors", () => {
    const svc = (unauth: number, limited: number, ok: number, bad: number) => [
      s("na_mcp_unauthorized_total", { instance: "mcp" }, unauth), s("na_mcp_limited_total", { instance: "mcp" }, limited),
      s("na_api_requests_total", { instance: "api-eu", method: "GET", status: "2xx" }, ok), s("na_api_requests_total", { instance: "api-eu", method: "GET", status: "5xx" }, bad)];
    const prev = snap({ services: svc(100, 10, 1000, 10) }, 1_000_000_000 - 300_000); // five minutes before
    expect(fired(snap({ services: svc(100, 10, 1000, 10) }))).toEqual([]); // no previous check: no rate yet
    expect(fired(snap({ services: svc(250, 70, 2000, 14) }), prev)).toEqual([]); // 0.5/s refused, 0.2/s limited, 4 errors
    expect(fired(snap({ services: svc(251, 71, 1095, 16) }), prev)).toEqual(["agents_over_limit:mcp", "api_errors:api", "token_guessing:mcp"]);
    // a restarted service starts its counters again: the new value is the increase
    expect(fired(snap({ services: svc(3, 1, 50, 0) }), prev)).toEqual([]);
  });

  it("the dead-letter topic: anything new in the last day", () => {
    expect(fired(snap({ dlq: [s("na_dlq_messages_24h", { topic: "events-dlq" }, 0)] }))).toEqual([]);
    expect(fired(snap({ dlq: [s("na_dlq_messages_24h", { topic: "events-dlq" }, 3)] }))).toEqual(["dlq:events-dlq"]);
  });

  it("Postgres's WAL archive failing", () => {
    expect(fired(snap({ worker: [s("na_pg_wal_archive_failing", { region: "eu" }, 0)] }))).toEqual([]);
    expect(fired(snap({ worker: [s("na_pg_wal_archive_failing", { region: "eu" }, 1)] }))).toEqual(["wal_archive_failing:eu"]);
  });

  it("only the rules whose source was read are evaluated (and so may be resolved)", () => {
    const { evaluated } = evaluate(snap({ dlq: [] }), null);
    expect(evaluated).toEqual(["dlq"]);
  });
});

/** The alert log in memory, as job_lease rows would be: a name taken until a time. */
const memoryLog = (clock: { now: number }) => {
  const until = new Map<string, number>();
  const log: AlertLog & { until: Map<string, number> } = {
    until,
    async claim(name, ms) { if ((until.get(name) ?? 0) > clock.now) return false; until.set(name, clock.now + ms); return true; },
    async resolve(rules, firing) {
      const gone = [...until.keys()].filter(n => rules.includes(n.split(":")[1]!) && !firing.includes(n));
      for (const n of gone) until.delete(n);
      return gone;
    },
  };
  return log;
};

describe("watch: one round", () => {
  const dead = (n: number) => async () => [s("na_jobs_dead_24h", { region: "eu", kind: "rollups" }, n)];

  it("reports a firing alert once an hour while it fires, and again at once after it cleared", async () => {
    const clock = { now: 1_000_000_000 }, log = memoryLog(clock), sent: Alert[] = [], lines: Record<string, unknown>[] = [];
    const round = (n: number, prev: Snapshot | null) => watch({ sources: { worker: dead(n) }, prev, log, send: a => sent.push(a), line: l => lines.push(l), now: () => clock.now });
    let prev = await round(1, null);
    expect(sent.map(a => a.rule)).toEqual(["dead_jobs"]);
    clock.now += 5 * 60_000; prev = await round(1, prev);
    clock.now += 50 * 60_000; prev = await round(1, prev);
    expect(sent).toHaveLength(1); // still firing, within the hour: not again
    clock.now += 6 * 60_000; prev = await round(1, prev);
    expect(sent).toHaveLength(2); // an hour on, still firing: once more
    clock.now += 5 * 60_000; prev = await round(0, prev);
    expect(lines.some(l => l.msg === "alert resolved" && l.alert === "dead_jobs:eu")).toBe(true);
    clock.now += 5 * 60_000; prev = await round(1, prev);
    expect(sent).toHaveLength(3); // fired again after clearing: reported at once
  });

  it("a source it can't read is an alert of its own, and its rules are neither fired nor resolved", async () => {
    const clock = { now: 1_000_000_000 }, log = memoryLog(clock), sent: Alert[] = [];
    let prev = await watch({ sources: { worker: dead(1) }, prev: null, log, send: a => sent.push(a), line: () => undefined, now: () => clock.now });
    clock.now += 5 * 60_000;
    prev = await watch({ sources: { worker: async () => { throw new Error("connect ECONNREFUSED postgres://scheduler:hunter2@postgres/na_eu"); } }, prev, log, send: a => sent.push(a), line: () => undefined, now: () => clock.now });
    expect(sent.map(a => `${a.rule}:${a.key}`)).toEqual(["dead_jobs:eu", "watchdog:worker"]);
    expect(sent[1]!.detail).not.toContain("hunter2");
    expect(log.until.has("alert:dead_jobs:eu")).toBe(true); // not resolved by a failed read
    expect(prev.sources.worker).toBeDefined(); // the last good read is kept for the next rates
  });
});
