/**
 * The worker's metrics (BACKLOG E14.1), read fresh on each scrape: the queue per job kind, the runs of the last hour by
 * state, the runners by state, and projects whose yesterday isn't closed though its time came. RUNBOOK.md says what
 * each alert means and what to do.
 */
import { createServer } from "node:http";
import type pg from "pg";
import type { ClickHouseClient } from "@clickhouse/client";
import type { JobQueue } from "@nextanalytica/db/jobs";
import { canScrape, Metrics } from "@nextanalytica/platform/metrics";
import { scrubText } from "@nextanalytica/platform/logger";

export interface RegionHandle { region: string; db: pg.Pool; q: JobQueue; ch?: ClickHouseClient }

/** Events a project may send in a day before someone looks (D16: no hard limit in beta, an internal alert). */
export const EVENTS_A_DAY_ALERT = Number(process.env.EVENTS_A_DAY_ALERT ?? 2_000_000);

export async function collect(regions: RegionHandle[]): Promise<Metrics> {
  const m = new Metrics();
  for (const { region, db, q, ch } of regions) {
    for (const s of await q.stats()) {
      m.set("na_jobs_waiting", "Jobs due and not taken", { region, kind: s.kind }, s.waiting);
      m.set("na_jobs_running", "Jobs being worked on", { region, kind: s.kind }, s.running);
      m.set("na_jobs_dead_24h", "Jobs that ran out of attempts in the last day", { region, kind: s.kind }, s.dead_24h);
      m.set("na_jobs_oldest_wait_seconds", "How long the oldest due job has waited", { region, kind: s.kind }, s.oldest_wait_s ?? 0);
      // freshness: today's rollups are rebuilt every 10 minutes, so their age is the event-to-rollup lag's floor (E14.1)
      if (s.last_done_s !== null) m.set("na_jobs_last_done_seconds", "Seconds since a job of this kind last finished", { region, kind: s.kind }, s.last_done_s);
    }
    for (const r of (await db.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM run WHERE coalesce(finished_at, fired_at, created_at) > now() - interval '1 hour' GROUP BY status`)).rows)
      m.set("na_runs_last_hour", "Scheduled runs of the last hour by state", { region, status: r.status }, r.n);
    for (const r of (await db.query<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM runner GROUP BY status")).rows)
      m.set("na_runners", "Runners by state", { region, status: r.status }, r.n);
    // yesterday should be closed by 03:00 in the project's zone; alert when it isn't by 05:00
    const late = (await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM project p WHERE p.deleted_at IS NULL AND (now() AT TIME ZONE p.tz)::time >= '05:00'
         AND NOT EXISTS (SELECT 1 FROM rollup_day d WHERE d.project_id = p.id AND d.day = (now() AT TIME ZONE p.tz)::date - 1 AND d.closed_at IS NOT NULL)`)).rows[0]!.n;
    m.set("na_rollup_days_late", "Projects whose yesterday is not closed by 05:00 in their zone", { region }, late);
    // the last rollup pass: how long it took (a running one, how long so far) and how many projects failed in it
    const pass = (await db.query<{ s: number; failed: number }>("SELECT extract(epoch FROM coalesce(finished_at, now()) - started_at)::int AS s, failed FROM rollup_pass")).rows[0];
    if (pass) {
      m.set("na_rollup_pass_seconds", "Seconds the last rollup pass took, or the running one has taken", { region }, pass.s);
      m.set("na_rollup_failed", "Projects whose rollup failed in the last finished pass", { region }, pass.failed);
    }
    // Free projects over their month's events, as the last hourly count saw them (usage.ts; billing design 2026-11-30)
    const freeOver = (await db.query<{ n: number }>("SELECT count(DISTINCT project_id)::int AS n FROM project_usage WHERE free_over AND counted_at > now() - interval '2 hours'")).rows[0]!.n;
    m.set("na_free_projects_over_limit", "Free projects over their month's events (ingest goes on)", { region }, freeOver);
    // sources: by state, and how many haven't synced in three hours (an hourly sync failing, or a vendor down)
    for (const r of (await db.query<{ kind: string; status: string; n: number }>("SELECT kind, status, count(*)::int AS n FROM source WHERE status <> 'disconnected' GROUP BY 1, 2")).rows)
      m.set("na_sources", "Connected sources by kind and state", { region, kind: r.kind, status: r.status }, r.n);
    const stale = (await db.query<{ kind: string; n: number }>(
      `SELECT s.kind, count(*)::int AS n FROM source s LEFT JOIN source_sync y ON y.source_id = s.id
       WHERE s.status <> 'disconnected' AND s.connected_at < now() - interval '3 hours' AND (y.last_success_at IS NULL OR y.last_success_at < now() - interval '3 hours') GROUP BY 1`)).rows;
    for (const r of stale) m.set("na_sources_stale", "Sources with no good sync in three hours", { region, kind: r.kind }, r.n);
    for (const r of (await db.query<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM connector WHERE status <> 'disconnected' GROUP BY 1")).rows)
      m.set("na_connectors", "Connectors by state", { region, status: r.status }, r.n);
    // Postgres's WAL archive to R2 (point-in-time recovery, infra/backup): its last attempt failed. 0 with archiving off.
    const archive = (await db.query<{ failing: number }>(
      `SELECT (current_setting('archive_mode') <> 'off' AND last_failed_time IS NOT NULL
               AND (last_archived_time IS NULL OR last_failed_time > last_archived_time))::int AS failing FROM pg_stat_archiver`)).rows[0];
    m.set("na_pg_wal_archive_failing", "1 while Postgres's last WAL archive attempt failed", { region }, archive?.failing ?? 0);
    if (ch) {
      // one row: a UNION's rows come back in any order; `newest` is how long ago the newest event arrived (ingest alive);
      // `hour_yesterday`, the same hour a day ago, and how many of its six ten-minute windows had events, say whether a
      // quiet ten minutes now is odd (the watchdog's ingest alert)
      const r = (await (await ch.query({ query: `SELECT sum(c) AS events, countIf(t > {limit:UInt64}) AS over, dateDiff('second', max(newest), now64(3)) AS newest_age, sum(y) AS hour_yesterday,
          length(arrayDistinct(arrayFlatten(groupArray(w)))) AS windows_yesterday
        FROM (SELECT project_id, countIf(day >= today() - 1) AS c, countIf(day = today()) AS t, max(received_at) AS newest,
                countIf(received_at >= now() - INTERVAL 25 HOUR AND received_at < now() - INTERVAL 24 HOUR) AS y,
                groupUniqArrayIf(least(intDiv(dateDiff('second', received_at, now() - INTERVAL 24 HOUR), 600), 5),
                  received_at >= now() - INTERVAL 25 HOUR AND received_at < now() - INTERVAL 24 HOUR) AS w
              FROM events WHERE day >= today() - 2 GROUP BY project_id)`, query_params: { limit: EVENTS_A_DAY_ALERT }, format: "JSONEachRow" })).json<{ events: string; over: string; newest_age: string; hour_yesterday: string; windows_yesterday: string }>())[0];
      m.set("na_events_since_yesterday", "Events stored since yesterday, all projects", { region }, Number(r?.events ?? 0));
      m.set("na_events_hour_yesterday", "Events that arrived in the same hour yesterday, all projects", { region }, Number(r?.hour_yesterday ?? 0));
      m.set("na_events_windows_hour_yesterday", "Ten-minute windows of that hour (of 6) with events, all projects", { region }, Number(r?.windows_yesterday ?? 0));
      if (Number(r?.events ?? 0) > 0) m.set("na_events_newest_age_seconds", "Seconds since the newest event arrived, all projects", { region }, Number(r!.newest_age));
      m.set("na_projects_over_events_alert", "Projects over the day's event alert (EVENTS_A_DAY_ALERT)", { region }, Number(r?.over ?? 0));
      // growth steps (docs/ARCHITECTURE.md): tracked memory (what the cap is enforced against, not the process's resident size) as a share of the server's cap, data on disk, and how long
      // the agents' queries take (p95 over the last hour; 0 with none). The first two have alerts (watchdog.ts).
      const g = (await (await ch.query({ query: `SELECT
          (SELECT toFloat64(value) FROM system.metrics WHERE metric = 'MemoryTracking') /
            nullIf((SELECT toFloat64(value) FROM system.server_settings WHERE name = 'max_server_memory_usage'), 0) AS ratio,
          (SELECT sum(bytes_on_disk) FROM system.parts WHERE active AND database = currentDatabase()) AS bytes,
          (SELECT quantileOrDefault(0.95)(query_duration_ms) / 1000 FROM system.query_log
             WHERE event_time > now() - INTERVAL 1 HOUR AND type = 'QueryFinish' AND user = 'na_agent') AS p95`, format: "JSONEachRow" }))
        .json<{ ratio: number | null; bytes: string; p95: number }>())[0];
      m.set("na_clickhouse_memory_ratio", "ClickHouse's tracked memory (MemoryTracking) as a share of its cap (max_server_memory_usage)", { region }, Math.round(Number(g?.ratio ?? 0) * 1000) / 1000);
      m.set("na_clickhouse_data_bytes", "Bytes on disk of the region's ClickHouse database", { region }, Number(g?.bytes ?? 0));
      m.set("na_agent_query_p95_seconds", "95th percentile of the agents' ClickHouse query time over the last hour", { region }, Number(g?.p95 ?? 0));
    }
  }
  return m;
}

/** GET /metrics with METRICS_TOKEN as a bearer; anything else is 404. */
export function serveMetrics(port: number, token: string | undefined, regions: RegionHandle[]) {
  const server = createServer(async (req, res) => {
    if (req.method !== "GET" || req.url !== "/metrics" || !canScrape(req.headers.authorization, token)) { res.writeHead(404).end(); return; }
    try { res.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end((await collect(regions)).render()); }
    catch (e) { res.writeHead(500).end(); console.error(JSON.stringify({ level: "error", msg: "metrics failed", error: scrubText((e as Error).message) })); }
  });
  server.listen(port);
  return server;
}
