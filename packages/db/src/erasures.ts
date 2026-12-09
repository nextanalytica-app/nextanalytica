/**
 * The erasure ledger (BACKLOG E13.3, regional `0019`): each visitor erased on request, kept so erasures can be applied
 * again after a restore. No personal data: our random person id, and the ids they had only as salted SHA-256. Each
 * erasure is also kept on the global layer (global `0014`), which a region's restore leaves alone: the restored ledger
 * misses every erasure made after the backup.
 */
import { createHash } from "node:crypto";
import { uuidv7 } from "./ids.ts";
import type pg from "pg";
import { scoped, type Db } from "./scope.ts";

type Q = Pick<Db, "query">;
/** An id the site sent (a user id may be an email), as the ledger keeps it. */
export const idHash = (projectId: string, id: string) => createHash("sha256").update(`${projectId}:${id}`).digest("hex");

export async function recordErasure(db: Q, global: pg.Pool, e: { projectId: string; personId: string; ids: string[]; via: "agent" | "support"; by?: string | null }) {
  await scoped(global, e.projectId).query( // the project's own row (global 0027)
    "INSERT INTO erasure (project_id, person_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [e.projectId, e.personId]);
  await db.query(
    `INSERT INTO erasure_ledger (id, project_id, person_id, id_hashes, via, requested_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (project_id, person_id) DO NOTHING`,
    [uuidv7(), e.projectId, e.personId, e.ids.map(i => idHash(e.projectId, i)), e.via, e.by ?? null]);
}

/** The storage half is done: these people's rows are gone (`purge_people`). */
export async function markPurged(db: Q, people: { projectId: string; personId: string }[]) {
  for (const p of people)
    await db.query("UPDATE erasure_ledger SET purged_at = now() WHERE project_id = $1 AND person_id = $2 AND purged_at IS NULL", [p.projectId, p.personId]);
}

/** Every erasure in a region's ledger, for applying them again after a restore. */
export async function ledger(db: Q) {
  return (await db.query<{ project_id: string; person_id: string; requested_at: Date }>("SELECT project_id, person_id, requested_at FROM erasure_ledger ORDER BY requested_at")).rows
    .map(r => ({ projectId: r.project_id, personId: r.person_id, requestedAt: r.requested_at }));
}

/**
 * Every erasure of a region's projects after a restore: the global copy, which the restore left alone, with the
 * region's own ledger for those recorded before the global copy began.
 */
export async function erasuresOf(global: Q, regional: Q, region: string) {
  const kept = (await global.query<{ project_id: string; person_id: string; at: Date }>(
    "SELECT e.project_id, e.person_id, e.at FROM erasure e JOIN project_registry r USING (project_id) WHERE r.region = $1 ORDER BY e.at", [region])).rows
    .map(r => ({ projectId: r.project_id, personId: r.person_id, requestedAt: r.at }));
  const seen = new Set(kept.map(e => `${e.projectId}:${e.personId}`));
  return [...kept, ...(await ledger(regional)).filter(e => !seen.has(`${e.projectId}:${e.personId}`))];
}
