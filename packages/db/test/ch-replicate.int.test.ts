import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";
import { replicate } from "../src/ch-replicate.ts";
import { READER_DEV_USER, READER_HEADER, readerAccess, WRITER_DEV_USERS, WRITERS } from "../src/clickhouse-access.ts";

/**
 * ch-replicate on a database in the shape production had before 2026-12-05 (plain MergeTree engines, no ON CLUSTER):
 * every table becomes replicated with its rows, the old ones stay as `<table>_old` closed to the readers, the session
 * view feeds the new `sessions`, policies and grants hold, a second run changes nothing, a leftover twin is rebuilt,
 * and a backup of a replicated table restores into another database (the weekly restore check).
 */
const run = `it_rep_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const db = run, db2 = `${run}_b`, db3 = `${run}_c`, db4 = `${run}_d`, db5 = `${run}_e`, restored = `${run}_r`;
const chUrl = new URL(STACK.clickhouse);
const basic = (user: string, pw: string) => `Basic ${btoa(`${user}:${pw}`)}`;
const send = async (query: string, o: { database?: string; user?: [string, string]; headers?: Record<string, string> } = {}) => {
  const q = new URL(chUrl.origin); if (o.database) q.searchParams.set("database", o.database);
  const res = await fetch(q, { method: "POST", body: query, headers: { Authorization: basic(...(o.user ?? [chUrl.username, chUrl.password] as [string, string])), ...o.headers } });
  return { ok: res.ok, text: (await res.text()).trim() };
};
const owner = async (query: string, database = db) => { const r = await send(query, { database }); if (!r.ok) throw new Error(r.text.slice(0, 400)); return r.text; };
const client = (database: string) => ({
  send: async (q: string) => { await owner(q, database); },
  list: async (q: string) => (await owner(q, database)).split("\n").filter(Boolean),
});

const schemaText = readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8");
const statements = (text: string) => text.split("\n;\n").filter(st => st.split("\n").some(l => l.trim() && !l.startsWith("--")));
const schema = statements(schemaText);
/** The shape before 2026-12-05: no ON CLUSTER, plain engines, the non-replicated window. */
const oldShape = statements(schemaText.replaceAll(" ON CLUSTER na (", " (").replace(/ENGINE = Replicated(\w+)/g, "ENGINE = $1")
  .replaceAll("replicated_deduplication_window", "non_replicated_deduplication_window"));

const P1 = "00000000-0000-7000-8000-0000000000a1", P2 = "00000000-0000-7000-8000-0000000000b2";
const event = (p: string, session: number) =>
  `INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id, path) VALUES ('${p}', generateUUIDv4(), now64(), now64(), today(), 'pageview', ${session}, '/')`;

async function makeOld(database: string) {
  await owner(`CREATE DATABASE IF NOT EXISTS ${database}`, "");
  for (const st of oldShape) await owner(st, database);
  for (const st of [...READER_DEV_USER, ...WRITER_DEV_USERS]) await owner(st, database);
  const tables = (await owner(`SELECT t.name FROM system.tables t JOIN system.columns c ON c.database = t.database AND c.table = t.name
    WHERE t.database = currentDatabase() AND c.name = 'project_id' AND t.engine LIKE '%MergeTree' AND t.name NOT LIKE '.inner%' ORDER BY t.name FORMAT TSV`, database)).split("\n").filter(Boolean);
  const all = (await owner("SELECT name FROM system.tables WHERE database = currentDatabase() FORMAT TSV", database)).split("\n").filter(Boolean);
  for (const st of readerAccess(database, tables, all)) await owner(st, database);
  for (const st of WRITERS.na_ingest!(database)) await owner(st, database);
}

let first: { converted: string[] };
beforeAll(async () => {
  await makeOld(db);
  for (let i = 0; i < 3; i++) await owner(event(P1, i + 1));
  for (let i = 0; i < 2; i++) await owner(event(P2, i + 10));
  await owner(`INSERT INTO r_pages_daily (project_id, day, route, built_at, retention_days) VALUES ('${P1}', today(), '/', now(), 30)`);
  first = await replicate(client(db), db, { schema, log: () => {} });
}, 180_000);
afterAll(async () => {
  for (const d of [db, db2, db3, db4, db5, restored]) await owner(`DROP DATABASE IF EXISTS ${d} SYNC`, "");
});

const notReplicated = (database: string) => owner(`SELECT count() FROM system.tables WHERE database = '${database}'
  AND engine IN ('MergeTree', 'ReplacingMergeTree', 'AggregatingMergeTree') AND name NOT LIKE '%\\_old'`);

describe("ch-replicate", () => {
  it("every table is replicated, with its rows", async () => {
    expect(await notReplicated(db)).toBe("0");
    expect(await owner("SELECT count() FROM events")).toBe("5");
    expect(await owner("SELECT count() FROM r_pages_daily")).toBe("1");
    expect(first.converted).toContain("events");
    expect(first.converted).toContain("sessions");
  });

  it("the old tables are kept, closed to the readers", async () => {
    expect(await owner("SELECT count() FROM events_old")).toBe("5");
    const r = await send("SELECT count() FROM events_old", { database: db, user: ["na_agent", "dev-only"], headers: { [READER_HEADER]: P1 } });
    expect(r.ok).toBe(false);
  });

  it("the session view feeds the replicated sessions after the swap", async () => {
    const before = Number(await owner("SELECT count() FROM sessions_old"));
    await owner(event(P1, 99));
    expect(await owner("SELECT count() FROM sessions WHERE session_id = 99")).not.toBe("0");
    expect(Number(await owner("SELECT count() FROM sessions_old"))).toBe(before);
  });

  it("policies and grants hold after the swap", async () => {
    const r = await send("SELECT count() FROM events WHERE session_id < 99", { database: db, user: ["na_agent", "dev-only"], headers: { [READER_HEADER]: P1 } });
    expect(r).toEqual({ ok: true, text: "3" });
    const w = await send(`INSERT INTO events (project_id, event_id, ts, received_at, day, type, session_id) VALUES ('${P2}', generateUUIDv4(), now64(), now64(), today(), 'pageview', 50)`,
      { database: db, user: ["na_ingest", "dev-only"] });
    expect(w.ok).toBe(true);
  });

  it("a second run changes nothing", async () => {
    expect(await replicate(client(db), db, { schema, log: () => {} })).toEqual({ converted: [] });
  });

  it("a leftover twin is rebuilt", async () => {
    await makeOld(db2);
    await owner(`INSERT INTO persons (project_id, person_id, version) VALUES ('${P1}', generateUUIDv4(), 1)`, db2);
    await owner("CREATE TABLE persons_repl (wrong UInt8) ENGINE = MergeTree ORDER BY wrong", db2);
    await replicate(client(db2), db2, { schema, log: () => {} });
    expect(await owner(`SELECT engine FROM system.tables WHERE database = '${db2}' AND name = 'persons'`, "")).toBe("ReplicatedReplacingMergeTree");
    expect(await owner("SELECT count() FROM persons", db2)).toBe("1");
    expect(await notReplicated(db2)).toBe("0");
  }, 180_000);

  it("a database without our views makes none", async () => {
    await owner(`CREATE DATABASE IF NOT EXISTS ${db3}`, "");
    await owner("CREATE TABLE t (x UInt8) ENGINE = MergeTree ORDER BY x", db3);
    await owner("INSERT INTO t VALUES (1), (1), (2)", db3);
    expect(await replicate(client(db3), db3, { schema, log: () => {} })).toEqual({ converted: ["t"] });
    expect(await owner("SELECT count() FROM t", db3)).toBe("3");
    expect(await owner(`SELECT count() FROM system.tables WHERE database = '${db3}' AND engine = 'MaterializedView'`, "")).toBe("0");
  });

  // a mutation queued on the old table (retention.ts sends them without waiting) would never reach the copy
  it("refuses while a mutation is still running, and swaps nothing", async () => {
    await owner(`CREATE DATABASE IF NOT EXISTS ${db4}`, "");
    await owner("CREATE TABLE t (x UInt8, y UInt8) ENGINE = MergeTree ORDER BY x", db4);
    await owner("INSERT INTO t VALUES (1, 1)", db4);
    await owner("SYSTEM STOP MERGES t", db4);
    await owner("ALTER TABLE t UPDATE y = 2 WHERE 1 SETTINGS mutations_sync = 0", db4);
    await expect(replicate(client(db4), db4, { schema, log: () => {} })).rejects.toThrow(/mutation/);
    expect(await owner(`SELECT engine FROM system.tables WHERE database = '${db4}' AND name = 't'`, "")).toBe("MergeTree");
    await owner("SYSTEM START MERGES t", db4);
  });

  // production on 2026-12-05: src_search_daily held 32,239 rows, 22,580 keys; an INSERT … SELECT folded the older versions
  // (optimize_on_insert) and the copy came back short. Every row is copied as it is; merges fold them later, as before.
  it("a Replacing table with unmerged versions of a key converts, every row copied", async () => {
    await owner(`CREATE DATABASE IF NOT EXISTS ${db5}`, "");
    await owner("CREATE TABLE t (k UInt8, v UInt8) ENGINE = ReplacingMergeTree(v) ORDER BY k", db5);
    for (const v of [1, 2, 3]) await owner(`INSERT INTO t VALUES (1, ${v})`, db5);
    expect(await owner("SELECT count() FROM t", db5)).toBe("3");
    expect(await replicate(client(db5), db5, { schema, log: () => {} })).toEqual({ converted: ["t"] });
    expect(await owner("SELECT count() FROM t FINAL", db5)).toBe("1");
    expect(await owner("SELECT v FROM t FINAL", db5)).toBe("3");
  });

  it("a backup of a replicated table restores into another database", async () => {
    const file = `ch-replicate-test-${run}.zip`;
    await owner(`BACKUP TABLE ${db}.events TO Disk('backups', '${file}')`, "");
    await owner(`CREATE DATABASE IF NOT EXISTS ${restored}`, "");
    await owner(`RESTORE TABLE ${db}.events AS ${restored}.events FROM Disk('backups', '${file}')`, "");
    expect(await owner("SELECT count() FROM events", restored)).toBe(await owner("SELECT count() FROM events"));
    const paths = await owner(`SELECT DISTINCT zookeeper_path FROM system.replicas WHERE table = 'events' AND database IN ('${db}', '${restored}') FORMAT TSV`, "");
    expect(paths.split("\n")).toHaveLength(2);
  });
});
