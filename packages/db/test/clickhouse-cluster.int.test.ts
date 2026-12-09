import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";

/**
 * ClickHouse as a one-node cluster (infra/clickhouse/cluster.xml; docs/ARCHITECTURE.md): Keeper inside the server, the
 * cluster `na` with one shard and one replica, macros, a replica path under each table's uuid.
 * Users stay in local storage until step 2.
 */
const run = `it_clu_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const chUrl = new URL(STACK.clickhouse), auth = `Basic ${btoa(`${chUrl.username}:${chUrl.password}`)}`;
const ch = async (query: string, database?: string) => {
  const q = new URL(chUrl.origin); if (database) q.searchParams.set("database", database);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: auth } });
  if (!res.ok) throw new Error(`ClickHouse: ${(await res.text()).slice(0, 300)}`);
  return (await res.text()).trim();
};

afterAll(async () => {
  await ch(`DROP DATABASE IF EXISTS ${run} SYNC`);
});

describe("ClickHouse as a one-node cluster", () => {
  it("Keeper answers", async () => {
    expect(Number(await ch("SELECT count() FROM system.zookeeper WHERE path = '/'"))).toBeGreaterThanOrEqual(1);
  });

  it("the cluster is na, one shard, one replica", async () => {
    expect(await ch("SELECT shard_num, replica_num FROM system.clusters WHERE cluster = 'na' FORMAT TSV")).toBe("1\t1");
  });

  it("the macros name the shard and the replica", async () => {
    expect(await ch("SELECT macro, substitution FROM system.macros ORDER BY macro FORMAT TSV")).toBe("replica\tch1\nshard\t01");
  });

  // {uuid} needs ON CLUSTER (or an explicit uuid): schema.sql creates every table ON CLUSTER na
  it("a table with no path is replicated under its uuid", async () => {
    await ch(`CREATE DATABASE IF NOT EXISTS ${run}`);
    await ch("CREATE TABLE t ON CLUSTER na (x UInt8) ENGINE = ReplicatedMergeTree ORDER BY x", run);
    const path = await ch(`SELECT zookeeper_path FROM system.replicas WHERE database = '${run}' AND table = 't'`);
    expect(path).toMatch(/^\/clickhouse\/tables\/[0-9a-f-]{36}\/01$/);
  });

  // Keeper listens to the whole internal network: what ClickHouse writes there is closed to a client without its digest
  // identity (CLICKHOUSE_KEEPER_IDENTITY), so another container can't wipe replication or queue DDL as anyone.
  it("Keeper closes what ClickHouse writes to a client without the identity", async () => {
    const path = await ch(`SELECT zookeeper_path FROM system.replicas WHERE database = '${run}' AND table = 't'`);
    // keeper-client prints a refusal on stderr and still exits 0: read both
    const keeper = (...extra: string[]) => {
      const r = spawnSync("docker", ["exec", process.env.CLICKHOUSE_CONTAINER ?? "infra-clickhouse-1", "clickhouse", "keeper-client",
        "-h", "localhost", "-p", "9181", ...extra, "-q", `ls '${path}'`], { encoding: "utf8" });
      return `${r.stdout}${r.stderr}`;
    };
    expect(keeper()).toMatch(/Not authenticated/);
    expect(keeper("--identity", process.env.CLICKHOUSE_KEEPER_IDENTITY ?? "na:dev-only")).toMatch(/replicas/);
  });

  it("a table of the schema keeps an identical block inserted twice; events drops it", async () => {
    const db = `${run}_s`;
    await ch(`CREATE DATABASE IF NOT EXISTS ${db}`);
    try {
      const schema = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n")
        .filter(st => st.split("\n").some(l => l.trim() && !l.startsWith("--")));
      for (const st of schema) await ch(st, db);
      const row = "INSERT INTO r_pages_daily (project_id, day, route, pageviews, built_at, retention_days) VALUES ('p', today(), '/', 1, toDateTime('2026-12-05 00:00:00'), 30)";
      await ch(row, db); await ch(row, db);
      expect(await ch("SELECT count() FROM r_pages_daily", db)).toBe("2");
      const ev = "INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id) VALUES ('p', toUUID('00000000-0000-0000-0000-000000000001'), toDateTime64('2026-12-05 00:00:00', 3), toDateTime64('2026-12-05 00:00:00', 3), today(), 'pageview', 1)";
      await ch(ev, db); await ch(ev, db);
      expect(await ch("SELECT count() FROM events", db)).toBe("1");
    } finally { await ch(`DROP DATABASE IF EXISTS ${db} SYNC`); }
  });
});
