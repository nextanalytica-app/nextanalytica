/**
 * Agentic steering's state on the global layer (spec 2026-11-20 agentic-steering §3, §5, §6): every call of a
 * connection, the steering answers that spend its budget, the freeze on the 3rd in 30 minutes and its incident, the
 * client a connection said it was, and each project's rule switches. A connection spans regions, so all of it is
 * global. Only hashes, counts and tool names are stored: never an argument value, a key or a token.
 *
 * A connection's rows are its member's (global 0029): every read and write here runs as that member (`asMember`), the
 * rule switches scoped to their project. A connection belongs to one member (an agent key, an OAuth sign-in's family).
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import type pg from "pg";
import { asMember, scoped, type Db } from "@nextanalytica/db/scope";
import { freezeConnection } from "@nextanalytica/db/steering";
import { APPROVAL_MINUTES, APPROVAL_WINDOW_MINUTES, ASKS_PER_CALL, NO_OUTSIDE_TEXT, type Connection, type Lane, type PastCall, type RuleState, type Violation, type WindowCounts } from "@nextanalytica/core/steering";

/** A plain SHA-256: for the incident chain, and for argument hashes on a server without a key (local use, tests). */
export const hashKey = (s: string) => createHash("sha256").update(s).digest("hex");
/** The steering key from the secrets store's master key: argument hashes are HMACs, so a guessed value can't be checked. */
export const steeringKey = (master: Buffer) => createHmac("sha256", master).update("nextanalytica steering arguments v1").digest();

export const BUDGET = 3;
const WINDOW_MIN = 30;
const FROZEN_CACHE_MS = 10_000;
const NEW_CLIENT_MS = 24 * 3_600_000;

export type CallResult = "ok" | "error" | "refused" | "steered" | "frozen" | "awaiting";
/** What becomes of a firing of an approvable rule (spec §4): it runs under a grant, waits for a person, or is steered. */
export type Approval = { kind: "allowed" } | { kind: "awaiting"; id: string; until: Date; created: boolean } | { kind: "steer" };
/** `connector`: for act_with_connector, the connector and action as the team set them up, when the action is one it offers. */
export interface ApprovalAsk {
  memberId: string; projectId: string; tool: string; violation: Violation; argsHash?: string; people: number;
  connector?: { id: string; name: string; action: string };
}
export interface CallRow { memberId: string; projectId?: string; tool: string; result: CallResult; argsHash?: string; shapeHash?: string; people?: number }
export interface SteerEvent { memberId: string; projectId?: string; tool: string; violation: Violation; lane: Lane; enforced: boolean; argsHash?: string }

const major = (v?: string | null) => String(v ?? "").split(".")[0];

export class SteeringStore {
  private frozenSeen = new Map<string, { frozen: boolean; until: number }>();
  constructor(private db: pg.Pool, private now: () => Date = () => new Date(), private key?: Buffer) {}

  /** A canonical string (canonicalJson, shapeKey) as it is stored and compared: an HMAC with the server's key, if any. */
  hash(s: string): string {
    return this.key ? createHmac("sha256", this.key).update(s).digest("hex") : hashKey(s);
  }

  /** As the call's member; `q`: a transaction as them already under way. */
  async recordCall(c: Connection, r: CallRow, q: Pick<Db, "query"> = asMember(this.db, r.memberId)) {
    await q.query(
      `INSERT INTO connection_call (id, connection_kind, connection_id, member_id, project_id, tool, result, args_hash, shape_hash, people, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [randomUUID(), c.kind, c.id, r.memberId, r.projectId ?? null, r.tool, r.result, r.argsHash ?? null, r.shapeHash ?? null, r.people ?? 0, this.now()]);
  }

  /**
   * What the yellow detectors count, in one query over the connection's last hour (the index on connection, time):
   * the same tool and arguments in 2 minutes, find_people of this shape in 10 and their different arguments, and the
   * people returned by get_person and find_people in 60, and calls answered (or failed: an error can carry a provider's text) by a tool that reads outside text in 30.
   */
  async window(c: Connection, memberId: string, call: { tool: string; argsHash: string; shapeHash: string }, noOutsideText: ReadonlySet<string> = NO_OUTSIDE_TEXT): Promise<WindowCounts> {
    const r = (await asMember(this.db, memberId).query<{ repeats: string; same_shape: string; shape_args: string; people: string; outside: string }>(
      `SELECT count(*) FILTER (WHERE tool = $4 AND args_hash = $5 AND at > $3::timestamptz - interval '2 minutes') AS repeats,
              count(*) FILTER (WHERE tool = 'find_people' AND shape_hash = $6 AND at > $3::timestamptz - interval '10 minutes') AS same_shape,
              count(DISTINCT args_hash) FILTER (WHERE tool = 'find_people' AND shape_hash = $6 AND at > $3::timestamptz - interval '10 minutes') AS shape_args,
              coalesce(sum(people) FILTER (WHERE tool IN ('get_person', 'find_people')), 0) AS people,
              count(*) FILTER (WHERE result IN ('ok', 'error') AND tool <> ALL($7) AND at > $3::timestamptz - interval '30 minutes') AS outside
       FROM connection_call WHERE connection_kind = $1 AND connection_id = $2 AND at > $3::timestamptz - interval '60 minutes' AND at <= $3`,
      [c.kind, c.id, this.now(), call.tool, call.argsHash, call.shapeHash, [...noOutsideText]])).rows[0]!;
    return { repeats: Number(r.repeats), sameShape: Number(r.same_shape), shapeArgs: Number(r.shape_args), people: Number(r.people), outside: Number(r.outside) };
  }

  /** The connection's calls in the last `minutes`, newest first. */
  async past(c: Connection, memberId: string, minutes: number): Promise<PastCall[]> {
    const rows = (await asMember(this.db, memberId).query<{ tool: string; args_hash: string | null; shape_hash: string | null; people: number; at: Date; result: string }>(
      `SELECT tool, args_hash, shape_hash, people, at, result FROM connection_call
       WHERE connection_kind = $1 AND connection_id = $2 AND at > $3::timestamptz - make_interval(mins => $4) AND at <= $3
       ORDER BY at DESC LIMIT 2000`, [c.kind, c.id, this.now(), minutes])).rows;
    return rows.map(r => ({ tool: r.tool, argsHash: r.args_hash ?? "", shapeHash: r.shape_hash ?? "", people: r.people, at: r.at, result: r.result }));
  }

  /** Whether the connection is frozen now: a freeze not released, or released for a while that has passed. Cached 10 s. */
  async frozen(c: Connection, memberId: string): Promise<boolean> {
    const key = `${c.kind}:${c.id}`, t = this.now().getTime(), seen = this.frozenSeen.get(key);
    if (seen && seen.until > t) return seen.frozen;
    const frozen = await this.isFrozen(asMember(this.db, memberId), c);
    if (this.frozenSeen.size > 50_000) this.frozenSeen.clear();
    this.frozenSeen.set(key, { frozen, until: t + FROZEN_CACHE_MS });
    return frozen;
  }

  private async isFrozen(q: Pick<Db, "query">, c: Connection) {
    return !!(await q.query(
      `SELECT 1 FROM connection_freeze WHERE connection_kind = $1 AND connection_id = $2
         AND (released_at IS NULL OR (released_until IS NOT NULL AND released_until <= $3))`, [c.kind, c.id, this.now()])).rowCount;
  }

  /**
   * One steering answer: records the call as steered and the event; an enforced one spends budget. The 3rd enforced
   * answer in 30 minutes (counted since the last release, if later) freezes the connection and opens its incident, in
   * the same transaction, under a lock per connection so parallel calls can't both slip under the limit.
   */
  async steer(c: Connection, e: SteerEvent): Promise<{ budgetLeft: number; frozen: boolean; incidentId?: string }> {
    const r = await asMember(this.db, e.memberId).tx(async (q): Promise<{ budgetLeft: number; frozen: boolean; incidentId?: string }> => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${c.kind}:${c.id}`]);
      const now = this.now();
      await q.query(
        `INSERT INTO steering_event (id, connection_kind, connection_id, member_id, project_id, tool, violation, lane, enforced, args_hash, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [randomUUID(), c.kind, c.id, e.memberId, e.projectId ?? null, e.tool, e.violation, e.lane, e.enforced, e.argsHash ?? null, now]);
      if (!e.enforced) return { budgetLeft: BUDGET, frozen: false };

      const already = await this.isFrozen(q, c);
      const used = Number((await q.query<{ n: string }>(
        `SELECT count(*) AS n FROM steering_event
         WHERE connection_kind = $1 AND connection_id = $2 AND enforced AND at <= $3
           AND at > greatest($3::timestamptz - make_interval(mins => $4),
                             coalesce((SELECT released_at FROM connection_freeze WHERE connection_kind = $1 AND connection_id = $2), '-infinity'))`,
        [c.kind, c.id, now, WINDOW_MIN])).rows[0]!.n);
      const left = Math.max(0, BUDGET - used);
      await this.recordCall(c, { memberId: e.memberId, projectId: e.projectId, tool: e.tool, result: already || left === 0 ? "frozen" : "steered", argsHash: e.argsHash }, q);
      if (already) return { budgetLeft: 0, frozen: true };
      if (left > 0) return { budgetLeft: left, frozen: false };

      return { budgetLeft: 0, frozen: true, incidentId: await freezeConnection(q, c, e, now) };
    });
    // committed: the freeze holds from now
    if (r.incidentId) this.frozenSeen.set(`${c.kind}:${c.id}`, { frozen: true, until: this.now().getTime() + FROZEN_CACHE_MS });
    return r;
  }

  /**
   * A firing of an approvable rule (spec §4), decided under the connection's lock so parallel calls ask once. The latest
   * request for this connection, project and rule in the last hour decides (for TAINTED_EGRESS and TAINTED_WRITE, ASKS_PER_CALL,
   * for these very arguments too: a yes covers the agent's next identical call, never another action or other arguments): a grant still running lets the call run; a
   * request still open makes it wait again; none makes a new request. Once a request lapsed, its grant ran out or a
   * person froze the agent or refused the request, a bulk people read is steered for the rest of the hour, while ASKS_PER_CALL asks again
   * (after a freeze, steering finds the connection frozen) unless the person refused it: a refusal is the agent's no at once. A waiting call is recorded as awaiting and spends nothing.
   */
  async approval(c: Connection, a: ApprovalAsk): Promise<Approval> {
    return asMember(this.db, a.memberId).tx(async q => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${c.kind}:${c.id}`]);
      const now = this.now();
      const last = (await q.query<{ id: string; expires_at: Date; answered_at: Date | null; outcome: string | null; allowed_until: Date | null }>(
        `SELECT id, expires_at, answered_at, outcome, allowed_until FROM steering_approval
         WHERE connection_kind = $1 AND connection_id = $2 AND project_id = $3 AND violation = $4
           AND asked_at > $5::timestamptz - make_interval(mins => $6) AND asked_at <= $5
           AND ($7::text IS NULL OR args_hash = $7)
         ORDER BY asked_at DESC LIMIT 1`,
        [c.kind, c.id, a.projectId, a.violation, now, APPROVAL_WINDOW_MINUTES, ASKS_PER_CALL.has(a.violation) ? a.argsHash ?? "" : null])).rows[0];
      let out: Approval;
      if (last?.outcome === "allowed" && last.allowed_until && last.allowed_until > now) out = { kind: "allowed" };
      else if (last && !last.answered_at && last.expires_at > now) out = { kind: "awaiting", id: last.id, until: last.expires_at, created: false };
      else if (last && (!ASKS_PER_CALL.has(a.violation) || last.outcome === "frozen" || last.outcome === "refused")) out = { kind: "steer" };
      else {
        const id = randomUUID(), until = new Date(now.getTime() + APPROVAL_MINUTES * 60_000);
        await q.query(
          `INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, args_hash, people, asked_at, expires_at,
                                          connector_id, connector_name, action)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [id, c.kind, c.id, a.memberId, a.projectId, a.violation, a.tool, a.argsHash ?? null, a.people, now, until,
            a.connector?.id ?? null, a.connector?.name.slice(0, 80) ?? null, a.connector?.action.slice(0, 100) ?? null]);
        out = { kind: "awaiting", id, until, created: true };
      }
      if (out.kind === "awaiting") await this.recordCall(c, { memberId: a.memberId, projectId: a.projectId, tool: a.tool, result: "awaiting", argsHash: a.argsHash }, q);
      return out;
    });
  }

  /** A client and version the connection said it was at initialize (a tool call's request doesn't carry it). */
  async noteClient(c: Connection, memberId: string, client: { name?: string; version?: string } | undefined) {
    // the client names itself, and the name is shown to the people asked for a yes: letters, digits and a few marks, short
    const name = String(client?.name ?? "").replace(/[^A-Za-z0-9 ._()-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 40).trim();
    if (!name) return;
    await asMember(this.db, memberId).query(
      `INSERT INTO connection_client (connection_kind, connection_id, member_id, client, version, first_seen) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (connection_kind, connection_id, client, version) DO NOTHING`,
      [c.kind, c.id, memberId, name, String(client?.version ?? "").slice(0, 50), this.now()]);
  }

  /**
   * Whether this connection's client is new: one of its clients and versions was first seen under 24 hours ago, and the
   * member had no other row (on any connection, this one included) with the same client name and major version seen
   * no later than it. Yellow rules run in shadow meanwhile (spec §6).
   */
  async isNewClient(c: Connection, memberId: string): Promise<boolean> {
    const since = new Date(this.now().getTime() - NEW_CLIENT_MS), db = asMember(this.db, memberId);
    const fresh = (await db.query<{ client: string; version: string; first_seen: Date }>(
      "SELECT client, version, first_seen FROM connection_client WHERE connection_kind = $1 AND connection_id = $2 AND first_seen > $3", [c.kind, c.id, since])).rows;
    for (const mine of fresh) {
      const before = (await db.query<{ version: string }>(
        `SELECT version FROM connection_client WHERE member_id = $1 AND client = $2 AND first_seen <= $3
           AND NOT (connection_kind = $4 AND connection_id = $5 AND version = $6)`,
        [memberId, mine.client, mine.first_seen, c.kind, c.id, mine.version])).rows;
      if (!before.some(o => major(o.version) === major(mine.version))) return true;
    }
    return false;
  }

  /** The incident behind the connection's freeze, while it is frozen. */
  async currentIncident(c: Connection, memberId: string): Promise<{ violation: string; openedAt: Date } | null> {
    const db = asMember(this.db, memberId);
    const r = (await db.query<{ violation: string; opened_at: Date }>(
      `SELECT i.violation, i.opened_at FROM connection_freeze f JOIN incident i ON i.id = f.incident_id
       WHERE f.connection_kind = $1 AND f.connection_id = $2`, [c.kind, c.id])).rows[0];
    return r && (await this.isFrozen(db, c)) ? { violation: r.violation, openedAt: r.opened_at } : null;
  }

  private since?: { at: number; rules: Partial<Record<Violation, Date>> };
  /** When each rule was deployed (steering_rule_since), cached 10 minutes: a yellow rule's shadow week counts from it. */
  async ruleSince(): Promise<Partial<Record<Violation, Date>>> {
    const t = Date.now();
    if (this.since && t - this.since.at < 600_000) return this.since.rules;
    const rows = (await this.db.query<{ rule: Violation; since: Date }>("SELECT rule, since FROM steering_rule_since")).rows;
    this.since = { at: t, rules: Object.fromEntries(rows.map(r => [r.rule, r.since])) };
    return this.since.rules;
  }

  async ruleStates(projectId: string): Promise<Partial<Record<Violation, RuleState>>> {
    const rows = (await scoped(this.db, projectId).query<{ rule: Violation; state: RuleState }>("SELECT rule, state FROM steering_rule_state WHERE project_id = $1", [projectId])).rows;
    return Object.fromEntries(rows.map(r => [r.rule, r.state]));
  }
}
