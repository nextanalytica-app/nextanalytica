/**
 * After a restore (E13.7): erasures and revocations made after the backup are put back from the global layer, which a
 * region's restore leaves alone (security audit 2026-11-18). The restored region's rows are written here as a backup
 * would bring them back: the state from before each change.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { recordErasure } from "@nextanalytica/db/erasures";
import { masterKey, putSecret } from "@nextanalytica/db/secrets";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { afterRestore } from "../src/restore.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_rstg_${run}`, eu: `it_rsteu_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const P = randomUUID(), M = randomUUID(), ADMIN = randomUUID(), N = randomUUID();
const OLD_KEY = "a".repeat(64), NEW_KEY = "b".repeat(64);
let global: pg.Pool, eu: pg.Pool, ch: ClickHouseClient;
const edge = new MemoryEdgeKeys();
const o = () => ({ region: "eu", global, regional: eu, ch, edge });

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional");
  global = new pg.Pool({ connectionString: url(DB.global) }); eu = new pg.Pool({ connectionString: url(DB.eu) });
  ch = createClient({ url: STACK.clickhouse });
  for (const st of readFileSync(new URL("../../../services/ingest/schema.sql", import.meta.url), "utf8").split("\n;\n"))
    if (st.split("\n").some(l => l.trim() && !l.startsWith("--"))) await ch.command({ query: st });
  for (const [id, email] of [[M, "m@shop.io"], [ADMIN, "admin@shop.io"], [N, "n@shop.io"]]) await global.query("INSERT INTO member (id, email) VALUES ($1, $2)", [id, email]);
  await global.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'shop.io')", [P]);
  await eu.query("INSERT INTO project (id, domain, tz, currency, pixel_key, server_key_hash, server_key_at) VALUES ($1, 'shop.io', 'UTC', 'EUR', 'na_shopkey1', $2, now())", [P, OLD_KEY]);
});

afterAll(async () => {
  await ch.command({ query: "DELETE FROM erasures WHERE project_id = {p:String}", query_params: { p: P } });
  await ch.close(); await global.end(); await eu.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db);
  await admin.end();
});

describe("after a restore (E13.7)", () => {
  it("api/restore/erasure-ledger-restored-with-region: an erasure made after the backup is hidden again, from its global copy", async () => {
    const before = randomUUID(), after = randomUUID();
    await recordErasure(eu, global, { projectId: P, personId: before, ids: ["user-1"], via: "support" }); // in the backup and on the global layer
    await global.query("INSERT INTO erasure (project_id, person_id) VALUES ($1, $2)", [P, after]); // the restored ledger never had it
    const r = await afterRestore({ ...o(), apply: true, since: new Date(Date.now() - 3_600_000) });
    expect(r.erasures).toBe(2);
    const hidden = (await (await ch.query({ query: "SELECT subject FROM erasures FINAL WHERE project_id = {p:String} AND kind = 'person'", query_params: { p: P }, format: "JSONEachRow" })).json<{ subject: string }>()).map(x => x.subject);
    expect(hidden).toEqual(expect.arrayContaining([before, after]));
  });

  it("api/restore/apply-without-since: changes are applied only with the backup's time; a dry run may guess it", async () => {
    await expect(afterRestore({ ...o(), apply: true })).rejects.toThrow(/since/);
    expect((await afterRestore({ ...o(), apply: false })).applied).toBe(false);
  });

  it("api/restore/revocations-not-reapplied: a runner disconnect, connector blocks, a team rule and a replaced server key since the backup are put back", async () => {
    const since = new Date(Date.now() - 60_000), master = masterKey({});
    // the restored rows: M's runner with its sealed token, three connectors not blocked, the old server key's hash
    const ref = await putSecret(eu, P, "routine_token", "sk-ant-oat01-restored", master);
    await eu.query("INSERT INTO runner_consent (project_id, member_id, allowed, has_routines) VALUES ($1, $2, true, true)", [P, M]);
    await eu.query("INSERT INTO runner (project_id, member_id, adapter, routine_id, trigger_secret_ref, status) VALUES ($1, $2, 'routine-api', 'trig_r', $3, 'ok')", [P, M, ref]);
    const [blocked, earlier, vague] = [randomUUID(), randomUUID(), randomUUID()];
    for (const [id, kind] of [[blocked, "own-a"], [earlier, "own-b"], [vague, "own-c"]]) await eu.query("INSERT INTO connector (id, project_id, kind, name, url, auth, status, connected_by) VALUES ($1, $2, $3, $3, 'https://x.io/mcp', 'none', 'connected', $4)", [id, P, kind, ADMIN]);
    await edge.putServerKey(OLD_KEY, "na_shopkey1");
    // what the audit log kept: after the backup, and one row from before it
    const audit = (action: string, actor: string, target: string | null, detail: Record<string, unknown> = {}, at = new Date()) =>
      global.query("INSERT INTO audit_log (id, at, actor_id, via, project_id, action, target, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [randomUUID(), at, actor, action.startsWith("agent.") ? "agent" : "web", P, action, target, JSON.stringify(detail)]);
    await audit("runner.disconnect", M, null); // needs no detail
    await audit("connector.block", ADMIN, blocked, { blocked: true });
    await audit("connector.block", ADMIN, earlier, { blocked: true }, new Date(since.getTime() - 3_600_000)); // in the backup already, then allowed again
    await audit("project.server_key", ADMIN, null, { server_key_hash: NEW_KEY });

    const dry = await afterRestore({ ...o(), apply: false, since });
    expect(dry.revoked).toEqual({ runners: [`${P}:${M}`], blocked: [blocked], blockAll: [], serverKeys: [P], check: [] });
    expect((await eu.query("SELECT 1 FROM runner WHERE member_id = $1", [M])).rowCount).toBe(1); // a dry run changes nothing

    await afterRestore({ ...o(), apply: true, since });
    expect((await eu.query("SELECT 1 FROM runner WHERE project_id = $1 AND member_id = $2", [P, M])).rowCount).toBe(0);
    expect((await eu.query("SELECT allowed, has_routines FROM runner_consent WHERE project_id = $1 AND member_id = $2", [P, M])).rows[0]).toEqual({ allowed: false, has_routines: false });
    expect((await eu.query("SELECT 1 FROM secret WHERE id = $1", [ref])).rowCount).toBe(0); // the restored routine token is gone
    expect((await eu.query("SELECT id, blocked FROM connector WHERE project_id = $1 ORDER BY kind", [P])).rows).toEqual([{ id: blocked, blocked: true }, { id: earlier, blocked: false }, { id: vague, blocked: false }]);
    expect((await eu.query("SELECT server_key_hash FROM project WHERE id = $1", [P])).rows[0].server_key_hash).toBe(NEW_KEY); // the live key, not the revoked one
    expect(edge.serverKeys.has(OLD_KEY)).toBe(false);

    // the team rule set to Block all, and consent withdrawn through the agent: put back
    await eu.query("UPDATE connector SET blocked = false WHERE project_id = $1", [P]);
    await eu.query("INSERT INTO runner_consent (project_id, member_id, allowed, has_routines) VALUES ($1, $2, true, true)", [P, ADMIN]);
    await eu.query("INSERT INTO runner (project_id, member_id, adapter, status) VALUES ($1, $2, 'routine-scheduled', 'ok')", [P, ADMIN]);
    await audit("connector.rules", ADMIN, null, { policy: "block_all" });
    await audit("agent.set_runner_consent", ADMIN, null, { allowed: false });
    expect((await afterRestore({ ...o(), apply: true, since })).revoked).toMatchObject({ runners: [`${P}:${ADMIN}`], blockAll: [P], serverKeys: [], check: [] });
    expect((await eu.query("SELECT default_policy FROM connector_rules WHERE project_id = $1", [P])).rows[0].default_policy).toBe("block_all");
    expect((await eu.query("SELECT bool_and(blocked) AS all FROM connector WHERE project_id = $1", [P])).rows[0].all).toBe(true);
    expect((await eu.query("SELECT 1 FROM runner WHERE member_id = $1", [ADMIN])).rowCount).toBe(0);
  });

  it("api/restore/unrecorded-state-guessed: a row from before the log kept the new state is listed to check by hand, never applied", async () => {
    const since = new Date(Date.now() + 3_600_000), at = new Date(since.getTime() + 60_000); // after the rows above
    await eu.query("UPDATE connector SET blocked = false WHERE project_id = $1", [P]);
    await eu.query("UPDATE project SET server_key_hash = $2 WHERE id = $1", [P, NEW_KEY]);
    await eu.query("INSERT INTO runner_consent (project_id, member_id, allowed, has_routines) VALUES ($1, $2, true, true)", [P, N]);
    await eu.query("INSERT INTO runner (project_id, member_id, adapter, status) VALUES ($1, $2, 'routine-scheduled', 'ok')", [P, N]);
    await edge.putServerKey(NEW_KEY, "na_shopkey1");
    const vague = (await eu.query("SELECT id FROM connector WHERE project_id = $1 AND kind = 'own-c'", [P])).rows[0].id;
    const audit = (action: string, actor: string, target: string | null) =>
      global.query("INSERT INTO audit_log (id, at, actor_id, via, project_id, action, target) VALUES ($1, $2, $3, 'web', $4, $5, $6)", [randomUUID(), at, actor, P, action, target]);
    await audit("connector.block", ADMIN, vague); await audit("connector.rules", ADMIN, null);
    await audit("project.server_key", ADMIN, null); await audit("runner.consent", N, null);

    const r = await afterRestore({ ...o(), apply: true, since });
    expect(r.revoked).toMatchObject({ runners: [], blocked: [], blockAll: [], serverKeys: [] });
    expect(r.revoked.check.map(x => x.split(" at ")[0]).sort()).toEqual([`connector.block ${vague}`, `connector.rules ${P}`, `project.server_key ${P}`, `runner.consent ${P}:${N}`].sort());
    expect((await eu.query("SELECT bool_or(blocked) AS any FROM connector WHERE project_id = $1", [P])).rows[0].any).toBe(false);
    expect((await eu.query("SELECT server_key_hash FROM project WHERE id = $1", [P])).rows[0].server_key_hash).toBe(NEW_KEY); // never nulled on a guess
    expect(edge.serverKeys.has(NEW_KEY)).toBe(true);
    expect((await eu.query("SELECT 1 FROM runner WHERE member_id = $1", [N])).rowCount).toBe(1);
  });
});
