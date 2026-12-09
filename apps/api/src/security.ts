/**
 * The Security screen (spec 2026-11-20 agentic-steering §5 and "Decided"): a project's incidents (a frozen agent
 * connection and the calls that led to it), Release for 15 minutes, Release and Revoke, and the project's steering rule
 * switches. Everything is on the global layer, so any region's API serves it.
 *
 * Owners and admins of a project the frozen agent touched see the incident and may release or revoke it; a call on a
 * project they aren't on shows as "another project". A member sees their own agents' incidents and can't release them.
 *
 * The agent's own person releases or revokes it only when nobody else can: no other owner or admin is on a project
 * where it was steered (a solo owner). Otherwise someone else looks first. This is a second pair of eyes, not a wall:
 * a session can make a new agent key anyway, and the frozen connection itself never reaches these routes.
 *
 * An agent's request for a yes (spec §4): the project's owners and admins, the agent's own member among them when they
 * are one, allow it for 15 minutes or freeze the agent; a member sees their own agents' requests. A request answered or
 * lapsed (30 minutes) can't be answered again.
 *
 * Each request runs in one transaction as the member, scoped to every project they are on (`asTeammate`, global 0029):
 * row-level security shows them their own agents' rows and their projects' incidents, freezes, requests and rule
 * switches, nothing else; the role checks below decide what they may do with them. Whether another owner or admin is
 * there comes from `na_other_admin`, which sees a teammate the member can't.
 */
import type pg from "pg";
import { can, type Role } from "@nextanalytica/core/policy";
import { approvalAsk, defaultState, GRANT_MINUTES, RULE_STATES, RULES, VIOLATIONS, type Connection, type RuleState, type Violation } from "@nextanalytica/core/steering";
import { asTeammate, type Db } from "@nextanalytica/db/scope";
import { freezeConnection } from "@nextanalytica/db/steering";
import { no } from "./projects.ts";

const ID = /^[0-9a-f-]{36}$/i;
export const RELEASE_MINUTES = 15;
const ANOTHER = "another project";

type Snap = { at: string; tool: string; project_id: string | null; result: string };
type IncidentRow = {
  id: string; connection_kind: string; connection_id: string; member_id: string; email: string; client: string | null; version: string | null;
  violation: string; projects: string[]; violation_projects: string[]; snapshot: Snap[]; opened_at: Date; closed_at: Date | null; outcome: string | null;
  current: boolean; solo: boolean;
};
/** Who may release or revoke: admins of the projects where the steering happened (all it touched, if none is known). */
const authority = (i: { projects: string[]; violation_projects: string[] }) => i.violation_projects.length ? i.violation_projects : i.projects;

export class Security {
  constructor(private db: pg.Pool, private now: () => Date = () => new Date()) {}

  /** As the member, on every project they are on: one transaction for the whole request. */
  private as<T>(memberId: string, fn: (db: Db) => Promise<T>): Promise<T> { return asTeammate(this.db, memberId).tx(fn); }

  /** The member's roles on every project they are on. */
  private async roles(db: Db, memberId: string): Promise<Map<string, { role: Role; label: string }>> {
    const r = await db.query<{ project_id: string; role: Role; domain: string | null; name: string | null }>(
      "SELECT pr.project_id, pr.role, r.domain, r.name FROM project_role pr JOIN project_registry r USING (project_id) WHERE pr.member_id = $1", [memberId]);
    return new Map(r.rows.map(x => [x.project_id, { role: x.role, label: x.domain ?? x.name ?? x.project_id }]));
  }

  /** Whether someone other than the agent's own person could release it: an owner or admin of a project in its authority. */
  private async othersCanAct(db: Db, i: { member_id: string; projects: string[]; violation_projects: string[] }) {
    // an owner or admin is who can manage_agents (core/policy); they may be on a project the member has left
    return (await db.query<{ other: boolean }>("SELECT na_other_admin($1, $2) AS other", [authority(i), i.member_id])).rows[0]!.other;
  }

  view(memberId: string, projectId: string) {
    return this.as(memberId, db => this.viewAs(db, memberId, projectId));
  }

  private async viewAs(db: Db, memberId: string, projectId: string) {
    if (!ID.test(projectId)) no(404, "No such project.");
    const mine = await this.roles(db, memberId), here = mine.get(projectId);
    if (!here) return no(404, "No such project, or you are not on it.");
    const manage = can(here.role, "manage_agents");
    const rows = (await db.query<IncidentRow>(
      `SELECT i.id, i.connection_kind, i.connection_id, i.member_id, m.email, i.client, i.version, i.violation, i.projects, i.violation_projects,
              i.snapshot, i.opened_at, i.closed_at, i.outcome, i.solo,
              EXISTS (SELECT 1 FROM connection_freeze f WHERE f.incident_id = i.id) AS current
       FROM incident i JOIN member m ON m.id = i.member_id
       WHERE $1 = ANY(i.projects) AND ($2 OR i.member_id = $3)
       ORDER BY i.closed_at IS NOT NULL, i.opened_at DESC LIMIT 100`, [projectId, manage, memberId])).rows;
    const open = (i: IncidentRow) => !i.closed_at && i.current && authority(i).some(p => can(mine.get(p)?.role, "manage_agents"));
    // your own agent: release only if you were alone when it froze and still are; revoke (the safe direction) always
    const releasable = async (i: IncidentRow) => open(i) && (i.member_id !== memberId || (i.solo && !(await this.othersCanAct(db, i))));
    const canRelease: boolean[] = [];
    for (const i of rows) canRelease.push(await releasable(i)); // one transaction: one query at a time
    const deployed = new Map((await db.query<{ rule: Violation; since: Date }>("SELECT rule, since FROM steering_rule_since")).rows.map(r => [r.rule, r.since]));
    const approvals = (await db.query<{ id: string; violation: Violation; tool: string; people: number; connector_name: string | null; action: string | null; asked_at: Date; expires_at: Date; member_id: string; email: string; name: string | null; client: string | null; version: string | null }>(
      `SELECT a.id, a.violation, a.tool, a.people, a.connector_name, a.action, a.asked_at, a.expires_at, a.member_id, m.email, m.name, c.client, c.version
       FROM steering_approval a JOIN member m ON m.id = a.member_id
       LEFT JOIN LATERAL (SELECT client, version FROM connection_client c WHERE c.connection_kind = a.connection_kind AND c.connection_id = a.connection_id
                          ORDER BY first_seen DESC LIMIT 1) c ON true
       WHERE a.project_id = $1 AND a.answered_at IS NULL AND a.expires_at > $2 AND ($3 OR a.member_id = $4)
       ORDER BY a.asked_at DESC LIMIT 50`, [projectId, this.now(), manage, memberId])).rows;
    const set = new Map((await db.query<{ rule: Violation; state: RuleState; since: Date }>(
      "SELECT rule, state, since FROM steering_rule_state WHERE project_id = $1", [projectId])).rows.map(r => [r.rule, r]));
    return {
      canManage: manage,
      approvals: approvals.map(a => ({
        id: a.id, violation: a.violation, ask: approvalAsk(a.violation, { people: a.people, action: a.action, connector: a.connector_name, tool: a.tool }), tool: a.tool, client: a.client, version: a.version,
        member: { id: a.member_id, email: a.email, name: a.name }, askedAt: a.asked_at, expiresAt: a.expires_at, canAnswer: manage,
      })),
      incidents: rows.map((i, n) => ({
        id: i.id, violation: i.violation, reason: RULES[i.violation as Violation]?.reason ?? i.violation,
        client: i.client, version: i.version, member: { id: i.member_id, email: i.email }, own: i.member_id === memberId,
        openedAt: i.opened_at, closedAt: i.closed_at, outcome: i.outcome, canRelease: canRelease[n], canRevoke: open(i),
        snapshot: i.snapshot.map(s => ({ at: s.at, tool: s.tool, result: s.result, project: s.project_id ? mine.get(s.project_id)?.label ?? ANOTHER : null })),
      })),
      rules: VIOLATIONS.map(v => {
        const own = set.get(v);
        // a green rule is always on (the wrapper enforces it whatever is stored), so it is shown fixed, never as a switch
        const fixed = RULES[v].lane === "green";
        return { rule: v, reason: RULES[v].reason, lane: RULES[v].lane, fixed, state: fixed ? "enforce" as const : own?.state ?? defaultState(v, this.now(), deployed.get(v)), set: !fixed && !!own, since: own?.since ?? null };
      }),
    };
  }

  /**
   * The incident, if the member may act on it: an owner or admin of a project where it was steered, and not the agent's
   * own member unless no one else is an owner or admin there.
   */
  private async actable(db: Db, memberId: string, incidentId: string, action: "release" | "revoke", confirm: unknown) {
    if (!ID.test(incidentId)) no(404, "No such incident.");
    const i = (await db.query<{ id: string; connection_kind: string; connection_id: string; member_id: string; projects: string[]; violation_projects: string[]; closed_at: Date | null; current: boolean; solo: boolean }>(
      `SELECT id, connection_kind, connection_id, member_id, projects, violation_projects, closed_at, solo,
              EXISTS (SELECT 1 FROM connection_freeze f WHERE f.incident_id = incident.id) AS current
       FROM incident WHERE id = $1`, [incidentId])).rows[0];
    const mine = await this.roles(db, memberId);
    if (!i || !i.projects.some(p => mine.has(p) && (can(mine.get(p)!.role, "manage_agents") || i.member_id === memberId))) return no(404, "No such incident.");
    if (!authority(i).some(p => can(mine.get(p)?.role, "manage_agents"))) no(403, "Only owners and admins of the project where the agent was steered can release or revoke it.");
    const self = i.member_id === memberId;
    if (self && action === "release" && (!i.solo || await this.othersCanAct(db, i)))
      no(403, "Another owner or admin of the project releases your agent, not you: there was one when it was frozen, or there is one now.");
    if (self && confirm !== true) no(400, "Releasing or revoking your own agent needs your confirmation (confirm: true).");
    if (i.closed_at) no(409, "This incident is already closed.");
    if (!i.current) no(409, "The agent was frozen again since: release or revoke it from the newer incident.");
    // the project this person acts for (one they manage, where the steering happened): the audit log's project
    const projectId = authority(i).find(p => can(mine.get(p)?.role, "manage_agents"))!;
    return { ...i, projectId, self };
  }

  /** Release: for good (closes the incident), or for 15 minutes (the agent is frozen again after; the incident stays open). */
  async release(memberId: string, incidentId: string, body: { minutes?: unknown; confirm?: unknown }) {
    if (body.minutes !== undefined && body.minutes !== RELEASE_MINUTES) no(400, `A release is for good or for ${RELEASE_MINUTES} minutes.`);
    return this.as(memberId, async db => {
      const i = await this.actable(db, memberId, incidentId, "release", body.confirm);
      const now = this.now(), until = body.minutes ? new Date(now.getTime() + RELEASE_MINUTES * 60_000) : null;
      await db.query(
        "UPDATE connection_freeze SET released_at = $3, released_until = $4, released_by = $5 WHERE connection_kind = $1 AND connection_id = $2 AND incident_id = $6",
        [i.connection_kind, i.connection_id, now, until, memberId, i.id]);
      if (!until) await db.query("UPDATE incident SET closed_at = $2, closed_by = $3, outcome = 'released' WHERE id = $1", [i.id, now, memberId]);
      return { released: true, until, projectId: i.projectId, ...(i.self ? { self: true } : {}) };
    });
  }

  /** Revoke: the agent key, or every token of the OAuth sign-in; the incident closes. The person connects again to go on. */
  async revoke(memberId: string, incidentId: string, body: { confirm?: unknown } = {}) {
    return this.as(memberId, async db => {
      const i = await this.actable(db, memberId, incidentId, "revoke", body.confirm);
      const now = this.now();
      if (i.connection_kind === "agent_key") await db.query("UPDATE agent_key SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL", [i.connection_id, now]);
      if (i.connection_kind === "oauth_family") await db.query("UPDATE oauth_token SET revoked_at = $2 WHERE family = $1 AND revoked_at IS NULL", [i.connection_id, now]);
      await db.query("UPDATE incident SET closed_at = $2, closed_by = $3, outcome = 'revoked' WHERE id = $1", [i.id, now, memberId]);
      return { revoked: true, projectId: i.projectId, ...(i.self ? { self: true } : {}) };
    });
  }

  /** The request, if the member may answer it now: an owner or admin of its project, still waiting. */
  private async answerable(db: Db, memberId: string, approvalId: string) {
    if (!ID.test(approvalId)) no(404, "No such request.");
    const a = (await db.query<{ id: string; connection_kind: Connection["kind"]; connection_id: string; member_id: string; project_id: string; violation: string; expires_at: Date; answered_at: Date | null }>(
      "SELECT id, connection_kind, connection_id, member_id, project_id, violation, expires_at, answered_at FROM steering_approval WHERE id = $1", [approvalId])).rows[0];
    const role = a && (await this.roles(db, memberId)).get(a.project_id)?.role;
    if (!a || !role) return no(404, "No such request.");
    if (!can(role, "manage_agents")) no(403, "Only owners and admins of the project can answer an agent's request.");
    if (a.answered_at) no(409, "This request is already answered.");
    if (a.expires_at <= this.now()) no(409, "This request lapsed, so the agent didn't do it. It asks again if it still needs to.");
    return a;
  }

  /** Allow: the agent's next call of this kind on this project runs, for 15 minutes; no other connection, project or rule. */
  async allow(memberId: string, approvalId: string) {
    return this.as(memberId, async db => {
      const a = await this.answerable(db, memberId, approvalId);
      const now = this.now(), until = new Date(now.getTime() + GRANT_MINUTES * 60_000);
      const r = await db.query(
        `UPDATE steering_approval SET answered_at = $2, answered_by = $3, outcome = 'allowed', allowed_until = $4
         WHERE id = $1 AND answered_at IS NULL AND expires_at > $2`, [approvalId, now, memberId, until]);
      if (!r.rowCount) no(409, "This request is already answered.");
      return { allowed: true, until, projectId: a.project_id };
    });
  }

  /** Refuse: the request ends and the agent is told no at once. Nothing is granted and the agent is not frozen. */
  async refuse(memberId: string, approvalId: string) {
    return this.as(memberId, async db => {
      const a = await this.answerable(db, memberId, approvalId);
      const r = await db.query(
        "UPDATE steering_approval SET answered_at = $2, answered_by = $3, outcome = 'refused' WHERE id = $1 AND answered_at IS NULL AND expires_at > $2",
        [approvalId, this.now(), memberId]);
      if (!r.rowCount) no(409, "This request is already answered.");
      return { refused: true, projectId: a.project_id };
    });
  }

  /**
   * Freeze this agent: closes the request and freezes its connection on every project, with an incident the admins of
   * this project release or revoke. Under the connection's lock, like the MCP server's freeze; a connection already
   * frozen keeps its incident. Once the request is answered, the transaction works on the agent's member's rows (its
   * calls, its freeze, the incident it opens), as the MCP server would: an owner or admin of the project froze them.
   */
  async freeze(memberId: string, approvalId: string) {
    return this.as(memberId, async q => {
      const a = await this.answerable(q, memberId, approvalId);
      const c: Connection = { kind: a.connection_kind, id: a.connection_id };
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${c.kind}:${c.id}`]);
      const now = this.now();
      const r = await q.query(
        "UPDATE steering_approval SET answered_at = $2, answered_by = $3, outcome = 'frozen' WHERE id = $1 AND answered_at IS NULL AND expires_at > $2",
        [a.id, now, memberId]);
      if (!r.rowCount) return no(409, "This request is already answered.");
      await q.query("SELECT set_config('na.member', $1, true)", [a.member_id]);
      const current = (await q.query<{ incident_id: string }>(
        `SELECT incident_id FROM connection_freeze WHERE connection_kind = $1 AND connection_id = $2
           AND (released_at IS NULL OR (released_until IS NOT NULL AND released_until <= $3))`, [c.kind, c.id, now])).rows[0];
      const incidentId = current?.incident_id ?? await freezeConnection(q, c, { memberId: a.member_id, projectId: a.project_id, violation: a.violation }, now);
      return { frozen: true, incidentId, projectId: a.project_id };
    });
  }

  async setRule(memberId: string, projectId: string, rule: string, state: unknown) {
    if (!(VIOLATIONS as readonly string[]).includes(rule)) no(400, "No such rule.");
    if (!(RULE_STATES as readonly unknown[]).includes(state)) no(400, "A rule is off, shadow (log only) or enforce.");
    if (RULES[rule as Violation].lane === "green") no(400, "This rule is always on: a read-only connection and a person's role can't be switched off for an agent.");
    if (!ID.test(projectId)) no(404, "No such project.");
    return this.as(memberId, async db => {
      const here = (await this.roles(db, memberId)).get(projectId);
      if (!here) return no(404, "No such project, or you are not on it.");
      if (!can(here.role, "manage_agents")) no(403, "Only owners and admins can switch steering rules.");
      await db.query(
        `INSERT INTO steering_rule_state (project_id, rule, state, since) VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, rule) DO UPDATE SET state = EXCLUDED.state, since = EXCLUDED.since`, [projectId, rule, state, this.now()]);
      return { rule, state };
    });
  }
}
