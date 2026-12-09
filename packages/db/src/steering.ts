/**
 * Freezing an agent's connection (spec 2026-11-20 agentic-steering §3, §5): the incident with its sealed snapshot and
 * the freeze itself. Two places freeze: the MCP server on a connection's 3rd enforced steering answer in 30 minutes,
 * and the App API when an owner or admin answers a request with "Freeze this agent" (§4). Both run this, inside a
 * transaction the caller holds. The snapshot holds hashes and tool names, never an argument value.
 */
import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, type Connection } from "@nextanalytica/core/steering";
import type { Db } from "./scope.ts";

type Q = Pick<Db, "query">;

const WINDOW_MIN = 30;
const SNAPSHOT_CALLS = 50;
/** One order for the incident chain: every incident is written under this lock. */
const CHAIN_LOCK = 0x5354;

/** An incident's fixed fields: what its hash seals, with the snapshot. */
export type Sealed = {
  id: string; connection_kind: string; connection_id: string; member_id: string; client: string | null; version: string | null;
  violation: string; projects: string[]; violation_projects: string[]; opened_at: Date; snapshot: unknown;
};
/** sha256(prev_hash || canonical fixed fields): editing any of them, or the snapshot, breaks the chain from there. */
export function seal(prev: string | null, f: Sealed): string {
  return createHash("sha256").update((prev ?? "") + canonicalJson({
    id: f.id, connection_kind: f.connection_kind, connection_id: f.connection_id, member_id: f.member_id, client: f.client, version: f.version,
    violation: f.violation, projects: [...f.projects].sort(), violation_projects: [...f.violation_projects].sort(),
    opened_at: f.opened_at.toISOString(), snapshot: f.snapshot,
  })).digest("hex");
}

/**
 * Opens the incident (the last 50 calls, the projects they touched, chained to the incident before it) and freezes the
 * connection, a freeze released earlier included. `projectId`: where the steering happened; its owners and admins, with
 * those of the window's other enforced answers, release or revoke. Returns the incident's id.
 *
 * `q` is a transaction as the connection's member (`asMember`, global 0029): the connection's rows are theirs. Who else
 * is an owner or admin, and the chain's last hash, cross members on purpose and come from their lookups.
 */
export async function freezeConnection(q: Q, c: Connection, e: { memberId: string; projectId?: string; violation: string }, now: Date): Promise<string> {
  await q.query("SELECT pg_advisory_xact_lock($1)", [CHAIN_LOCK]);
  const calls = (await q.query<{ at: Date; tool: string; project_id: string | null; result: string; args_hash: string | null }>(
    `SELECT at, tool, project_id, result, args_hash FROM connection_call WHERE connection_kind = $1 AND connection_id = $2
     ORDER BY at DESC LIMIT $3`, [c.kind, c.id, SNAPSHOT_CALLS])).rows.reverse();
  const snapshot = calls.map(r => ({ at: r.at.toISOString(), tool: r.tool, project_id: r.project_id, result: r.result, args_hash: r.args_hash }));
  const projects = [...new Set([e.projectId, ...calls.map(r => r.project_id)].filter((p): p is string => !!p))];
  const steered = (await q.query<{ project_id: string }>(
    `SELECT DISTINCT project_id FROM steering_event WHERE connection_kind = $1 AND connection_id = $2 AND enforced AND project_id IS NOT NULL
       AND at > greatest($3::timestamptz - make_interval(mins => $4),
                         coalesce((SELECT released_at FROM connection_freeze WHERE connection_kind = $1 AND connection_id = $2), '-infinity'))`,
    [c.kind, c.id, now, WINDOW_MIN])).rows.map(r => r.project_id);
  const where = [...new Set([...(e.projectId ? [e.projectId] : []), ...steered])];
  // whether the agent's person was alone where it was steered (all it touched, if none is known): the second pair of eyes
  // is fixed now, so a teammate demoted or removed later doesn't hand the release back (Security, review of #54)
  const authority = where.length ? where : projects;
  const solo = !(await q.query<{ other: boolean }>("SELECT na_other_admin($1, $2) AS other", [authority, e.memberId])).rows[0]!.other;
  const client = (await q.query<{ client: string; version: string }>(
    "SELECT client, version FROM connection_client WHERE connection_kind = $1 AND connection_id = $2 ORDER BY first_seen DESC LIMIT 1", [c.kind, c.id])).rows[0];
  const prev = (await q.query<{ hash: string | null }>("SELECT na_incident_head() AS hash")).rows[0]?.hash ?? null;
  const id = randomUUID();
  const fields: Sealed = { id, connection_kind: c.kind, connection_id: c.id, member_id: e.memberId, client: client?.client ?? null, version: client?.version || null,
    violation: e.violation, projects, violation_projects: where, opened_at: now, snapshot };
  await q.query(
    `INSERT INTO incident (id, connection_kind, connection_id, member_id, client, version, violation, projects, violation_projects, snapshot, hash, prev_hash, opened_at, solo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, c.kind, c.id, e.memberId, fields.client, fields.version, e.violation, projects, where, JSON.stringify(snapshot), seal(prev, fields), prev, now, solo]);
  await q.query(
    `INSERT INTO connection_freeze (connection_kind, connection_id, member_id, incident_id, frozen_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (connection_kind, connection_id) DO UPDATE
       SET incident_id = EXCLUDED.incident_id, frozen_at = EXCLUDED.frozen_at, member_id = EXCLUDED.member_id,
           released_at = NULL, released_until = NULL, released_by = NULL`,
    [c.kind, c.id, e.memberId, id, now]);
  return id;
}

/**
 * Walks the incident chain in order: each incident's prev_hash names the one before, and its hash is the seal of its
 * own fixed fields and snapshot. The first incident that doesn't hold is the one edited (or the one after a deletion).
 * Closing an incident (closed_at, closed_by, outcome) is allowed and isn't sealed. It reads every member's incidents,
 * so it runs as the owner (support), never as a service.
 */
export async function verifyChain(owner: Q): Promise<{ ok: true } | { ok: false; broken: string }> {
  const rows = (await owner.query<Sealed & { hash: string; prev_hash: string | null }>(
    `SELECT id, connection_kind, connection_id, member_id, client, version, violation, projects, violation_projects, opened_at, snapshot, hash, prev_hash
     FROM incident ORDER BY seq`)).rows;
  let prev: string | null = null;
  for (const r of rows) {
    if (r.prev_hash !== prev || r.hash !== seal(prev, r)) return { ok: false, broken: r.id };
    prev = r.hash;
  }
  return { ok: true };
}
