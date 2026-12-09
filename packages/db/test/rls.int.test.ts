/**
 * Row-level security and the service roles (BACKLOG E2.5, regional `0006_rls.sql`): a service scoped to one project
 * can't read, change or add another project's rows, sees nothing unscoped, and each role reaches only its tables.
 * The roles are taken with `-c role=…` on an owner connection, so the test needs no passwords.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate, scoped, SERVICE_ROLES } from "../src/index.ts";

const DB = `it_rls_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
const as = (role: string, max = 4) => new pg.Pool({ connectionString: url, options: `-c role=${role}`, max });
let owner: pg.Pool, api: pg.Pool, agent: pg.Pool;
const A = randomUUID(), B = randomUUID();

const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${DB}`); await c.query(`CREATE DATABASE ${DB}`); await c.end();
  await migrate(url, "regional");
  owner = new pg.Pool({ connectionString: url }); api = as("app_api"); agent = as("connector");
  for (const [id, d] of [[A, "a.io"], [B, "b.io"]]) {
    await owner.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, $2, 'UTC', 'EUR', $3)", [id, d, `na_${id.slice(0, 8)}`]);
    await owner.query("INSERT INTO memory (id, project_id, body, origin, created_by) VALUES ($1, $2, $3, 'person', $4)", [randomUUID(), id, `note of ${d}`, randomUUID()]);
  }
});
afterAll(async () => {
  await Promise.all([owner, api, agent].map(p => p?.end()));
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect(); await dropDatabase(c, DB); await c.end();
});

describe("row-level security", () => {
  it("a service scoped to one project reads only that project", async () => {
    const db = scoped(api, A);
    expect((await db.query("SELECT id FROM project")).rows.map(r => r.id)).toEqual([A]);
    expect((await db.query("SELECT body FROM memory")).rows.map(r => r.body)).toEqual(["note of a.io"]);
    // even when the query names the other project
    expect((await db.query("SELECT body FROM memory WHERE project_id = $1", [B])).rows).toEqual([]);
    expect((await scoped(agent, A).query("SELECT count(*)::int AS n FROM project WHERE id = $1", [B])).rows[0].n).toBe(0);
  });

  it("can't change or add another project's rows", async () => {
    const db = scoped(api, A);
    expect((await db.query("UPDATE project SET tz = 'Asia/Tokyo' WHERE id = $1", [B])).rowCount).toBe(0);
    expect((await db.query("DELETE FROM memory WHERE project_id = $1", [B])).rowCount).toBe(0);
    expect(await code(db.query("INSERT INTO memory (id, project_id, body, origin, created_by) VALUES ($1, $2, 'x', 'person', $3)", [randomUUID(), B, randomUUID()]))).toBe("42501");
    expect(await code(db.query("UPDATE memory SET project_id = $1 WHERE project_id = $2", [B, A]))).toBe("42501"); // can't move a row out
    expect((await owner.query("SELECT tz FROM project WHERE id = $1", [B])).rows[0].tz).toBe("UTC");
  });

  it("unscoped, a service sees nothing", async () => {
    expect((await api.query("SELECT count(*)::int AS n FROM project")).rows[0].n).toBe(0);
    expect((await agent.query("SELECT count(*)::int AS n FROM memory")).rows[0].n).toBe(0);
  });

  it("the scope ends with its transaction: a pooled connection doesn't carry it on", async () => {
    const one = as("app_api", 1);
    try {
      expect((await scoped(one, A).query("SELECT count(*)::int AS n FROM project")).rows[0].n).toBe(1);
      expect((await one.query("SELECT count(*)::int AS n FROM project")).rows[0].n).toBe(0);
      expect((await scoped(one, [A, B]).query("SELECT count(*)::int AS n FROM project")).rows[0].n).toBe(2);
      // a failed transaction rolls back and the connection is still usable
      await expect(scoped(one, A).tx(async db => { await db.query("UPDATE project SET tz = 'Asia/Tokyo' WHERE id = $1", [A]); throw new Error("stop"); })).rejects.toThrow("stop");
      expect((await scoped(one, A).query("SELECT tz FROM project")).rows[0].tz).toBe("UTC");
    } finally { await one.end(); }
  });

  it("refuses a scope that isn't a project id", () => {
    expect(() => scoped(api, "1}'); DROP TABLE project; --")).toThrow(/not a project id/);
  });

  it("the edge's tag key lookup answers the App API only, with the id and domain", async () => {
    expect((await api.query("SELECT id, domain FROM project_by_key($1)", [`na_${B.slice(0, 8)}`])).rows).toEqual([{ id: B, domain: "b.io" }]);
    expect(await code(agent.query("SELECT * FROM project_by_key($1)", [`na_${B.slice(0, 8)}`]))).toBe("42501");
  });

  it("the cross-project jobs see every project", async () => {
    const r = as("retention", 1);
    try { expect((await r.query("SELECT count(*)::int AS n FROM project")).rows[0].n).toBe(2); } finally { await r.end(); }
  });
});

describe("each role reaches only its tables", () => {
  it("every table with a project_id has row-level security, and the retention role can read and delete it", async () => {
    const tables = (await owner.query<{ table_name: string; rls: boolean; policies: number; sel: boolean; del: boolean }>(
      `SELECT c.table_name, k.relrowsecurity AS rls,
              (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = k.oid) AS policies,
              has_table_privilege('retention', k.oid, 'SELECT') AS sel, has_table_privilege('retention', k.oid, 'DELETE') AS del
       FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
       JOIN pg_class k ON k.relname = c.table_name AND k.relnamespace = 'public'::regnamespace
       WHERE c.table_schema = 'public' AND c.column_name = 'project_id' AND t.table_type = 'BASE TABLE' ORDER BY 1`)).rows;
    expect(tables.length).toBeGreaterThan(20);
    for (const t of tables) {
      expect({ t: t.table_name, rls: t.rls, scoped: t.policies >= 2 }).toEqual({ t: t.table_name, rls: true, scoped: true }); // secret has a third: connector tokens only
      if (t.table_name !== "deletion_ledger") expect({ t: t.table_name, sel: t.sel, del: t.del }).toEqual({ t: t.table_name, sel: true, del: true });
    }
  });

  it("the agent's role writes what the tools write, and nothing else", async () => {
    const db = scoped(agent, A);
    expect(await code(db.query("UPDATE project SET tz = 'Asia/Tokyo'"))).toBe("42501");               // no settings
    expect((await db.query("SELECT kind FROM secret WHERE kind <> 'connector_token'")).rowCount).toBe(0);  // a connector's sign-in only, for call_connector
    expect(await code(db.query("DELETE FROM mcp_call_log"))).toBe("42501");                           // its log is insert-only
    expect(await code(db.query("UPDATE project_instructions SET body = 'x'"))).toBe("42501");         // a person's text
    expect(await code(db.query("INSERT INTO mcp_call_log (id, project_id, member_id, tool, result) VALUES ($1, $2, $3, 'get_context', 'ok')", [randomUUID(), A, randomUUID()]))).toBe("ok");
    expect(await code(db.query("INSERT INTO memory (id, project_id, body, origin, created_by) VALUES ($1, $2, 'from the agent', 'agent', $3)", [randomUUID(), A, randomUUID()]))).toBe("ok");
  });

  it("setup_seen: the agent's role reads it and can't write it; the App API writes it, scoped to its project", async () => {
    const row = "INSERT INTO setup_seen (project_id, host, source) VALUES ($1, 'a.io', 'browser')";
    expect(await code(scoped(agent, A).query(row, [A]))).toBe("42501");
    expect(await code(scoped(api, A).query(row, [A]))).toBe("ok");
    expect(await code(scoped(api, A).query(row, [B]))).toBe("42501");                                  // another project's row
    expect((await scoped(agent, A).query("SELECT host, kinds FROM setup_seen")).rows).toEqual([{ host: "a.io", kinds: [] }]);
    expect((await scoped(agent, B).query("SELECT host FROM setup_seen")).rows).toEqual([]);
    expect(await code(scoped(api, A).query("INSERT INTO setup_seen (project_id, host, source) VALUES ($1, 'x', 'other')", [A]))).toBe("23514");
    expect((await scoped(api, A).query("DELETE FROM setup_seen")).rowCount).toBe(1);
  });

  it("project_app: scoped to its project; the agent's role reads it, the App API writes it, and 'app' is a setup_seen source", async () => {
    const row = "INSERT INTO project_app (id, project_id, platform, app_id) VALUES ($1, $2, 'ios', 'com.example.shop')";
    expect(await code(scoped(agent, A).query(row, [randomUUID(), A]))).toBe("42501");
    expect(await code(scoped(api, A).query(row, [randomUUID(), A]))).toBe("ok");
    expect(await code(scoped(api, A).query(row, [randomUUID(), A]))).toBe("23505");                    // one app once per project
    expect(await code(scoped(api, A).query(row, [randomUUID(), B]))).toBe("42501");                    // another project's row
    expect(await code(scoped(api, A).query("INSERT INTO project_app (id, project_id, platform, app_id) VALUES ($1, $2, 'web', 'x')", [randomUUID(), A]))).toBe("23514");
    expect((await scoped(agent, A).query("SELECT platform, app_id, verified_at FROM project_app")).rows).toEqual([{ platform: "ios", app_id: "com.example.shop", verified_at: null }]);
    expect((await scoped(agent, B).query("SELECT app_id FROM project_app")).rows).toEqual([]);
    expect(await code(scoped(api, A).query("INSERT INTO setup_seen (project_id, host, source) VALUES ($1, 'ios.com.example.shop', 'app')", [A]))).toBe("ok");
    expect((await scoped(api, A).query("DELETE FROM project_app")).rowCount).toBe(1);
    await scoped(api, A).query("DELETE FROM setup_seen");
  });

  it("dev_signal and release_marker: scoped to their project; the agent's role reads, the App API writes", async () => {
    const sig = "INSERT INTO dev_signal (project_id, host, path, kind, text) VALUES ($1, 'localhost', '/', 'error', 'boom')";
    const mark = "INSERT INTO release_marker (id, project_id, at) VALUES ($1, $2, now())";
    expect(await code(scoped(agent, A).query(sig, [A]))).toBe("42501");
    expect(await code(scoped(api, A).query(sig, [A]))).toBe("ok");
    expect(await code(scoped(api, A).query(sig, [B]))).toBe("42501");
    expect(await code(scoped(api, A).query("INSERT INTO dev_signal (project_id, host, path, kind, text) VALUES ($1, 'localhost', '/', 'rage', 'x')", [A]))).toBe("23514");
    expect(await code(scoped(agent, A).query(mark, [randomUUID(), A]))).toBe("42501");
    expect(await code(scoped(api, A).query(mark, [randomUUID(), A]))).toBe("ok");
    expect(await code(scoped(api, A).query(mark, [randomUUID(), B]))).toBe("42501");
    expect((await scoped(agent, A).query("SELECT text FROM dev_signal")).rows).toEqual([{ text: "boom" }]);
    expect((await scoped(agent, B).query("SELECT text FROM dev_signal")).rows).toEqual([]);
    expect((await scoped(agent, A).query("SELECT id FROM release_marker")).rowCount).toBe(1);
    expect((await scoped(agent, B).query("SELECT id FROM release_marker")).rowCount).toBe(0);
    expect((await scoped(api, A).query("DELETE FROM dev_signal")).rowCount).toBe(1);
  });

  it("a project may have a name and no domain yet", async () => {
    const id = randomUUID();
    await owner.query("INSERT INTO project (id, name, tz, currency, pixel_key) VALUES ($1, 'my app', 'UTC', 'EUR', $2)", [id, `na_${id.slice(0, 8)}`]);
    expect((await owner.query("SELECT domain, live_at FROM project WHERE id = $1", [id])).rows).toEqual([{ domain: null, live_at: null }]);
  });

  it("the App API can't read a sealed value; the scheduler can't touch memory; sync can't read memory", async () => {
    expect(await code(scoped(api, A).query("SELECT sealed FROM secret"))).toBe("42501");
    const s = as("scheduler", 1), y = as("sync", 1);
    try {
      expect(await code(s.query("SELECT * FROM memory"))).toBe("42501");
      expect(await code(scoped(y, A).query("SELECT * FROM memory"))).toBe("42501");
      expect(await code(scoped(y, A).query("UPDATE source SET secret_ref = 'x'"))).toBe("42501");
    } finally { await s.end(); await y.end(); }
  });

  it("the agent's and the screens' roles have a statement timeout", async () => {
    const r = (await owner.query<{ rolname: string; rolconfig: string[] }>("SELECT rolname, rolconfig FROM pg_roles WHERE rolname = ANY($1)", [[...SERVICE_ROLES]])).rows;
    const conf = Object.fromEntries(r.map(x => [x.rolname, x.rolconfig ?? []]));
    expect(conf.connector).toContain("statement_timeout=10s");
    expect(conf.app_api).toContain("statement_timeout=15s");
    expect(conf.capture).toContain("statement_timeout=5s");
  });
});
