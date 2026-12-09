/**
 * An agent's request for a person's yes (agentic steering spec §4): the worker emails the project's owners and admins
 * once a minute, once per request, as scheduler. No argument value and no hash goes in the email.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { DevMailer } from "@nextanalytica/auth";
import { sendApprovalNotices } from "../src/approvals.ts";
import { SCHEDULES } from "../src/schedule.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_wap_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, scheduler: pg.Pool;
const NOW = new Date("2026-11-20T12:00:00Z");
const P = randomUUID(), OWNER = randomUUID(), ADMIN = randomUUID(), AGENT = randomUUID();

async function request(o: { askedMinutesAgo?: number } = {}) {
  const id = randomUUID(), conn = randomUUID(), asked = new Date(NOW.getTime() - (o.askedMinutesAgo ?? 1) * 60_000);
  await owner.query("INSERT INTO connection_client (connection_kind, connection_id, member_id, client, version) VALUES ('agent_key', $1, $2, 'claude-code', '2.0.1')", [conn, AGENT]);
  await owner.query(
    `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, args_hash, people, asked_at, expires_at)
     VALUES ($1, 'agent_key', $2, $3, $4, 'BULK_PEOPLE_READ', 'find_people', 'f00dfeed', 230, $5, $5::timestamptz + interval '30 minutes')`, [id, conn, AGENT, P, asked]);
  return id;
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  scheduler = new pg.Pool({ connectionString: url, options: "-c role=scheduler" });
  await owner.query("INSERT INTO member (id, email, name) VALUES ($1, 'owner@x.io', 'Olena'), ($2, 'admin@x.io', null), ($3, 'mykola@x.io', 'Mykola')", [OWNER, ADMIN, AGENT]);
  await owner.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'example.com')", [P]);
  await owner.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($1, $4, 'member')", [P, OWNER, ADMIN, AGENT]);
});
afterAll(async () => {
  await owner?.end(); await scheduler?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("an agent's request", () => {
  it("emails the project's owner and admins, not the agent's member, once", async () => {
    const id = await request();
    const mailer = new DevMailer(true);
    expect(await sendApprovalNotices({ global: scheduler, mailer, appUrl: "https://nextanalytica.app", now: NOW })).toEqual({ emails: 2, requests: 1 });
    expect([...mailer.last.keys()].sort()).toEqual(["admin@x.io", "owner@x.io"]);
    const text = mailer.last.get("owner@x.io")!;
    expect(text).toContain("Mykola's agent (claude-code) wants to read more people after reading 230 in the last hour on example.com.");
    expect(text).toContain(`https://nextanalytica.app/projects/${P}?w=access/request:${id}`);
    expect(text).toContain("Allow it for 15 minutes, Refuse it or Freeze this agent");
    expect(text).toContain("12:29 UTC");
    expect(text).not.toContain("f00dfeed");
    expect((await sendApprovalNotices({ global: scheduler, mailer: new DevMailer(true), appUrl: "https://nextanalytica.app", now: NOW })).emails).toBe(0);
  });

  it("names the connector action a request would run", async () => {
    await owner.query("UPDATE steering_approval SET notified_at = now()");
    await owner.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, connector_id, connector_name, action, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'TAINTED_EGRESS', 'call_connector', $5, 'Linear', 'create_issue', $6, $6::timestamptz + interval '30 minutes')`,
      [randomUUID(), randomUUID(), AGENT, P, randomUUID(), new Date(NOW.getTime() - 60_000)]);
    const mailer = new DevMailer(true);
    await sendApprovalNotices({ global: scheduler, mailer, appUrl: "https://nextanalytica.app", now: NOW });
    expect(mailer.last.get("admin@x.io")).toContain("Mykola's agent wants to run create_issue on Linear after reading text from outside your team on example.com.");
  });

  it("sends nothing for a request that lapsed", async () => {
    await owner.query("UPDATE steering_approval SET notified_at = now()");
    await request({ askedMinutesAgo: 31 });
    expect((await sendApprovalNotices({ global: scheduler, mailer: new DevMailer(true), appUrl: "https://nextanalytica.app", now: NOW })).emails).toBe(0);
  });

  it("two runs at once (every region's worker) send each request once", async () => {
    await owner.query("UPDATE steering_approval SET notified_at = now()");
    await request(); await request();
    const sent: string[] = [];
    const mailer = { send: async (to: string) => { await new Promise(r => setTimeout(r, 20)); sent.push(to); } };
    const runs = await Promise.all([1, 2].map(() => sendApprovalNotices({ global: scheduler, mailer, appUrl: "https://nextanalytica.app", now: NOW })));
    expect(runs.reduce((n, r) => n + r.requests, 0)).toBe(2);
    expect(sent.sort()).toEqual(["admin@x.io", "admin@x.io", "owner@x.io", "owner@x.io"]);
  });

  it("a send that fails is logged for that person; the others get theirs, and nothing is sent twice", async () => {
    await owner.query("UPDATE steering_approval SET notified_at = now()");
    await request();
    const sent: string[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mailer = { send: async (to: string) => { if (to === "owner@x.io") throw new Error("mail provider answered 500"); sent.push(to); } };
    expect(await sendApprovalNotices({ global: scheduler, mailer, appUrl: "https://nextanalytica.app", now: NOW })).toEqual({ emails: 1, requests: 1 });
    expect(sent).toEqual(["admin@x.io"]);
    expect(warn.mock.calls.map(c => String(c[0])).join()).toMatch(/approval notice not sent/);
    warn.mockRestore();
    expect((await sendApprovalNotices({ global: scheduler, mailer, appUrl: "https://nextanalytica.app", now: NOW })).requests).toBe(0);
  });

  it("runs every minute", () => {
    expect(SCHEDULES.find(s => s.kind === "approval_notices")).toMatchObject({ everyMs: 60_000 });
  });
});
