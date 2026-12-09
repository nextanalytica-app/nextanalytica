import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IT, STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { backoffMs, JobQueue, tick } from "@nextanalytica/db/jobs";
import { projectTables, purgeDeletedProjects, purgeOld, purgePeople,recountCohorts, syncSkills, tagChecks } from "../src/lifecycle.ts";
import { handlers, SCHEDULES } from "../src/schedule.ts";
import { RETENTION_TABLES } from "../src/retention.ts";
import { buildRollups, rebuildOneDay, rebuildProject, writeSignals } from "../src/rollups.ts";
import { sendNotices } from "../src/notices.ts";
import { collect } from "../src/metrics.ts";
import { leaseAlerts } from "../src/watchdog.ts";
import { syncBuiltinSkills } from "@nextanalytica/db/skills";
import { DevMailer } from "@nextanalytica/auth";
import { makeVisits, toEvents } from "../../../packages/data/test/seed.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_worker_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let db: pg.Pool, ch: ClickHouseClient, q: JobQueue;
/** The worker's own roles (E2.5): the queue and cohorts as `scheduler`, deleting as `retention`. */
let scheduler: pg.Pool, retention: pg.Pool;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "regional");
  db = new pg.Pool({ connectionString: url });
  scheduler = new pg.Pool({ connectionString: url, options: "-c role=scheduler" });
  retention = new pg.Pool({ connectionString: url, options: "-c role=retention" });
  ch = createClient({ url: STACK.clickhouse.replace("//na:", "//na_worker:") }); // the worker's own writer (E4.4)
  q = new JobQueue(scheduler, { leaseMs: 60_000 });
});
/** Drops a test database once the pools' last connections have closed: forced while one is still closing, it errors with no one listening. */
const dropDb = async (name: string) => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (let i = 0; i < 100; i++) {
    if (!(await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1", [name])).rows[0]!.n) break;
    await new Promise(r => setTimeout(r, 20));
  }
  await dropDatabase(admin, name); await admin.end();
};

afterAll(async () => {
  await db?.end(); await scheduler?.end(); await retention?.end(); await ch?.close();
  await dropDb(DB);
});

/** A project; `name` alone makes one with no address yet, as an agent creates it before the app is deployed. */
const project = async (o: { deleted?: boolean; name?: string } = {}) => {
  const id = randomUUID();
  await db.query("INSERT INTO project (id, name, domain, tz, currency, pixel_key, deleted_at) VALUES ($1, $2, $3, 'Europe/Kyiv', 'EUR', $4, $5)",
    [id, o.name ?? `${id.slice(0, 8)}.io`, o.name ? null : `${id.slice(0, 8)}.io`, `na_${id.slice(0, 12)}`, o.deleted ? new Date() : null]);
  return id;
};

describe("the job queue", () => {
  it("one open job per kind and key; workers never take the same job twice", async () => {
    expect(await q.enqueue("demo_a", { n: 1 }, { dedupe: "k1" })).not.toBeNull();
    expect(await q.enqueue("demo_a", { n: 2 }, { dedupe: "k1" })).toBeNull();
    const [a, b] = await Promise.all([q.claim("w1", 5, ["demo_a"]), q.claim("w2", 5, ["demo_a"])]);
    expect(a.length + b.length).toBe(1);
    const job = [...a, ...b][0]!;
    expect(job).toMatchObject({ kind: "demo_a", payload: { n: 1 }, attempts: 1 });
    expect(await q.complete(job, a.length ? "w1" : "w2")).toBe(true);
    expect(await q.enqueue("demo_a", { n: 3 }, { dedupe: "k1" })).not.toBeNull(); // the key is free once it's done
  });

  it("a failed job comes back after a growing wait, and is dead after its last attempt", async () => {
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 3_600_000]);
    await q.enqueue("demo_b", {}, { maxAttempts: 2 });
    let [j] = await q.claim("w1", 1, ["demo_b"]);
    expect(await q.fail(j!, "w1", new Error("boom"))).toBe("retry");
    expect(await q.claim("w1", 1, ["demo_b"])).toEqual([]); // waiting out its backoff
    await db.query("UPDATE job SET run_at = now() WHERE kind = 'demo_b'");
    [j] = await q.claim("w1", 1, ["demo_b"]);
    expect(await q.fail(j!, "w1", new Error("boom again"))).toBe("dead");
    const row = (await db.query("SELECT last_error, dead_at FROM job WHERE id = $1", [j!.id])).rows[0];
    expect(row.last_error).toBe("boom again");
    expect(row.dead_at).not.toBeNull();
    expect((await q.stats()).find(s => s.kind === "demo_b")).toMatchObject({ dead_24h: 1, waiting: 0 });
  });

  it("a job whose worker died is taken again when its lease runs out", async () => {
    await q.enqueue("demo_c");
    const [j] = await q.claim("dead-worker", 1, ["demo_c"]);
    await db.query("UPDATE job SET locked_until = now() - interval '1 second' WHERE id = $1", [j!.id]);
    expect((await q.claim("w2", 1, ["demo_c"]))[0]).toMatchObject({ id: j!.id, attempts: 2 });
  });

  it("a job that took its worker down on its last attempt is dead, not taken again (worker/sources/odoo-page-size-trusted-unbounded-sync)", async () => {
    await q.enqueue("demo_e", {}, { maxAttempts: 1 });
    const [j] = await q.claim("crashed-worker", 1, ["demo_e"]);
    await db.query("UPDATE job SET locked_until = now() - interval '1 second' WHERE id = $1", [j!.id]); // fail() never ran
    expect(await q.claim("w2", 1, ["demo_e"])).toEqual([]);
    const row = (await db.query("SELECT attempts, dead_at, last_error, locked_by FROM job WHERE id = $1", [j!.id])).rows[0];
    expect(row).toMatchObject({ attempts: 1, locked_by: null, last_error: "The worker stopped during its last attempt" });
    expect(row.dead_at).not.toBeNull();
  });

  /** Two workers on one job with a lease already run out: A's attempt is stale once B claims. */
  const takeover = async (kind: string, o: { maxAttempts?: number } = {}) => {
    const qq = new JobQueue(scheduler, { leaseMs: 60_000 });
    await qq.enqueue(kind, {}, o);
    const [a] = await qq.claim("A", 1, [kind]);
    const expire = () => db.query("UPDATE job SET locked_until = now() - interval '1 second' WHERE id = $1", [a!.id]);
    await expire();
    const [b] = await qq.claim("B", 1, [kind]);
    const row = async () => (await db.query("SELECT done_at, dead_at, locked_by, attempts, last_error, run_at FROM job WHERE id = $1", [a!.id])).rows[0];
    return { qq, a: a!, b: b!, row };
  };

  it("a stale complete does not finish a job another worker holds", async () => {
    const { qq, a, b, row } = await takeover("stale_a");
    expect(b.attempts).toBe(2);
    expect(await qq.complete(a, "A")).toBe(false);
    expect(await row()).toMatchObject({ done_at: null, locked_by: "B", attempts: 2 });
    expect(await qq.complete(b, "B")).toBe(true);
    expect((await row()).done_at).not.toBeNull();
  });

  it("a stale complete does not erase a failure another worker recorded", async () => {
    const { qq, a, b, row } = await takeover("stale_aa");
    expect(await qq.fail(b, "B", new Error("B: upstream said 500"))).toBe("retry");
    const before = await row();
    expect(await qq.complete(a, "A")).toBe(false);
    const after = await row();
    expect(after).toMatchObject({ done_at: null, last_error: "B: upstream said 500" });
    expect(after.run_at.getTime()).toBe(before.run_at.getTime());
    expect(after.run_at.getTime()).toBeGreaterThan(Date.now());
  });

  it("a stale fail does not release a job another worker holds", async () => {
    const { qq, a, row } = await takeover("stale_b");
    const before = await row();
    expect(await qq.fail(a, "A", new Error("A: timed out"))).toBe("lost");
    const after = await row();
    expect(after).toMatchObject({ locked_by: "B", last_error: null });
    expect(after.run_at.getTime()).toBe(before.run_at.getTime());
  });

  it("a stale fail on the last attempt does not make the job dead", async () => {
    const { qq, a, b, row } = await takeover("stale_bb", { maxAttempts: 2 });
    expect(await qq.fail(a, "A", new Error("A: timed out"))).toBe("lost");
    expect(await qq.claim("C", 1, ["stale_bb"])).toEqual([]); // B's lease is current: the dead sweep leaves it
    expect(await row()).toMatchObject({ dead_at: null, locked_by: "B" });
    expect(await qq.complete(b, "B")).toBe(true);
    expect(await row()).toMatchObject({ dead_at: null });
    expect((await row()).done_at).not.toBeNull();
  });

  it("a stale fail does not touch a finished job", async () => {
    const { qq, a, b, row } = await takeover("stale_d", { maxAttempts: 2 });
    expect(await qq.complete(b, "B")).toBe(true);
    expect(await qq.fail(a, "A", new Error("A: secret not found"))).toBe("lost");
    expect(await row()).toMatchObject({ last_error: null, dead_at: null });
  });

  it("renew keeps a lease for the current attempt and refuses a stale one", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    await qq.enqueue("renew_a");
    const [a] = await qq.claim("A", 1, ["renew_a"]);
    expect(await qq.renew(a!, "A")).toBe(true);
    await db.query("UPDATE job SET locked_until = now() - interval '1 second' WHERE id = $1", [a!.id]);
    const [b] = await qq.claim("B", 1, ["renew_a"]);
    expect(await qq.renew(a!, "A")).toBe(false);
    expect(await qq.renew(b!, "B")).toBe(true);
  });

  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const quiet = () => { const lines: Record<string, unknown>[] = []; return { lines, log: (l: Record<string, unknown>) => void lines.push(l) }; };

  it("tick renews the lease of a job that runs longer than it", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    await qq.enqueue("long_a");
    let ran = 0, stolen = 0;
    const l = quiet();
    const ticking = tick(qq, { worker: "A", region: "t", schedules: [], handlers: { long_a: async () => { ran++; await sleep(1800); } }, log: l.log });
    const thief = (async () => { for (let i = 0; i < 6; i++) { await sleep(300); stolen += (await qq.claim("B", 5, ["long_a"])).length; } })();
    await Promise.all([ticking, thief]);
    expect(stolen).toBe(0);
    expect(ran).toBe(1);
    expect((await db.query("SELECT done_at FROM job WHERE kind = 'long_a'")).rows[0].done_at).not.toBeNull();
    expect(l.lines.some(x => x.msg === "attempt lost its lease")).toBe(false);
  });

  it("tick does not call a job lost when a renewal still in flight answers after the job completed", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    await qq.enqueue("late_renew");
    const real = qq.renew.bind(qq);
    qq.renew = async (...a) => { const ok = await real(...a); await sleep(250); return ok && false; }; // answers "no row" after the handler ended
    const l = quiet();
    await tick(qq, { worker: "A", region: "t", schedules: [], handlers: { late_renew: async () => { await sleep(300); } }, log: l.log });
    await sleep(400);
    expect(l.lines.some(x => x.msg === "attempt lost its lease")).toBe(false);
    expect((await db.query("SELECT done_at FROM job WHERE kind = 'late_renew'")).rows[0].done_at).not.toBeNull();
  });

  it("tick takes one job at a time: a later job's lease starts when it starts", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    for (let i = 0; i < 3; i++) await qq.enqueue("batch_a", { i });
    const ran: Record<string, number> = {};
    const handler = async (p: Record<string, unknown>) => { ran[`${p.i}`] = (ran[`${p.i}`] ?? 0) + 1; await sleep(400); };
    const ticking = tick(qq, { worker: "A", region: "t", schedules: [], handlers: { batch_a: handler }, log: () => {} });
    await sleep(100); // A is in its first job and holds only that one
    const mine = (await db.query("SELECT count(*)::int AS n FROM job WHERE kind = 'batch_a' AND locked_by = 'A'")).rows[0].n;
    expect(mine).toBe(1);
    const [j] = await qq.claim("B", 1, ["batch_a"]); // a job A has not started is free, not locked by A's first claim
    expect(j).toBeDefined();
    await handler(j!.payload);
    expect(await qq.complete(j!, "B")).toBe(true);
    await ticking;
    expect(Object.values(ran)).toEqual([1, 1, 1]); // each handler ran once, across both workers
  });

  it("tick says so when an attempt lost its lease", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    await qq.enqueue("lost_a");
    const l = quiet();
    await tick(qq, { worker: "A", region: "t", schedules: [], log: l.log, handlers: { lost_a: async () => {
      await db.query("UPDATE job SET locked_by = 'B', attempts = attempts + 1 WHERE kind = 'lost_a'"); // B took over under it
    } } });
    expect(l.lines.filter(x => x.msg === "attempt lost its lease")).toHaveLength(1);
    expect(l.lines.some(x => x.msg === "job done")).toBe(false);
    expect((await db.query("SELECT done_at, locked_by FROM job WHERE kind = 'lost_a'")).rows[0]).toMatchObject({ done_at: null, locked_by: "B" });
  });

  it("claimSend takes a job once and giveBackSend frees it", async () => {
    const id = (await q.enqueue("send_a", { n: 1 }))!, other = (await q.enqueue("send_a", { n: 2 }))!;
    expect(await q.claimSend(id)).toBe(true);
    expect(await q.claimSend(id)).toBe(false); // once per job
    expect(await q.claimSend(other)).toBe(true); // not another job's
    await q.giveBackSend(id);
    expect(await q.claimSend(id)).toBe(true);
    expect((await db.query("SELECT payload FROM job WHERE id = $1", [id])).rows[0].payload).toEqual({ n: 1, mailed: true }); // the payload's own keys stay
  });

  it("tick hands its handler the job's id", async () => {
    const id = (await q.enqueue("send_b", { n: 1 }))!;
    let seen: unknown;
    await tick(q, { worker: "A", region: "t", schedules: [], log: () => {}, handlers: { send_b: async (p, job) => { seen = [p, job]; } } });
    expect(seen).toEqual([{ n: 1 }, { id }]);
  });

  it("tick stops claiming when told to stop", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    for (let i = 0; i < 3; i++) await qq.enqueue("stop_a", { i });
    let ran = 0;
    expect(await tick(qq, { worker: "A", region: "t", schedules: [], log: () => {}, stop: () => ran >= 1, handlers: { stop_a: async () => { ran++; } } })).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM job WHERE kind = 'stop_a' AND locked_by IS NULL AND done_at IS NULL AND attempts = 0")).rows[0].n).toBe(2);
  });

  it("tick warns once when a handler that took its own row back outlives a renewal, and keeps the error of one that threw", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    await qq.enqueue("steal_a"); await qq.enqueue("steal_b"); await qq.enqueue("steal_c");
    const l = quiet();
    const steal = (kind: string) => db.query("UPDATE job SET locked_by = 'B', attempts = attempts + 1, locked_until = now() + interval '1 hour' WHERE kind = $1", [kind]);
    await tick(qq, { worker: "A", region: "t", schedules: [], log: l.log, handlers: {
      steal_a: async () => { await steal("steal_a"); await sleep(500); }, // a renewal (every 200 ms) sees the loss, then complete is refused
      steal_b: async () => { await steal("steal_b"); await sleep(500); throw new Error("handler broke"); }, // seen by a renewal first
      steal_c: async () => { await steal("steal_c"); throw new Error("handler broke fast"); }, // no renewal yet: fail answers "lost"
    } });
    const lostLines = l.lines.filter(x => x.msg === "attempt lost its lease");
    expect(lostLines.filter(x => x.kind === "steal_a")).toHaveLength(1);
    expect(lostLines.filter(x => x.kind === "steal_b")).toHaveLength(1);
    expect(lostLines.filter(x => x.kind === "steal_c")).toHaveLength(1);
    expect(lostLines.find(x => x.kind === "steal_c")).toMatchObject({ error: "handler broke fast" });
    expect(l.lines.find(x => x.msg === "attempt that lost its lease failed")).toMatchObject({ kind: "steal_b", error: "handler broke" });
    expect(l.lines.some(x => x.msg === "job done" || x.msg === "job retry" || x.msg === "job dead")).toBe(false); // so captureError never ran
  });

  it("tick still queues the schedule once per tick, however many jobs it runs", async () => {
    const qq = new JobQueue(scheduler, { leaseMs: 600 });
    for (let i = 0; i < 5; i++) await qq.enqueue("many_a", { i });
    let dues = 0;
    const real = qq.due.bind(qq);
    qq.due = async (...a) => { dues++; return real(...a); };
    expect(await tick(qq, { worker: "A", region: "many", schedules: [], handlers: { many_a: async () => ({ n: 1 }) }, log: () => {} })).toBe(5);
    expect(dues).toBe(1);
  });

  it("one leader per region; the schedule queues each job once per interval, even across leaders", async () => {
    expect(await q.lead("scheduler:test", "w1")).toBe(true);
    expect(await q.lead("scheduler:test", "w2")).toBe(false);
    expect(await q.lead("scheduler:test", "w1")).toBe(true);
    const s = [{ name: "every_hour", kind: "demo_d", everyMs: 3_600_000 }];
    const t0 = new Date("2026-11-17T10:00:00Z");
    expect(await q.due(s, t0)).toEqual(["every_hour"]);
    expect(await q.due(s, new Date(t0.getTime() + 30 * 60_000))).toEqual([]);
    await db.query("UPDATE job_lease SET until = now() - interval '1 second'");
    expect(await q.lead("scheduler:test", "w2")).toBe(true); // the old leader's lease ran out
    expect(await q.due(s, new Date(t0.getTime() + 61 * 60_000))).toEqual(["every_hour"]);
    expect(Number((await db.query("SELECT count(*) FROM job WHERE kind = 'demo_d'")).rows[0].count)).toBe(1); // the first is still open: not doubled
  });
});

describe("the region's lifecycle jobs", () => {
  it("a deleted project's rows go from every store, each step in the ledger; other projects keep theirs", async () => {
    const gone = await project({ deleted: true }), kept = await project();
    const ev = (p: string) => ({ project_id: p, event_id: randomUUID(), day: "2026-11-16", ts: "2026-11-16 10:00:00", session_id: 1, visitor_id: 1, type: "pageview", path: "/", route: "/", retention_days: 36500, sample_rate: 1 });
    await ch.insert({ table: "events", format: "JSONEachRow", values: [ev(gone), ev(gone), ev(kept)] });
    for (const p of [gone, kept]) {
      await db.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, 'query', 'ok')", [randomUUID(), p, randomUUID()]);
      await db.query("INSERT INTO conversion_def (project_id, key, label, kind, rule) VALUES ($1, 'demo', 'Demo', 'lead', '{\"path\":\"/demo\"}')", [p]);
    }

    expect(await purgeDeletedProjects(retention, ch)).toEqual({ purged: 1 });
    const count = async (p: string) => Number(((await (await ch.query({ query: "SELECT count() AS n FROM events WHERE project_id = {p:String}", query_params: { p }, format: "JSONEachRow" })).json()) as { n: string }[])[0]!.n);
    expect(await count(gone)).toBe(0);
    expect(await count(kept)).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM mcp_call_log WHERE project_id = $1", [gone])).rows[0].n).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM mcp_call_log WHERE project_id = $1", [kept])).rows[0].n).toBe(1);
    const ledger = Object.fromEntries((await db.query("SELECT store, rows::int FROM deletion_ledger WHERE project_id = $1", [gone])).rows.map(r => [r.store, r.rows]));
    expect(ledger).toMatchObject({ "clickhouse:events": 2, "postgres:mcp_call_log": 1, "postgres:conversion_def": 1 });
    for (const t of await projectTables(ch)) expect(ledger).toHaveProperty(`clickhouse:${t}`);
    expect((await db.query("SELECT purged_at FROM project WHERE id = $1", [gone])).rows[0].purged_at).not.toBeNull();
    expect(await purgeDeletedProjects(retention, ch)).toEqual({ purged: 0 }); // once
  });

  it("purge_people, as the worker's own writer: an erased person's rows are deleted and off the disk", async () => {
    const p = randomUUID(), pid = randomUUID(), at = "2026-11-16 10:00:00";
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ project_id: p, event_id: randomUUID(), day: "2026-11-16", ts: at, session_id: 1, type: "pageview", path: "/", route: "/",
      distinct_id: "na-w", person_id: pid, consented: 1, retention_days: 36500, sample_rate: 1 }] });
    await ch.insert({ table: "persons", format: "JSONEachRow", values: [{ project_id: p, person_id: pid, created_at: at, last_seen_at: at, is_identified: 0, properties: "", version: 1, is_deleted: 0 }] });
    await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: p, kind: "person", subject: pid, requested_at: at, done: 0, updated: at }] });
    expect((await purgePeople(ch, new Date("2026-11-16T11:00:00Z"))).people).toContainEqual({ projectId: p, personId: pid });
    for (const t of ["events", "persons"]) expect(Number(((await (await ch.query({ query: `SELECT count() AS n FROM ${t} WHERE project_id = {p:String} SETTINGS apply_deleted_mask = 0`,
      query_params: { p }, format: "JSONEachRow" })).json()) as { n: string }[])[0]!.n)).toBe(0);
  });

  it("logs past 12 months and insights past their end go; the rest stay", async () => {
    const p = await project();
    await db.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result, at) VALUES ($1, $2, $3, 'query', 'ok', now() - interval '13 months'), ($4, $2, $3, 'query', 'ok', now() - interval '11 months')", [randomUUID(), p, randomUUID(), randomUUID()]);
    expect(await purgeOld(retention)).toMatchObject({ mcp_call_log: 1 });
    expect((await db.query("SELECT count(*)::int AS n FROM mcp_call_log WHERE project_id = $1", [p])).rows[0].n).toBe(1);
  });

  it("purge_old deletes dev signals older than 48 hours", async () => {
    const p = await project();
    await db.query("INSERT INTO dev_signal (project_id, host, path, kind, text, last_seen_at) VALUES ($1, 'localhost', '/', 'error', 'old', now() - interval '49 hours'), ($1, 'localhost', '/', 'error', 'new', now() - interval '47 hours')", [p]);
    expect(await purgeOld(retention)).toMatchObject({ dev_signal: 1 });
    expect((await db.query("SELECT text FROM dev_signal WHERE project_id = $1", [p])).rows).toEqual([{ text: "new" }]);
  });

  it("stale cohorts are counted again; fresh ones and deleted projects' are left", async () => {
    const p = await project(), gone = await project({ deleted: true });
    const def = JSON.stringify({ did: { page: "/pricing" }, period: "last_30_days" });
    await db.query("INSERT INTO cohort (project_id, key, name, definition, computed_at, size) VALUES ($1, 'old', 'Old', $3, '2026-11-17 08:00:00', 5), ($1, 'new', 'New', $3, '2026-11-17 09:50:00', 5), ($2, 'old', 'Old', $3, NULL, NULL)", [p, gone, def]);
    expect(await recountCohorts(scheduler, ch, new Date("2026-11-17T10:00:00Z"))).toEqual({ counted: 1, failed: 0 });
    const rows = Object.fromEntries((await db.query("SELECT key, computed_at, size FROM cohort WHERE project_id = $1", [p])).rows.map(r => [r.key, r]));
    expect(rows.old).toMatchObject({ computed_at: "2026-11-17 10:00:00", size: 0 });
    expect(rows.new).toMatchObject({ computed_at: "2026-11-17 09:50:00", size: 5 });
  });

  it("keeps every live project's built-in skills in step with our code, as the scheduler", async () => {
    const p = await project(), gone = await project({ deleted: true });
    const r = await syncSkills(scheduler);
    expect(r.changed).toBeGreaterThanOrEqual(7);
    const n = async (id: string) => Number((await db.query("SELECT count(*) FROM skill WHERE project_id = $1 AND origin = 'builtin'", [id])).rows[0].count);
    expect(await n(p)).toBe(7);
    expect(await n(gone)).toBe(0);
    await db.query("UPDATE skill SET version = 0, md = 'old' WHERE project_id = $1 AND slug = 'weekly-check-up'", [p]);
    expect((await syncSkills(scheduler)).changed).toBe(1); // only the older text
    expect((await db.query("SELECT md FROM skill WHERE project_id = $1 AND slug = 'weekly-check-up'", [p])).rows[0].md).toMatch(/^---\nname: weekly-check-up/);
  });

  it("rollups: today and yesterday when their count moved; yesterday closed once at 03:00 in the project's zone, then its rules run", async () => {
    const p = await project();
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-17", "2026-11-18"], 15, 3)) });
    await syncBuiltinSkills(db, p);
    const drop = (await db.query("SELECT id FROM skill WHERE project_id = $1 AND slug = 'traffic-drop-detective'", [p])).rows[0].id;
    await db.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $3)", [p, randomUUID(), drop]);
    const n = async (day: string) => Number((await (await ch.query({ query: "SELECT sum(visits) AS v FROM r_acquisition_daily WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p, d: day }, format: "JSONEachRow" })).json<{ v: string }>())[0]?.v ?? 0);
    const count = async (day: string) => Number((await (await ch.query({ query: "SELECT count() AS n FROM events WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p, d: day }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    const days = async () => (await db.query("SELECT to_char(day, 'YYYY-MM-DD') AS day, built_events::int AS built, closed_at IS NOT NULL AS closed FROM rollup_day WHERE project_id = $1 ORDER BY day", [p])).rows;
    // 01:00 in Kyiv: today is built, and yesterday too (its count moved), but yesterday isn't closed yet
    await buildRollups(scheduler, ch, new Date("2026-11-17T23:00:00Z"));
    expect(await n("2026-11-18")).toBe(15);
    expect(await days()).toEqual([{ day: "2026-11-17", built: await count("2026-11-17"), closed: false }, { day: "2026-11-18", built: await count("2026-11-18"), closed: false }]);
    // 04:00 in Kyiv: yesterday is closed and the drop rule ran on it
    await buildRollups(scheduler, ch, new Date("2026-11-18T02:00:00Z"));
    expect(await n("2026-11-17")).toBe(15);
    const st = (await db.query("SELECT to_char(day, 'YYYY-MM-DD') AS day, closed_at IS NOT NULL AS closed, rules_at IS NOT NULL AS ruled FROM rollup_day WHERE project_id = $1 AND day = '2026-11-17'", [p])).rows;
    expect(st).toEqual([{ day: "2026-11-17", closed: true, ruled: true }]);
    const at = (await db.query("SELECT closed_at FROM rollup_day WHERE project_id = $1 AND day = '2026-11-17'", [p])).rows[0].closed_at;
    await buildRollups(scheduler, ch, new Date("2026-11-18T02:10:00Z"));
    expect((await db.query("SELECT closed_at FROM rollup_day WHERE project_id = $1 AND day = '2026-11-17'", [p])).rows[0].closed_at).toEqual(at); // closed once
    await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p } });
  });

  it("a late event for yesterday after the close reaches its rollup", async () => {
    const p = await project();
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-17", "2026-11-18"], 10, 4)) });
    const visits = async (day: string) => Number((await (await ch.query({ query: "SELECT sum(visits) AS v FROM r_acquisition_daily WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p, d: day }, format: "JSONEachRow" })).json<{ v: string }>())[0]?.v ?? 0);
    const state = async () => (await db.query("SELECT closed_at, rules_at FROM rollup_day WHERE project_id = $1 AND day = '2026-11-17'", [p])).rows[0];
    await buildRollups(scheduler, ch, new Date("2026-11-18T02:00:00Z")); // 04:00 in Kyiv: closed
    const closed = await state();
    expect(closed.closed_at).not.toBeNull();
    expect(await visits("2026-11-17")).toBe(10);
    // a visit that waited: its own session id, so it isn't one of the day's ten
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-17"], 1, 77).map(v => ({ ...v, session: 5000 }))) });
    await buildRollups(scheduler, ch, new Date("2026-11-18T08:00:00Z")); // 10:00 in Kyiv
    expect(await visits("2026-11-17")).toBe(11);
    expect(await state()).toEqual(closed);
    await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p } });
  });

  it("a day whose count hasn't moved isn't rebuilt", async () => {
    const p = await project();
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-18"], 5, 6)) });
    const builtAt = async () => (await db.query("SELECT built_at FROM rollup_day WHERE project_id = $1 AND day = '2026-11-18'", [p])).rows[0]?.built_at;
    await buildRollups(scheduler, ch, new Date("2026-11-18T08:00:00Z"));
    const first = await builtAt();
    expect(first).toEqual(new Date("2026-11-18T08:00:00Z"));
    await buildRollups(scheduler, ch, new Date("2026-11-18T08:10:00Z"));
    expect(await builtAt()).toEqual(first);
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-18"], 1, 66).map(v => ({ ...v, session: 5000 }))) });
    await buildRollups(scheduler, ch, new Date("2026-11-18T08:20:00Z"));
    expect(await builtAt()).toEqual(new Date("2026-11-18T08:20:00Z"));
    await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p } });
  });

  it("purge_people queues the erased person's days; rebuild_day rebuilds one", async () => {
    const p = await project(), pid = randomUUID(), at = "2026-11-16 10:00:00";
    const ev = (day: string, session: number) => ({ project_id: p, event_id: randomUUID(), day, ts: `${day} 10:00:00`, session_id: session, type: "pageview", path: "/", route: "/", hostname: "a.io", channel: "Direct",
      distinct_id: "na-e", person_id: pid, consented: 1, retention_days: 36500, sample_rate: 1 });
    await ch.insert({ table: "events", format: "JSONEachRow", values: [ev("2026-11-14", 31), ev("2026-11-15", 32)] });
    for (const d of ["2026-11-14", "2026-11-15"]) await rebuildOneDay(scheduler, ch, p, d);
    await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: p, kind: "person", subject: pid, requested_at: at, done: 0, updated: at }] });
    const h = handlers({ scheduler, retention, global: db, master: Buffer.alloc(32), mailer: new DevMailer(true), appUrl: "http://localhost:5173" }, ch, q, () => new Date("2026-11-16T11:00:00Z"));
    await h.purge_people();
    const queued = async () => (await db.query("SELECT payload FROM job WHERE kind = 'rebuild_day' AND dedupe LIKE $1 AND done_at IS NULL ORDER BY dedupe", [`${p}:%`])).rows.map(r => r.payload);
    expect(await queued()).toEqual([{ projectId: p, day: "2026-11-14" }, { projectId: p, day: "2026-11-15" }]);
    // the rollup still counts the visit until the job runs; then it doesn't
    const visits = async (d: string) => Number((await (await ch.query({ query: "SELECT sum(visits) AS v FROM r_acquisition_daily WHERE project_id = {p:String} AND day = {d:Date}", query_params: { p, d }, format: "JSONEachRow" })).json<{ v: string }>())[0]?.v ?? 0);
    expect(await visits("2026-11-14")).toBe(1);
    expect(await h.rebuild_day({ projectId: p, day: "2026-11-14" })).toEqual({ days: 1 });
    expect(await visits("2026-11-14")).toBe(0);
    // a second person erased from the same day: the open job is the day's, so no duplicate is queued
    const pid2 = randomUUID();
    await ch.insert({ table: "events", format: "JSONEachRow", values: [{ ...ev("2026-11-14", 33), person_id: pid2, distinct_id: "na-e2" }] });
    await ch.insert({ table: "erasures", format: "JSONEachRow", values: [{ project_id: p, kind: "person", subject: pid2, requested_at: at, done: 0, updated: at }] });
    await h.purge_people();
    expect(await queued()).toEqual([{ projectId: p, day: "2026-11-14" }, { projectId: p, day: "2026-11-15" }]);
    await db.query("DELETE FROM job WHERE kind = 'rebuild_day' AND dedupe LIKE $1", [`${p}:%`]);
  });

  it("rebuild_day skips a deleted project and refuses a bad day", async () => {
    const gone = await project({ deleted: true });
    const spy: string[] = [];
    expect(await rebuildOneDay(scheduler, ch, gone, "2026-11-14", async (_c, _p, d) => { spy.push(d); })).toEqual({ days: 0 });
    expect(spy).toEqual([]);
    await expect(rebuildOneDay(scheduler, ch, gone, "2026-11-14'; DROP", async () => {})).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("rollups: the pass's time and its failed projects reach the metrics", async () => {
    const metric = async (name: string) => (await collect([{ region: "eu", db: scheduler, q, ch }])).render().match(new RegExp(`^${name}\\{region="eu"\\} (\\d+)$`, "m"))?.[1];
    await db.query("DELETE FROM rollup_pass"); // the owner's connection: a clean start for this database
    expect(await metric("na_rollup_pass_seconds")).toBeUndefined();
    const p = await project();
    await ch.insert({ table: "events", format: "JSONEachRow", values: toEvents(p, makeVisits(["2026-11-18"], 2, 5)) });
    await db.query("INSERT INTO conversion_def (project_id, key, label, kind, rule) VALUES ($1, 'bad', 'bad', 'lead', '{}')", [p]); // throws "has no rule"
    try {
      const out = await buildRollups(scheduler, ch, new Date("2026-11-18T10:00:00Z"));
      expect(out.failed).toBeGreaterThanOrEqual(1);
      expect(Number(await metric("na_rollup_failed"))).toBe(out.failed);
      expect(Number(await metric("na_rollup_pass_seconds"))).toBeGreaterThanOrEqual(0);
      // a pass that started ten minutes ago and hasn't finished counts from its start
      await db.query("UPDATE rollup_pass SET started_at = now() - interval '10 minutes', finished_at = NULL");
      expect(Number(await metric("na_rollup_pass_seconds"))).toBeGreaterThanOrEqual(600);
    } finally {
      await db.query("DELETE FROM conversion_def WHERE project_id = $1", [p]);
      await ch.command({ query: "DELETE FROM events WHERE project_id = {p:String}", query_params: { p } });
    }
  });

  it("rebuild_project counts again with conversions set while it ran (mcp/conversions/rebuild-dropped-while-running)", async () => {
    const p = await project();
    await db.query("UPDATE project SET retention_days = 3, created_at = '2026-01-01T00:00:00Z' WHERE id = $1", [p]); // old enough: the span never bounds the 3 days
    const def = (key: string) => db.query("INSERT INTO conversion_def (project_id, key, label, kind, rule) VALUES ($1, $2, $2, 'lead', $3)", [p, key, JSON.stringify({ event: key })]);
    await def("demo");
    // a second set_conversions lands while the job runs: its own job is dropped (one open job per project)
    const seen: string[][] = [];
    const day = async (_ch: unknown, _p: string, _day: string, defs: { key: string }[]) => {
      seen.push(defs.map(x => x.key));
      if (seen.length === 2) await def("signup");
    };
    expect(await rebuildProject(scheduler, ch, p, new Date("2026-11-18T12:00:00Z"), day)).toEqual({ days: 3, rounds: 2 });
    expect(seen).toEqual([["demo"], ["demo"], ["demo"], ["demo", "signup"], ["demo", "signup"], ["demo", "signup"]]);
    // conversions changing on every round stop after three: the next set_conversions queues its own job
    seen.length = 0;
    let n = 0;
    const busy = async (_ch: unknown, _p: string, _day: string, defs: { key: string }[]) => { seen.push(defs.map(x => x.key)); await def(`k${n++}`); };
    expect(await rebuildProject(scheduler, ch, p, new Date("2026-11-18T12:00:00Z"), busy)).toEqual({ days: 3, rounds: 3 });
  });

  it("rebuild_project counts only days the project can have data", async () => {
    const p = await project();
    await db.query("UPDATE project SET retention_days = 400, created_at = '2026-11-18T10:00:00Z' WHERE id = $1", [p]);
    const days: string[] = [];
    const spy = async (_ch: unknown, _p: string, d: string) => { days.push(d); };
    await rebuildProject(scheduler, ch, p, new Date("2026-11-18T12:00:00Z"), spy);
    expect(days.length).toBe(31); // 2026-10-19 (created 2026-11-18 in Kyiv, minus 30) through 2026-11-18
    expect(days.at(-1)).toBe("2026-10-19");
    // a project that moved to a longer history: its data starts at data_from, not 30 days before it was made
    await db.query("UPDATE project SET created_at = '2026-01-10T10:00:00Z', data_from = '2026-10-23' WHERE id = $1", [p]);
    days.length = 0;
    await rebuildProject(scheduler, ch, p, new Date("2026-11-18T12:00:00Z"), spy);
    expect(days.length).toBe(27); // 2026-10-23 through 2026-11-18
    expect(days.at(-1)).toBe("2026-10-23");
  });

  it("signals: one open row per rule and subject; resolved when the rule stops firing; expired after 14 days", async () => {
    const p = await project();
    const sig = (subject: string) => ({ rule: "form_field_drop" as const, subject, title: "50% give up at phone", summary: "x", numbers: { metric: "field_drop_off", value: 30, baseline: 60, change_pct: 50, unit: "count", period: { from: "2026-11-11", to: "2026-11-17" }, compare: "starts" }, evidence: { spec: {}, period: { from: "2026-11-11", to: "2026-11-17" }, compare: "starts" } });
    const t0 = new Date("2026-11-18T02:00:00Z");
    await writeSignals(scheduler, p, ["form_field_drop"], [sig("field_drop_off|form=demo|field=phone"), sig("field_drop_off|form=demo|field=email")], t0);
    await writeSignals(scheduler, p, ["form_field_drop"], [sig("field_drop_off|form=demo|field=phone")], new Date("2026-11-19T02:00:00Z"));
    const rows = async () => (await db.query("SELECT subject, status, occurrences FROM insight WHERE project_id = $1 ORDER BY subject", [p])).rows;
    expect(await rows()).toEqual([
      { subject: "field_drop_off|form=demo|field=email", status: "resolved", occurrences: 1 },
      { subject: "field_drop_off|form=demo|field=phone", status: "open", occurrences: 2 },
    ]);
    expect((await writeSignals(scheduler, p, [], [], new Date("2026-12-04T02:00:00Z"))).expired).toBe(1);
  });

  it("short emails: one per person and project, no data, never twice", async () => {
    const GDB = `${DB}_g`, gurl = STACK.postgres.replace(/\/[^/]+$/, `/${GDB}`);
    const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${GDB}`); await admin.query(`CREATE DATABASE ${GDB}`); await admin.end();
    await migrate(gurl, "global", { next: true });
    const global = new pg.Pool({ connectionString: gurl });
    const asWorker = new pg.Pool({ connectionString: gurl, options: "-c role=scheduler" }); // the worker's own role on the global layer (E5.1)
    try {
      const p = await project(), owner = randomUUID(), anna = randomUUID(), gone = randomUUID();
      await db.query("UPDATE project SET domain = 'a.io' WHERE id = $1", [p]);
      for (const [id, email] of [[owner, "owner@a.io"], [anna, "anna@a.io"], [gone, "gone@a.io"]]) await global.query("INSERT INTO member (id, email) VALUES ($1, $2)", [id, email]);
      await global.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'a.io')", [p]);
      await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'member')", [p, owner, anna]);
      await syncBuiltinSkills(db, p);
      const forms = (await db.query("SELECT id FROM skill WHERE project_id = $1 AND slug = 'form-drop-off'", [p])).rows[0].id;
      await db.query("INSERT INTO skill_on (project_id, member_id, skill_id) VALUES ($1, $2, $4), ($1, $3, $4)", [p, anna, gone, forms]);
      const ins = async (kind: string, o: { rule?: string; owner?: string; subject: string; project?: string }) => {
        const id = randomUUID();
        await db.query(`INSERT INTO insight (id, project_id, kind, rule, owner_id, subject, title, summary, numbers, evidence, first_seen_at, last_seen_at, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, 'Secret title 42%', 's', '{}', '{}', now(), now(), now() + interval '14 days')`, [id, o.project ?? p, kind, o.rule ?? null, o.owner ?? null, o.subject]);
        return id;
      };
      await ins("signal", { rule: "form_field_drop", subject: "a" }); await ins("signal", { rule: "form_field_drop", subject: "b" });
      await ins("finding", { owner, subject: "c" });
      await ins("signal", { rule: "phone_no_scroll", subject: "d" }); // nobody has that rule's skill on
      const mailer = new DevMailer(true), sent: [string, string, string][] = [];
      mailer.send = async (to, subject, text) => void sent.push([to, subject, text]);
      const deps = { db: scheduler, global: asWorker, mailer, appUrl: "https://dash.nextanalytica.app" };
      expect(await sendNotices(deps)).toMatchObject({ emails: 2 });
      expect(sent.map(x => [x[0], x[1]]).sort()).toEqual([["anna@a.io", "Your agent found something on a.io"], ["owner@a.io", "Your agent found something on a.io"]]);
      expect(sent.every(x => !x[2].includes("42%") && !x[2].includes("Secret"))).toBe(true); // no data in the email
      expect(sent[0]![2]).toContain(`https://dash.nextanalytica.app/projects/${p}`);
      expect((await sendNotices(deps)).emails).toBe(0); // never twice

      // a project with no address yet is named in the emails by its name
      sent.length = 0;
      const named = await project({ name: "my-app" });
      await global.query("INSERT INTO project_registry (project_id, region, name) VALUES ($1, 'eu', 'my-app')", [named]);
      await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner')", [named, owner]);
      await ins("finding", { owner, subject: "e", project: named });
      expect(await sendNotices(deps)).toMatchObject({ emails: 1 });
      expect(sent[0]!.slice(0, 2)).toEqual(["owner@a.io", "Your agent found something on my-app"]);
      expect(sent[0]![2]).not.toMatch(/null/);

      // two passes at once (a job a worker lost to another still runs to its end) send one email, and leave one row per insight
      sent.length = 0;
      const twice = await ins("finding", { owner, subject: "f" });
      await Promise.all([sendNotices(deps), sendNotices(deps)]);
      expect(sent.filter(x => x[0] === "owner@a.io")).toHaveLength(1);
      expect((await db.query("SELECT count(*)::int AS n FROM insight_notice WHERE insight_id = $1", [twice])).rows[0].n).toBe(1);

      // a send that throws gives its rows back: no row, and the next pass sends
      sent.length = 0;
      const failed = await ins("finding", { owner, subject: "g" });
      const send = mailer.send;
      mailer.send = async () => { throw new Error("refused"); };
      expect(await sendNotices(deps)).toMatchObject({ emails: 0 });
      expect((await db.query("SELECT count(*)::int AS n FROM insight_notice WHERE insight_id = $1", [failed])).rows[0].n).toBe(0);
      mailer.send = send;
      expect(await sendNotices(deps)).toMatchObject({ emails: 1 });
      expect(sent.map(x => x[0])).toEqual(["owner@a.io"]);
      expect((await db.query("SELECT count(*)::int AS n FROM insight_notice WHERE insight_id = $1", [failed])).rows[0].n).toBe(1);

      // a give-back that fails too (a database blip, a missing grant) is logged and the other groups still go
      sent.length = 0;
      const other = await project({ name: "other-app" });
      await global.query("INSERT INTO project_registry (project_id, region, name) VALUES ($1, 'eu', 'other-app')", [other]);
      await global.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner')", [other, owner]);
      await ins("finding", { owner, subject: "i" }); await ins("finding", { owner, subject: "j", project: other });
      let first = true;
      mailer.send = async (to, subject, text) => { if (first) { first = false; throw new Error("refused"); } sent.push([to, subject, text]); };
      const noDelete = { query: (sql: string, ...a: unknown[]) => /^\s*DELETE/.test(sql) ? Promise.reject(new Error("no grant")) : (scheduler.query as (...x: unknown[]) => unknown)(sql, ...a) } as unknown as pg.Pool;
      expect(await sendNotices({ ...deps, db: noDelete })).toMatchObject({ emails: 1 });
      expect(sent).toHaveLength(1);

      // The next test documents the trade, not the claim (it would pass on the old code too): the two-passes test above is
      // the one that proves the claim. A crash after the claim loses that one email, by design (at most once, the rule the
      // other customer emails follow): the rows are there and nothing is sent, so the next pass has nothing to send.
      sent.length = 0;
      const lost = await ins("finding", { owner, subject: "h" });
      await db.query("INSERT INTO insight_notice (insight_id, project_id, member_id) VALUES ($1, $2, $3)", [lost, p, owner]);
      expect(await sendNotices(deps)).toMatchObject({ emails: 0 });
      expect(sent).toEqual([]);
    } finally {
      await global.end(); await asWorker.end();
      await dropDb(GDB);
    }
  });

  it("tag checks: every live project's main domain, its reading kept per domain (E4.2)", async () => {
    const p = await project(), seen: string[] = [];
    const r = await tagChecks(scheduler, { projectId: p, check: async (d, k) => { seen.push(`${d}|${k}`); return { reachable: true, tagInHtml: false, keyOk: false, cspFixes: ["script-src https://t.nextanalytica.app"], error: null }; } });
    expect(r).toEqual({ checked: 1, blocked: 1, unreachable: 0 });
    expect(seen).toEqual([`${p.slice(0, 8)}.io|na_${p.slice(0, 12)}`]);
    expect((await db.query("SELECT csp_fixes FROM health_check WHERE project_id = $1", [p])).rows[0].csp_fixes).toEqual(["script-src https://t.nextanalytica.app"]);
  });

  it("tag checks look for the given host's tag, and for ours without one", async () => {
    const p = await project(), key = `na_${p.slice(0, 12)}`;
    const html = (host: string) => `<script async src="https://${host}/t.js" data-project="${key}"></script>`;
    const get = (body: string) => async () => ({ status: 200, headers: {}, body, url: "" });
    await tagChecks(scheduler, { projectId: p, tagHost: "t.example.com", get: get(html("t.example.com")) });
    expect((await db.query("SELECT tag_in_html FROM health_check WHERE project_id = $1", [p])).rows[0].tag_in_html).toBe(true);
    await tagChecks(scheduler, { projectId: p, get: get(html("t.example.com")) });
    expect((await db.query("SELECT tag_in_html FROM health_check WHERE project_id = $1", [p])).rows[0].tag_in_html).toBe(false);
    await tagChecks(scheduler, { projectId: p, get: get(html("t.nextanalytica.app")) });
    expect((await db.query("SELECT tag_in_html FROM health_check WHERE project_id = $1", [p])).rows[0].tag_in_html).toBe(true);
  });

  it("tag checks skip a project with no address yet: nothing to read", async () => {
    const p = await project({ name: "my-app" }), seen: string[] = [];
    const r = await tagChecks(scheduler, { projectId: p, check: async d => { seen.push(d); return { reachable: true, tagInHtml: true, keyOk: true, cspFixes: [], error: null }; } });
    expect(r).toEqual({ checked: 0, blocked: 0, unreachable: 0 });
    expect(seen).toEqual([]);
    expect((await db.query("SELECT 1 FROM health_check WHERE project_id = $1", [p])).rowCount).toBe(0);
  });

  it("metrics: the queue, the runs and runners, and late days, read fresh (E14.1)", async () => {
    const text = (await collect([{ region: "eu", db: scheduler, q, ch }])).render();
    expect(text).toMatch(/na_projects_over_events_alert\{region="eu"\} 0/);
    expect(text).toMatch(/^# HELP na_jobs_waiting/m);
    expect(text).toMatch(/na_rollup_days_late\{region="eu"\} \d+/);
    expect(text).toMatch(/na_jobs_last_done_seconds\{kind="[a-z_]+",region="eu"\} \d+/); // freshness per kind
    expect(text).toMatch(/na_events_hour_yesterday\{region="eu"\} \d+/); // the watchdog's "while sites have traffic"
    expect(text).toMatch(/na_events_windows_hour_yesterday\{region="eu"\} [0-6]\n/); // ten-minute windows of that hour with events
    expect(text).toMatch(/na_clickhouse_memory_ratio\{region="eu"\} 0(\.\d+)?\n/); // tracked memory of the 2 GiB cap (step 1's trigger)
    // the ratio is ClickHouse's tracked memory (MemoryTracking), not the process's resident size, over its cap
    const tracked = (await (await ch.query({ query: `SELECT
        (SELECT toFloat64(value) FROM system.metrics WHERE metric = 'MemoryTracking') AS tracked,
        (SELECT toFloat64(value) FROM system.server_settings WHERE name = 'max_server_memory_usage') AS cap`, format: "JSONEachRow" })).json<{ tracked: number; cap: number }>())[0]!;
    const ratio = Number(/na_clickhouse_memory_ratio\{region="eu"\} (\S+)/.exec(text)![1]);
    expect(Math.abs(ratio - tracked.tracked / tracked.cap)).toBeLessThan(0.05);
    expect(text).toMatch(/na_clickhouse_data_bytes\{region="eu"\} \d+\n/);
    expect(text).toMatch(/na_agent_query_p95_seconds\{region="eu"\} [\d.]+\n/); // step 3's trigger, no alert yet
    expect(text).toMatch(/na_pg_wal_archive_failing\{region="eu"\} 0/); // archiving off locally: never failing
    if (/na_events_since_yesterday\{region="eu"\} [1-9]/.test(text)) expect(text).toMatch(/na_events_newest_age_seconds\{region="eu"\} -?\d+/);
    expect(text).not.toMatch(/project_id|@/); // nothing about a project or a person
  });

  it("the watchdog's alert log: an alert sent once within its hour, cleared when it stops, as the scheduler role", async () => {
    const log = leaseAlerts(scheduler);
    expect(await log.claim("alert:dead_jobs:eu", 3_600_000)).toBe(true);
    expect(await log.claim("alert:dead_jobs:eu", 3_600_000)).toBe(false);
    expect(await log.claim("alert:dlq:events-dlq", 1)).toBe(true);
    await new Promise(r => setTimeout(r, 20));
    expect(await log.claim("alert:dlq:events-dlq", 1)).toBe(true); // its time was up
    // only the rules checked this round are cleared, never the scheduler's own lease
    expect(await log.resolve(["dead_jobs"], [])).toEqual(["alert:dead_jobs:eu"]);
    expect(await log.resolve(["dlq"], ["alert:dlq:events-dlq"])).toEqual([]);
    expect(await log.claim("alert:dead_jobs:eu", 3_600_000)).toBe(true);
    await log.resolve(["dead_jobs", "dlq"], []);
  });

  /**
   * Waits until a database's retention mutations are done: the jobs submit them and return (the worker's own user can't
   * read system.mutations; the owner's can).
   */
  const settled = async (database = "nextanalytica") => {
    const admin = createClient({ url: STACK.clickhouse });
    try {
      for (let i = 0; i < 300; i++) {
        const r = (await (await admin.query({ query: "SELECT count() AS n FROM system.mutations WHERE database = {db:String} AND NOT is_done AND command LIKE '%retention_days%'", query_params: { db: database }, format: "JSONEachRow" })).json()) as { n: string }[];
        if (Number(r[0]!.n) === 0) return;
        await new Promise(r => setTimeout(r, 100));
      }
      throw new Error("retention mutations still running after 30 s");
    } finally { await admin.close(); }
  };

  it("set_retention rewrites every kept row, and a second run changes nothing", async () => {
    const p = await project(), other = await project();
    const ev = (project_id: string) => ({ project_id, event_id: randomUUID(), day: "2026-11-16", ts: "2026-11-16 10:00:00", session_id: 1, visitor_id: 1, type: "pageview", path: "/", route: "/", retention_days: 30, sample_rate: 1 });
    await ch.insert({ table: "events", format: "JSONEachRow", values: [ev(p), { ...ev(p), session_id: 2 }, ev(other)] });
    const src = (project_id: string) => ({ project_id, day: "2026-11-15", page: "/", query: "q", device: "desktop", country: "UA", clicks: 1, impressions: 2, position_weighted: 2, synced_at: "2026-11-17 12:00:00", retention_days: 30 });
    await ch.insert({ table: "src_search_daily", format: "JSONEachRow", values: [src(p)] });
    // GA4's history, imported and kept while the project exists: the project's days never shorten it
    await ch.insert({ table: "src_analytics_daily", format: "JSONEachRow", values: [{ project_id: p, day: "2024-03-01", source_medium: "google / organic", campaign: "(not set)", sessions: 3, key_events: 0, synced_at: "2026-11-17 12:00:00", retention_days: 36_500 }] });
    const rows = async (table: string, project: string) => ((await (await ch.query({ query: `SELECT DISTINCT retention_days AS d FROM ${table} WHERE project_id = {p:String}`, query_params: { p: project }, format: "JSONEachRow" })).json()) as { d: number }[]).map(r => Number(r.d));
    expect(await rows("sessions FINAL", p)).toEqual([30]); // sessions_mv filled it from the events
    const h = handlers({ scheduler, retention, global: db, master: Buffer.alloc(32), mailer: new DevMailer(true), appUrl: "http://localhost:5173" }, ch, q);
    expect(await h.set_retention({ projectId: p, days: 400 })).toMatchObject({ tables: 22, days: 400 });
    await settled();
    expect(await rows("events", p)).toEqual([400]);
    expect(await rows("src_search_daily", p)).toEqual([400]);
    expect(await rows("src_analytics_daily", p)).toEqual([36_500]);
    expect(await rows("sessions FINAL", p)).toEqual([400]);
    expect(await rows("events", other)).toEqual([30]);
    expect(await rows("sessions FINAL", other)).toEqual([30]);
    expect(await h.set_retention({ projectId: p, days: 400 })).toMatchObject({ tables: 22, days: 400 });
    await settled();
    expect(await rows("events", p)).toEqual([400]);
    // the payload is a hint: the project row says 1000, so the rows end at 1000
    await db.query("UPDATE project SET retention_days = 1000 WHERE id = $1", [p]);
    expect(await h.set_retention({ projectId: p, days: 760 })).toMatchObject({ days: 1000 });
    await settled();
    expect(await rows("events", p)).toEqual([1000]);
    expect(await rows("events", other)).toEqual([30]);
    // two passes queued back to back without waiting: ClickHouse applies them in order, so the later value stays
    await db.query("UPDATE project SET retention_days = 500 WHERE id = $1", [p]);
    await h.set_retention({ projectId: p, days: 500 });
    await db.query("UPDATE project SET retention_days = 600 WHERE id = $1", [p]);
    await h.set_retention({ projectId: p, days: 600 });
    await settled();
    expect(await rows("events", p)).toEqual([600]);
    expect(await rows("sessions FINAL", p)).toEqual([600]);
    expect(await rows("src_search_daily", p)).toEqual([1000]); // a GA4 or Search Console row is raised, never lowered
    expect(await rows("src_analytics_daily", p)).toEqual([36_500]);
    // a deleted or missing project ends quietly
    expect(await h.set_retention({ projectId: randomUUID(), days: 760 })).toMatchObject({ tables: 0 });
  });

  it("extend_retention raises every row below the days in every TTL table, and lowers none", async () => {
    // a database of its own: the job reaches every project's rows
    const database = IT.db("retention"), own = createClient({ url: STACK.clickhouse.replace(/\/[^/]+$/, `/${database}`) });
    const admin = createClient({ url: STACK.clickhouse });
    await admin.command({ query: `CREATE DATABASE ${database}` });
    try {
      for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
        if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await own.command({ query: st });
      const ev = (project_id: string, retention_days: number) => ({ project_id, event_id: randomUUID(), day: "2026-11-16", ts: "2026-11-16 10:00:00", session_id: retention_days, visitor_id: 1, type: "pageview", path: "/", route: "/", retention_days, sample_rate: 1 });
      await own.insert({ table: "events", format: "JSONEachRow", values: [ev("a", 30), ev("b", 90), ev("c", 760)] });
      await own.insert({ table: "src_search_daily", format: "JSONEachRow", values: [{ project_id: "a", day: "2026-11-15", page: "/", query: "q", device: "desktop", country: "UA", clicks: 1, impressions: 2, position_weighted: 2, synced_at: "2026-11-17 12:00:00", retention_days: 30 }] });
      const h = handlers({ scheduler, retention, global: db, master: Buffer.alloc(32), mailer: new DevMailer(true), appUrl: "http://localhost:5173" }, own, q);
      expect(await h.extend_retention({ days: 400 })).toEqual({ tables: RETENTION_TABLES.length, days: 400 });
      await settled(database);
      const by = async (table: string) => ((await (await own.query({ query: `SELECT project_id AS p, retention_days AS d FROM ${table} ORDER BY p`, format: "JSONEachRow" })).json()) as { p: string; d: number }[]).map(r => `${r.p}:${Number(r.d)}`);
      expect(await by("events")).toEqual(["a:400", "b:400", "c:760"]);
      expect(await by("sessions FINAL")).toEqual(["a:400", "b:400", "c:760"]);
      expect(await by("src_search_daily")).toEqual(["a:400"]);
      await expect(h.extend_retention({ days: 0 })).rejects.toThrow(/days/);
    } finally {
      await own.close();
      await admin.command({ query: `DROP DATABASE IF EXISTS ${database}` }); await admin.close();
    }
  });

  it("a worker tick: the leader queues the schedule, and the jobs run", async () => {
    const lines: Record<string, unknown>[] = [];
    const h = handlers({ scheduler, retention, global: db, master: Buffer.alloc(32), mailer: new DevMailer(true), appUrl: "http://localhost:5173" }, ch, q);
    const only = { purge_old: h.purge_old, prune_jobs: h.prune_jobs, recount_cohorts: h.recount_cohorts };
    const schedules = SCHEDULES.filter(s => s.kind in only);
    await tick(q, { worker: "w-tick", region: "tick", schedules, handlers: only, log: l => void lines.push(l) });
    expect(lines.find(l => l.msg === "scheduled")).toMatchObject({ jobs: ["purge_old", "recount_cohorts", "prune_jobs"] });
    // the jobs ran (an idle pass writes no log line, so ask the queue)
    const done = Object.fromEntries((await q.stats()).map(x => [x.kind, x.done_24h]));
    for (const k of ["prune_jobs", "purge_old", "recount_cohorts"]) expect(done[k]).toBeGreaterThan(0);
    expect(lines.some(l => l.msg === "job dead" || l.msg === "job retry")).toBe(false);
  });
});

describe("Bing Webmaster Tools, connected with the person's key", () => {
  it("reads queries and pages for the project's site into its own table; disconnecting it leaves Search Console's rows", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { syncSource, purgeSource } = await import("../src/sources/sync.ts");
    const { bingDay } = await import("../src/sources/bing.ts");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project(), now = new Date("2026-11-17T12:00:00Z");
    const domain = (await db.query("SELECT domain FROM project WHERE id = $1", [p])).rows[0].domain as string;
    const keys: string[] = [];
    const fake = (async (u: string) => {
      const q = new URL(u); keys.push(q.searchParams.get("apikey") ?? "");
      if (q.pathname.endsWith("/GetUserSites")) return Response.json({ d: [{ Url: "https://other.io/", IsVerified: true }, { Url: `https://www.${domain}/`, IsVerified: true }, { Url: `https://unverified.${domain}/`, IsVerified: false }] });
      if (q.searchParams.get("siteUrl") !== `https://www.${domain}/`) return new Response("{}", { status: 400 });
      if (q.pathname.endsWith("/GetQueryStats")) return Response.json({ d: [
        { Query: "headless analytics", Clicks: 7, Impressions: 140, AvgImpressionPosition: 4.5, Date: "/Date(1794816000000-0800)/" },
        { Query: "too old", Clicks: 1, Impressions: 2, AvgImpressionPosition: 9, Date: "/Date(1700000000000-0800)/" }] });
      if (q.pathname.endsWith("/GetPageStats")) return Response.json({ d: [{ Query: `https://www.${domain}/pricing`, Clicks: 3, Impressions: 60, AvgImpressionPosition: 6, Date: "/Date(1794816000000-0800)/" }] });
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const deps = { sync, ch, master, http: fake, now, bases: { "bing-webmaster": "https://bing.example/json" } };
    try {
      expect(bingDay("/Date(1316156400000-0700)/")).toBe("2011-09-16"); // Bing's sample, in its own offset
      const add = async (kind: string, kept: object, account: string) => {
        const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify(kept), master);
        await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, $3, $4, 'connected', $5, $6)", [id, p, kind, account, ref, randomUUID()]);
        return id;
      };
      const id = await add("bing-webmaster", { api_key: "bingKEY1234567890abcd" }, "key");
      expect(await syncSource(deps, p, id)).toBe(2); // the query and the page within 30 days; the old point is left out
      expect(new Set(keys)).toEqual(new Set(["bingKEY1234567890abcd"]));
      expect((await db.query("SELECT choice, account_name FROM source WHERE id = $1", [id])).rows[0]).toEqual({ choice: `https://www.${domain}/`, account_name: `https://www.${domain}/` });
      const rows = await (await ch.query({ query: "SELECT day, page, query, clicks, impressions, position_weighted FROM src_bing_daily FINAL WHERE project_id = {p:String} ORDER BY page", query_params: { p }, format: "JSONEachRow" })).json();
      expect(rows).toEqual([
        { day: "2026-11-16", page: "", query: "headless analytics", clicks: 7, impressions: 140, position_weighted: 630 },
        { day: "2026-11-16", page: `https://www.${domain}/pricing`, query: "", clicks: 3, impressions: 60, position_weighted: 360 }]);
      // a Search Console row of the same project survives Bing's disconnect: each source purges its own table
      await ch.insert({ table: "src_search_daily", format: "JSONEachRow", values: [{ project_id: p, day: "2026-11-15", page: "/", query: "q", device: "desktop", country: "UA", clicks: 1, impressions: 2, position_weighted: 2, synced_at: "2026-11-17 12:00:00", retention_days: 30 }] });
      await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [id]);
      await purgeSource(retention, ch, { projectId: p, sourceId: id, kind: "bing-webmaster" });
      const left = async (t: string) => Number((await (await ch.query({ query: `SELECT count() AS n FROM ${t} WHERE project_id = {p:String}`, query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
      expect([await left("src_bing_daily"), await left("src_search_daily")]).toEqual([0, 1]);
    } finally { await sync.end(); await api.end(); }
  });
});

describe("choosing a Google source's property", () => {
  it("several matching GA4 properties: no guess, the source waits for the person's choice; then it reads that one", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { syncSource } = await import("../src/sources/sync.ts");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project();
    const domain = (await db.query("SELECT domain FROM project WHERE id = $1", [p])).rows[0].domain as string;
    const fake = (async (u: string) => {
      const { pathname } = new URL(u);
      if (pathname === "/token") return Response.json({ access_token: "ya29.x", expires_in: 3600 });
      if (pathname === "/v1beta/accountSummaries") return Response.json({ accountSummaries: [{ displayName: "Agency", propertySummaries: [{ property: "properties/1", displayName: "Old site" }, { property: "properties/2", displayName: "New site" }] }] });
      if (pathname.endsWith("/dataStreams")) return Response.json({ dataStreams: [{ webStreamData: { defaultUri: `https://${domain}` } }] });
      if (pathname === "/v1beta/properties/2:runReport") return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "google / organic" }, { value: "(not set)" }], metricValues: [{ value: "9" }, { value: "1" }] }] });
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const base = "https://vendor.example";
    const deps = { sync, ch, master, http: fake, now: new Date("2026-11-17T12:00:00Z"), bases: { ga4: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } };
    try {
      const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'ga4', 'google', 'connected', $3, $4)", [id, p, ref, randomUUID()]);
      expect(await syncSource(deps, p, id)).toBe(0);
      const waiting = (await db.query("SELECT status, choice, candidates FROM source WHERE id = $1", [id])).rows[0];
      expect(waiting.status).toBe("choose");
      expect(waiting.choice).toBeNull();
      expect(waiting.candidates.map((c: { id: string; match: string }) => [c.id, c.match])).toEqual([["properties/2", "exact"], ["properties/1", "exact"]]);
      // the person picks one in Sources (the API sets the choice); the next sync reads it and the source is connected
      await db.query("UPDATE source SET choice = 'properties/2' WHERE id = $1", [id]);
      expect(await syncSource(deps, p, id)).toBe(3);
      expect((await db.query("SELECT status, account_name FROM source WHERE id = $1", [id])).rows[0]).toEqual({ status: "connected", account_name: "New site (Agency)" });
    } finally { await sync.end(); await api.end(); }
  });

  it("a project with no address yet matches no Search Console site: no guess, the source waits for the person's choice", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { syncSource } = await import("../src/sources/sync.ts");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project({ name: "my-app" });
    const fake = (async (u: string) => {
      const { pathname } = new URL(u);
      if (pathname === "/token") return Response.json({ access_token: "ya29.x", expires_in: 3600 });
      if (pathname === "/webmasters/v3/sites") return Response.json({ siteEntry: [{ siteUrl: "sc-domain:my-app.io", permissionLevel: "siteOwner" }, { siteUrl: "https://other.io/", permissionLevel: "siteOwner" }] });
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const base = "https://vendor.example";
    const deps = { sync, ch, master, http: fake, now: new Date("2026-11-17T12:00:00Z"), bases: { gsc: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } };
    try {
      const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google', 'connected', $3, $4)", [id, p, ref, randomUUID()]);
      expect(await syncSource(deps, p, id)).toBe(0);
      const waiting = (await db.query("SELECT status, choice, candidates FROM source WHERE id = $1", [id])).rows[0];
      expect(waiting).toMatchObject({ status: "choose", choice: null });
      expect(waiting.candidates.map((c: { match: string }) => c.match)).toEqual(["other", "other"]);
    } finally { await sync.end(); await api.end(); }
  });
});

describe("GA4, when a report fails", () => {
  it("GA4: the daily rows land even when the pages or geo report fails; a quota answer still propagates after them", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { syncSource } = await import("../src/sources/sync.ts");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project();
    const domain = (await db.query("SELECT domain FROM project WHERE id = $1", [p])).rows[0].domain as string;
    let failing: "pages" | "quota" = "pages";
    const fake = (async (u: string, init: RequestInit = {}) => {
      const { pathname } = new URL(u);
      if (pathname === "/token") return Response.json({ access_token: "ya29.x", expires_in: 3600 });
      if (pathname === "/v1beta/accountSummaries") return Response.json({ accountSummaries: [{ propertySummaries: [{ property: "properties/2", displayName: "Shop" }] }] });
      if (pathname.endsWith("/dataStreams")) return Response.json({ dataStreams: [{ webStreamData: { defaultUri: `https://${domain}` } }] });
      if (pathname === "/v1beta/properties/2:runReport") {
        const dims = (JSON.parse(String(init.body)).dimensions as { name: string }[]).map(d => d.name);
        if (dims.includes("pagePath") || dims.includes("landingPage")) return failing === "pages" ? new Response(null, { status: 500 })
          : Response.json({ error: { status: "RESOURCE_EXHAUSTED", message: "Exhausted property tokens per hour for a property" } }, { status: 429 });
        if (dims.includes("countryId")) return Response.json({ rows: [] });
        return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "google / organic" }, { value: "(not set)" }], metricValues: [{ value: "57" }, { value: "3" }] }] });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const base = "https://vendor.example";
    const deps = { sync, ch, master, http: fake, now: new Date("2026-11-17T12:00:00Z"), bases: { ga4: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } };
    const daily = async () => Number((await (await ch.query({ query: "SELECT count() AS n FROM src_analytics_daily FINAL WHERE project_id = {p:String}", query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    try {
      const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'ga4', 'google', 'connected', $3, $4)", [id, p, ref, randomUUID()]);
      expect(await syncSource(deps, p, id)).toBe(1);
      expect(await daily()).toBe(1);
      const st = (await db.query("SELECT last_success_at, last_error FROM source_sync WHERE source_id = $1", [id])).rows[0];
      expect(st.last_success_at).not.toBeNull();
      expect(st.last_error).toMatch(/answered 500/);
      failing = "quota";
      await expect(syncSource(deps, p, id)).rejects.toMatchObject({ quota: "hour" });
      expect(await daily()).toBe(1);
    } finally { await sync.end(); await api.end(); }
  });
});

describe("Search Console and GA4, with the open adapters only (no ad kinds)", () => {
  it("land in their tables, for this project's site; Google's access comes from the kept refresh token; history rows are kept for good; each disconnect removes every table the source wrote", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { syncSource, purgeSource, SOURCE_KEEP_DAYS, HISTORY_TABLES } = await import("../src/sources/sync.ts");
    const { pickSite } = await import("../src/sources/gsc.ts");
    const { scoped } = await import("@nextanalytica/db/scope");
    const { runQuery, seoRows } = await import("@nextanalytica/data");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project(), now = new Date("2026-11-17T12:00:00Z");
    const domain = (await db.query("SELECT domain FROM project WHERE id = $1", [p])).rows[0].domain as string;
    const seen: string[] = [];
    const fake = (async (u: string, init: RequestInit = {}) => {
      const { pathname } = new URL(u), h = (init.headers ?? {}) as Record<string, string>;
      seen.push(pathname);
      if (pathname === "/token") return Response.json({ access_token: "ya29.fresh", expires_in: 3600 });
      if (!String(h.authorization).startsWith("Bearer ")) return new Response(null, { status: 401 });
      if (pathname === "/webmasters/v3/sites") return Response.json({ siteEntry: [{ siteUrl: "sc-domain:other.io", permissionLevel: "siteOwner" }, { siteUrl: `sc-domain:${domain}`, permissionLevel: "siteFullUser" }] });
      if (pathname.endsWith("/searchAnalytics/query")) return Response.json({ rows: [
        { keys: ["2026-11-15", `https://${domain}/pricing`, "analytics for agents", "MOBILE", "deu"], clicks: 4, impressions: 120, position: 9.5 },
        { keys: ["2026-11-15", `https://${domain}/`, "headless analytics", "DESKTOP", "usa"], clicks: 30, impressions: 200, position: 2 }] });
      if (pathname === "/v1beta/accountSummaries") return Response.json({ accountSummaries: [{ propertySummaries: [{ property: "properties/1", displayName: "Other" }, { property: "properties/2", displayName: "Northwind GA4" }] }] });
      if (pathname === "/v1beta/properties/1/dataStreams") return Response.json({ dataStreams: [{ webStreamData: { defaultUri: "https://other.io" } }] });
      if (pathname === "/v1beta/properties/2/dataStreams") return Response.json({ dataStreams: [{ webStreamData: { defaultUri: `https://www.${domain}` } }] });
      if (pathname === "/v1beta/properties/2:runReport") {
        const dims = (JSON.parse(String(init.body)).dimensions as { name: string }[]).map(d => d.name);
        if (dims.includes("pagePath")) return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "/pricing" }], metricValues: [{ value: "12" }] }] });
        if (dims.includes("landingPage")) return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "/pricing?ref=x" }], metricValues: [{ value: "5" }] }] });
        if (dims.includes("countryId")) return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "US" }, { value: "mobile" }], metricValues: [{ value: "40" }, { value: "2" }] }] });
        return Response.json({ rows: [{ dimensionValues: [{ value: "20261115" }, { value: "google / organic" }, { value: "(not set)" }], metricValues: [{ value: "57" }, { value: "3" }] }] });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const base = "https://vendor.example";
    const deps = { sync, ch, master, http: fake, now, bases: { gsc: base, ga4: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } };
    const add = async (kind: string, kept: object) => {
      const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify(kept), master);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, $3, $3, 'connected', $4, $5)", [id, p, kind, ref, randomUUID()]);
      return id;
    };
    try {
      expect(pickSite("www.northwind.io", [{ siteUrl: "https://northwind.io/" }, { siteUrl: "sc-domain:northwind.io", permissionLevel: "siteUnverifiedUser" }])).toBe("https://northwind.io/");
      const ids = { gsc: await add("gsc", { refresh_token: "1//r" }), ga4: await add("ga4", { refresh_token: "1//r" }) };
      for (const [kind, id] of Object.entries(ids)) expect({ kind, rows: await syncSource(deps, p, id) }).toEqual({ kind, rows: kind === "gsc" ? 2 : 3 });
      expect(seen.filter(x => x === "/token").length).toBe(2); // one fresh access token per Google sync, never stored
      const names = (await db.query("SELECT kind, account_name FROM source WHERE project_id = $1 ORDER BY kind", [p])).rows;
      expect(names).toEqual([{ kind: "ga4", account_name: "Northwind GA4" }, { kind: "gsc", account_name: `sc-domain:${domain}` }]);

      const ctx = { projectId: p, today: "2026-11-17", keepDays: 30, conversions: [], currency: "EUR" };
      const near = await seoRows(ch, ctx, "query", { period: { from: "2026-11-10", to: "2026-11-17" }, min_position: 8, max_position: 15 });
      expect(near.rows).toEqual([{ query: "analytics for agents", clicks: 4, impressions: 120, ctr: 0.0333, position: 9.5 }]);
      const ga = await runQuery(ch, { metrics: ["ga4_sessions", "ga4_key_events"], dimensions: ["source_medium"], period: { from: "2026-11-10", to: "2026-11-17" }, compare: "none" }, ctx);
      expect(ga.rows).toEqual([{ dims: { source_medium: "google / organic" }, values: { ga4_sessions: { value: 57 }, ga4_key_events: { value: 3 } } }]);

      // GA4 and Search Console rows are kept while the project exists
      const kept = async (table: string) => (await (await ch.query({ query: `SELECT DISTINCT retention_days AS d FROM ${table} WHERE project_id = {p:String}`, query_params: { p }, format: "JSONEachRow" })).json<{ d: number }>()).map(r => r.d);
      expect(SOURCE_KEEP_DAYS).toBe(36500);
      expect([...HISTORY_TABLES].sort()).toEqual(["src_analytics_daily", "src_analytics_geo_daily", "src_analytics_pages_daily", "src_search_daily"]);
      expect(await kept("src_search_daily")).toEqual([36500]);
      expect(await kept("src_analytics_daily")).toEqual([36500]);
      expect(await kept("src_analytics_pages_daily")).toEqual([36500]);
      expect(await kept("src_analytics_geo_daily")).toEqual([36500]);
      const one = async (q: string) => (await (await ch.query({ query: q, query_params: { p }, format: "JSONEachRow" })).json())[0];
      expect(await one("SELECT page_path, pageviews, entries FROM src_analytics_pages_daily WHERE project_id = {p:String}")).toEqual({ page_path: "/pricing", pageviews: 12, entries: 5 });
      expect(await one("SELECT country, device, sessions, key_events FROM src_analytics_geo_daily WHERE project_id = {p:String}")).toEqual({ country: "US", device: "mobile", sessions: 40, key_events: 2 });

      await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [ids.gsc]);
      await purgeSource(retention, ch, { projectId: p, sourceId: ids.gsc, kind: "gsc" });
      expect((await seoRows(ch, ctx, "page", { period: { from: "2026-11-10", to: "2026-11-17" } })).rows).toEqual([]);

      // a GA4 disconnect removes every table GA4 writes, not just the daily one
      const count = async (t: string) => Number(((await one(`SELECT count() AS n FROM ${t} WHERE project_id = {p:String}`)) as { n: string }).n);
      const all = async () => [await count("src_analytics_daily"), await count("src_analytics_pages_daily"), await count("src_analytics_geo_daily")];
      expect(await all()).toEqual([1, 1, 1]);
      await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [ids.ga4]);
      await purgeSource(retention, ch, { projectId: p, sourceId: ids.ga4, kind: "ga4" });
      expect(await all()).toEqual([0, 0, 0]);
    } finally { await sync.end(); await api.end(); }
  });
});

describe("a source of an ad or revenue kind, in a build with no adapter for it", () => {
  it("is not synced and not failed; its disconnect deletes its rows in every ad table and the source itself", async () => {
    const { handlers } = await import("../src/schedule.ts");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" });
    const p = await project(), id = randomUUID(), now = new Date("2026-11-17T12:00:00Z");
    const ours = [id];
    const AD_TABLES = ["src_ads_daily", "src_ads_ad_daily", "src_gclid_ads", "src_gclid_asked", "src_ads_meta_tags"];
    const count = (table: string, source?: string) => ch.query({ query: `SELECT count() AS n FROM ${table} FINAL WHERE project_id = {p:String}${source ? " AND source = {s:String}" : ""}`, query_params: { p, s: source ?? "" }, format: "JSONEachRow" })
      .then(r => r.json<{ n: string }>()).then(r => Number(r[0]!.n));
    // one row of `source` in each ad table (the tables without a `source` column can't say whose it is)
    const fill = (source: string) => Promise.all([
      ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [{ project_id: p, source, account_id: "1", campaign_id: "9", campaign_name: "Brand", day: "2026-11-15", spend_micros: 12500000, currency: "USD", impressions: 900, clicks: 41, platform_conversions: 2,
        synced_at: "2026-11-17 12:00:00", retention_days: 400 }] }),
      ch.insert({ table: "src_ads_ad_daily", format: "JSONEachRow", values: [{ project_id: p, source, account_id: "1", day: "2026-11-15", campaign_id: "9", ad_id: "5", spend_micros: 1000000, currency: "USD", synced_at: "2026-11-17 12:00:00", retention_days: 400 }] }),
      ch.insert({ table: "src_gclid_ads", format: "JSONEachRow", values: [{ project_id: p, account_id: "1", day: "2026-11-15", gclid: "g-1", campaign_id: "9", ad_id: "5", synced_at: "2026-11-17 12:00:00", retention_days: 400 }] }),
      ch.insert({ table: "src_gclid_asked", format: "JSONEachRow", values: [{ project_id: p, account_id: "1", day: "2026-11-15", synced_at: "2026-11-17 12:00:00", retention_days: 400 }] }),
      ch.insert({ table: "src_ads_meta_tags", format: "JSONEachRow", values: [{ project_id: p, account_id: "1", ad_id: "5", ad_name: "Ad", delivering: 1, tagged: 1, synced_at: "2026-11-17 12:00:00", retention_days: 400 }] }),
    ]);
    try {
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gads', 'acct', 'connected', 'ref-gone', $3)", [id, p, randomUUID()]);
      const rows = () => count("src_ads_daily", "gads");
      await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [{ project_id: p, source: "gads", account: "Northwind Ads", campaign_id: "9", campaign_name: "Brand", day: "2026-11-15", spend_micros: 12500000, currency: "USD", impressions: 900, clicks: 41, platform_conversions: 2,
        synced_at: "2026-11-17 12:00:00", retention_days: 400 }] });
      expect(await rows()).toBe(1);
      // handlers built with no sources: the hourly pass and the one-off sync find no adapter; a source another case left never reaches a vendor
      const deps = { scheduler, retention, global: db, master: Buffer.alloc(32, 3), mailer: {} as never, appUrl: "https://app.example", sync,
        http: (async () => { throw new Error("no vendor here"); }) as unknown as typeof fetch };
      const h = handlers(deps, ch, q, () => now);
      expect(await h.source_sync({ projectId: p, sourceId: id })).toEqual({ rows: 0 });
      // the pass reads every source of this database: it attempts those with an open adapter and not this one (no sign-in to fail, no sync record)
      const { ADAPTERS } = await import("../src/sources/sync.ts");
      const others = (await db.query("SELECT count(*)::int AS n FROM source WHERE status <> 'disconnected' AND kind = ANY($1) AND id <> $2", [Object.keys(ADAPTERS), id])).rows[0].n as number;
      const pass = await h.sync_sources();
      expect(pass.synced + pass.failed).toBe(others);
      expect((await db.query("SELECT 1 FROM source_sync WHERE source_id = $1", [id])).rowCount).toBe(0);
      expect((await db.query("SELECT status FROM source WHERE id = $1", [id])).rows).toEqual([{ status: "connected" }]);
      expect(await rows()).toBe(1);
      // disconnected: every table of its category is emptied of it, and the row goes
      await fill("gads");
      await db.query("UPDATE source SET status = 'disconnected', secret_ref = NULL WHERE id = $1", [id]);
      await h.source_purge({ projectId: p, sourceId: id, kind: "gads" });
      expect(await Promise.all(AD_TABLES.map(t => count(t)))).toEqual([0, 0, 0, 0, 0]);
      expect((await db.query("SELECT 1 FROM source WHERE id = $1", [id])).rowCount).toBe(0);

      // a revenue kind with no adapter here: its disconnect empties its copy and removes the row
      const st = randomUUID();
      ours.push(st);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, connected_by) VALUES ($1, $2, 'stripe', 'acct_1', 'disconnected', $3)", [st, p, randomUUID()]);
      await ch.insert({ table: "src_revenue", format: "JSONEachRow", values: [{ project_id: p, source: "stripe", ref_id: "ch_1", at: "2026-11-15 10:00:00.000", day: "2026-11-15", kind: "payment", status: "succeeded", amount_micros: 1_000_000, currency: "EUR", product: "", session_id: 0, distinct_id: "", landing_route: "", utm_source: "", utm_campaign: "", synced_at: "2026-11-17 12:00:00", retention_days: 30 }] });
      expect(await h.source_purge({ projectId: p, sourceId: st, kind: "stripe" })).toEqual({ rows: 1 });
      expect(await count("src_revenue")).toBe(0);
      expect((await db.query("SELECT 1 FROM source WHERE id = $1", [st])).rowCount).toBe(0);

      // another ad source of another kind still connected: the tables without a `source` column may hold its rows and stay; the others lose this one's
      const g2 = randomUUID(), m = randomUUID();
      ours.push(g2, m);
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, connected_by) VALUES ($1, $2, 'gads', 'acct', 'disconnected', $3), ($4, $2, 'meta', 'acct', 'connected', $3)", [g2, p, randomUUID(), m]);
      await fill("gads");
      await ch.insert({ table: "src_ads_daily", format: "JSONEachRow", values: [{ project_id: p, source: "meta", account_id: "2", campaign_id: "8", campaign_name: "Other", day: "2026-11-15", spend_micros: 1000000, currency: "USD", impressions: 10, clicks: 1, platform_conversions: 0,
        synced_at: "2026-11-17 12:00:00", retention_days: 400 }] });
      await h.source_purge({ projectId: p, sourceId: g2, kind: "gads" });
      // the tables with a `source` column are counted for Google Ads alone: the other source's row sits in src_ads_daily too
      expect(await Promise.all(AD_TABLES.map((t, i) => count(t, i < 2 ? "gads" : undefined)))).toEqual([0, 0, 1, 1, 1]);
      // the purge deletes the source's own rows only, never the other kind's
      expect(await count("src_ads_daily", "meta")).toBe(1);
      expect((await db.query("SELECT 1 FROM source WHERE id = $1", [g2])).rowCount).toBe(0);
    } finally {
      await db.query("DELETE FROM source WHERE id = ANY($1)", [ours]);
      for (const table of [...AD_TABLES, "src_revenue"]) await ch.command({ query: `ALTER TABLE ${table} DELETE WHERE project_id = {p:String}`, query_params: { p }, clickhouse_settings: { mutations_sync: "1" } });
      await sync.end();
    }
  });
});

describe("GA4's sync limits are a table's", () => {
  /** A GA4 source and a faked Google: `rows[report]` rows for each report (all of one day), `stall` makes the pages report wait until it's cut. */
  const setup = async (o: { rows: Record<"daily" | "pages" | "geo", number>; stall?: boolean }) => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project();
    const domain = (await db.query("SELECT domain FROM project WHERE id = $1", [p])).rows[0].domain as string;
    const fake = (async (u: string, init: RequestInit = {}) => {
      const { pathname } = new URL(u);
      if (pathname === "/token") return Response.json({ access_token: "ya29.x", expires_in: 3600 });
      if (pathname === "/v1beta/accountSummaries") return Response.json({ accountSummaries: [{ propertySummaries: [{ property: "properties/2", displayName: "Shop" }] }] });
      if (pathname.endsWith("/dataStreams")) return Response.json({ dataStreams: [{ webStreamData: { defaultUri: `https://${domain}` } }] });
      if (pathname === "/v1beta/properties/2:runReport") {
        const dims = (JSON.parse(String(init.body)).dimensions as { name: string }[]).map(d => d.name);
        const k = dims.includes("pagePath") || dims.includes("landingPage") ? "pages" : dims.includes("countryId") ? "geo" : "daily";
        if (k === "pages" && o.stall) return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
        const rows = Array.from({ length: o.rows[k] }, (_, i) => ({ dimensionValues: [{ value: "20261115" }, { value: `v${i}` }, { value: "x" }], metricValues: [{ value: "1" }, { value: "1" }] }));
        return Response.json({ rowCount: rows.length, rows });
      }
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    const base = "https://vendor.example";
    const deps = { sync, ch, master, http: fake, now: new Date("2026-11-17T12:00:00Z"), bases: { ga4: base }, google: { clientId: "c", secret: "s", tokenUrl: `${base}/token` } };
    const id = randomUUID(), ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
    await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'ga4', 'google', 'connected', $3, $4)", [id, p, ref, randomUUID()]);
    const n = async (t: string) => Number((await (await ch.query({ query: `SELECT count() AS n FROM ${t} FINAL WHERE project_id = {p:String}`, query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    const state = async () => (await db.query("SELECT last_success_at, last_error FROM source_sync WHERE source_id = $1", [id])).rows[0];
    return { p, id, deps, n, state, end: async () => { await sync.end(); await api.end(); } };
  };

  it("three tables each under the cap sync whole, though together they're over it", async () => {
    const { syncSource, SYNC_LIMITS } = await import("../src/sources/sync.ts");
    const was = { ...SYNC_LIMITS }, t = await setup({ rows: { daily: 3, pages: 3, geo: 3 } });
    SYNC_LIMITS.rows = 3;
    try {
      expect(await syncSource(t.deps, t.p, t.id)).toBe(9);
      expect([await t.n("src_analytics_daily"), await t.n("src_analytics_pages_daily"), await t.n("src_analytics_geo_daily")]).toEqual([3, 3, 3]);
      expect((await t.state()).last_error).toBeNull();
    } finally { Object.assign(SYNC_LIMITS, was); await t.end(); }
  });

  it("the pages report over the cap: the daily rows stay, the sync succeeds and says why the pages are missing", async () => {
    const { syncSource, SYNC_LIMITS } = await import("../src/sources/sync.ts");
    const was = { ...SYNC_LIMITS }, t = await setup({ rows: { daily: 2, pages: 4, geo: 2 } });
    SYNC_LIMITS.rows = 3;
    try {
      expect(await syncSource(t.deps, t.p, t.id)).toBe(2);
      expect(await t.n("src_analytics_daily")).toBe(2);
      expect(await t.n("src_analytics_pages_daily")).toBe(0);
      const st = await t.state();
      expect(st.last_success_at).not.toBeNull();
      expect(st.last_error).toMatch(/more than 3 rows/);
    } finally { Object.assign(SYNC_LIMITS, was); await t.end(); }
  });

  it("the deadline while the pages report is read: the daily rows stay, the sync succeeds and says so", async () => {
    const { syncSource, SYNC_LIMITS } = await import("../src/sources/sync.ts");
    const was = { ...SYNC_LIMITS }, t = await setup({ rows: { daily: 2, pages: 2, geo: 2 }, stall: true });
    SYNC_LIMITS.ms = 1_500;
    try {
      expect(await syncSource(t.deps, t.p, t.id)).toBe(2);
      expect(await t.n("src_analytics_daily")).toBe(2);
      const st = await t.state();
      expect(st.last_success_at).not.toBeNull();
      expect(st.last_error).toMatch(/took longer than .*some of its numbers are in/);
    } finally { Object.assign(SYNC_LIMITS, was); await t.end(); }
  });
});

describe("long retention in ClickHouse", () => {
  it("ttl keeps rows with retention 36500 and drops an old row with retention 1", async () => {
    const admin = createClient({ url: STACK.clickhouse }), p = randomUUID();
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const row = (d: string, r: number) => ({ project_id: p, day: d, source_medium: "google / organic", campaign: "(not set)", sessions: 1, key_events: 0, synced_at: "2026-11-17 12:00:00", retention_days: r });
    try {
      await admin.insert({ table: "src_analytics_daily", format: "JSONEachRow", values: [row("2021-03-14", 36500), row(day(30), 1)] });
      await admin.command({ query: "OPTIMIZE TABLE src_analytics_daily FINAL" });
      const left = await (await admin.query({ query: "SELECT toString(day) AS day FROM src_analytics_daily FINAL WHERE project_id = {p:String}", query_params: { p }, format: "JSONEachRow" })).json<{ day: string }>();
      expect(left.map(r => r.day)).toEqual(["2021-03-14"]);
    } finally {
      await admin.command({ query: "ALTER TABLE src_analytics_daily DELETE WHERE project_id = {p:String}", query_params: { p }, clickhouse_settings: { mutations_sync: "1" } }); await admin.close();
    }
  });
});

describe("a disconnect that comes while a sync reads", () => {
  /** One source of a kind this adapter stands in for; `during` runs while the adapter reads, as the person's disconnect would. */
  const setup = async (adapter: (disconnect: () => Promise<void>) => Record<string, unknown>, status = "connected") => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { scoped } = await import("@nextanalytica/db/scope");
    const sync = new pg.Pool({ connectionString: url, options: "-c role=sync" }), api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
    const master = Buffer.alloc(32, 5), p = await project(), id = randomUUID();
    const ref = await putSecret(scoped(api, p), p, "source_token", JSON.stringify({ refresh_token: "1//r" }), master);
    await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google', $3, $4, $5)", [id, p, status, ref, randomUUID()]);
    const disconnect = async () => { await db.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [id]); };
    const deps = { sync, ch, master, now: new Date("2026-11-17T12:00:00Z"), adapters: { gsc: adapter(disconnect) as never } };
    const row = async () => (await db.query("SELECT status, secret_ref FROM source WHERE id = $1", [id])).rows[0] as { status: string; secret_ref: string };
    const written = async () => Number((await (await ch.query({ query: "SELECT count() AS n FROM src_search_daily WHERE project_id = {p:String}", query_params: { p }, format: "JSONEachRow" })).json<{ n: string }>())[0]!.n);
    return { deps, p, id, ref, row, written, end: async () => { await sync.end(); await api.end(); } };
  };
  const point = { day: "2026-11-15", page: "/", query: "q", device: "desktop", country: "UA", clicks: 1, impressions: 2, position_weighted: 2 };
  const candidate = (id: string, match: "exact" | "other") => ({ id, name: id, uri: id, match });

  it("a sync that must choose does not bring a disconnected source back", async () => {
    const t = await setup(disconnect => ({ table: "src_search_daily", candidates: async () => { await disconnect(); return [candidate("a", "other"), candidate("b", "other")]; }, pull: async () => [] }));
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      expect(await syncSource(t.deps, t.p, t.id)).toBe(0);
      expect((await t.row()).status).toBe("disconnected");
    } finally { await t.end(); }
  });

  it("a sync that succeeds does not bring a disconnected source back", async () => {
    // the write passes the check, the person disconnects, and the sync then ends well: the status update must skip the row
    const t = await setup(disconnect => ({ table: "src_search_daily", pull: async () => [], pullAll: async (_c: unknown, each: (x: { table: string; rows: object[] }) => Promise<void>) => { await each({ table: "src_search_daily", rows: [point] }); await disconnect(); } }), "error");
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      await syncSource(t.deps, t.p, t.id);
      expect((await t.row()).status).toBe("disconnected");
    } finally { await t.end(); }
  });

  it("a disconnect between two tables ends the sync, whatever a later table's failure is called", async () => {
    const t = await setup(disconnect => ({ table: "src_search_daily", pull: async () => [], pullAll: async (_c: unknown, each: (x: { table: string; rows: object[] }) => Promise<void>) => {
      await each({ table: "src_search_daily", rows: [point] });
      await disconnect();
      // as GA4's and the ad adapters' later tables do: any failure of a later table is marked extra
      await each({ table: "src_search_daily", rows: [{ ...point, day: "2026-11-14" }] }).catch(e => { throw Object.assign(e, { extra: true }); });
    } }));
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      expect(await syncSource(t.deps, t.p, t.id)).toBe(0);
      expect(await t.written()).toBe(1); // the first table was in before the disconnect; the purge removes it
      expect((await db.query("SELECT 1 FROM source_sync WHERE source_id = $1", [t.id])).rowCount).toBe(0);
    } finally { await t.end(); }
  });

  it("a sync refused by the vendor does not bring a disconnected source back", async () => {
    const t = await setup(disconnect => ({ table: "src_search_daily", pull: async () => { await disconnect(); throw Object.assign(new Error("refused"), { auth: true }); } }));
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      await expect(syncSource(t.deps, t.p, t.id)).rejects.toThrow("refused");
      expect((await t.row()).status).toBe("disconnected");
    } finally { await t.end(); }
  });

  it("a pull that ends after the disconnect writes no rows, and the row keeps its sign-in's reference", async () => {
    const t = await setup(disconnect => ({ table: "src_search_daily", pull: async () => { await disconnect(); return [point]; } }));
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      expect(await syncSource(t.deps, t.p, t.id)).toBe(0);
      expect(await t.written()).toBe(0);
      expect(await t.row()).toEqual({ status: "disconnected", secret_ref: t.ref });
    } finally { await t.end(); }
  });

  it("a pullAll that ends after the disconnect writes no rows", async () => {
    const t = await setup(disconnect => ({ table: "src_search_daily", pull: async () => [], pullAll: async (_c: unknown, each: (x: { table: string; rows: object[] }) => Promise<void>) => { await disconnect(); await each({ table: "src_search_daily", rows: [point] }); } }));
    try {
      const { syncSource } = await import("../src/sources/sync.ts");
      expect(await syncSource(t.deps, t.p, t.id)).toBe(0);
      expect(await t.written()).toBe(0);
      expect((await db.query("SELECT 1 FROM source_sync WHERE source_id = $1", [t.id])).rowCount).toBe(0);
    } finally { await t.end(); }
  });
});

describe("the purge of a disconnected source", () => {
  it("deletes the row's own sign-in, not only the one in its payload", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { scoped } = await import("@nextanalytica/db/scope");
    const { purgeSource } = await import("../src/sources/sync.ts");
    const api = new pg.Pool({ connectionString: url, options: "-c role=app_api" }), master = Buffer.alloc(32, 5), p = await project();
    try {
      const has = async (ref: string) => (await db.query("SELECT 1 FROM secret WHERE id = $1", [ref])).rowCount === 1;
      const mine = await putSecret(scoped(api, p), p, "source_token", "{}", master), id = randomUUID();
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google', 'disconnected', $3, $4)", [id, p, mine, randomUUID()]);
      // no secretRef in the payload (a sweep's job, or one queued before the row kept its reference): the row's own goes
      await purgeSource(retention, ch, { projectId: p, sourceId: id, kind: "gsc" });
      expect(await has(mine)).toBe(false);
      expect((await db.query("SELECT 1 FROM source WHERE id = $1", [id])).rowCount).toBe(0);
      // the payload carries the same reference: still deleted
      const same = await putSecret(scoped(api, p), p, "source_token", "{}", master), id2 = randomUUID();
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google2', 'disconnected', $3, $4)", [id2, p, same, randomUUID()]);
      await purgeSource(retention, ch, { projectId: p, sourceId: id2, kind: "gsc", secretRef: same });
      expect(await has(same)).toBe(false);
    } finally { await api.end(); }
  });

  it("keeps a row whose sign-in changed while the purge ran, and the sweep then purges it in full", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { scoped } = await import("@nextanalytica/db/scope");
    const { purgeSource, sweepDisconnected } = await import("../src/sources/sync.ts");
    const api = new pg.Pool({ connectionString: url, options: "-c role=app_api" }), master = Buffer.alloc(32, 5), p = await project();
    try {
      const has = async (ref: string) => (await db.query("SELECT 1 FROM secret WHERE id = $1", [ref])).rowCount === 1;
      const a = await putSecret(scoped(api, p), p, "source_token", "{}", master), b = await putSecret(scoped(api, p), p, "source_token", "{}", master), id = randomUUID();
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google', 'disconnected', $3, $4)", [id, p, a, randomUUID()]);
      // connected again (B), synced, and disconnected again while the purge runs: the second purge job was dropped by the first's open key
      const row = { project_id: p, day: "2026-11-15", page: "/", query: "q", device: "desktop", country: "UA", clicks: 1, impressions: 2, position_weighted: 2, synced_at: "2026-11-17 12:00:00", retention_days: 30 };
      const own = async () => { await db.query("UPDATE source SET secret_ref = $2 WHERE id = $1", [id, b]); return null; };
      await purgeSource(retention, ch, { projectId: p, sourceId: id, kind: "gsc", secretRef: a }, { own });
      // the new connection's sync wrote its rows after the first purge emptied the tables
      await ch.insert({ table: "src_search_daily", format: "JSONEachRow", values: [row] });
      const left = async () => Number(((await (await ch.query({ query: "SELECT count() AS n FROM src_search_daily WHERE project_id = {p:String}", query_params: { p }, format: "JSONEachRow" })).json()) as { n: string }[])[0]!.n);
      // the changed row survives, disconnected, with its new sign-in; the old one is gone
      expect((await db.query("SELECT status, secret_ref FROM source WHERE id = $1", [id])).rows).toEqual([{ status: "disconnected", secret_ref: b }]);
      expect([await has(a), await has(b)]).toEqual([false, true]);
      expect(await left()).toBe(1);
      // the sweep queues the purge with no job open, and it removes the row, its sign-in and the rows the new connection synced
      await db.query("DELETE FROM job WHERE kind = 'source_purge' AND payload->>'sourceId' = $1", [id]);
      await sweepDisconnected(retention, q);
      const job = (await db.query("SELECT payload FROM job WHERE kind = 'source_purge' AND done_at IS NULL AND payload->>'sourceId' = $1", [id])).rows[0];
      expect(job.payload).toMatchObject({ projectId: p, sourceId: id, secretRef: b });
      await purgeSource(retention, ch, job.payload);
      expect((await db.query("SELECT 1 FROM source WHERE id = $1", [id])).rowCount).toBe(0);
      expect(await has(b)).toBe(false);
      expect(await left()).toBe(0);
    } finally { await api.end(); }
  });

  it("keeps the sign-in of a source connected again, and deletes only the old one", async () => {
    const { putSecret } = await import("@nextanalytica/db/secrets");
    const { scoped } = await import("@nextanalytica/db/scope");
    const { purgeSource } = await import("../src/sources/sync.ts");
    const api = new pg.Pool({ connectionString: url, options: "-c role=app_api" }), master = Buffer.alloc(32, 5), p = await project();
    try {
      const has = async (ref: string) => (await db.query("SELECT 1 FROM secret WHERE id = $1", [ref])).rowCount === 1;
      const live = await putSecret(scoped(api, p), p, "source_token", "{}", master), old = await putSecret(scoped(api, p), p, "source_token", "{}", master), id = randomUUID();
      await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', 'google', 'connected', $3, $4)", [id, p, live, randomUUID()]);
      await purgeSource(retention, ch, { projectId: p, sourceId: id, kind: "gsc", secretRef: old });
      expect([await has(live), await has(old)]).toEqual([true, false]);
      expect((await db.query("SELECT status FROM source WHERE id = $1", [id])).rows).toEqual([{ status: "connected" }]);
    } finally { await api.end(); }
  });
});

describe("the daily sweep of disconnected sources", () => {
  const source = async (p: string, status = "disconnected") => {
    const id = randomUUID();
    await db.query("INSERT INTO source (id, project_id, kind, account_id, status, secret_ref, connected_by) VALUES ($1, $2, 'gsc', $6, $3, $4, $5)", [id, p, status, randomUUID(), randomUUID(), id]);
    return id;
  };
  const jobs = async (p: string) => (await db.query("SELECT dedupe, payload, dead_at FROM job WHERE kind = 'source_purge' AND payload->>'projectId' = $1 ORDER BY created_at", [p])).rows;

  it("queues the purge of a disconnected source that has none", async () => {
    const { sweepDisconnected } = await import("../src/sources/sync.ts");
    const p = await project(), id = await source(p), ref = (await db.query("SELECT secret_ref FROM source WHERE id = $1", [id])).rows[0].secret_ref;
    expect((await sweepDisconnected(retention, q)).queued).toBeGreaterThanOrEqual(1);
    expect(await jobs(p)).toEqual([expect.objectContaining({ dedupe: `source_purge:${id}`, payload: { projectId: p, sourceId: id, kind: "gsc", secretRef: ref } })]);
    // a second sweep finds it open
    await sweepDisconnected(retention, q);
    expect(await jobs(p)).toHaveLength(1);
  });

  it("leaves a source whose purge is open, with or without a key", async () => {
    const { sweepDisconnected } = await import("../src/sources/sync.ts");
    const p = await project(), keyed = await source(p), old = await source(p);
    await q.enqueue("source_purge", { projectId: p, sourceId: keyed, kind: "gsc" }, { dedupe: `source_purge:${keyed}` });
    await q.enqueue("source_purge", { projectId: p, sourceId: old, kind: "gsc" });
    await sweepDisconnected(retention, q);
    expect(await jobs(p)).toHaveLength(2);
  });

  it("queues the purge again after its job died", async () => {
    const { sweepDisconnected } = await import("../src/sources/sync.ts");
    const p = await project(), id = await source(p);
    await q.enqueue("source_purge", { projectId: p, sourceId: id, kind: "gsc" }, { dedupe: `source_purge:${id}` });
    await db.query("UPDATE job SET dead_at = now() WHERE kind = 'source_purge' AND payload->>'projectId' = $1", [p]);
    await sweepDisconnected(retention, q);
    const all = await jobs(p);
    expect(all).toHaveLength(2);
    expect(all.filter(j => !j.dead_at)).toHaveLength(1);
  });

  it("leaves connected sources and a deleted project's sources", async () => {
    const { sweepDisconnected } = await import("../src/sources/sync.ts");
    const live = await project(), gone = await project({ deleted: true });
    await source(live, "connected"); await source(live, "error"); await source(gone);
    await sweepDisconnected(retention, q);
    expect(await jobs(live)).toEqual([]);
    expect(await jobs(gone)).toEqual([]);
  });

  it("is a daily schedule with a handler", () => {
    expect(SCHEDULES.find(s => s.kind === "sweep_sources")).toMatchObject({ name: "sweep_sources", everyMs: 86_400_000 });
    expect(Object.keys(handlers({} as never, {} as never, q))).toContain("sweep_sources");
  });
});
