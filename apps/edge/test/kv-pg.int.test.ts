/**
 * The self-host's capture key-value store (global 0034, apps/edge/src/kv-pg.ts): what the Worker keeps in Cloudflare's
 * KV, kept in one Postgres table and reached by the `capture` role only. Against the local Postgres.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { STACK, dropDatabase } from "../../../vitest.shared.ts";
import { pgKv } from "../src/kv-pg";

// The package's own source doesn't typecheck under this app's Worker types (its node:fs and URL are Node's), so it is
// loaded by a name the compiler doesn't follow.
const dbPackage = "@nextanalytica/db";
const { migrate } = await import(dbPackage) as { migrate: (url: string, layer: "global", o?: { next?: boolean }) => Promise<string[]> };

const run = (process.env.IT_RUN ?? String(Date.now())).replace(/\W/g, "").slice(0, 16).toLowerCase();
const DB = `it_edgekv_${run}`;
const url = STACK.postgres.replace(/\/[^/]+$/, `/${DB}`);
let owner: pg.Pool, asCapture: pg.Pool, kv: KVNamespace;

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`); await admin.end();
  await migrate(url, "global", { next: true });
  owner = new pg.Pool({ connectionString: url });
  asCapture = new pg.Pool({ connectionString: url, options: "-c role=capture" });
  kv = pgKv(asCapture);
});
afterAll(async () => {
  await owner?.end(); await asCapture?.end();
  const admin = new pg.Client({ connectionString: STACK.postgres }); await admin.connect(); await dropDatabase(admin, DB); await admin.end();
});

describe("the capture key-value store", () => {
  it("reads what it wrote, as text and as JSON", async () => {
    await kv.put("k1", '{"projectId":"p"}');
    expect(await kv.get("k1")).toBe('{"projectId":"p"}');
    expect(await kv.get("k1", "json")).toEqual({ projectId: "p" });
    expect(await kv.get("missing")).toBeNull();
    expect(await kv.get("missing", "json")).toBeNull();
  });

  it("put replaces, delete removes", async () => {
    await kv.put("k2", "a"); await kv.put("k2", "b");
    expect(await kv.get("k2")).toBe("b");
    await kv.delete("k2");
    expect(await kv.get("k2")).toBeNull();
    await expect(kv.delete("never")).resolves.toBeUndefined();
  });

  it("an expired value is gone", async () => {
    await kv.put("salt:2026-12-06", "s", { expirationTtl: 172800 });
    expect(await kv.get("salt:2026-12-06")).toBe("s");
    await owner.query("UPDATE edge_kv SET expires_at = now() - interval '1 second' WHERE key = 'salt:2026-12-06'");
    expect(await kv.get("salt:2026-12-06")).toBeNull();
    await kv.put("forever", "f");
    expect((await owner.query("SELECT expires_at FROM edge_kv WHERE key = 'forever'")).rows[0].expires_at).toBeNull();
  });

  it("a value outlives its pool", async () => {
    const first = new pg.Pool({ connectionString: url, options: "-c role=capture" });
    await pgKv(first).put("k3", "kept");
    await first.end();
    const second = new pg.Pool({ connectionString: url, options: "-c role=capture" });
    try { expect(await pgKv(second).get("k3")).toBe("kept"); } finally { await second.end(); }
  });

  it("capture reaches only its table", async () => {
    await expect(asCapture.query("SELECT 1 FROM member")).rejects.toMatchObject({ code: "42501" });
  });
});
