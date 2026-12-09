import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate, migrationFiles } from "../src/index.ts";

const name = (layer: string) => `it_${layer}_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const admin = STACK.postgres;
const urlOf = (db: string) => admin.replace(/\/[^/]+$/, `/${db}`);

async function fresh(db: string) {
  const c = new pg.Client({ connectionString: admin }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${db}`); await c.query(`CREATE DATABASE ${db}`); await c.end();
}
const made: string[] = [];
afterAll(async () => { const c = new pg.Client({ connectionString: admin }); await c.connect(); for (const db of made) await dropDatabase(c, db); await c.end(); });

describe.each(["global", "regional"] as const)("%s migrations", layer => {
  it("apply to an empty database, once", async () => {
    const db = name(layer); made.push(db); await fresh(db);
    expect(await migrate(urlOf(db), layer)).toEqual(migrationFiles(layer).map(f => f.name));
    expect(await migrate(urlOf(db), layer)).toEqual([]);
    const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect();
    const n = Number((await c.query("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].count);
    await c.end();
    expect(n).toBe(layer === "global" ? 38 : 48); // with schema_migrations (regional: rollup_pass, 0041; global: edge_kv, 0034; global: project_meter, 0033; global: billing_account, project_plan and billing_event, 0031; regional: project_usage, 0040; regional: weekly_email_choice and weekly_email_sent, 0039; global: shopify_link_code, shopify_shop and shopify_shop_project, 0026; regional: project_goal, 0035; global: steering_approval, 0021; seven steering tables, 0020; project_app, regional 0029; dev_signal and release_marker, regional 0028; setup_seen, regional 0027; global: agent_key, 0012; erasure, 0014; invite_sent, 0016; waitlist dropped, 0017)
  });
});

describe("regional 0027 (agent setup)", () => {
  it("backfills live_at from the main domain, else the first verified extra domain, else the server key", async () => {
    const db = `${name("regional")}_live`; made.push(db); await fresh(db);
    const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect();
    try {
      // the database as production has it before 0027: every earlier file applied and recorded
      await c.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, hash text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
      for (const f of migrationFiles("regional").filter(f => f.name < "0027")) {
        await c.query(f.sql);
        await c.query("INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)", [f.name, f.hash]);
      }
      const p = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;
      const add = (n: number, verified: string | null = null, serverKey: string | null = null) =>
        c.query("INSERT INTO project (id, domain, tz, currency, pixel_key, verified_at, server_key_at) VALUES ($1, $2, 'UTC', 'EUR', $3, $4, $5)",
          [p(n), `p${n}.example`, `k${n}`, verified, serverKey]);
      await add(1, "2026-01-01Z");                                  // main domain verified
      await add(2);                                                 // main pending, two extra domains verified
      await c.query("INSERT INTO project_domain (id, project_id, domain, verified_at) VALUES ($1, $2, 'b.example', '2026-03-01Z'), ($3, $2, 'a.example', '2026-02-01Z'), ($4, $2, 'c.example', NULL)",
        [p(5), p(2), p(6), p(7)]);
      await add(3, null, "2026-04-01Z");                            // no domain verified, a server key made
      await add(4);                                                 // nothing yet
    } finally { await c.end(); }
    expect(await migrate(urlOf(db), "regional")).toContain("0027_agent_setup.sql");
    const r = new pg.Client({ connectionString: urlOf(db) }); await r.connect();
    const rows = (await r.query<{ pixel_key: string; live_at: Date | null }>("SELECT pixel_key, live_at FROM project ORDER BY pixel_key")).rows;
    await r.end();
    expect(rows.map(x => [x.pixel_key, x.live_at?.toISOString() ?? null])).toEqual([
      ["k1", "2026-01-01T00:00:00.000Z"],
      ["k2", "2026-02-01T00:00:00.000Z"],
      ["k3", "2026-04-01T00:00:00.000Z"],
      ["k4", null],
    ]);
  });
});

describe("regional 0030 (history import state)", () => {
  it("marks connected GA4 and Search Console sources pending, leaves the rest, and lets sync write the state", async () => {
    const db = `${name("regional")}_hist`; made.push(db); await fresh(db);
    const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect();
    const id = (n: number) => `00000000-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;
    try {
      await c.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, hash text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
      for (const f of migrationFiles("regional").filter(f => f.name < "0030")) {
        await c.query(f.sql);
        await c.query("INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)", [f.name, f.hash]);
      }
      await c.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, 'h.example', 'UTC', 'EUR', 'kh')", [id(1)]);
      const add = (n: number, kind: string, status: string) => c.query(
        "INSERT INTO source (id, project_id, kind, account_id, status, connected_by) VALUES ($1, $2, $3, $4, $5, $6)", [id(n), id(1), kind, `${kind}${n}`, status, id(99)]);
      await add(2, "ga4", "connected"); await add(3, "gsc", "choose"); await add(4, "ga4", "disconnected"); await add(5, "stripe", "connected");
    } finally { await c.end(); }
    expect(await migrate(urlOf(db), "regional")).toContain("0030_source_history.sql");
    const r = new pg.Client({ connectionString: urlOf(db) }); await r.connect();
    try {
      const rows = (await r.query<{ id: string; history_status: string | null }>("SELECT id, history_status FROM source ORDER BY id")).rows;
      expect(rows.map(x => x.history_status)).toEqual(["pending", "pending", null, null]);
      await expect(r.query("UPDATE source SET history_status = 'bogus' WHERE id = $1", [id(2)])).rejects.toThrow(/history_status_check/);
      // column grants: `sync` writes the state (not the rest of the row); `scheduler` reads when it is due
      const can = async (role: string, priv: string, cols: string[]) => {
        for (const col of cols) if (!(await r.query<{ ok: boolean }>("SELECT has_column_privilege($1, 'source', $2, $3) AS ok", [role, col, priv])).rows[0]!.ok) return false;
        return true;
      };
      const cols = ["history_target", "history_reached", "history_status", "history_error", "history_next_at", "history_choice"];
      expect(await can("sync", "UPDATE", cols)).toBe(true);
      expect(await can("scheduler", "SELECT", ["history_status", "history_next_at"])).toBe(true);
      expect(await can("scheduler", "SELECT", ["history_target"])).toBe(false);
      expect(await can("sync", "UPDATE", ["kind"])).toBe(false);
      // 0031: a second connection of a kind is `skipped`; a step too big for a month goes by `week` or `day` (`history_span`)
      await r.query("UPDATE source SET history_status = 'skipped', history_span = 'week' WHERE id = $1", [id(2)]);
      await expect(r.query("UPDATE source SET history_span = 'year' WHERE id = $1", [id(2)])).rejects.toThrow(/history_span_check/);
      expect(await can("sync", "UPDATE", ["history_span"])).toBe(true);
    } finally { await r.end(); }
  });
});

describe("global 0026 (session hash)", () => {
  it("keeps only the SHA-256 of each session id, converting live sessions in place, and refuses an id in clear", async () => {
    const db = `${name("global")}_sess`; made.push(db); await fresh(db);
    const c = new pg.Client({ connectionString: urlOf(db) }); await c.connect();
    const member = "00000000-0000-7000-8000-000000000001", sid = "0192f0c4-5b7a-4c1e-9f3d-2a6b8c4d1e7f";
    try {
      await c.query("CREATE TABLE schema_migrations (name text PRIMARY KEY, hash text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
      for (const f of migrationFiles("global").filter(f => f.name < "0026")) {
        await c.query(f.sql);
        await c.query("INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)", [f.name, f.hash]);
      }
      await c.query("INSERT INTO member (id, email) VALUES ($1, 'ann@example.com')", [member]);
      await c.query("INSERT INTO auth_session (id, member_id, expires_at) VALUES ($1, $2, now() + interval '1 day')", [sid, member]);
    } finally { await c.end(); }
    expect(await migrate(urlOf(db), "global")).toContain("0026_session_hash.sql");
    const r = new pg.Client({ connectionString: urlOf(db) }); await r.connect();
    try {
      const hash = createHash("sha256").update(sid).digest("hex");
      expect((await r.query("SELECT id_hash, member_id FROM auth_session")).rows).toEqual([{ id_hash: hash, member_id: member }]);
      await expect(r.query("INSERT INTO auth_session (id_hash, member_id, expires_at) VALUES ($1, $2, now())", [randomUUID(), member])).rejects.toThrow(/auth_session_id_hash_check/);
    } finally { await r.end(); }
  });
});
