/**
 * ClickHouse's second lock (DATA-ARCHITECTURE §12 Isolation, BACKLOG E4.4, E13.6): the agents' and screens' reads go
 * through the `na_reader` role, and a row policy on every project table shows that role only the project its request
 * names in the `X-NA-Project` HTTP header (`scopeClient` in packages/data sends it). A read that forgot its project
 * filter gets nothing instead of another project; a read with no project named gets nothing at all. Every other user
 * (ingest, the worker, migrations) keeps every row.
 *
 * Why a header and not a setting (security review 2026-11-30): the policy used to match the `SQL_na_project` setting,
 * and a query's own `SETTINGS SQL_na_project = '…'` changed it. ClickHouse's setting constraints can't tell a setting
 * sent with the request from one in the query's text (CONST forbids both, CHANGEABLE_IN_READONLY allows both), but no
 * SQL can change the request's headers. `getClientHTTPHeader` needs `allow_get_client_http_header`, which the readers
 * have fixed (CONST): a query that turns it off fails instead of reading. The readers connect over HTTP only.
 */
export const READER_ROLE = "na_reader";
/** The old scope; scopeClient still sends it alongside the header, so either side may be deployed first. */
export const PROJECT_SETTING = "SQL_na_project";
export const READER_HEADER = "X-NA-Project";
/**
 * Tables the reader reads whole, each with why: nothing in them belongs to a project. Every other table without the
 * row policy (no project_id, a materialized view, a view's inner table) is closed to the reader: reading a
 * materialized view reads its target past the target's policy.
 */
export const READER_UNSCOPED: Record<string, string> = {
  fx_daily: "the ECB's public exchange rates, the same for every project",
};

const id = (s: string) => `\`${s.replace(/`/g, "")}\``;

/**
 * The role, its grant, the two policies per project table (`tables`) and a revoke on every other table (`others`) not
 * in READER_UNSCOPED; every statement can run again.
 */
export const readerAccess = (database: string, tables: string[], others: string[] = []) => [
  `CREATE ROLE IF NOT EXISTS ${READER_ROLE}`,
  `GRANT SELECT ON ${id(database)}.* TO ${READER_ROLE}`,
  ...others.filter(t => !tables.includes(t) && !(t in READER_UNSCOPED)).map(t => `REVOKE SELECT ON ${id(database)}.${id(t)} FROM ${READER_ROLE}`),
  ...tables.flatMap(t => [
    `CREATE ROW POLICY OR REPLACE na_scoped ON ${id(database)}.${id(t)} FOR SELECT USING project_id = getClientHTTPHeader('${READER_HEADER}') TO ${READER_ROLE}`,
    `CREATE ROW POLICY IF NOT EXISTS na_all ON ${id(database)}.${id(t)} FOR SELECT USING 1 TO ALL EXCEPT ${READER_ROLE}`,
  ]),
];

/**
 * The readers' profiles (E4.7): the agents' (`na_agent`, the MCP server) get 30 seconds a query, the screens'
 * (`na_report`, the App API) 10. `MAX` makes each a ceiling: a query can ask for less time, never more.
 */
export const READER_PROFILES = { na_agent: 30, na_report: 10 } as const;
/**
 * Memory, as ceilings too (security review 2026-11-29; one-node cluster 2026-12-05): 768 MiB a query, and for all of a
 * reader's queries at once 768 MiB (the agents) or 512 MiB (the screens), at most 20 at a time each. The readers together
 * stay at or under 1.25 GiB of ClickHouse's 2 GiB cap (infra/clickhouse/memory.xml), so at least 0.75 GiB is always left
 * for the writers, the rollups and Keeper: a heavy question fails on its own instead of tripping the server's cap and
 * killing an insert or a rollup.
 */
const MiB = 1024 ** 2;
const READER_QUERY_MEMORY = 768 * MiB;
const READER_MEMORY: Record<keyof typeof READER_PROFILES, number> = { na_agent: 768 * MiB, na_report: 512 * MiB };
/** Every customer's agents share na_agent and every screen na_report, and check_release alone sends 6 queries at once:
 *  the memory caps protect the server, this only stops a runaway. */
const READER_CONCURRENCY = 20;
/** A query never asks for more than its user may have in all. */
const queryMemory = (name: string) => Math.min(READER_QUERY_MEMORY, READER_MEMORY[name as keyof typeof READER_PROFILES]);
const readerUser = (name: string, seconds: number, password: string) => [
  `CREATE ROLE IF NOT EXISTS ${READER_ROLE}`,
  `CREATE USER IF NOT EXISTS ${name} IDENTIFIED BY '${password.replace(/'/g, "")}'`,
  `ALTER USER ${name} SETTINGS readonly = 2, allow_get_client_http_header = 1 CONST, max_execution_time = ${seconds} MAX ${seconds}, max_memory_usage = ${queryMemory(name)} MAX ${queryMemory(name)}, ` +
    `max_memory_usage_for_user = ${READER_MEMORY[name as keyof typeof READER_PROFILES]} MAX ${READER_MEMORY[name as keyof typeof READER_PROFILES]}, ` +
    `max_concurrent_queries_for_user = ${READER_CONCURRENCY} MAX ${READER_CONCURRENCY}`,
  `GRANT ${READER_ROLE} TO ${name}`,
  `SET DEFAULT ROLE ${READER_ROLE} TO ${name}`,
];

/** Locally, the readers sign in with the dev password; each environment makes its own once, with its own (§12). */
export const READER_DEV_USER = Object.entries(READER_PROFILES).flatMap(([name, seconds]) => readerUser(name, seconds, "dev-only"));
/** In production: each reader and writer with its own password (`CH_PASSWORD_<USER>`, e.g. CH_PASSWORD_NA_AGENT). */
export function usersFromEnv(env: Record<string, string | undefined>): string[] {
  const pw = (u: string) => env[`CH_PASSWORD_${u.toUpperCase()}`];
  return [
    ...Object.entries(READER_PROFILES).flatMap(([name, seconds]) => pw(name) ? [...readerUser(name, seconds, pw(name)!), `ALTER USER ${name} IDENTIFIED BY '${pw(name)!.replace(/'/g, "")}'`] : []),
    ...Object.keys(WRITERS).flatMap(u => pw(u) ? [`CREATE USER IF NOT EXISTS ${u} IDENTIFIED BY '${pw(u)!.replace(/'/g, "")}'`, `ALTER USER ${u} IDENTIFIED BY '${pw(u)!.replace(/'/g, "")}'`, ...writerLimits(u)] : []),
  ];
}

/**
 * The writers (§12 Database roles, BACKLOG E4.4): each service writes as its own user, never as the owner that runs the
 * migrations. They see every row (the `na_all` policy) and may change only what they write.
 *   na_ingest  the Go ingest: events, MCP tool calls, its own batch offsets and the people (the materialized views fill the rest as their definer)
 *   na_worker  rollups, source copies, rates, purges and erasures: insert, and delete by mutation; no DDL
 *   na_mcp     an agent's few writes: cohorts, an erasure, the rollups rebuilt after set_conversions
 */
const ROLLUPS = ["r_pages_daily", "r_acquisition_daily", "r_conversions_daily", "r_forms_daily", "r_vitals_daily", "r_errors_daily", "r_crawls_daily", "r_events_daily"];
export const WRITERS: Record<string, (db: string) => string[]> = {
  // events, its batch offsets, and the people it learns from them (services/ingest/people.go)
  na_ingest: db => [`GRANT SELECT ON ${id(db)}.* TO na_ingest`, ...["events", "ingest_batches", "persons", "person_distinct_id", "groups", "mcp_tool_calls"].map(t => `GRANT INSERT ON ${id(db)}.${t} TO na_ingest`)],
  // a lightweight DELETE marks rows through the hidden _row_exists column, an ALTER UPDATE; the worker writes every table
  // already, so it has it on the database (a column can be named only per table)
  na_worker: db => [`GRANT SELECT, INSERT, ALTER DELETE, ALTER UPDATE ON ${id(db)}.* TO na_worker`,
    // the growth numbers in /metrics (apps/worker/src/metrics.ts): memory, data size, the agents' query time; only the columns read
    "GRANT SELECT(metric, value) ON system.asynchronous_metrics TO na_worker",
    "GRANT SELECT(metric, value) ON system.metrics TO na_worker", // MemoryTracking: the memory the cap is enforced against
    "GRANT SELECT(name, value) ON system.server_settings TO na_worker",
    "GRANT SELECT(active, database, bytes_on_disk) ON system.parts TO na_worker",
    "GRANT SELECT(event_time, type, user, query_duration_ms) ON system.query_log TO na_worker"],
  na_mcp: db => [`GRANT SELECT ON ${id(db)}.* TO na_mcp`,
    ...["cohort_people", "erasures", "persons", "person_distinct_id", ...ROLLUPS].map(t => `GRANT INSERT ON ${id(db)}.${t} TO na_mcp`),
    ...["cohort_people", ...ROLLUPS].map(t => `GRANT ALTER DELETE, ALTER UPDATE(_row_exists) ON ${id(db)}.${t} TO na_mcp`)],
};
/**
 * The writers' limits (one-node cluster, 2026-12-05): the ingest's batches take a few MiB, the rollups and history steps
 * more. Ceilings for all of a writer's queries at once, under the 2 GiB cap; no limit on how many at once.
 */
const WRITER_LIMITS: Record<string, string> = {
  na_ingest: `max_memory_usage_for_user = ${256 * MiB}`,
  na_worker: `max_memory_usage_for_user = ${512 * MiB}`,
  na_mcp: `max_memory_usage_for_user = ${256 * MiB}`,
};
const writerLimits = (u: string) => WRITER_LIMITS[u] ? [`ALTER USER ${u} SETTINGS ${WRITER_LIMITS[u]}`] : [];
/** Locally, the writers sign in with the dev password; elsewhere each is made once with its own, and migrate grants. */
export const WRITER_DEV_USERS = Object.keys(WRITERS).flatMap(u => [`CREATE USER IF NOT EXISTS ${u} IDENTIFIED BY 'dev-only'`, ...writerLimits(u)]);

/** The ClickHouse cluster (infra/clickhouse/cluster.xml) whose hosts the migrate job counts. */
export const CLUSTER = "na";
/**
 * `MIGRATE_CLICKHOUSE_<REGION>_URL`: one URL per ClickHouse host of the region, separated by commas. The job sends every
 * statement to every host: users, roles, row policies and materialized views are local to the host that gets them, and
 * `ON CLUSTER` reaches tables only.
 */
export function clickhouseHosts(value: string): string[] {
  const urls = value.split(",").map(s => s.trim());
  if (urls.some(s => !s)) throw new Error(`MIGRATE_CLICKHOUSE_<REGION>_URL has an empty entry: "${value}"`);
  return urls;
}
/** The guard before a region is migrated: the URLs given must be the cluster's hosts, no more and no fewer. */
export function checkClusterSize(hosts: number, urls: number) {
  if (hosts !== urls) throw new Error(`ClickHouse cluster ${CLUSTER} has ${hosts} host${hosts === 1 ? "" : "s"} but MIGRATE_CLICKHOUSE_<REGION>_URL lists ${urls} URL${urls === 1 ? "" : "s"}: list every host once`);
}
