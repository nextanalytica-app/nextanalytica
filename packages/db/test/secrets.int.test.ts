/**
 * Rotating the master key (secrets.ts, scripts/rotate-secrets-key.ts): each project's data key is wrapped by a master
 * key whose id `project_key.key_version` records. A new SECRETS_KEY (with SECRETS_KEY_ID) wraps new data keys at once;
 * the old one, kept as SECRETS_KEY_<id>, opens the rest until the rotation script re-wraps them. The secrets themselves,
 * sealed by the data keys, never change.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { migrate, scoped } from "../src/index.ts";
import { masterKey, openSecret, putSecret, rewrapProjectKeys } from "../src/secrets.ts";

const DB = `it_secrets_${(process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16)}`.toLowerCase();
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
const k = (n: number) => Buffer.alloc(32, n).toString("base64");
const KEY1 = { SECRETS_KEY: k(1) };                                         // before the rotation
const BOTH = { SECRETS_KEY: k(2), SECRETS_KEY_ID: "2", SECRETS_KEY_1: k(1) }; // during it
const KEY2 = { SECRETS_KEY: k(2), SECRETS_KEY_ID: "2" };                    // after it
let owner: pg.Pool, api: pg.Pool;

const project = async () => {
  const id = randomUUID();
  await owner.query("INSERT INTO project (id, domain, tz, currency, pixel_key) VALUES ($1, $2, 'UTC', 'EUR', $3)", [id, `${id.slice(0, 8)}.io`, `na_${id.slice(0, 8)}`]);
  return id;
};
const versions = async (ids: string[]) => (await owner.query<{ key_version: number }>("SELECT key_version FROM project_key WHERE project_id = ANY($1) ORDER BY project_id", [ids])).rows.map(r => r.key_version);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${DB}`); await c.query(`CREATE DATABASE ${DB}`); await c.end();
  await migrate(url, "regional");
  owner = new pg.Pool({ connectionString: url }); api = new pg.Pool({ connectionString: url, options: "-c role=app_api" });
});
afterAll(async () => {
  await owner?.end(); await api?.end();
  const c = new pg.Client({ connectionString: STACK.postgres }); await c.connect(); await dropDatabase(c, DB); await c.end();
});

describe("rotating the master key", () => {
  it("a new key wraps new data keys under its id, and the old one still opens what it wrapped", async () => {
    const [p, q] = [await project(), await project()];
    const s1 = await putSecret(scoped(api, p), p, "routine_token", "sealed-under-key-1", masterKey(KEY1));
    const s2 = await putSecret(scoped(api, q), q, "routine_token", "sealed-under-key-2", masterKey(BOTH));
    expect(await versions([p, q].sort())).toEqual(p < q ? [1, 2] : [2, 1]);
    expect(await openSecret(owner, p, s1, masterKey(BOTH))).toBe("sealed-under-key-1");
    expect(await openSecret(owner, q, s2, masterKey(BOTH))).toBe("sealed-under-key-2");
    // without the old key, its data keys don't open, and the error says which key is missing
    await expect(openSecret(owner, p, s1, masterKey(KEY2))).rejects.toThrow(/SECRETS_KEY_1/);
  });

  it("the rotation re-wraps every data key under the current key, once; then the old key can go", async () => {
    const ps = [await project(), await project()];
    const ids = await Promise.all(ps.map(p => putSecret(scoped(api, p), p, "source_token", `token-of-${p}`, masterKey(KEY1))));
    const sealedBefore = (await owner.query("SELECT sealed FROM secret WHERE id = ANY($1) ORDER BY id", [ids])).rows;
    const r = await rewrapProjectKeys(owner, masterKey(BOTH));
    expect(r.rewrapped).toBeGreaterThanOrEqual(2);
    expect(await versions(ps)).toEqual([2, 2]);
    for (const [i, p] of ps.entries()) expect(await openSecret(owner, p, ids[i]!, masterKey(KEY2))).toBe(`token-of-${p}`);
    expect((await owner.query("SELECT sealed FROM secret WHERE id = ANY($1) ORDER BY id", [ids])).rows).toEqual(sealedBefore); // the secrets themselves are untouched
    expect((await rewrapProjectKeys(owner, masterKey(BOTH))).rewrapped).toBe(0);
    expect((await owner.query("SELECT count(*)::int AS n FROM project_key WHERE key_version <> 2")).rows[0].n).toBe(0);
  });

  it("stops without changing anything when a data key's master key isn't given", async () => {
    const p = await project();
    await putSecret(scoped(api, p), p, "routine_token", "x", masterKey(KEY1));
    await expect(rewrapProjectKeys(owner, masterKey({ SECRETS_KEY: k(3), SECRETS_KEY_ID: "3", SECRETS_KEY_2: k(2) }))).rejects.toThrow(/master key 1 is not set \(SECRETS_KEY_1\)/);
    expect(await versions([p])).toEqual([1]);
  });

  it("the script re-wraps a region's keys and reports the counts, never a key", async () => {
    const p = await project();
    await putSecret(scoped(api, p), p, "routine_token", "y", masterKey(KEY1));
    const out = execFileSync("pnpm", ["exec", "tsx", "scripts/rotate-secrets-key.ts"], {
      cwd: new URL("..", import.meta.url), encoding: "utf8", stdio: "pipe",
      env: { ...process.env, ...BOTH, REGIONS: "eu", MIGRATE_PG_EU_URL: url },
    });
    expect(out).toMatch(/re-wrapped [1-9]\d* data keys? under master key 2/);
    expect(out).not.toContain(k(1));
    expect(out).not.toContain(k(2));
    expect(await versions([p])).toEqual([2]);
  });
});
