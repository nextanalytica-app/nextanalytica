# Architecture

nextanalytica in one page: every part, its one job, what it talks to and how it grows.

## The flow

```mermaid
flowchart LR
  tag[Tag on a site or app] --> edge[apps/edge<br/>Cloudflare Worker]
  edge -->|Kafka REST proxy| queue[(Redpanda<br/>topic events)]
  queue --> ingest[services/ingest<br/>Go]
  ingest --> ch[(ClickHouse<br/>events, sessions, rollups)]
  worker[apps/worker] --> ch
  worker --> pg[(Postgres<br/>global and regional)]
  api[apps/api<br/>global and regional] --> ch
  api --> pg
  mcp[apps/mcp<br/>your agent's MCP server] --> ch
  mcp --> pg
```

Events go one way: from the tag through the queue into ClickHouse. Everything that reads them (the App API, the MCP
server, the worker's rollups) reads ClickHouse; accounts, projects, keys and jobs live in Postgres.

## Parts

### Capture: `apps/edge`

- **Job:** take events from the tag, check and enrich them (project, channel, country, AI source) and put them on the
  queue.
- **In and out:** HTTPS from browsers and apps; out to Redpanda through Caddy's Kafka REST proxy, one topic.
- **Grows by:** Cloudflare runs it everywhere; nothing to scale on our side. It retries a batch for about 25 seconds, so a
  short server restart loses nothing.

### Queue: Redpanda

- **Job:** hold events until the ingest has written them (7-day retention), so a stopped ingest or ClickHouse loses
  nothing.
- **In and out:** in from the edge; out to the ingest's consumer group `ingest`.
- **Grows by:** more partitions (more ingest instances can read in parallel), then three nodes (step 2).

### Ingestion: `services/ingest`

- **Job:** read the topic, drop duplicates, write `events` and the people tables. Each batch carries a dedup token, so a
  batch written twice after a crash lands once.
- **In and out:** in from Redpanda; out to ClickHouse as `na_ingest`.
- **Grows by:** more instances, up to one per partition.

### Event storage: ClickHouse

- **Job:** keep events and everything computed from them: `events`, `sessions` (filled by `sessions_mv`), people,
  `r_*_daily` rollups, `src_*` copies of connected sources. The schema is `services/ingest/schema.sql`.
- **In and out:** writes from the ingest, the worker and the MCP server; reads from the App API, the MCP server and the
  worker.
- **Grows by:** the growth steps below. Today it runs as a one-node cluster `na` with Keeper inside it
  (`infra/clickhouse/cluster.xml`) and replicated tables, so a replica or a shard is added by configuration.

### App storage: Postgres

- **Job:** accounts, projects, keys, members, connections, jobs and their schedule. A global database for what belongs to
  no region, a regional one per data region.
- **Grows by:** a bigger machine; point-in-time recovery from object storage already runs.

### Serving: `apps/api` and `apps/mcp`

- **Job:** the App API (a global one for sign-in and accounts, a regional one for each region's data) behind the
  website, and the MCP server your agent connects to.
- **Grows by:** more instances behind Caddy; they keep no state of their own.

### Jobs: `apps/worker`

- **Job:** rollups, source syncs, retention, emails and the watchdog that sends alerts to Sentry.
- **Grows by:** more instances; one leader per region queues the schedule.

### The server's front door: Caddy

- **Job:** TLS, routing to the services and the Kafka REST proxy for the edge only.

### Backups

- **Job:** Postgres and ClickHouse every night, copied to object storage, with a weekly restore check. Our cloud only.
- **Self-host:** none. A self-hosted install has no backups: keeping copies is its operator's job.

## ClickHouse users

Each kind of work signs in as its own user with its own limits (`packages/db/src/clickhouse-access.ts`):

| User | Work |
|---|---|
| `na_ingest` | writes events and people |
| `na_worker` | rollups, source copies, purges |
| `na_mcp` | an agent's few writes: cohorts, erasures, rollups rebuilt |
| `na_agent` | your agent's reads, through the MCP server |
| `na_report` | the website's reads, through the App API |
| `na` | migrations and backups |

The readers share the `na_reader` role: a row policy shows them only the project their request names.

## Growth steps

| Step | When | What |
|---|---|---|
| 0 | Done 2026-12-05 | ClickHouse's own logs off |
| 1 | ClickHouse's memory above 70% of its cap for a day, its data above 50 GB or more than 5 million events a day | ClickHouse on its own server (16–32 GB) |
| 2 | Before the first customer with an uptime promise, or the launch | A second ClickHouse replica on another machine, Keeper on three small nodes, Redpanda on three nodes |
| 3 | One node can't hold the data, or a typical agent query takes over 2 seconds | Shards with `Distributed` tables |
| — | Any time one layer is busy | More ingest instances (up to the partitions), more API and MCP instances |

Step 1's memory and data numbers have watchdog alerts (`clickhouse_near_cap`, `clickhouse_data_large`); the
events-a-day number and the agents' query time (`na_agent_query_p95_seconds`, step 3) are in the worker's
`/metrics` without an alert yet.
