/**
 * Applies pending migrations to the local stack (`pnpm --filter @nextanalytica/db migrate`): Postgres for the global
 * layer and each region, and each region's ClickHouse database with the analytics schema (services/ingest/schema.sql,
 * every statement IF NOT EXISTS). Creates a database first if it isn't there. URLs come from the same variables the
 * services read, with the local defaults. Locally, the regional service roles (app_api, connector, scheduler, sync,
 * retention) can sign in with the dev password.
 *
 * In production (the deploy's one-shot `migrate` job) the owner's addresses come from MIGRATE_PG_GLOBAL_URL,
 * MIGRATE_PG_<REGION>_URL and MIGRATE_CLICKHOUSE_<REGION>_URL, only for the regions in REGIONS; each service role's
 * password from PG_PASSWORD_<ROLE> (PG_PASSWORD_APP_API, …), each ClickHouse user's from CH_PASSWORD_<USER>.
 * MIGRATE_CLICKHOUSE_<REGION>_URL lists every ClickHouse host of the region, separated by commas; every statement goes
 * to every host, and the job refuses to start when the list and the cluster `na` disagree on the number of hosts.
 */
import { readFileSync } from "node:fs";
import pg from "pg";
import { migrate, SERVICE_ROLES, type Layer } from "../src/index.ts";
import { CLUSTER, checkClusterSize, clickhouseHosts, READER_DEV_USER, readerAccess, usersFromEnv, WRITER_DEV_USERS, WRITERS } from "../src/clickhouse-access.ts";

const base = "postgres://na:dev-only@127.0.0.1:15432";
const env = process.env, regions = (env.REGIONS ?? "eu,us").split(",").map(r => r.trim()).filter(Boolean);
const targets: [string, Layer][] = [
  [env.MIGRATE_PG_GLOBAL_URL ?? env.PG_GLOBAL_URL ?? `${base}/na_global`, "global"],
  ...regions.map(r => [env[`MIGRATE_PG_${r.toUpperCase()}_URL`] ?? env[`PG_${r.toUpperCase()}_URL`] ?? `${base}/na_${r}`, "regional"] as [string, Layer]),
];
/** The service roles' passwords, where the environment gives them (production). */
const rolePasswords = SERVICE_ROLES.flatMap(r => env[`PG_PASSWORD_${r.toUpperCase()}`] ? [[r, env[`PG_PASSWORD_${r.toUpperCase()}`]!] as const] : []);

for (const [url, layer] of targets) {
  const u = new URL(url), name = u.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).href });
  await admin.connect();
  if (!(await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount) await admin.query(`CREATE DATABASE "${name.replace(/"/g, "")}"`);
  await admin.end();
  const applied = await migrate(url, layer);
  console.log(`${name} (${layer}): ${applied.length ? applied.join(", ") : "up to date"}`);
  // Locally only, the service roles get the dev password, so the services run under their own roles here too.
  if (layer === "regional" && ["127.0.0.1", "localhost"].includes(u.hostname) && !rolePasswords.length) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    for (const r of SERVICE_ROLES) await c.query(`ALTER ROLE ${r} LOGIN PASSWORD 'dev-only'`);
    await c.end();
  }
  // production: each role signs in with its own password (roles belong to the whole server, so once is enough)
  if (layer === "regional" && rolePasswords.length) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    for (const [r, pw] of rolePasswords) await c.query(`ALTER ROLE ${r} LOGIN PASSWORD '${pw.replace(/'/g, "''")}'`);
    await c.end();
  }
}

// the project list on dash reads "tag found" (global 0013) and "live" (global 0018) from the global layer: copied once
// from each region; a project already marked keeps its date, so running it again changes nothing
{
  const g = new pg.Client({ connectionString: targets[0]![0] }); await g.connect();
  for (const [url] of targets.slice(1)) {
    const c = new pg.Client({ connectionString: url }); await c.connect();
    const found = (await c.query<{ id: string; verified_at: Date }>("SELECT id, verified_at FROM project WHERE verified_at IS NOT NULL")).rows;
    for (const r of found) await g.query("UPDATE project_registry SET verified_at = $2 WHERE project_id = $1 AND verified_at IS NULL", [r.id, r.verified_at]);
    const live = (await c.query<{ id: string; live_at: Date }>("SELECT id, live_at FROM project WHERE live_at IS NOT NULL")).rows;
    for (const r of live) await g.query("UPDATE project_registry SET live_at = $2 WHERE project_id = $1 AND live_at IS NULL", [r.id, r.live_at]);
    await c.end();
    console.log(`${new URL(url).pathname.slice(1)}: ${found.length} found tags and ${live.length} live projects copied to the registry`);
  }
  await g.end();
}
const chBase = "http://na:dev-only@127.0.0.1:18123";
const schema = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n")
  .filter(st => st.split("\n").some(l => l.trim() && !l.startsWith("--")));
const chTargets = regions.map(r => clickhouseHosts(env[`MIGRATE_CLICKHOUSE_${r.toUpperCase()}_URL`] ?? (r === "eu" ? `${chBase}/nextanalytica` : `${chBase}/nextanalytica_${r}`)));
/** One query to one host (`database` sets the request's default database); the answer's text. */
const ask = async (u: URL, name: string, query: string, database?: string) => {
  const q = new URL(u.origin); if (database) q.searchParams.set("database", database);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: `Basic ${btoa(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`)}` } });
  if (!res.ok) throw new Error(`ClickHouse ${name} (${u.host}): ${(await res.text()).slice(0, 300)}`);
  return (await res.text()).trim();
};
for (const urls of chTargets) {
  // Before anything is applied: the URLs are the cluster's hosts. A statement sent to one host only (users, roles, row
  // policies, the sessions view) would leave a replica without it, and a failover would stop filling `sessions`.
  const first = new URL(urls[0]!);
  checkClusterSize(Number(await ask(first, first.pathname.slice(1), `SELECT count() FROM system.clusters WHERE cluster = '${CLUSTER}'`)), urls.length);
  // every statement goes to every host, host by host, each with the lists read from that host
  for (const url of urls) {
    const u = new URL(url), name = u.pathname.slice(1);
    const send = (query: string, database?: string) => ask(u, name, query, database);
    await send(`CREATE DATABASE IF NOT EXISTS \`${name.replace(/`/g, "")}\``);
    for (const st of schema) await send(st, name);
    // the readers first, with the setting the policies below need (allow_get_client_http_header)
    const prodUsers = usersFromEnv(env);
    if (prodUsers.length) for (const st of prodUsers) await send(st, name);
    else if (["127.0.0.1", "localhost"].includes(u.hostname)) for (const st of [...READER_DEV_USER, ...WRITER_DEV_USERS]) await send(st, name);
    // the second lock (§12 Isolation): agents and screens read as `na_reader`, and a row policy shows that role only the
    // project its request names in the X-NA-Project header; every other user keeps every row. Every other table is closed
    // to the reader unless READER_UNSCOPED names it.
    const list = async (body: string) => (await ask(u, name, body, name)).split("\n").filter(Boolean);
    const tables = await list(`SELECT t.name FROM system.tables t JOIN system.columns c ON c.database = t.database AND c.table = t.name
               WHERE t.database = currentDatabase() AND c.name = 'project_id' AND t.engine LIKE '%MergeTree' AND t.name NOT LIKE '.inner%' ORDER BY t.name FORMAT TSV`);
    const all = await list("SELECT name FROM system.tables WHERE database = currentDatabase() ORDER BY name FORMAT TSV");
    for (const st of readerAccess(name, tables, all)) await send(st, name);
    // the writers' grants, for each writer this server has (made once per environment, with its own password)
    const users = new Set((await ask(u, name, "SELECT name FROM system.users FORMAT TSV")).split("\n"));
    for (const [user, grants] of Object.entries(WRITERS)) if (users.has(user)) for (const st of grants(name)) await send(st, name);
    console.log(`${name} (ClickHouse ${u.host}): ${schema.length} statements applied, ${tables.length} tables under the reader's row policy`);
  }
}
