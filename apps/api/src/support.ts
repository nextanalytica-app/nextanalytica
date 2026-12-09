/**
 * Runbook tools for support (BACKLOG E13.4): there is no screen for these on purpose.
 *
 * - `deleteAccount`: the person's owned projects are deleted the usual way (access ends now, the data goes within 30
 *   days through the worker's `purge_projects`), they leave every other project, then their account goes from the
 *   global layer: sign-ins (and those still under way), sessions, agent tokens, skills plugin addresses, invites they
 *   sent, and the member row. The audit log keeps its rows (an id, not a name).
 * - `exportProject`: every Postgres row of the project and its events, visits and people from ClickHouse, as JSON
 *   files in one folder, for the owner's "give me my data".
 */
import { mkdirSync, createWriteStream, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ClickHouseClient } from "@clickhouse/client";
import type pg from "pg";
import { asTeammate } from "@nextanalytica/db/scope";
import { forgetPerson, reapplyErasures } from "@nextanalytica/data";
import { erasuresOf, recordErasure } from "@nextanalytica/db/erasures";
import type { Projects } from "./projects.ts";

export interface AccountPlan { memberId: string; email: string; owned: { id: string; domain: string; others: number }[]; joined: { id: string; domain: string; role: string }[] }

export async function planAccountDeletion(projects: Projects, email: string): Promise<AccountPlan | null> {
  const g = projects.o.global;
  const m = (await g.query<{ id: string; email: string }>("SELECT id, email FROM member WHERE email = lower($1)", [email.trim()])).rows[0];
  if (!m) return null;
  const roles = (await asTeammate(g, m.id).query<{ project_id: string; domain: string; role: string; others: string }>( // their teams (global 0029)
    `SELECT pr.project_id, COALESCE(r.domain, r.name) AS domain, pr.role, (SELECT count(*) FROM project_role o WHERE o.project_id = pr.project_id AND o.member_id <> pr.member_id) AS others
     FROM project_role pr JOIN project_registry r USING (project_id) WHERE pr.member_id = $1 ORDER BY 2`, [m.id])).rows;
  return {
    memberId: m.id, email: m.email,
    owned: roles.filter(r => r.role === "owner").map(r => ({ id: r.project_id, domain: r.domain, others: Number(r.others) })),
    joined: roles.filter(r => r.role !== "owner").map(r => ({ id: r.project_id, domain: r.domain, role: r.role })),
  };
}

export async function deleteAccount(projects: Projects, plan: AccountPlan) {
  for (const p of plan.owned) await projects.remove(plan.memberId, p.id, p.domain);
  for (const p of plan.joined) await projects.removePerson(plan.memberId, p.id, plan.memberId);
  const g = await projects.o.global.connect();
  try {
    await g.query("BEGIN");
    await g.query("SELECT set_config('na.member', $1, true)", [plan.memberId]); // their own sign-ins under way (global 0027)
    for (const q of [
      "DELETE FROM oauth_code WHERE member_id = $1", "DELETE FROM oauth_request WHERE member_id = $1", "DELETE FROM oauth_token WHERE member_id = $1", "DELETE FROM auth_session WHERE member_id = $1",
      "DELETE FROM member_login WHERE member_id = $1", "DELETE FROM member_client WHERE member_id = $1", "DELETE FROM project_role WHERE member_id = $1",
      // their skills plugin addresses and sign-ins still under way: each keeps the member id, which would hold the member row
      "DELETE FROM skills_link WHERE member_id = $1", "DELETE FROM connector_signin WHERE member_id = $1", "DELETE FROM source_signin WHERE member_id = $1",
      "DELETE FROM invite WHERE invited_by = $1 OR email = $2", "DELETE FROM member WHERE id = $1",
    ]) await g.query(q, q.includes("$2") ? [plan.memberId, plan.email] : [plan.memberId]);
    await g.query("DELETE FROM signin_link WHERE email = $1", [plan.email]);
    await g.query("INSERT INTO audit_log (id, actor_id, via, action, target) VALUES (gen_random_uuid(), NULL, 'system', 'account.delete', $1)", [plan.memberId]);
    await g.query("COMMIT");
  } catch (e) { await g.query("ROLLBACK"); throw e; } finally { g.release(); }
}

/** Writes `<dir>/postgres/<table>.json` for each table with rows, and `<dir>/clickhouse/<table>.ndjson`; returns the counts. */
export async function exportProject(projects: Projects, ch: ClickHouseClient | undefined, projectId: string, dir: string) {
  const reg = (await projects.o.global.query<{ region: "eu" | "us" }>("SELECT region FROM project_registry WHERE project_id = $1", [projectId])).rows[0];
  if (!reg) throw new Error("No such project (or it was deleted).");
  const db = projects.o.regions[reg.region];
  if (!db) throw new Error(`The ${reg.region} region isn't open here.`);
  const counts: Record<string, number> = {};
  mkdirSync(join(dir, "postgres"), { recursive: true });
  const tables = (await db.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('project_id') AND table_name NOT IN ('deletion_ledger') ORDER BY table_name")).rows.map(r => r.table_name);
  const project = (await db.query("SELECT id, name, domain, tz, currency, platform, retention_days, verified_at, created_at FROM project WHERE id = $1", [projectId])).rows;
  writeFileSync(join(dir, "postgres", "project.json"), JSON.stringify(project, null, 1));
  for (const t of tables) {
    const rows = (await db.query(`SELECT * FROM ${t} WHERE project_id = $1`, [projectId])).rows;
    if (!rows.length) continue;
    writeFileSync(join(dir, "postgres", `${t}.json`), JSON.stringify(rows, null, 1));
    counts[`postgres:${t}`] = rows.length;
  }
  if (ch) {
    mkdirSync(join(dir, "clickhouse"), { recursive: true });
    for (const t of ["events", "sessions", "persons", "person_distinct_id", "groups"]) {
      // people erased on request stay out, as on every read (their rows are purged within 30 days)
      const erased = t === "groups" ? "" : " AND person_id NOT IN (SELECT toUUIDOrZero(subject) FROM erasures FINAL WHERE project_id = {p:String} AND kind = 'person')";
      const rs = await ch.query({ query: `SELECT * FROM ${t} WHERE project_id = {p:String}${erased}`, query_params: { p: projectId }, format: "JSONEachRow" });
      const out = createWriteStream(join(dir, "clickhouse", `${t}.ndjson`));
      let n = 0;
      for await (const rows of rs.stream()) for (const r of rows as { text: string }[]) { out.write(r.text + "\n"); n++; }
      await new Promise<void>((ok, fail) => out.end((e?: Error | null) => (e ? fail(e) : ok())));
      counts[`clickhouse:${t}`] = n;
    }
  }
  writeFileSync(join(dir, "README.txt"), `nextanalytica export of project ${projectId}, ${new Date().toISOString()}.\npostgres/: settings, conversions, memory, instructions and logs, as JSON.\nclickhouse/: events, visits and people, one JSON object a line.\n`);
  return counts;
}

/**
 * A visitor's erasure asked of support (E13.3), the same as an owner's agent calling `forget_person`: gone from every
 * answer at once, from storage within 30 days, and in the ledger. The project's owner should have asked; support checks.
 */
export async function eraseVisitor(o: { global: pg.Pool; regional: pg.Pool; ch: ClickHouseClient }, projectId: string, id: string, now = new Date()) {
  const p = (await o.regional.query<{ tz: string; retention_days: number }>("SELECT tz, retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [projectId])).rows[0];
  if (!p) throw new Error("No such project in this region.");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: p.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const { distinctIds, ...out } = await forgetPerson(o.ch, { projectId, today, keepDays: p.retention_days, conversions: [] }, id, now);
  await recordErasure(o.regional, o.global, { projectId, personId: out.forgotten, ids: distinctIds, via: "support" });
  return out;
}

/** After a restore (E13.7): every erasure of the region (its global copy and its ledger) applied again; `purge_people` then cleans storage. */
export const reapplyAll = async (o: { region: string; global: pg.Pool; regional: pg.Pool; ch: ClickHouseClient }, now = new Date()) => reapplyErasures(o.ch, await erasuresOf(o.global, o.regional, o.region), now);
