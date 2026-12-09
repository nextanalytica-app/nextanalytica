/**
 * Agentic steering's records on the global layer (spec 2026-11-20 agentic-steering §3): every call of a connection is
 * kept 30 days, every steering answer 90; incidents and freezes stay. The worker deletes the rest daily, as scheduler.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { purgeSteering, SCHEDULES } from "../src/schedule.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_wst_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, scheduler: pg.Pool;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  scheduler = new pg.Pool({ connectionString: url, options: "-c role=scheduler" });
});
afterAll(async () => {
  await owner?.end(); await scheduler?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("steering records", () => {
  it("deletes calls after 30 days and steering events after 90, and keeps the rest", async () => {
    const conn = randomUUID(), member = randomUUID();
    const callAt = (days: number) => owner.query(
      "INSERT INTO connection_call (id, connection_kind, connection_id, member_id, tool, result, at) VALUES ($1, 'agent_key', $2, $3, 'query', 'ok', now() - make_interval(days => $4))",
      [randomUUID(), conn, member, days]);
    const eventAt = (days: number) => owner.query(
      "INSERT INTO steering_event (id, connection_kind, connection_id, member_id, tool, violation, lane, enforced, at) VALUES ($1, 'oauth_family', $2, $3, 'remember', 'WRITE_ON_READ', 'green', true, now() - make_interval(days => $4))",
      [randomUUID(), conn, member, days]);
    await callAt(31); await callAt(29); await eventAt(91); await eventAt(89);

    const client = (id: string, days: number) => owner.query(
      "INSERT INTO connection_client (connection_kind, connection_id, member_id, client, version, first_seen) VALUES ('agent_key', $1, $2, 'claude-code', '2.0.0', now() - make_interval(days => $3))",
      [id, member, days]);
    await client(randomUUID(), 40); // an old connection with no calls in 30 days: goes
    await client(conn, 40);         // an old connection still calling (its call 29 days ago): stays
    await client(randomUUID(), 5); // a new one: stays

    expect(await purgeSteering(scheduler)).toEqual({ calls: 1, events: 1, clients: 1, approvals: 0 });
    expect((await owner.query("SELECT 1 FROM connection_client")).rowCount).toBe(2);
    expect((await owner.query("SELECT 1 FROM connection_call")).rowCount).toBe(1);
    expect((await owner.query("SELECT 1 FROM steering_event")).rowCount).toBe(1);
  });

  it("deletes an agent's requests after 90 days", async () => {
    const at = (days: number) => owner.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $2, $2, 'TAINTED_EGRESS', 'call_connector', now() - make_interval(days => $3), now() - make_interval(days => $3))`,
      [randomUUID(), randomUUID(), days]);
    await at(91); await at(89);
    expect(await purgeSteering(scheduler)).toMatchObject({ approvals: 1 });
    expect((await owner.query("SELECT 1 FROM steering_approval")).rowCount).toBe(1);
  });

  it("refuses a connection kind it doesn't know", async () => {
    await expect(owner.query("INSERT INTO connection_call (id, connection_kind, connection_id, member_id, tool, result) VALUES ($1, 'cookie', $2, $2, 'query', 'ok')", [randomUUID(), randomUUID()])).rejects.toThrow(/check/i);
  });

  it("runs daily", () => {
    expect(SCHEDULES.find(s => s.kind === "purge_steering")).toMatchObject({ everyMs: 86_400_000 });
  });
});
