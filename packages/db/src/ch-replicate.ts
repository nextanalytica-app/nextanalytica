/**
 * Moves an existing ClickHouse install to the one-node cluster (docs/ARCHITECTURE.md, "Event storage"; spec
 * docs/superpowers/specs/2026-12-05-cluster-ready-architecture-design.md). A new install gets replicated tables from
 * services/ingest/schema.sql; one made before 2026-12-05 has plain MergeTree tables, and `CREATE TABLE IF NOT EXISTS`
 * never changes a table that exists. So, with every writer stopped (the ingest, the worker and the MCP server; events
 * wait in Redpanda) and no mutation running, per table:
 *   a replicated twin `<t>_repl` (ON CLUSTER na, so its replica path holds its own uuid), its rows copied with
 *   insert_deduplicate off (a replicated table drops identical blocks), the counts compared, EXCHANGE TABLES, and the
 *   old table kept as `<t>_old` for rollback. The readers may not read a twin or an `_old` table: with no row policy on
 *   it they would see every project's rows.
 * Then the materialized views are made again from the schema (one made before the swap may still be bound to the old
 * table). Users, roles and row policies stay in local storage until step 2 (infra/clickhouse/cluster.xml). A second
 * run finds nothing to do; a run stopped halfway leaves a twin that the next run drops and makes again.
 */
export type ChClient = { send(query: string): Promise<void>; list(query: string): Promise<string[]> };

const OURS = ["MergeTree", "AggregatingMergeTree", "ReplacingMergeTree"];
const READER_ROLE = "na_reader";

/** `SHOW CREATE TABLE` text of a plain table, as the replicated twin `name`: ON CLUSTER na, same arguments, no path. */
export function replicatedDDL(create: string, name: string): string {
  const head = /^CREATE TABLE (\w+)\.(\w+)\n/.exec(create);
  const engine = /\nENGINE = (\w+)/.exec(create);
  if (!head || !engine || !OURS.includes(engine[1]!)) throw new Error(`not a MergeTree table we convert: ${engine?.[1] ?? "no engine"}`);
  const ddl = create
    .replace(head[0], `CREATE TABLE ${head[1]}.${name} ON CLUSTER na\n`)
    .replace(`\nENGINE = ${engine[1]}`, `\nENGINE = Replicated${engine[1]}`);
  // the same deduplication as before: a plain table had none unless it set the non-replicated window (events,
  // sessions); a replicated one has a window by default, which would drop an identical block inserted again
  if (ddl.includes("non_replicated_deduplication_window")) return ddl.replace("non_replicated_deduplication_window", "replicated_deduplication_window");
  return /\nSETTINGS /.test(ddl) ? ddl.replace("\nSETTINGS ", "\nSETTINGS replicated_deduplication_window = 0, ") : `${ddl}\nSETTINGS replicated_deduplication_window = 0`;
}

const id = (s: string) => `\`${s.replace(/`/g, "")}\``;
const lit = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export async function replicate(ch: ChClient, db: string, o: { schema: string[]; log(line: string): void }) {
  const converted: string[] = [];
  // a mutation still running on an old table would never reach its copy (retention.ts queues them without waiting)
  const running = await ch.list(`SELECT DISTINCT table FROM system.mutations WHERE database = ${lit(db)} AND NOT is_done FORMAT TSV`);
  if (running.length) throw new Error(`a mutation is still running on ${running.join(", ")}: wait for it (system.mutations), then run again; nothing swapped`);
  const hasReader = (await ch.list(`SELECT name FROM system.roles WHERE name = ${lit(READER_ROLE)} FORMAT TSV`)).length > 0;
  const closeToReaders = async (t: string) => { if (hasReader) await ch.send(`REVOKE SELECT ON ${id(db)}.${id(t)} FROM ${READER_ROLE}`); };

  const tables = await ch.list(`SELECT name FROM system.tables WHERE database = ${lit(db)} AND engine IN (${OURS.map(lit).join(", ")})
    AND name NOT LIKE '.inner%' AND name NOT LIKE '%\\_old' AND name NOT LIKE '%\\_repl' ORDER BY name FORMAT TSV`);
  for (const t of tables) {
    const twin = `${t}_repl`;
    await ch.send(`DROP TABLE IF EXISTS ${id(db)}.${id(twin)} SYNC`);
    const create = (await ch.list(`SHOW CREATE TABLE ${id(db)}.${id(t)} FORMAT TSVRaw`)).join("\n");
    await ch.send(replicatedDDL(create, twin));
    await closeToReaders(twin);
    // every row as it is: no merges on either side while copying and counting (a Replacing or Aggregating merge folds
    // a key's versions), no folding on insert (optimize_on_insert), no dropping of identical blocks (insert_deduplicate)
    for (const x of [t, twin]) await ch.send(`SYSTEM STOP MERGES ${id(db)}.${id(x)}`);
    let rows = "";
    try {
      await ch.send(`INSERT INTO ${id(db)}.${id(twin)} SELECT * FROM ${id(db)}.${id(t)} SETTINGS insert_deduplicate = 0, optimize_on_insert = 0`);
      const [before, after] = await Promise.all([t, twin].map(async x => (await ch.list(`SELECT count() FROM ${id(db)}.${id(x)}`))[0]));
      if (before !== after) throw new Error(`${t}: ${before} rows, its replicated copy ${after}; nothing swapped`);
      rows = before!;
    } finally {
      for (const x of [t, twin]) await ch.send(`SYSTEM START MERGES ${id(db)}.${id(x)}`);
    }
    await ch.send(`EXCHANGE TABLES ${id(db)}.${id(t)} AND ${id(db)}.${id(twin)}`);
    await ch.send(`RENAME TABLE ${id(db)}.${id(twin)} TO ${id(db)}.${id(`${t}_old`)}`);
    await closeToReaders(`${t}_old`);
    converted.push(t);
    o.log(`${t}: ${rows} rows, replicated`);
  }

  if (converted.length) {
    const views = new Set(await ch.list(`SELECT name FROM system.tables WHERE database = ${lit(db)} AND engine = 'MaterializedView' FORMAT TSV`));
    for (const st of o.schema.filter(s => /^CREATE MATERIALIZED VIEW/m.test(s))) {
      const view = /CREATE MATERIALIZED VIEW IF NOT EXISTS (\w+)/.exec(st)?.[1];
      if (!view || !views.has(view)) continue; // only the views this database has
      await ch.send(`DROP VIEW IF EXISTS ${id(db)}.${id(view)} SYNC`);
      await ch.send(st);
      o.log(`${view}: made again`);
    }
  }

  return { converted };
}
