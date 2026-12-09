/**
 * The self-host's stand-in for Cloudflare's KV (global 0034): the few calls the Worker makes, over one Postgres table.
 * Node only: nothing in index.ts imports it, so the Worker's bundle is unchanged.
 */
import type pg from "pg";

export function pgKv(pool: Pick<pg.Pool, "query">): KVNamespace {
  return {
    async get(key: string, type?: "text" | "json") {
      const r = await pool.query<{ value: string }>("SELECT value FROM edge_kv WHERE key = $1 AND (expires_at IS NULL OR expires_at > now())", [key]);
      if (!r.rows[0]) return null;
      return type === "json" ? JSON.parse(r.rows[0].value) : r.rows[0].value;
    },
    async put(key: string, value: string, o?: { expirationTtl?: number }) {
      const ttl = o?.expirationTtl ?? null;
      await pool.query(
        "INSERT INTO edge_kv (key, value, expires_at) VALUES ($1, $2, CASE WHEN $3::float8 IS NULL THEN NULL ELSE now() + make_interval(secs => $3::float8) END) " +
        "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at", [key, value, ttl]);
      if (ttl !== null) await pool.query("DELETE FROM edge_kv WHERE expires_at < now()");
    },
    async delete(key: string) { await pool.query("DELETE FROM edge_kv WHERE key = $1", [key]); },
  } as unknown as KVNamespace; // only get(key), get(key, "json"), put(key, value, { expirationTtl }) and delete(key): the Worker's calls
}
