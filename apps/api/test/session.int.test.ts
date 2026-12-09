/**
 * Browser sessions (packages/auth, global 0026): the cookie is the session id, and the database keeps only its SHA-256,
 * so a copy of `auth_session` (a backup, a read replica) signs no one in. Against the local Postgres as the App API's role.
 */
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate } from "@nextanalytica/db";
import { Auth, COOKIE, DevMailer } from "@nextanalytica/auth";

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_asess_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, asApi: pg.Pool, auth: Auth;
const M = randomUUID();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  asApi = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
  auth = new Auth(asApi, { publicUrl: new URL("http://localhost"), mailer: new DevMailer(true) });
  await owner.query("INSERT INTO member (id, email) VALUES ($1, 'ann@example.com')", [M]);
});
afterAll(async () => {
  await owner?.end(); await asApi?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("browser sessions", () => {
  it("stores only the SHA-256 of the session id; the cookie still signs in", async () => {
    const sid = await auth.startSession(M);
    const rows = (await owner.query("SELECT * FROM auth_session WHERE member_id = $1", [M])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].id_hash).toBe(sha(sid));
    expect(JSON.stringify(rows)).not.toContain(sid);
    expect(await auth.sessionOf(`${COOKIE}=${sid}`)).toEqual({ sid, memberId: M, email: "ann@example.com", name: null });
  });

  it("the stored hash, sent as a cookie, signs no one in", async () => {
    const sid = await auth.startSession(M);
    expect(await auth.sessionOf(`${COOKIE}=${sha(sid)}`)).toBeUndefined();
  });

  it("a session made before 0026 (converted in place) still signs in with its old cookie", async () => {
    const old = randomUUID();
    await owner.query("INSERT INTO auth_session (id_hash, member_id, expires_at) VALUES (encode(sha256(convert_to($1::uuid::text, 'UTF8')), 'hex'), $2, now() + interval '1 day')", [old, M]);
    expect((await auth.sessionOf(`${COOKIE}=${old}`))?.memberId).toBe(M);
  });

  it("signing out ends the session", async () => {
    const sid = await auth.startSession(M);
    await auth.endSession(sid);
    expect(await auth.sessionOf(`${COOKIE}=${sid}`)).toBeUndefined();
    expect((await owner.query("SELECT 1 FROM auth_session WHERE id_hash = $1", [sha(sid)])).rowCount).toBe(0);
  });
});
