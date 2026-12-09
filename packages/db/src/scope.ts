/**
 * A region's Postgres, scoped to some projects (BACKLOG E2.5, regional `0006_rls.sql`). Each query runs in its own
 * transaction that first sets `na.projects`, so row-level security shows the service those projects and nothing else;
 * `tx` runs several queries in one such transaction. The scope is set per transaction, never on the connection, so a
 * pooled connection can't carry one request's projects into the next.
 */
import type pg from "pg";

export interface Db {
  query<R extends pg.QueryResultRow = any>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
  /** Several queries in one transaction under the same scope; rolled back if `fn` throws. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function scoped(pool: pg.Pool, projects: string | readonly string[]): Db {
  const ids = typeof projects === "string" ? [projects] : [...projects];
  for (const id of ids) if (!UUID.test(id)) throw new Error(`not a project id: ${String(id).slice(0, 40)}`);
  // ids are checked uuids, so the literal is safe, and BEGIN and the scope go in one round trip.
  return inTx(pool, `BEGIN; SELECT set_config('na.projects', '{${ids.join(",")}}', true)`);
}

/**
 * The global layer, as one member (global `0027_global_rls.sql`): each query in its own transaction that first sets
 * `na.member`, so row-level security shows that member's own rows of a member-owned table and no one else's.
 * `projects`, when given, scopes the transaction to them as well (`scoped`): creating a project writes its first role.
 */
export function asMember(pool: pg.Pool, memberId: string, projects: readonly string[] = []): Db {
  if (!UUID.test(memberId)) throw new Error(`not a member id: ${String(memberId).slice(0, 40)}`);
  for (const id of projects) if (!UUID.test(id)) throw new Error(`not a project id: ${String(id).slice(0, 40)}`);
  return inTx(pool, `BEGIN; SELECT set_config('na.member', '${memberId}', true)` +
    (projects.length ? `; SELECT set_config('na.projects', '{${projects.join(",")}}', true)` : ""));
}

/**
 * As one member, scoped to every project they are on (global `0029_global_rls_steering.sql`): their own rows, and
 * their teams' on those projects (who else is on them, the Security screen's incidents and requests). The projects
 * are read from `project_role` as that member, in the same round trip.
 */
export function asTeammate(pool: pg.Pool, memberId: string): Db {
  if (!UUID.test(memberId)) throw new Error(`not a member id: ${String(memberId).slice(0, 40)}`);
  return inTx(pool, `BEGIN; SELECT set_config('na.member', '${memberId}', true); SELECT set_config('na.projects',
    coalesce((SELECT array_agg(project_id)::text FROM project_role WHERE member_id = '${memberId}'), '{}'), true)`);
}

/** Scopes a transaction already under way to these projects too (an invite's project, once the invite is spent). */
export async function scopeTo(q: { query: Db["query"] }, projects: readonly string[]) {
  for (const id of projects) if (!UUID.test(id)) throw new Error(`not a project id: ${String(id).slice(0, 40)}`);
  await q.query("SELECT set_config('na.projects', $1, true)", [`{${projects.join(",")}}`]);
}

function inTx(pool: pg.Pool, begin: string): Db {
  const tx =async <T>(fn: (db: Db) => Promise<T>): Promise<T> => {
    const c = await pool.connect();
    let broken: Error | undefined;
    try {
      await c.query(begin);
      const inner: Db = { query: (text, values) => c.query(text, values), tx: f => f(inner) };
      const out = await fn(inner);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch((r: Error) => { broken = r; });
      throw e;
    } finally { c.release(broken); }
  };
  return { query: (text, values) => tx(db => db.query(text, values)), tx };
}
