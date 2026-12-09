/**
 * After restoring a region from a backup (BACKLOG E13.7, §6, §14): a backup is older than now, so it may hold what was
 * deleted since. Before the region opens again this puts the deletions back:
 *   - every project the global registry no longer has is marked deleted, and its tag key is refused at the edge;
 *     the daily `purge_projects` then removes its data again;
 *   - every visitor erased is hidden again at once and purged again by `purge_people`: the erasures come from their
 *     global copy, which the restore left alone (the restored ledger misses those made after the backup);
 *   - sources and connectors disconnected since (the global audit log keeps each disconnect) are disconnected again,
 *     and their sign-ins queued for deletion, as the screens do;
 *   - other revocations since are put back from the same log (security audit 2026-11-18): a runner disconnected or
 *     set up again, or whose consent was withdrawn (in the app or through the agent), is disconnected (its restored
 *     token deleted, consent withdrawn); a connector blocked, or a project set to Block all, is blocked again; a server
 *     key replaced takes the new key's hash, one removed takes none, and the restored, revoked hash leaves the edge.
 *     A row from before the log kept the new state (consent, block, team rule, new key) is never applied on a guess:
 *     the report lists it to check by hand;
 *   - the schema is checked against this code's migrations (a restore from before a migration needs `migrate` first).
 * `since` is when the backup was taken; applying needs it. The dry run, without `apply`, only reports what it would do,
 * looking back 60 days (the most any replay looks back) when not told. It refuses to apply when the registry has no
 * project for the region, or when it would delete more than a fifth of the region's projects: that looks like the wrong
 * database, not a restore (`force` overrides it after a look).
 */
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import { migrationFiles } from "@nextanalytica/db";
import { erasuresOf } from "@nextanalytica/db/erasures";
import { deleteSecret } from "@nextanalytica/db/secrets";
import type { EdgeKeys } from "@nextanalytica/platform/edge-keys";
import { reapplyErasures } from "@nextanalytica/data";
import { uuidv7 } from "@nextanalytica/db/ids";

export interface RestoreReport {
  region: string; schemaBehind: string[]; projectsGone: string[]; erasures: number; disconnects: { sources: string[]; connectors: string[] };
  /**
   * Revoked since the backup and put back: runners as `<project>:<member>`, connectors blocked, projects set to Block
   * all, projects whose server key changed. `check`: audit rows whose new state the log didn't keep, left for a person.
   */
  revoked: { runners: string[]; blocked: string[]; blockAll: string[]; serverKeys: string[]; check: string[] };
  applied: boolean;
}

type Audit = { at: Date; actor_id: string | null; project_id: string | null; action: string; target: string | null; detail: Record<string, unknown> };

export async function afterRestore(o: { region: string; global: pg.Pool; regional: pg.Pool; ch: ClickHouseClient; edge: EdgeKeys; apply: boolean; force?: boolean; now?: Date; since?: Date }): Promise<RestoreReport> {
  // a guessed backup time would replay too little, or undo changes the backup already holds
  if (o.apply && !o.since) throw new Error("Refusing to apply without the backup's time: say since when (--since).");
  const since = o.since ?? new Date((o.now ?? new Date()).getTime() - 60 * 86_400_000);
  const applied = new Set((await o.regional.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(r => r.name));
  const schemaBehind = migrationFiles("regional").map(f => f.name).filter(n => !applied.has(n));
  const registry = new Set((await o.global.query<{ project_id: string }>("SELECT project_id FROM project_registry WHERE region = $1", [o.region])).rows.map(r => r.project_id));
  const live = (await o.regional.query<{ id: string; pixel_key: string }>("SELECT id, pixel_key FROM project WHERE deleted_at IS NULL")).rows;
  const gone = live.filter(p => !registry.has(p.id));
  const erased = await erasuresOf(o.global, o.regional, o.region);
  // disconnects since the backup: the audit log (global, kept 12 months) names each one; still connected here means lost.
  // One reconnected since is disconnected too: its new sign-in isn't in the backup anyway, so the owner connects again
  const disc = async (action: string, table: string) => {
    const ids = (await o.global.query<{ target: string }>(`SELECT DISTINCT target FROM audit_log WHERE action = $1 AND target IS NOT NULL AND at > $2`, [action, since])).rows.map(r => r.target).filter(t => /^[0-9a-f-]{36}$/i.test(t));
    return ids.length ? (await o.regional.query<{ id: string; project_id: string; kind: string; secret_ref?: string | null }>(`SELECT * FROM ${table} WHERE id = ANY($1) AND status <> 'disconnected'`, [ids])).rows : [];
  };
  const sources = await disc("source.disconnect", "source"), connectors = await disc("connector.disconnect", "connector");
  const revoked = await revocations(o, since);
  if (o.apply && !o.force && live.length && (registry.size === 0 || (gone.length > 5 && gone.length > live.length / 5)))
    throw new Error(`Refusing: it would delete ${gone.length} of ${live.length} projects in ${o.region}. Check the databases; --force after a look.`);
  if (o.apply) {
    for (const x of sources) {
      // the status and the purge job commit together; the row keeps its sign-in's reference until the purge
      const c = await o.regional.connect();
      try {
        await c.query("BEGIN");
        await c.query("UPDATE source SET status = 'disconnected' WHERE id = $1", [x.id]);
        await c.query("INSERT INTO job (id, kind, payload, dedupe) VALUES ($1, 'source_purge', $2, $3) ON CONFLICT DO NOTHING", [uuidv7(), JSON.stringify({ projectId: x.project_id, sourceId: x.id, kind: x.kind, secretRef: x.secret_ref ?? null }), `source_purge:${x.id}`]);
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => undefined); throw e; } finally { c.release(); }
    }
    for (const x of connectors) {
      const ref = (await o.regional.query<{ secret_ref: string }>("DELETE FROM connector_credential WHERE connector_id = $1 RETURNING secret_ref", [x.id])).rows[0]?.secret_ref;
      if (ref) await o.regional.query("INSERT INTO job (id, kind, payload) VALUES ($1, 'connector_revoke', $2)", [uuidv7(), JSON.stringify({ projectId: x.project_id, secretRef: ref, oauth: true })]);
      await o.regional.query("UPDATE connector SET status = 'disconnected', tools = NULL, error = NULL WHERE id = $1", [x.id]);
    }
    for (const p of gone) {
      await o.regional.query("UPDATE project SET deleted_at = now(), pixel_key = 'deleted_' || id WHERE id = $1 AND deleted_at IS NULL", [p.id]);
      await o.edge.remove(p.pixel_key);
    }
    await reapplyErasures(o.ch, erased, o.now);
    await revoked.apply();
  }
  return { region: o.region, schemaBehind, projectsGone: gone.map(p => p.id), erasures: erased.length, disconnects: { sources: sources.map(x => x.id), connectors: connectors.map(x => x.id) }, revoked: revoked.report, applied: o.apply };
}

/**
 * Revocations since the backup that the restored rows undid, from the global audit log, and how to put them back.
 * Each kind takes its latest row per runner, connector or project. A disconnect, a new runner and a removed server key
 * say their new state by what they are; a consent, a block, a team rule and a new server key say it in `detail`
 * (`allowed`, `blocked`, `policy`, `server_key_hash`), and a row written before the log kept it is listed in `check`.
 */
async function revocations(o: { regional: pg.Pool; global: pg.Pool; edge: EdgeKeys }, since: Date) {
  const rows = (await o.global.query<Audit>(
    `SELECT at, actor_id, project_id, action, target, detail FROM audit_log
     WHERE action IN ('runner.disconnect', 'runner.consent', 'agent.set_runner_consent', 'runner.connect', 'runner.quick', 'connector.block', 'connector.rules', 'project.server_key', 'project.server_key_remove')
       AND at > $1 ORDER BY at`, [since])).rows;
  const here = new Set((await o.regional.query<{ id: string }>("SELECT id FROM project")).rows.map(r => r.id));
  const latest = (pick: (r: Audit) => string | null) => { const m = new Map<string, Audit>(); for (const r of rows) { const k = r.project_id && here.has(r.project_id) ? pick(r) : null; if (k) m.set(k, r); } return m; };
  const check: string[] = [];
  const unknown = (k: string, r: Audit) => void check.push(`${r.action} ${k} at ${r.at.toISOString()}`);

  // runners: a disconnect, a new token or quick setup (the restored token is an old one), or consent withdrawn
  const live = new Set((await o.regional.query<{ k: string }>(
    `SELECT project_id || ':' || member_id AS k FROM runner UNION SELECT project_id || ':' || member_id FROM runner_consent WHERE allowed`)).rows.map(r => r.k));
  const runnersBack: string[] = [];
  for (const [k, r] of latest(r => (r.action.startsWith("runner.") || r.action === "agent.set_runner_consent") && r.actor_id ? `${r.project_id}:${r.actor_id}` : null)) {
    if (!live.has(k)) continue;
    const consent = r.action === "runner.consent" || r.action === "agent.set_runner_consent";
    if (consent && typeof r.detail?.allowed !== "boolean") unknown(k, r);
    else if (!consent || r.detail.allowed === false) runnersBack.push(k);
  }

  // connectors: blocked again when the log says blocked; a team rule set to Block all blocks them all
  const blocks: string[] = [];
  for (const [id, r] of latest(r => r.action === "connector.block" && r.target && /^[0-9a-f-]{36}$/i.test(r.target) ? r.target : null)) {
    if (typeof r.detail?.blocked !== "boolean") unknown(id, r); else if (r.detail.blocked) blocks.push(id);
  }
  const blockedBack = blocks.length ? (await o.regional.query<{ id: string }>("SELECT id FROM connector WHERE id = ANY($1) AND NOT blocked", [blocks])).rows.map(r => r.id) : [];
  const blockAll: string[] = [];
  for (const [p, r] of latest(r => r.action === "connector.rules" ? r.project_id : null)) {
    if (r.detail?.policy !== "allow_all" && r.detail?.policy !== "block_all") unknown(p, r); else if (r.detail.policy === "block_all") blockAll.push(p);
  }

  // server keys: the row takes the new key's hash, or none when it was removed; a new key whose hash the log lacks is left
  const keys: [string, string | null][] = [];
  for (const [p, r] of latest(r => r.action.startsWith("project.server_key") ? r.project_id : null)) {
    const hash = typeof r.detail?.server_key_hash === "string" && /^[0-9a-f]{64}$/.test(r.detail.server_key_hash) ? r.detail.server_key_hash : null;
    if (r.action === "project.server_key_remove") keys.push([p, null]); else if (hash) keys.push([p, hash]); else unknown(p, r);
  }
  const restored = keys.length ? new Map((await o.regional.query<{ id: string; server_key_hash: string | null }>("SELECT id, server_key_hash FROM project WHERE id = ANY($1)", [keys.map(([p]) => p)])).rows.map(r => [r.id, r.server_key_hash])) : new Map<string, string | null>();
  const keyFix = keys.map(([p, now]) => ({ p, old: restored.get(p) ?? null, now })).filter(x => x.old !== x.now);

  return {
    report: { runners: runnersBack, blocked: blockedBack, blockAll, serverKeys: keyFix.map(x => x.p), check },
    apply: async () => {
      for (const k of runnersBack) {
        const [projectId, memberId] = k.split(":") as [string, string];
        const ref = (await o.regional.query<{ trigger_secret_ref: string | null }>("DELETE FROM runner WHERE project_id = $1 AND member_id = $2 RETURNING trigger_secret_ref", [projectId, memberId])).rows[0]?.trigger_secret_ref;
        await o.regional.query("UPDATE runner_consent SET allowed = false, has_routines = false, at = now() WHERE project_id = $1 AND member_id = $2", [projectId, memberId]);
        if (ref) await deleteSecret(o.regional, projectId, ref);
      }
      if (blockedBack.length) await o.regional.query("UPDATE connector SET blocked = true WHERE id = ANY($1)", [blockedBack]);
      for (const p of blockAll) {
        await o.regional.query("INSERT INTO connector_rules (project_id, default_policy) VALUES ($1, 'block_all') ON CONFLICT (project_id) DO UPDATE SET default_policy = 'block_all'", [p]);
        await o.regional.query("UPDATE connector SET blocked = true WHERE project_id = $1", [p]);
      }
      for (const k of keyFix) {
        await o.regional.query("UPDATE project SET server_key_hash = $2, server_key_at = CASE WHEN $2::text IS NULL THEN NULL ELSE server_key_at END WHERE id = $1", [k.p, k.now]);
        if (k.old) await o.edge.removeServerKey(k.old);
      }
    },
  };
}
