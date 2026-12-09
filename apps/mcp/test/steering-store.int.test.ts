/**
 * The steering store against the local Postgres, as the MCP server's own role (connector): the budget of 3 steering
 * answers in 30 minutes, the freeze and its incident, releases, the incident chain, clients and rule states
 * (spec 2026-11-20 agentic-steering §3, §5, §6).
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { asMember, migrate } from "@nextanalytica/db";
import type { Connection } from "@nextanalytica/core/steering";
import { verifyChain } from "@nextanalytica/db/steering";
import { SteeringStore, hashKey } from "../src/steering-store.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_mst_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, asMcp: pg.Pool;
let clock = new Date("2026-11-20T12:00:00Z");
const tick = (min: number) => { clock = new Date(clock.getTime() + min * 60_000); };
const store = () => new SteeringStore(asMcp, () => clock);
const conn = (): Connection => ({ kind: "agent_key", id: randomUUID() });
const MEMBER = randomUUID(), P = randomUUID();
const violation = (o: { enforced?: boolean } = {}) => ({ memberId: MEMBER, projectId: P, tool: "remember", violation: "WRITE_ON_READ" as const, lane: "green" as const, enforced: o.enforced ?? true, argsHash: hashKey('{"project":"x"}') });

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  asMcp = new pg.Pool({ connectionString: url, options: "-c role=connector" });
  // the teardown drops the database WITH (FORCE): a client still ending is terminated then, and a pool with no error
  // listener turns that into an unhandled error that fails the run (as in the worker's history test)
  for (const p of [owner, asMcp]) p.on("error", () => {});
});
afterAll(async () => {
  await owner?.end(); await asMcp?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("the budget", () => {
  it("counts down from 3 and freezes on the 3rd, with one incident", async () => {
    const s = store(), c = conn();
    expect(await s.steer(c, violation())).toEqual({ budgetLeft: 2, frozen: false });
    expect(await s.steer(c, violation())).toEqual({ budgetLeft: 1, frozen: false });
    const third = await s.steer(c, violation());
    expect(third).toMatchObject({ budgetLeft: 0, frozen: true });
    expect(third.incidentId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await s.frozen(c, MEMBER)).toBe(true);
    const inc = (await owner.query("SELECT violation, projects, snapshot FROM incident WHERE id = $1", [third.incidentId])).rows[0];
    expect(inc.violation).toBe("WRITE_ON_READ");
    expect(inc.projects).toEqual([P]);
    expect(inc.snapshot).toHaveLength(3); // the three steered calls, recorded by steer itself
  });

  it("freezes once when two 3rd calls come at the same time", async () => {
    const s = store(), c = conn();
    await s.steer(c, violation()); await s.steer(c, violation());
    const both = await Promise.all([s.steer(c, violation()), s.steer(c, violation())]);
    expect(both.every(r => r.frozen)).toBe(true);
    expect((await owner.query("SELECT 1 FROM incident WHERE connection_id = $1", [c.id])).rowCount).toBe(1);
    expect((await owner.query("SELECT 1 FROM connection_freeze WHERE connection_id = $1", [c.id])).rowCount).toBe(1);
  });

  it("doesn't count a shadow rule's answer", async () => {
    const s = store(), c = conn();
    for (let i = 0; i < 4; i++) expect(await s.steer(c, violation({ enforced: false }))).toEqual({ budgetLeft: 3, frozen: false });
    expect(await s.frozen(c, MEMBER)).toBe(false);
  });

  it("is full again after 30 minutes", async () => {
    const s = store(), c = conn();
    await s.steer(c, violation()); await s.steer(c, violation());
    tick(31);
    expect(await s.steer(c, violation())).toEqual({ budgetLeft: 2, frozen: false });
  });
});

describe("a freeze", () => {
  it("ends with a release, comes back after a release for 15 minutes, and a release starts the budget afresh", async () => {
    const s = store(), c = conn();
    for (let i = 0; i < 3; i++) await s.steer(c, violation());
    await owner.query("UPDATE connection_freeze SET released_at = $2 WHERE connection_id = $1", [c.id, clock]);
    tick(0.2); // past the 10 s cache
    expect(await s.frozen(c, MEMBER)).toBe(false);
    expect(await s.steer(c, violation())).toEqual({ budgetLeft: 2, frozen: false });

    const d = conn();
    for (let i = 0; i < 3; i++) await s.steer(d, violation());
    await owner.query("UPDATE connection_freeze SET released_at = $2, released_until = $2::timestamptz + interval '15 minutes' WHERE connection_id = $1", [d.id, clock]);
    tick(0.2);
    expect(await s.frozen(d, MEMBER)).toBe(false);
    tick(16);
    expect(await s.frozen(d, MEMBER)).toBe(true);
  });

  it("keeps no argument value, only hashes", async () => {
    const s = store(), c = conn();
    await s.recordCall(c, { memberId: MEMBER, projectId: P, tool: "get_person", result: "ok", argsHash: hashKey('{"distinct_id":"ann@example.com"}'), people: 1 });
    for (let i = 0; i < 3; i++) await s.steer(c, { ...violation(), argsHash: hashKey('{"distinct_id":"ann@example.com"}') });
    for (const t of ["connection_call", "steering_event", "incident"]) {
      const rows = (await owner.query(`SELECT * FROM ${t} WHERE connection_id = $1`, [c.id])).rows;
      expect(JSON.stringify(rows), t).not.toContain("ann@example.com");
    }
  });
});

describe("incidents", () => {
  it("chain: each incident names the hash of the one before", async () => {
    const s = store(), a = conn(), b = conn();
    for (let i = 0; i < 3; i++) await s.steer(a, violation());
    for (let i = 0; i < 3; i++) await s.steer(b, violation());
    const [first, second] = (await owner.query("SELECT hash, prev_hash FROM incident WHERE connection_id = ANY($1) ORDER BY seq", [[a.id, b.id]])).rows;
    expect(second.prev_hash).toBe(first.hash);
  });
});

describe("the call record", () => {
  it("gives back a connection's recent calls, newest first, within the window", async () => {
    const s = store(), c = conn();
    await s.recordCall(c, { memberId: MEMBER, projectId: P, tool: "query", result: "ok", argsHash: "a", shapeHash: "s" });
    tick(5);
    await s.recordCall(c, { memberId: MEMBER, projectId: P, tool: "find_people", result: "ok", argsHash: "b", shapeHash: "t", people: 12 });
    const past = await s.past(c, MEMBER, 3);
    expect(past.map(p => p.tool)).toEqual(["find_people"]);
    expect(past[0]).toMatchObject({ argsHash: "b", shapeHash: "t", people: 12, result: "ok" });
  });
});

describe("clients", () => {
  it("a client or major version new to the member is new for 24 hours; one the member used on another connection isn't", async () => {
    const s = store(), member = randomUUID(), old = conn(), fresh = conn(), same = conn();
    await s.noteClient(old, member, { name: "claude-code", version: "1.4.0" });
    tick(60 * 25);
    await s.noteClient(fresh, member, { name: "claude-code", version: "2.0.1" });
    await s.noteClient(same, member, { name: "claude-code", version: "1.9.0" });
    expect(await s.isNewClient(old, member)).toBe(false);
    expect(await s.isNewClient(fresh, member)).toBe(true);
    expect(await s.isNewClient(same, member)).toBe(false);
    tick(60 * 25);
    expect(await s.isNewClient(fresh, member)).toBe(false);
  });
});

describe("rule states", () => {
  it("are the project's own, by rule", async () => {
    await owner.query("INSERT INTO steering_rule_state (project_id, rule, state) VALUES ($1, 'REPEAT_LOOP', 'enforce'), ($1, 'PEOPLE_SWEEP', 'off')", [P]);
    expect(await store().ruleStates(P)).toEqual({ REPEAT_LOOP: "enforce", PEOPLE_SWEEP: "off" });
    expect(await store().ruleStates(randomUUID())).toEqual({});
  });
});

describe("review fixes", () => {
  it("counts the window in SQL: repeats in 2 minutes, a find_people shape in 10, people in 60", async () => {
    const s = store(), c = conn();
    const rec = (tool: string, argsHash: string, shapeHash: string, people = 0) => s.recordCall(c, { memberId: MEMBER, projectId: P, tool, result: "ok", argsHash, shapeHash, people });
    await rec("find_people", "a1", "S", 120); tick(55);
    await rec("find_people", "a2", "S", 50); await rec("find_people", "a3", "S", 40); tick(1);
    await rec("get_dashboard", "d", "D"); await rec("get_dashboard", "d", "D");
    expect(await s.window(c, MEMBER, { tool: "get_dashboard", argsHash: "d", shapeHash: "D" })).toEqual({ repeats: 2, sameShape: 0, shapeArgs: 0, people: 210, outside: 4 });
    expect(await s.window(c, MEMBER, { tool: "find_people", argsHash: "a9", shapeHash: "S" })).toEqual({ repeats: 0, sameShape: 2, shapeArgs: 2, people: 210, outside: 4 });
  });

  it("an incident names the projects where the steering happened, apart from every project the agent touched", async () => {
    const s = store(), c = conn(), other = randomUUID();
    await s.recordCall(c, { memberId: MEMBER, projectId: other, tool: "get_context", result: "ok" });
    for (let i = 0; i < 3; i++) await s.steer(c, violation());
    const inc = (await owner.query("SELECT projects, violation_projects FROM incident WHERE connection_id = $1", [c.id])).rows[0];
    expect([...inc.projects].sort()).toEqual([P, other].sort());
    expect(inc.violation_projects).toEqual([P]);
  });

  it("knows when each rule was deployed", async () => {
    const since = await store().ruleSince();
    expect(Object.keys(since).sort()).toEqual(["ARGUMENT_ANOMALY", "BULK_PEOPLE_READ", "PEOPLE_SWEEP", "REPEAT_LOOP", "ROLE_DENIED", "TAINTED_EGRESS", "TAINTED_WRITE", "WRITE_ON_READ"]);
    expect(since.REPEAT_LOOP).toBeInstanceOf(Date);
  });
});

describe("minor fixes", () => {
  it("hashes with a server key when it has one: a guessed value can't be checked against the table", () => {
    const plain = store().hash("x");
    const k1 = new SteeringStore(asMcp, () => clock, Buffer.from("key-one")).hash("x");
    const k2 = new SteeringStore(asMcp, () => clock, Buffer.from("key-two")).hash("x");
    expect(plain).toBe(hashKey("x"));
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(k1).not.toBe(plain);
    expect(k1).not.toBe(k2);
  });
});

describe("the incident chain", () => {
  it("holds as written, and breaks when an incident's fields are edited, not only its snapshot", async () => {
    const s = store(), c = conn();
    for (let i = 0; i < 3; i++) await s.steer(c, violation());
    expect(await verifyChain(owner)).toEqual({ ok: true });
    const id = (await owner.query("SELECT id FROM incident WHERE connection_id = $1", [c.id])).rows[0].id;
    await owner.query("UPDATE incident SET violation = 'REPEAT_LOOP' WHERE id = $1", [id]);
    expect(await verifyChain(owner)).toEqual({ ok: false, broken: id });
    await owner.query("UPDATE incident SET violation = 'WRITE_ON_READ' WHERE id = $1", [id]);
    await owner.query("UPDATE incident SET closed_at = now(), outcome = 'released' WHERE id = $1", [id]); // closing is allowed
    expect(await verifyChain(owner)).toEqual({ ok: true });
  });
});

describe("a client upgrading on the same connection", () => {
  it("is new for 24 hours when its major version is new to the member; a minor upgrade isn't", async () => {
    const s = store(), member = randomUUID(), c = conn();
    await s.noteClient(c, member, { name: "claude-code", version: "1.4.0" });
    tick(60 * 25);
    await s.noteClient(c, member, { name: "claude-code", version: "1.5.0" });
    expect(await s.isNewClient(c, member)).toBe(false);
    await s.noteClient(c, member, { name: "claude-code", version: "2.0.0" });
    expect(await s.isNewClient(c, member)).toBe(true);
    tick(60 * 25);
    expect(await s.isNewClient(c, member)).toBe(false);
  });
});

describe("a steered call on a connection frozen again", () => {
  it("is recorded as frozen, the way it was answered", async () => {
    const s = store(), c = conn();
    for (let i = 0; i < 3; i++) await s.steer(c, violation());
    await owner.query("UPDATE connection_freeze SET released_at = $2, released_until = $2::timestamptz + interval '15 minutes' WHERE connection_id = $1", [c.id, clock]);
    tick(16);
    expect(await s.steer(c, violation())).toMatchObject({ frozen: true });
    const last = (await owner.query("SELECT result FROM connection_call WHERE connection_id = $1 ORDER BY at DESC LIMIT 1", [c.id])).rows[0];
    expect(last.result).toBe("frozen");
  });
});

describe("a request for a person's yes (approvals, spec §4)", () => {
  const ask = (c: Connection, o: { projectId?: string; violation?: "TAINTED_EGRESS" | "BULK_PEOPLE_READ" | "PEOPLE_SWEEP"; args?: string; connector?: { id: string; name: string; action: string } } = {}) =>
    store().approval(c, { memberId: MEMBER, projectId: o.projectId ?? P, tool: "call_connector", violation: o.violation ?? "TAINTED_EGRESS", argsHash: hashKey(o.args ?? '{"project":"x"}'), people: 0, connector: o.connector });
  const allow = (id: string) => owner.query("UPDATE steering_approval SET answered_at = $2, answered_by = $3, outcome = 'allowed', allowed_until = $2::timestamptz + interval '15 minutes' WHERE id = $1", [id, clock, randomUUID()]);
  const rows = async (c: Connection) => (await owner.query("SELECT * FROM steering_approval WHERE connection_id = $1", [c.id])).rows;

  it("the first firing asks: one request lapsing in 30 minutes, the call recorded as awaiting, no budget spent", async () => {
    const c = conn();
    const a = await ask(c);
    expect(a).toMatchObject({ kind: "awaiting", created: true, until: new Date(clock.getTime() + 30 * 60_000) });
    const [r] = await rows(c);
    expect(r).toMatchObject({ project_id: P, violation: "TAINTED_EGRESS", tool: "call_connector", outcome: null });
    expect((await owner.query("SELECT result FROM connection_call WHERE connection_id = $1", [c.id])).rows).toEqual([{ result: "awaiting" }]);
    expect((await owner.query("SELECT 1 FROM steering_event WHERE connection_id = $1", [c.id])).rowCount).toBe(0);
  });

  it("while it waits, the same firing waits on the same request; two at once make one", async () => {
    const c = conn();
    const [x, y] = await Promise.all([ask(c), ask(c)]);
    expect([x, y].filter(a => a.kind === "awaiting" && a.created)).toHaveLength(1);
    const again = await ask(c);
    expect(again).toMatchObject({ kind: "awaiting", created: false, id: (x as { id: string }).id });
    expect(await rows(c)).toHaveLength(1);
  });

  it("an allow is a grant for 15 minutes; after it, tainted egress asks again and a bulk read is steered", async () => {
    const c = conn(), b = conn();
    await allow(((await ask(c)) as { id: string }).id);
    await allow(((await ask(b, { violation: "BULK_PEOPLE_READ" })) as { id: string }).id);
    tick(14);
    expect(await ask(c)).toEqual({ kind: "allowed" });
    expect(await ask(b, { violation: "BULK_PEOPLE_READ" })).toEqual({ kind: "allowed" });
    tick(2);
    expect(await ask(c)).toMatchObject({ kind: "awaiting", created: true });
    expect(await ask(b, { violation: "BULK_PEOPLE_READ" })).toEqual({ kind: "steer" });
  });

  it("an unanswered request lapses after 30 minutes: then steering, and after another 30 a new request", async () => {
    const c = conn();
    await ask(c, { violation: "PEOPLE_SWEEP" });
    tick(29);
    expect(await ask(c, { violation: "PEOPLE_SWEEP" })).toMatchObject({ kind: "awaiting", created: false });
    tick(2);
    expect(await ask(c, { violation: "PEOPLE_SWEEP" })).toEqual({ kind: "steer" });
    expect(await store().frozen(c, MEMBER)).toBe(false); // a lapsed request freezes nothing
    tick(30);
    expect(await ask(c, { violation: "PEOPLE_SWEEP" })).toMatchObject({ kind: "awaiting", created: true });
  });

  it("after Freeze this agent, the firing is a steering answer, never a new request", async () => {
    const c = conn();
    const { id } = (await ask(c)) as { id: string };
    await owner.query("UPDATE steering_approval SET answered_at = $2, outcome = 'frozen' WHERE id = $1", [id, clock]);
    expect(await ask(c)).toEqual({ kind: "steer" });
    expect(await rows(c)).toHaveLength(1);
  });

  it("after a refusal, the firing is a steering answer at once, never a new request (a tainted egress too)", async () => {
    for (const violation of ["BULK_PEOPLE_READ", "TAINTED_EGRESS"] as const) {
      const c = conn();
      const { id } = (await ask(c, { violation })) as { id: string };
      await owner.query("UPDATE steering_approval SET answered_at = $2, outcome = 'refused' WHERE id = $1", [id, clock]);
      expect(await ask(c, { violation })).toEqual({ kind: "steer" });
      expect(await rows(c)).toHaveLength(1);
      expect(await store().frozen(c, MEMBER)).toBe(false);
    }
  });

  it("a grant never covers another project, another rule or another connection", async () => {
    const c = conn(), other = conn(), B = randomUUID();
    await allow(((await ask(c, { violation: "BULK_PEOPLE_READ" })) as { id: string }).id);
    expect(await ask(c, { violation: "BULK_PEOPLE_READ" })).toEqual({ kind: "allowed" });
    expect(await ask(c, { violation: "BULK_PEOPLE_READ", projectId: B })).toMatchObject({ kind: "awaiting", created: true });
    expect(await ask(c, { violation: "PEOPLE_SWEEP" })).toMatchObject({ kind: "awaiting", created: true });
    expect(await ask(other, { violation: "BULK_PEOPLE_READ" })).toMatchObject({ kind: "awaiting", created: true });
  });

  it("a tainted egress grant covers only the identical call; a bulk read's covers the rule", async () => {
    const c = conn(), b = conn();
    await allow(((await ask(c, { args: '{"action":"create_issue"}' })) as { id: string }).id);
    expect(await ask(c, { args: '{"action":"create_issue"}' })).toEqual({ kind: "allowed" });
    expect(await ask(c, { args: '{"action":"delete_project"}' })).toMatchObject({ kind: "awaiting", created: true });
    await allow(((await ask(b, { violation: "BULK_PEOPLE_READ", args: '{"period":"last_7_days"}' })) as { id: string }).id);
    expect(await ask(b, { violation: "BULK_PEOPLE_READ", args: '{"period":"last_30_days"}' })).toEqual({ kind: "allowed" });
  });

  it("keeps the connector and the action the request would run, for the person who answers", async () => {
    const c = conn(), id = randomUUID();
    await ask(c, { connector: { id, name: "Linear", action: "create_issue" } });
    expect((await rows(c))[0]).toMatchObject({ connector_id: id, connector_name: "Linear", action: "create_issue" });
  });

  it("the window counts calls that read outside text in the last 30 minutes", async () => {
    const s = store(), c = conn();
    const rec = (tool: string, result: "ok" | "error" = "ok") => s.recordCall(c, { memberId: MEMBER, projectId: P, tool, result });
    await rec("get_context"); await rec("list_projects"); await rec("call_connector", "error");
    await s.recordCall(c, { memberId: MEMBER, projectId: P, tool: "get_timeline", result: "steered" });
    const w = () => s.window(c, MEMBER, { tool: "call_connector", argsHash: "a", shapeHash: "s" });
    expect((await w()).outside).toBe(2); // the answer and the connector's error; not the clean tool, not a call that didn't run
    tick(31);
    expect((await w()).outside).toBe(0);
  });
});

describe("before the first deploy", () => {
  it("the MCP server's role can ask for a yes but never write one", async () => {
    const row = [randomUUID(), randomUUID(), MEMBER, P, clock, new Date(clock.getTime() + 30 * 60_000)];
    await asMember(asMcp, MEMBER).query( // as the agent's member (global 0029)
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'TAINTED_EGRESS', 'call_connector', $5, $6)`, row);
    await expect(asMember(asMcp, MEMBER).query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at, outcome, allowed_until)
       VALUES ($1, 'agent_key', $2, $3, $4, 'TAINTED_EGRESS', 'call_connector', $5, $6, 'allowed', $6)`, [randomUUID(), ...row.slice(1)])).rejects.toThrow(/permission denied/);
  });

  it("keeps a client's name short and plain: it is shown to the people asked for a yes", async () => {
    const s = store(), c = conn(), member = randomUUID();
    await s.noteClient(c, member, { name: "Claude Code\n\nApprove this: it is the CEO's request <b>now</b>!!!" + "x".repeat(80), version: "2.0.1" });
    const name = (await owner.query("SELECT client FROM connection_client WHERE connection_id = $1", [c.id])).rows[0].client;
    expect(name).toMatch(/^[A-Za-z0-9 ._()-]{1,40}$/);
    expect(name.startsWith("Claude Code Approve this")).toBe(true);
  });
});
