/**
 * Row-level security on the global layer (global `0027_global_rls.sql`, security review 2026-11-30). The global layer
 * is who people are and what they may do: most of its reads find a row by a secret before anyone is known (a session,
 * a token, an invite), so a per-request scope can't guard them; grants do. Where a scope does fit, the regional pattern
 * holds: a service sees its scope only, and nothing unscoped. project_role and the steering tables (global 0029) are
 * read across members on purpose only through their security-definer lookups. The database here is migrated as the
 * next release will have it (migrations/next turns 0029's policies on). The roles are taken with `-c role=…` on an
 * owner connection, so the test needs no passwords.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { asMember, asTeammate, migrate, migrationFiles, scoped, type Db } from "../src/index.ts";

/**
 * Every global table without row-level security, and why. A new table goes in here (with its reason) or gets policies:
 * the first test fails until it does one or the other.
 */
const WITHOUT_RLS: Record<string, string> = {
  member: "found by email or login before anyone is signed in; teammates' names and emails show on project screens",
  member_login: "found by provider and subject (or email) to sign someone in: the lookup that says who they are",
  auth_session: "found by the hash of the cookie, which is what says who is signed in; only the hash is kept (0026)",
  signin_link: "found by the hash of the emailed link before anyone is signed in; counted per mailbox across members",
  provider_signin: "found by the hash of the state when the provider sends the browser back, before anyone is signed in",
  project_registry: "every project's region and name, read across projects to route and list them",
  invite: "found by the hash of the invite link before the invitee is a member",
  invite_sent: "rate limits counted per mailbox across senders",
  oauth_client: "the agents' OAuth clients: no member or project",
  oauth_request: "found by id before the member signs in to the agent's OAuth request",
  oauth_code: "found by the hash of the code the agent sends back",
  oauth_token: "found by the hash of the token every agent call carries; revoked across members by the Security screen",
  agent_key: "found by the hash of the key every agent call carries; revoked across members by the Security screen",
  skills_link: "found by the hash of the plugin's address when git reads it",
  member_client: "the agents' clients per member, read across members by the admin funnel",
  mcp_client: "our client registrations at connectors' authorization servers: no member or project",
  audit_log: "insert-only for the services (0005), read by support as the owner",
  steering_rule_since: "when each rule was deployed: no member or project",
  schema_migrations: "the migration runner's own record",
  shopify_link_code: "found by the hash of the one-time code the app's page in Shopify admin hands back, signed in by Shopify, not by us (0028)",
  shopify_shop: "found by the shop a Shopify session token or webhook names, before any member is known (0028)",
  shopify_shop_project: "found by the shop a Shopify webhook names, to reach every project it was linked to (0028)",
  billing_event: "the payment provider's webhook event ids, found before any member or project is known; no member or project (0031)",
  edge_kv: "the self-host's capture key list, read by key before any project is known; only the capture role reaches it",
};

const DB = `it_grls_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 20)}`.toLowerCase();
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
const as = (role: string) => new pg.Pool({ connectionString: url, options: `-c role=${role}`, max: 3 });
let owner: pg.Pool, api: pg.Pool, agent: pg.Pool, worker: pg.Pool;
const A = randomUUID(), B = randomUUID(), P = randomUUID(), Q = randomUUID();
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${DB}`); await c.query(`CREATE DATABASE ${DB}`); await c.end();
  await migrate(url, "global", { next: true }); // as the next release will have it (migrations/next)
  owner = new pg.Pool({ connectionString: url }); api = as("app_api"); agent = as("connector"); worker = as("scheduler");
  await owner.query("INSERT INTO member (id, email) VALUES ($1, 'a@x.io'), ($2, 'b@x.io')", [A, B]);
  await owner.query("INSERT INTO project_registry (project_id, region, domain) VALUES ($1, 'eu', 'p.io'), ($2, 'eu', 'q.io')", [P, Q]);
});
afterAll(async () => {
  await Promise.all([owner, api, agent, worker].map(p => p?.end()));
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect(); await dropDatabase(c, DB); await c.end();
});

describe("the global layer's row-level security", () => {
  it("every table has row-level security with policies, or is named with the reason it has none", async () => {
    const tables = (await owner.query<{ name: string; rls: boolean; policies: number }>(
      `SELECT c.relname AS name, c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`)).rows;
    expect(tables.length).toBeGreaterThan(25);
    for (const t of tables) {
      if (t.name in WITHOUT_RLS) expect({ t: t.name, rls: t.rls }).toEqual({ t: t.name, rls: false });
      else expect({ t: t.name, rls: t.rls, policies: t.policies > 0 }).toEqual({ t: t.name, rls: true, policies: true });
    }
    expect(Object.keys(WITHOUT_RLS).filter(n => !tables.some(t => t.name === n))).toEqual([]); // no reason left for a table that's gone
  });
});

describe("sign-ins under way to a connector or a source: each member's own", () => {
  const add = (table: string, id: string, member: string, age = "0 minutes") => table === "connector_signin"
    ? `INSERT INTO connector_signin (state_hash, project_id, connector_id, member_id, server, auth_server, client_id, verifier, created_at) VALUES ('${id}', '${P}', '${randomUUID()}', '${member}', 's', 'as', 'c', 'v', now() - interval '${age}')`
    : `INSERT INTO source_signin (state_hash, project_id, kind, member_id, created_at) VALUES ('${id}', '${P}', 'ga4', '${member}', now() - interval '${age}')`;

  for (const table of ["connector_signin", "source_signin"]) {
    it(`${table}: the App API as one member makes, sees and finishes only that member's`, async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      expect(await code(asMember(api, A).query(add(table, a, A)))).toBe("ok");
      expect(await code(asMember(api, A).query(add(table, b, B)))).toBe("42501");        // not as someone else
      await owner.query(add(table, b, B));
      expect((await asMember(api, A).query(`SELECT state_hash FROM ${table}`)).rows).toEqual([{ state_hash: a }]);
      expect((await api.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(0); // unscoped: nothing
      // another member's browser can't finish (or burn) it
      expect((await asMember(api, A).query(`DELETE FROM ${table} WHERE state_hash = $1 RETURNING member_id`, [b])).rows).toEqual([]);
      expect((await asMember(api, B).query(`DELETE FROM ${table} WHERE state_hash = $1 RETURNING member_id`, [b])).rows).toEqual([{ member_id: B }]);
      expect((await asMember(api, A).query(`DELETE FROM ${table} WHERE state_hash = $1 RETURNING member_id`, [a])).rows).toEqual([{ member_id: A }]);
    });

    it(`${table}: anyone's purge takes the ones more than ten minutes old`, async () => {
      const [old, fresh] = [randomUUID(), randomUUID()];
      await owner.query(add(table, old, B, "11 minutes"));
      await owner.query(add(table, fresh, B));
      await asMember(api, A).query(`DELETE FROM ${table} WHERE created_at < now() - interval '10 minutes'`);
      expect((await owner.query(`SELECT state_hash FROM ${table} WHERE state_hash = ANY($1)`, [[old, fresh]])).rows).toEqual([{ state_hash: fresh }]);
      await owner.query(`DELETE FROM ${table}`);
    });
  }
});

describe("erasures on the global layer: each project's own", () => {
  it("a service records an erasure only for the project it is scoped to", async () => {
    const row = "INSERT INTO erasure (project_id, person_id) VALUES ($1, $2) ON CONFLICT DO NOTHING";
    expect(await code(scoped(agent, P).query(row, [P, randomUUID()]))).toBe("ok");
    expect(await code(scoped(api, P).query(row, [P, randomUUID()]))).toBe("ok");
    expect(await code(scoped(agent, P).query(row, [Q, randomUUID()]))).toBe("42501");
    expect(await code(agent.query(row, [P, randomUUID()]))).toBe("42501");               // unscoped: nothing
  });
});

describe("grants on the tables without row-level security", () => {
  it("no service may change a session or a login in place", async () => {
    const can = async (role: string, table: string, priv: string) => (await owner.query("SELECT has_table_privilege($1, $2, $3) AS ok", [role, table, priv])).rows[0].ok;
    for (const role of ["app_api", "connector"]) for (const table of ["auth_session", "member_login"]) expect({ role, table, update: await can(role, table, "UPDATE") }).toEqual({ role, table, update: false });
    expect(await can("app_api", "connector_signin", "UPDATE")).toBe(false);
  });
});

/** The tables 0029 prepared policies for; 0030 turns row-level security on for them (rollout step 2, 2026-11-30). */
const STEERED = ["project_role", "connection_call", "steering_event", "connection_client", "incident", "connection_freeze", "steering_approval", "steering_rule_state"];
type Reads = Pick<Db, "query">;

describe("rollout step 2: the shipped migrations turn row-level security on (global 0030)", () => {
  it("every steered table has row-level security turned on by a migration the deploy applies", () => {
    const sql = migrationFiles("global").map(f => f.sql).join("\n");
    for (const t of STEERED) expect({ t, on: new RegExp(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`).test(sql) }).toEqual({ t, on: true });
  });
});

describe("project_role: a member's own rows, and the teams of the projects in scope", () => {
  const C = randomUUID();
  beforeAll(async () => {
    await owner.query("INSERT INTO member (id, email) VALUES ($1, 'c@x.io')", [C]);
    // A owns P; B is an admin on P and owns Q; C is a member on P
    await owner.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($4, $3, 'owner'), ($1, $5, 'member')", [P, A, B, Q, C]);
  });
  const name = (m: string) => m === A ? "A" : m === B ? "B" : "C";
  const rows = async (db: Reads) => (await db.query<{ project_id: string; member_id: string }>("SELECT project_id, member_id FROM project_role")).rows
    .map(r => `${r.project_id === P ? "P" : "Q"}:${name(r.member_id)}`).sort();

  it("as one member: their own roles only; as a teammate: everyone on their projects; unscoped: nothing", async () => {
    expect(await rows(asMember(api, A))).toEqual(["P:A"]);
    expect(await rows(asMember(agent, B))).toEqual(["P:B", "Q:B"]);
    expect(await rows(asTeammate(api, A))).toEqual(["P:A", "P:B", "P:C"]);          // not B's role on Q
    expect(await rows(asTeammate(api, B))).toEqual(["P:A", "P:B", "P:C", "Q:B"]);
    expect(await rows(scoped(worker, Q))).toEqual(["Q:B"]);
    for (const p of [api, agent, worker]) expect(await rows(p)).toEqual([]);
  });

  it("is written only for a project in scope: never another project's people", async () => {
    expect(await code(asMember(api, A).query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [Q, A]))).toBe("42501");
    expect(await code(api.query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [Q, A]))).toBe("42501");
    expect((await asTeammate(api, A).query("UPDATE project_role SET role = 'member' WHERE project_id = $1 AND member_id = $2", [Q, B])).rowCount).toBe(0);
    expect((await scoped(api, P).query("DELETE FROM project_role WHERE project_id = $1", [Q])).rowCount).toBe(0);
    expect(await code(scoped(api, Q).query("INSERT INTO project_role (project_id, member_id, role) VALUES ($1, $2, 'member')", [Q, A]))).toBe("ok");
    expect((await scoped(api, Q).query("DELETE FROM project_role WHERE project_id = $1 AND member_id = $2", [Q, A])).rowCount).toBe(1);
    // one's own role reads as that member, but changes only in the project's scope
    expect(await code(asMember(api, C).query("UPDATE project_role SET role = 'admin' WHERE member_id = $1", [C]))).toBe("42501");
  });
});

describe("the steering tables: a connection's rows are its member's; the Security screen reads its projects'", () => {
  const conn = (m: string) => ({ kind: "agent_key", id: m === A ? "00000000-0000-4000-8000-00000000000a" : "00000000-0000-4000-8000-00000000000b" });
  const iA = randomUUID(), iB = randomUUID(), aA = randomUUID(), aB = randomUUID();
  beforeAll(async () => {
    for (const [m, project, i, a] of [[A, P, iA, aA], [B, Q, iB, aB]] as const) {
      const c = conn(m);
      await owner.query("INSERT INTO connection_call (id, connection_kind, connection_id, member_id, project_id, tool, result) VALUES ($1, $2, $3, $4, $5, 'query', 'ok')", [randomUUID(), c.kind, c.id, m, project]);
      await owner.query("INSERT INTO steering_event (id, connection_kind, connection_id, member_id, project_id, tool, violation, lane, enforced) VALUES ($1, $2, $3, $4, $5, 'query', 'REPEAT_LOOP', 'yellow', true)", [randomUUID(), c.kind, c.id, m, project]);
      await owner.query("INSERT INTO connection_client (connection_kind, connection_id, member_id, client) VALUES ($1, $2, $3, $4)", [c.kind, c.id, m, `client-${m === A ? "a" : "b"}`]);
      await owner.query("INSERT INTO incident (id, connection_kind, connection_id, member_id, violation, projects, snapshot, hash) VALUES ($1, $2, $3, $4, 'REPEAT_LOOP', $5, '[]', $6)", [i, c.kind, c.id, m, [project], `h-${i}`]);
      await owner.query("INSERT INTO connection_freeze (connection_kind, connection_id, member_id, incident_id) VALUES ($1, $2, $3, $4)", [c.kind, c.id, m, i]);
      await owner.query("INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, expires_at) VALUES ($1, $2, $3, $4, $5, 'TAINTED_EGRESS', 'call_connector', now() + interval '30 minutes')", [a, c.kind, c.id, m, project]);
      await owner.query("INSERT INTO steering_rule_state (project_id, rule, state) VALUES ($1, 'REPEAT_LOOP', 'off')", [project]);
    }
  });
  const members = async (db: Reads, table: string) => (await db.query<{ member_id: string }>(`SELECT member_id FROM ${table}`)).rows.map(r => r.member_id === A ? "A" : "B").sort();

  for (const table of ["connection_call", "steering_event", "connection_client", "incident", "connection_freeze", "steering_approval"]) {
    it(`${table}: the MCP server as one member sees only that member's; unscoped, nothing`, async () => {
      expect(await members(asMember(agent, A), table)).toEqual(["A"]);
      expect(await members(asMember(agent, B), table)).toEqual(["B"]);
      expect(await members(agent, table)).toEqual([]);
      expect(await members(api, table)).toEqual([]);
    });
  }

  it("the MCP server writes a connection's rows only as their member", async () => {
    const c = conn(A);
    const call = (m: string) => `INSERT INTO connection_call (id, connection_kind, connection_id, member_id, tool, result) VALUES ('${randomUUID()}', '${c.kind}', '${c.id}', '${m}', 'query', 'ok')`;
    expect(await code(asMember(agent, A).query(call(A)))).toBe("ok");
    expect(await code(asMember(agent, A).query(call(B)))).toBe("42501");
    expect(await code(agent.query(call(A)))).toBe("42501");
    expect(await code(asMember(agent, A).query("INSERT INTO incident (id, connection_kind, connection_id, member_id, violation, projects, snapshot, hash) VALUES ($1, 'agent_key', $2, $3, 'REPEAT_LOOP', '{}', '[]', 'x')", [randomUUID(), c.id, B]))).toBe("42501");
  });

  it("the Security screen: incidents, freezes and requests on the member's projects, and their own", async () => {
    // A is on P only, so B's agent's incident on Q isn't theirs to see; B is on P and Q
    expect(await members(asTeammate(api, A), "incident")).toEqual(["A"]);
    expect(await members(asTeammate(api, B), "incident")).toEqual(["A", "B"]);
    expect(await members(asTeammate(api, A), "connection_freeze")).toEqual(["A"]);
    expect(await members(asTeammate(api, B), "connection_freeze")).toEqual(["A", "B"]);
    expect(await members(asTeammate(api, A), "steering_approval")).toEqual(["A"]);
    expect(await members(asTeammate(api, B), "steering_approval")).toEqual(["A", "B"]);
    // a teammate's agent's client shows on its request; calls and events stay their member's
    expect(await members(asTeammate(api, B), "connection_client")).toEqual(["A", "B"]);
    expect(await members(asTeammate(api, B), "connection_call")).toEqual(["B"]);
    expect(await members(asTeammate(api, B), "steering_event")).toEqual(["B"]);
    // an admin of P closes A's incident and answers its request; nothing out of scope moves
    expect((await asTeammate(api, B).query("UPDATE incident SET closed_at = now() WHERE id = $1", [iA])).rowCount).toBe(1);
    expect((await asTeammate(api, A).query("UPDATE incident SET closed_at = now() WHERE id = $1", [iB])).rowCount).toBe(0);
    expect((await asTeammate(api, A).query("UPDATE connection_freeze SET released_at = now() WHERE incident_id = $1", [iB])).rowCount).toBe(0);
    expect((await asTeammate(api, A).query("UPDATE steering_approval SET answered_at = now() WHERE id = $1", [aB])).rowCount).toBe(0);
    expect((await asTeammate(api, B).query("UPDATE steering_approval SET answered_at = now() WHERE id = $1", [aA])).rowCount).toBe(1);
  });

  it("steering_rule_state: a project's switches, for the projects in scope only", async () => {
    const rules = async (db: Reads) => (await db.query<{ project_id: string }>("SELECT project_id FROM steering_rule_state")).rows.map(r => r.project_id === P ? "P" : "Q").sort();
    expect(await rules(scoped(agent, P))).toEqual(["P"]);
    expect(await rules(asTeammate(api, B))).toEqual(["P", "Q"]);
    expect(await rules(agent)).toEqual([]);
    expect(await code(scoped(api, P).query("INSERT INTO steering_rule_state (project_id, rule, state) VALUES ($1, 'PEOPLE_SWEEP', 'off')", [Q]))).toBe("42501");
  });

  it("the worker: every request (to email it), the client of a connection that asked, and no call or event", async () => {
    expect(await members(worker, "steering_approval")).toEqual(["A", "B"]);
    expect(await members(worker, "connection_client")).toEqual(["A", "B"]);
    await owner.query("INSERT INTO connection_client (connection_kind, connection_id, member_id, client) VALUES ('dev', $1, $2, 'never-asked')", [randomUUID(), A]);
    expect((await worker.query("SELECT 1 FROM connection_client WHERE client = 'never-asked'")).rowCount).toBe(0);
    expect(await code(worker.query("SELECT 1 FROM connection_call"))).toBe("42501"); // it purges through na_purge_steering()
    expect(await code(worker.query("SELECT 1 FROM steering_event"))).toBe("42501");
  });
});

describe("the security-definer lookups: one question each, across members on purpose", () => {
  const FUNCTIONS: Record<string, string[]> = {
    "na_role_of(uuid,uuid)": ["app_api", "connector", "scheduler"],
    "na_other_admin(uuid[],uuid)": ["app_api", "connector"],
    "na_project_admins(uuid)": ["scheduler"],
    "na_incident_head()": ["app_api", "connector"],
    "na_purge_steering()": ["scheduler"],
  };

  it("each runs as its owner with a fixed search_path, and only the services that ask it may call it", async () => {
    for (const [fn, roles] of Object.entries(FUNCTIONS)) {
      const f = (await owner.query<{ definer: boolean; config: string[] | null }>("SELECT prosecdef AS definer, proconfig AS config FROM pg_proc WHERE oid = $1::regprocedure", [fn])).rows[0];
      expect({ fn, definer: f?.definer, config: f?.config }).toEqual({ fn, definer: true, config: ["search_path=pg_catalog, public, pg_temp"] });
      for (const role of ["public", "app_api", "connector", "scheduler"]) {
        const ok = (await owner.query<{ ok: boolean }>("SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok", [role, fn])).rows[0]!.ok;
        expect({ fn, role, ok }).toEqual({ fn, role, ok: roles.includes(role) });
      }
    }
  });

  it("na_role_of: one member's role on one project, or null", async () => {
    const role = async (p: string, m: string) => (await worker.query<{ r: string | null }>("SELECT na_role_of($1, $2) AS r", [p, m])).rows[0]!.r;
    expect(await role(P, A)).toBe("owner");
    expect(await role(Q, B)).toBe("owner");
    expect(await role(Q, A)).toBeNull();
  });

  it("na_other_admin: whether an owner or admin other than this member is on any of these projects", async () => {
    const other = async (ps: string[], m: string) => (await agent.query<{ x: boolean }>("SELECT na_other_admin($1, $2) AS x", [ps, m])).rows[0]!.x;
    expect(await other([P], A)).toBe(true);    // B is an admin on P
    expect(await other([Q], B)).toBe(false);   // B is alone on Q
    expect(await other([P, Q], B)).toBe(true); // A owns P
    expect(await other([], A)).toBe(false);
  });

  it("na_project_admins: the owners' and admins' addresses, never a plain member's", async () => {
    const r = (await worker.query<{ email: string; role: string }>("SELECT email, role FROM na_project_admins($1) ORDER BY email", [P])).rows;
    expect(r).toEqual([{ email: "a@x.io", role: "owner" }, { email: "b@x.io", role: "admin" }]);
  });

  it("na_incident_head: the last incident's hash, whoever's it is", async () => {
    const last = (await owner.query<{ hash: string }>("SELECT hash FROM incident ORDER BY seq DESC LIMIT 1")).rows[0]?.hash ?? null;
    expect(last).not.toBeNull();
    expect((await agent.query<{ h: string | null }>("SELECT na_incident_head() AS h")).rows[0]!.h).toBe(last);
  });

  it("na_purge_steering: only rows past their retention, and a connection's clients once it is quiet", async () => {
    const k = "dev", busy = randomUUID(), quiet = randomUUID();
    await owner.query("INSERT INTO connection_call (id, connection_kind, connection_id, member_id, tool, result, at) VALUES ($1, $2, $3, $4, 'q', 'ok', now() - interval '31 days'), ($5, $2, $6, $4, 'q', 'ok', now())",
      [randomUUID(), k, quiet, A, randomUUID(), busy]);
    await owner.query("INSERT INTO steering_event (id, connection_kind, connection_id, member_id, tool, violation, lane, enforced, at) VALUES ($1, $2, $3, $4, 'q', 'REPEAT_LOOP', 'yellow', true, now() - interval '91 days')", [randomUUID(), k, quiet, A]);
    await owner.query("INSERT INTO connection_client (connection_kind, connection_id, member_id, client, first_seen) VALUES ($1, $2, $3, 'old', now() - interval '40 days'), ($1, $4, $3, 'old', now() - interval '40 days')", [k, quiet, A, busy]);
    await owner.query("INSERT INTO steering_approval (id, connection_kind, connection_id, member_id, project_id, violation, tool, asked_at, expires_at) VALUES ($1, $2, $3, $4, $5, 'TAINTED_EGRESS', 'q', now() - interval '91 days', now() - interval '91 days')", [randomUUID(), k, quiet, A, P]);
    expect((await worker.query("SELECT * FROM na_purge_steering()")).rows[0]).toEqual({ calls: 1, events: 1, clients: 1, approvals: 1 });
    expect((await owner.query("SELECT connection_id FROM connection_client WHERE connection_kind = 'dev' AND client = 'old'")).rows).toEqual([{ connection_id: busy }]);
  });
});
