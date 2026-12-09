/**
 * A source's token that rotates (the Shopify app's offline token, refreshed by the worker): the sync role re-seals it in
 * place, under the same id, and still can't add or read anything but source tokens.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate, scoped } from "../src/index.ts";
import { masterKey, openSecret, putSecret, rotateSecret } from "../src/secrets.ts";

const DB = `it_rotate_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16)}`.toLowerCase();
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
const as = (role: string) => new pg.Pool({ connectionString: url, options: `-c role=${role}`, max: 3 });
let owner: pg.Pool, api: pg.Pool, sync: pg.Pool;
const master = masterKey({});
const P = randomUUID();
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string }) => e.code);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${DB}`); await c.query(`CREATE DATABASE ${DB}`); await c.end();
  await migrate(url, "regional");
  owner = new pg.Pool({ connectionString: url }); api = as("app_api"); sync = as("sync");
  await owner.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, 'shop.io', 'UTC', 'EUR', 'na_rot')", [P]);
});
afterAll(async () => {
  await Promise.all([owner, api, sync].map(p => p?.end()));
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect(); await dropDatabase(c, DB); await c.end();
});

describe("a rotating source token", () => {
  it("the sync role re-seals it in place: same id, the new value opens, the old one is gone", async () => {
    const ref = await putSecret(scoped(api, P), P, "source_token", JSON.stringify({ access_token: "old" }), master);
    await rotateSecret(scoped(sync, P), P, ref, JSON.stringify({ access_token: "new" }), master);
    expect(JSON.parse(await openSecret(scoped(sync, P), P, ref, master))).toEqual({ access_token: "new" });
    expect((await owner.query("SELECT count(*)::int AS n FROM secret WHERE project_id = $1", [P])).rows[0].n).toBe(1);
  });
  it("still can't add a secret, rotate another kind, or rotate another project's", async () => {
    const routine = await putSecret(scoped(api, P), P, "routine_token", "sk-ant-oat01-x", master);
    expect(await code(scoped(sync, P).query("INSERT INTO secret (id, project_id, kind, sealed) VALUES ($1, $2, 'source_token', '\\x00')", [randomUUID(), P]))).toBe("42501");
    await expect(rotateSecret(scoped(sync, P), P, routine, "x", master)).rejects.toThrow(/no such secret/);
    const ref = await putSecret(scoped(api, P), P, "source_token", "{}", master);
    await expect(rotateSecret(scoped(sync, randomUUID()), P, ref, "x", master)).rejects.toThrow();
  });
});
