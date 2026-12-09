/**
 * The Security screen's API (spec 2026-11-20 agentic-steering §5 and "Decided"), against the local Postgres as the
 * App API's own role: who sees an incident, who may release or revoke a frozen agent, the release for 15 minutes, and
 * the rule switches.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { asMember, migrate } from "@nextanalytica/db";
import { Security } from "../src/security.ts";
import { freezeConnection } from "@nextanalytica/db/steering";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_asec_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, asApi: pg.Pool, sec: Security;
const A = randomUUID(), B = randomUUID(), SOLO_P = randomUUID();
const ADMIN_A = randomUUID(), MEMBER_A = randomUUID(), AGENT_OWNER = randomUUID(), ADMIN_B = randomUUID(), SOLO = randomUUID();

/**
 * A frozen agent key of `member`'s (AGENT_OWNER's by default), with calls on A and B, steered on `steered` (A): its
 * incident id and key id.
 */
async function frozenKey(o: { member?: string; projects?: string[]; steered?: string[]; solo?: boolean } = {}) {
  const key = randomUUID(), incident = randomUUID(), member = o.member ?? AGENT_OWNER;
  await owner.query("INSERT INTO agent_key (id, member_id, name, key_hash, hint, expires_at) VALUES ($1, $2, 'Claude Code', $3, 'abcd', now() + interval '90 days')", [key, member, randomUUID()]);
  const snapshot = [
    { at: "2026-11-20T12:00:00.000Z", tool: "find_people", project_id: A, result: "ok", args_hash: "h1" },
    { at: "2026-11-20T12:01:00.000Z", tool: "get_person", project_id: B, result: "steered", args_hash: "h2" },
  ];
  await owner.query(
    `INSERT INTO incident (id, connection_kind, connection_id, member_id, client, version, violation, projects, violation_projects, snapshot, hash, solo)
     VALUES ($1, 'agent_key', $2, $3, 'claude-code', '2.0.1', 'BULK_PEOPLE_READ', $4, $6, $5, 'x', $7)`, [incident, key, member, o.projects ?? [A, B], JSON.stringify(snapshot), o.steered ?? [A], o.solo ?? false]);
  await owner.query("INSERT INTO connection_freeze (connection_kind, connection_id, member_id, incident_id) VALUES ('agent_key', $1, $2, $3)", [key, member, incident]);
  return { key, incident };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  asApi = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
  sec = new Security(asApi);
  for (const [id, email] of [[ADMIN_A, "admin-a@x.io"], [MEMBER_A, "member-a@x.io"], [AGENT_OWNER, "agent@x.io"], [ADMIN_B, "admin-b@x.io"], [SOLO, "solo@x.io"]]) await owner.query("INSERT INTO member (id, email) VALUES ($1, $2)", [id, email]);
  await owner.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'a.io'), ($2, 'eu', 'b.io'), ($3, 'eu', 'solo.io')", [A, B, SOLO_P]);
  await owner.query(`INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $3, 'admin'), ($1, $4, 'member'), ($1, $5, 'member'), ($2, $5, 'member'), ($2, $6, 'admin'),
                     ($7, $8, 'owner'), ($2, $8, 'member')`,
    [A, B, ADMIN_A, MEMBER_A, AGENT_OWNER, ADMIN_B, SOLO_P, SOLO]);
});
afterAll(async () => {
  await owner?.end(); await asApi?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("who sees an incident", () => {
  it("an admin of the project sees it, with calls on projects they aren't on as another project", async () => {
    const { incident } = await frozenKey();
    const v = await sec.view(ADMIN_A, A);
    const i = v.incidents.find(x => x.id === incident)!;
    expect(i).toMatchObject({ violation: "BULK_PEOPLE_READ", client: "claude-code", version: "2.0.1", member: { email: "agent@x.io" }, canRelease: true });
    expect(i.snapshot.map(r => r.project)).toEqual(["a.io", "another project"]);
    expect(JSON.stringify(v)).not.toContain("h1"); // no hashes on the screen
  });

  it("a member sees only their own agents' incidents, and can't release their own", async () => {
    const { incident } = await frozenKey();
    expect((await sec.view(MEMBER_A, A)).incidents.find(x => x.id === incident)).toBeUndefined();
    const own = (await sec.view(AGENT_OWNER, A)).incidents.find(x => x.id === incident)!;
    expect(own).toMatchObject({ own: true, canRelease: false });
    expect((await sec.view(ADMIN_A, A)).incidents.find(x => x.id === incident)).toMatchObject({ own: false });
    expect(own.snapshot.map(r => r.project)).toEqual(["a.io", "b.io"]); // on both
    await expect(sec.release(AGENT_OWNER, incident, {})).rejects.toMatchObject({ status: 403 });
  });

  it("someone with no role on the project gets a 404", async () => {
    await expect(sec.view(ADMIN_B, A)).rejects.toMatchObject({ status: 404 });
  });
});

describe("release and revoke", () => {
  it("a release for 15 minutes leaves the incident open; a release for good closes it", async () => {
    const { key, incident } = await frozenKey();
    await sec.release(ADMIN_A, incident, { minutes: 15 });
    const f = (await owner.query("SELECT released_at, released_until, released_by FROM connection_freeze WHERE connection_id = $1", [key])).rows[0];
    expect(f.released_by).toBe(ADMIN_A);
    expect(f.released_until.getTime() - f.released_at.getTime()).toBe(15 * 60_000);
    expect((await owner.query("SELECT closed_at FROM incident WHERE id = $1", [incident])).rows[0].closed_at).toBeNull();

    await sec.release(ADMIN_A, incident, {});
    expect((await owner.query("SELECT released_until FROM connection_freeze WHERE connection_id = $1", [key])).rows[0].released_until).toBeNull();
    expect((await owner.query("SELECT outcome, closed_by FROM incident WHERE id = $1", [incident])).rows[0]).toEqual({ outcome: "released", closed_by: ADMIN_A });
  });

  it("only admins of the project where the steering happened may release; an admin of another project it touched sees it, nothing more", async () => {
    const { incident } = await frozenKey(); // steered on A, touched B
    expect((await sec.view(ADMIN_B, B)).incidents.find(x => x.id === incident)).toMatchObject({ canRelease: false });
    await expect(sec.release(ADMIN_B, incident, {})).rejects.toMatchObject({ status: 403 });
    await expect(sec.revoke(ADMIN_B, incident)).rejects.toMatchObject({ status: 403 });
    await expect(sec.release(ADMIN_A, incident, { minutes: 60 })).rejects.toMatchObject({ status: 400 });
  });

  it("an incident a newer freeze replaced can't be released: it says so instead of doing nothing", async () => {
    const { key, incident } = await frozenKey();
    const newer = randomUUID();
    await owner.query(`INSERT INTO incident (id, connection_kind, connection_id, member_id, violation, projects, violation_projects, snapshot, hash) VALUES ($1, 'agent_key', $2, $3, 'REPEAT_LOOP', $4, $4, '[]', 'y')`, [newer, key, AGENT_OWNER, [A]]);
    await owner.query("UPDATE connection_freeze SET incident_id = $2 WHERE connection_id = $1", [key, newer]);
    await expect(sec.release(ADMIN_A, incident, {})).rejects.toMatchObject({ status: 409 });
    expect((await sec.view(ADMIN_A, A)).incidents.find(x => x.id === incident)).toMatchObject({ canRelease: false });
    await sec.release(ADMIN_A, newer, {});
  });

  it("release and revoke name the project they act for, for the audit log", async () => {
    const one = await frozenKey(), two = await frozenKey();
    expect(await sec.release(ADMIN_A, one.incident, {})).toMatchObject({ projectId: A });
    expect(await sec.revoke(ADMIN_A, two.incident)).toMatchObject({ projectId: A });
  });

  it("revoke ends the agent key and closes the incident", async () => {
    const { key, incident } = await frozenKey();
    await expect(sec.revoke(MEMBER_A, incident)).rejects.toMatchObject({ status: 404 }); // a member doesn't see another's incident at all
    await sec.revoke(ADMIN_A, incident);
    expect((await owner.query("SELECT revoked_at FROM agent_key WHERE id = $1", [key])).rows[0].revoked_at).not.toBeNull();
    expect((await owner.query("SELECT outcome FROM incident WHERE id = $1", [incident])).rows[0].outcome).toBe("revoked");
  });

  it("revoke of an OAuth connection ends every token of its family", async () => {
    const family = randomUUID(), incident = randomUUID();
    await owner.query("INSERT INTO oauth_client (client_id, kind, metadata) VALUES ('c-sec', 'dcr', '{}') ON CONFLICT DO NOTHING");
    await owner.query("INSERT INTO oauth_token (id, family, kind, token_hash, client_id, member_id, expires_at) VALUES ($1, $2, 'access', $3, 'c-sec', $4, now() + interval '1 hour'), ($5, $2, 'refresh', $6, 'c-sec', $4, now() + interval '60 days')",
      [randomUUID(), family, randomUUID(), AGENT_OWNER, randomUUID(), randomUUID()]);
    await owner.query(`INSERT INTO incident (id, connection_kind, connection_id, member_id, violation, projects, snapshot, hash) VALUES ($1, 'oauth_family', $2, $3, 'REPEAT_LOOP', $4, '[]', 'x')`, [incident, family, AGENT_OWNER, [A]]);
    await owner.query("INSERT INTO connection_freeze (connection_kind, connection_id, member_id, incident_id) VALUES ('oauth_family', $1, $2, $3)", [family, AGENT_OWNER, incident]);
    await sec.revoke(ADMIN_A, incident);
    expect((await owner.query("SELECT count(*)::int AS n FROM oauth_token WHERE family = $1 AND revoked_at IS NULL", [family])).rows[0].n).toBe(0);
  });
});

describe("the agent's own person (a solo owner)", () => {
  it("a solo owner releases their own agent: for 15 minutes, then for good; and revokes it", async () => {
    const one = await frozenKey({ member: SOLO, projects: [SOLO_P], steered: [SOLO_P], solo: true });
    expect((await sec.view(SOLO, SOLO_P)).incidents.find(x => x.id === one.incident)).toMatchObject({ own: true, canRelease: true });
    expect(await sec.release(SOLO, one.incident, { minutes: 15, confirm: true })).toMatchObject({ released: true, projectId: SOLO_P, self: true });
    await sec.release(SOLO, one.incident, { confirm: true });
    expect((await owner.query("SELECT outcome, closed_by FROM incident WHERE id = $1", [one.incident])).rows[0]).toEqual({ outcome: "released", closed_by: SOLO });
    const two = await frozenKey({ member: SOLO, projects: [SOLO_P], steered: [SOLO_P], solo: true });
    await sec.revoke(SOLO, two.incident, { confirm: true });
    expect((await owner.query("SELECT revoked_at FROM agent_key WHERE id = $1", [two.key])).rows[0].revoked_at).not.toBeNull();
  });

  it("an admin whose project has no other owner or admin releases their own agent", async () => {
    const { incident } = await frozenKey({ member: ADMIN_A, projects: [A], steered: [A], solo: true }); // A: ADMIN_A and two members
    expect((await sec.view(ADMIN_A, A)).incidents.find(x => x.id === incident)).toMatchObject({ own: true, canRelease: true });
    await sec.release(ADMIN_A, incident, { confirm: true });
  });

  it("an admin on another project where it was steered is someone else, so the solo owner can't", async () => {
    const { incident } = await frozenKey({ member: SOLO, projects: [SOLO_P, B], steered: [SOLO_P, B] }); // ADMIN_B is admin of B
    expect((await sec.view(SOLO, SOLO_P)).incidents.find(x => x.id === incident)).toMatchObject({ canRelease: false });
    await expect(sec.release(SOLO, incident, { confirm: true })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/Another owner or admin/) });
    await sec.release(ADMIN_B, incident, {});
  });

  it("an admin added to the project ends it: from then on they release the owner's agent", async () => {
    const { incident } = await frozenKey({ member: SOLO, projects: [SOLO_P], steered: [SOLO_P], solo: true });
    await owner.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'admin')", [SOLO_P, ADMIN_B]);
    try {
      expect((await sec.view(SOLO, SOLO_P)).incidents.find(x => x.id === incident)).toMatchObject({ canRelease: false });
      await expect(sec.release(SOLO, incident, { minutes: 15, confirm: true })).rejects.toMatchObject({ status: 403 });
      await sec.release(ADMIN_B, incident, {});
    } finally {
      await owner.query("DELETE FROM project_role WHERE project_id = $1 AND member_id = $2", [SOLO_P, ADMIN_B]);
    }
  });

  it("a member's own agent still waits for an owner or admin, never for them", async () => {
    // SOLO is a member of B, where ADMIN_B is admin: a member's own agent steered on B waits for ADMIN_B
    const { incident } = await frozenKey({ member: SOLO, projects: [B], steered: [B] });
    await expect(sec.release(SOLO, incident, {})).rejects.toMatchObject({ status: 403 });
  });
});

describe("rules", () => {
  it("an admin switches a rule; a member can't; an unknown rule or state is refused", async () => {
    await expect(sec.setRule(MEMBER_A, A, "REPEAT_LOOP", "off")).rejects.toMatchObject({ status: 403 });
    await expect(sec.setRule(ADMIN_A, A, "NOPE", "off")).rejects.toMatchObject({ status: 400 });
    await expect(sec.setRule(ADMIN_A, A, "REPEAT_LOOP", "maybe")).rejects.toMatchObject({ status: 400 });
    await sec.setRule(ADMIN_A, A, "REPEAT_LOOP", "off");
    const rules = (await sec.view(ADMIN_A, A)).rules;
    expect(rules.find(r => r.rule === "REPEAT_LOOP")).toMatchObject({ state: "off", set: true });
    expect(rules.find(r => r.rule === "WRITE_ON_READ")).toMatchObject({ state: "enforce", set: false });
    expect(rules).toHaveLength(8);
    expect(rules.map(r => r.rule)).toContain("TAINTED_WRITE");
  });

  it("green rules are always on: they can't be switched, and say so", async () => {
    await expect(sec.setRule(ADMIN_A, A, "WRITE_ON_READ", "off")).rejects.toMatchObject({ status: 400 });
    await expect(sec.setRule(ADMIN_A, A, "ROLE_DENIED", "shadow")).rejects.toMatchObject({ status: 400 });
    const rules = (await sec.view(ADMIN_A, A)).rules;
    expect(rules.find(r => r.rule === "ROLE_DENIED")).toMatchObject({ state: "enforce", fixed: true });
    expect(rules.find(r => r.rule === "REPEAT_LOOP")).toMatchObject({ fixed: false });
  });
});

describe("an agent's request for a yes (approvals, spec §4)", () => {
  /** A request of `member`'s agent on `project`, asked `ago` minutes ago (it lapses 30 minutes after). */
  async function waiting(o: { member?: string; project?: string; ago?: number } = {}) {
    const id = randomUUID(), conn = randomUUID();
    await owner.query("INSERT INTO connection_client (connection_kind, connection_id, member_id, client, version) VALUES ('agent_key', $1, $2, 'claude-code', '2.0.1')", [conn, o.member ?? AGENT_OWNER]);
    await owner.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, args_hash, people, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'BULK_PEOPLE_READ', 'find_people', 'h9', 230, now() - make_interval(mins => $5), now() - make_interval(mins => $5) + interval '30 minutes')`,
      [id, conn, o.member ?? AGENT_OWNER, o.project ?? A, o.ago ?? 1]);
    return { id, conn };
  }
  const row = async (id: string) => (await owner.query("SELECT * FROM steering_approval WHERE id = $1", [id])).rows[0];

  it("an admin sees it with what the agent wants; its member sees their own and can't answer; another member sees nothing", async () => {
    const { id } = await waiting();
    const mine = (await sec.view(ADMIN_A, A)).approvals.find(x => x.id === id)!;
    expect(mine).toMatchObject({ violation: "BULK_PEOPLE_READ", ask: "read more people after reading 230 in the last hour", client: "claude-code", member: { email: "agent@x.io" }, canAnswer: true });
    expect(JSON.stringify(mine)).not.toContain("h9");
    expect((await sec.view(AGENT_OWNER, A)).approvals.find(x => x.id === id)).toMatchObject({ canAnswer: false });
    expect((await sec.view(MEMBER_A, A)).approvals.find(x => x.id === id)).toBeUndefined();
  });

  it("a connector request names the action and the connector, as the team set them up", async () => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, connector_id, connector_name, action, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'TAINTED_EGRESS', 'call_connector', $5, 'Linear', 'create_issue', now(), now() + interval '30 minutes')`,
      [id, randomUUID(), AGENT_OWNER, A, randomUUID()]);
    expect((await sec.view(ADMIN_A, A)).approvals.find(x => x.id === id)?.ask).toBe("run create_issue on Linear after reading text from outside your team");
  });

  it("allow is a grant for 15 minutes, given once", async () => {
    const { id } = await waiting();
    const r = await sec.allow(ADMIN_A, id);
    expect(r.allowed).toBe(true);
    const a = await row(id);
    expect(a).toMatchObject({ outcome: "allowed", answered_by: ADMIN_A });
    expect(a.allowed_until.getTime() - a.answered_at.getTime()).toBe(15 * 60_000);
    await expect(sec.allow(ADMIN_A, id)).rejects.toMatchObject({ status: 409 });
    await expect(sec.freeze(ADMIN_A, id)).rejects.toMatchObject({ status: 409 });
    expect((await sec.view(ADMIN_A, A)).approvals.find(x => x.id === id)).toBeUndefined(); // answered: off the list
  });

  it("a request that lapsed can't be answered", async () => {
    const { id } = await waiting({ ago: 31 });
    await expect(sec.allow(ADMIN_A, id)).rejects.toMatchObject({ status: 409 });
    expect((await row(id)).outcome).toBeNull();
  });

  it("a member gets a 403, someone not on the project a 404", async () => {
    const { id } = await waiting();
    await expect(sec.allow(MEMBER_A, id)).rejects.toMatchObject({ status: 403 });
    await expect(sec.allow(AGENT_OWNER, id)).rejects.toMatchObject({ status: 403 });
    await expect(sec.allow(ADMIN_B, id)).rejects.toMatchObject({ status: 404 });
    await expect(sec.allow(ADMIN_A, "not-an-id")).rejects.toMatchObject({ status: 404 });
  });

  it("an admin may allow their own agent's request", async () => {
    const { id } = await waiting({ member: ADMIN_A });
    expect((await sec.allow(ADMIN_A, id)).allowed).toBe(true);
  });

  it("freeze closes the request, freezes the connection and opens an incident the admins of the project release", async () => {
    const { id, conn } = await waiting();
    const r = await sec.freeze(ADMIN_A, id);
    expect(r.frozen).toBe(true);
    expect((await row(id)).outcome).toBe("frozen");
    const i = (await owner.query("SELECT violation, projects, violation_projects, client FROM incident WHERE id = $1", [r.incidentId])).rows[0];
    expect(i).toEqual({ violation: "BULK_PEOPLE_READ", projects: [A], violation_projects: [A], client: "claude-code" });
    expect((await owner.query("SELECT incident_id FROM connection_freeze WHERE connection_id = $1", [conn])).rows[0].incident_id).toBe(r.incidentId);
    expect((await sec.view(ADMIN_A, A)).incidents.find(x => x.id === r.incidentId)).toMatchObject({ canRelease: true, closedAt: null });
  });

  it("refuse closes the request without freezing the agent, and a refused request can't be answered again", async () => {
    const { id, conn } = await waiting();
    expect(await sec.refuse(ADMIN_A, id)).toEqual({ refused: true, projectId: A });
    expect(await row(id)).toMatchObject({ outcome: "refused", answered_by: ADMIN_A, allowed_until: null });
    expect((await owner.query("SELECT 1 FROM connection_freeze WHERE connection_id = $1", [conn])).rowCount).toBe(0);
    expect((await owner.query("SELECT 1 FROM incident WHERE connection_id = $1", [conn])).rowCount).toBe(0);
    await expect(sec.allow(ADMIN_A, id)).rejects.toMatchObject({ status: 409 });
    await expect(sec.refuse(ADMIN_A, id)).rejects.toMatchObject({ status: 409 });
    expect((await sec.view(ADMIN_A, A)).approvals.find(x => x.id === id)).toBeUndefined();
  });

  it("refuse follows allow's rule: a member gets a 403, someone not on the project a 404, a lapsed request a 409", async () => {
    const { id } = await waiting();
    await expect(sec.refuse(MEMBER_A, id)).rejects.toMatchObject({ status: 403 });
    await expect(sec.refuse(ADMIN_B, id)).rejects.toMatchObject({ status: 404 });
    await expect(sec.refuse(ADMIN_A, "not-an-id")).rejects.toMatchObject({ status: 404 });
    await expect(sec.refuse(ADMIN_A, (await waiting({ ago: 31 })).id)).rejects.toMatchObject({ status: 409 });
    expect((await row(id)).outcome).toBeNull();
  });

  it("freeze on a connection already frozen closes the request and opens no second incident", async () => {
    const { id, conn } = await waiting();
    const first = await sec.freeze(ADMIN_A, id);
    const again = randomUUID();
    await owner.query(
      `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at)
       VALUES ($1, 'agent_key', $2, $3, $4, 'TAINTED_EGRESS', 'call_connector', now(), now() + interval '30 minutes')`, [again, conn, AGENT_OWNER, A]);
    const r = await sec.freeze(ADMIN_A, again);
    expect(r).toEqual({ frozen: true, incidentId: first.incidentId, projectId: A });
    expect((await owner.query("SELECT 1 FROM incident WHERE connection_id = $1", [conn])).rowCount).toBe(1);
  });
});

describe("the second pair of eyes (review of #54)", () => {
  it("an owner can't take it away: an incident that opened with a teammate stays the teammate's, even after a demotion", async () => {
    const { incident } = await frozenKey({ member: SOLO, projects: [SOLO_P], steered: [SOLO_P], solo: false }); // a teammate was there at the freeze
    // the owner demotes or removes the admin: SOLO_P has nobody else now
    expect((await sec.view(SOLO, SOLO_P)).incidents.find(x => x.id === incident)).toMatchObject({ canRelease: false, canRevoke: true });
    await expect(sec.release(SOLO, incident, { confirm: true })).rejects.toMatchObject({ status: 403 });
  });

  it("releasing your own agent needs confirm: true in the API too, not only on the screen", async () => {
    const { incident } = await frozenKey({ member: SOLO, projects: [SOLO_P], steered: [SOLO_P], solo: true });
    await expect(sec.release(SOLO, incident, {})).rejects.toMatchObject({ status: 400 });
    await expect(sec.revoke(SOLO, incident, {})).rejects.toMatchObject({ status: 400 });
    expect(await sec.release(SOLO, incident, { confirm: true })).toMatchObject({ released: true, self: true });
  });

  it("the agent's own owner may always revoke it (the safe direction), even with teammates", async () => {
    const { key, incident } = await frozenKey({ member: SOLO, projects: [SOLO_P, B], steered: [SOLO_P, B] });
    expect(await sec.revoke(SOLO, incident, { confirm: true })).toMatchObject({ revoked: true, self: true });
    expect((await owner.query("SELECT revoked_at FROM agent_key WHERE id = $1", [key])).rows[0].revoked_at).not.toBeNull();
  });

  it("the freeze records whether the agent's person was alone there", async () => {
    const c = { kind: "agent_key" as const, id: randomUUID() }, d = { kind: "agent_key" as const, id: randomUUID() }, now = new Date();
    // each as the connection's member (global 0029), as the MCP server and Freeze this agent run it
    const alone = await asMember(asApi, SOLO).tx(q => freezeConnection(q, c, { memberId: SOLO, projectId: SOLO_P, violation: "REPEAT_LOOP" }, now));
    const team = await asMember(asApi, AGENT_OWNER).tx(q => freezeConnection(q, d, { memberId: AGENT_OWNER, projectId: A, violation: "REPEAT_LOOP" }, now)); // ADMIN_A is admin of A
    const solo = (await owner.query("SELECT id, solo FROM incident WHERE id = ANY($1)", [[alone, team]])).rows;
    expect(Object.fromEntries(solo.map(r => [r.id, r.solo]))).toEqual({ [alone]: true, [team]: false });
  });
});
