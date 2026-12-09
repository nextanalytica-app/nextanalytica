/**
 * The self-host smoke test's bootstrap (scripts/selfhost.sh smoke, step 1): the reserved member's one project, live and
 * verified at the edge, a new server key and a read-only agent key each run. Against the local Postgres (global, EU) as
 * the App API's role, with the edge in memory.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { randomUUID } from "node:crypto";
import { Auth, DevMailer, SMOKE_EMAIL, sha256 } from "@nextanalytica/auth";
import { memberOfAgentKey } from "@nextanalytica/auth/agentkeys";
import { MemoryEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { Projects } from "../src/projects.ts";
import { SMOKE_DOMAIN, SMOKE_NAME, smokeBootstrap } from "../src/selfhost.ts";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = { global: `it_shg_${run}`, eu: `it_sheu_${run}` };
const url = (db: string) => STACK.postgres.replace(/\/[^/]+$/, `/${db}`);
const mailer = new DevMailer(true), edge = new MemoryEdgeKeys();
let owner: pg.Pool, global: pg.Pool, eu: pg.Pool, auth: Auth, projects: Projects;
let first: Awaited<ReturnType<typeof smokeBootstrap>>, second: Awaited<ReturnType<typeof smokeBootstrap>>;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) { await admin.query(`DROP DATABASE IF EXISTS ${db}`); await admin.query(`CREATE DATABASE ${db}`); }
  await admin.end();
  await migrate(url(DB.global), "global", { next: true }); await migrate(url(DB.eu), "regional");
  owner = new pg.Pool({ connectionString: url(DB.global) });
  global = new pg.Pool({ connectionString: url(DB.global), options: "-c role=app_api" });
  eu = new pg.Pool({ connectionString: url(DB.eu), options: "-c role=app_api" });
  const publicUrl = new URL("https://selfhost.example");
  auth = new Auth(global, { publicUrl, mailer, signupEmails: new Set(["owner@shop.io"]) });
  projects = new Projects({ global, regions: { eu }, edge, mailer, publicUrl });
  first = await smokeBootstrap({ auth, projects, global });
  second = await smokeBootstrap({ auth, projects, global });
});
afterAll(async () => {
  await owner?.end(); await global?.end(); await eu?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  for (const db of Object.values(DB)) await dropDatabase(admin, db);
  await admin.end();
});

describe("smokeBootstrap", () => {
  it("makes the reserved project once and reuses it", async () => {
    expect(second.projectId).toBe(first.projectId);
    expect(second.pixelKey).toBe(first.pixelKey);
    const rows = (await owner.query<{ domain: string; name: string }>("SELECT domain, name FROM project_registry")).rows;
    expect(rows).toEqual([{ domain: SMOKE_DOMAIN, name: SMOKE_NAME }]);
    expect(SMOKE_DOMAIN).toBe("smoke.selfhost.invalid");
    expect(SMOKE_NAME).toBe("Self-host smoke test");
  });

  it("the project is live and verified at the edge", () => {
    const e = edge.entries.get(second.pixelKey)!;
    expect(e.live).toBe(true);
    expect(e.pending ?? []).toEqual([]);
    expect(edge.serverKeys.get(sha256(second.serverKey))).toBe(second.pixelKey);
    expect(second.serverKey).not.toBe(first.serverKey);
    expect(edge.serverKeys.has(sha256(first.serverKey))).toBe(false);
  });

  it("the agent key reads, and only the newest works", async () => {
    const memberId = await auth.memberFor(SMOKE_EMAIL);
    expect(await memberOfAgentKey(global, second.agentKey)).toMatchObject({ memberId, scope: "read" });
    expect(await memberOfAgentKey(global, first.agentKey)).toBeNull();
  });

  it("the reserved member can't sign in", async () => {
    const before = mailer.sent.length;
    expect(await auth.sendLink(SMOKE_EMAIL, { linkPath: "/api/signin/link" })).toBe(true);
    expect(mailer.sent.length).toBe(before);
    expect(mailer.last.has(SMOKE_EMAIL)).toBe(false);
  });

  it("the reserved member can't be invited", async () => {
    const ownerId = await auth.memberFor("owner@shop.io");
    const p = await projects.create(ownerId, { domain: "shop.io", region: "eu", tz: "UTC" });
    await expect(projects.invite(ownerId, p.id, { email: SMOKE_EMAIL.toUpperCase(), role: "member" }, "owner@shop.io"))
      .rejects.toMatchObject({ status: 400, message: "That doesn't look like an email address." });
    expect((await owner.query("SELECT 1 FROM invite WHERE lower(email) = $1", [SMOKE_EMAIL])).rowCount).toBe(0);
    // an invite stored for it all the same (an old row): it can't be accepted, and no session or role follows
    const token = `nai_${randomUUID()}`;
    await owner.query("INSERT INTO invite (id, project_id, email, role, invited_by, expires_at, token_hash) VALUES ($1, $2, $3, 'member', $4, now() + interval '1 day', $5)",
      [randomUUID(), p.id, SMOKE_EMAIL, ownerId, sha256(token)]);
    expect(await projects.acceptInvite(token, e => auth.memberFor(e))).toBeUndefined();
    const smoke = await auth.memberFor(SMOKE_EMAIL);
    expect((await owner.query("SELECT 1 FROM auth_session WHERE member_id = $1", [smoke])).rowCount).toBe(0);
    expect((await owner.query("SELECT 1 FROM project_role WHERE project_id = $1 AND member_id = $2", [p.id, smoke])).rowCount).toBe(0);
    expect((await owner.query("SELECT accepted_at FROM invite WHERE token_hash = $1", [sha256(token)])).rows[0].accepted_at).toBeNull();
  });
});
