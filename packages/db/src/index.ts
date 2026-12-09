/**
 * Applies the SQL files in migrations/<layer>/ in name order, each once, in its own transaction, and records it in
 * `schema_migrations`. `global` is the one EU database (accounts, memberships, the project registry); `regional` is
 * each data region's database (§7.12). A file never changes once applied: a change is a new file.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import pg from "pg";

export type Layer = "global" | "regional";

/** The regional services' own roles (regional `0006_rls.sql`); each service connects as one of them. */
export const SERVICE_ROLES = ["app_api", "connector", "scheduler", "sync", "retention", "capture"] as const;
export { asMember, asTeammate, scoped, scopeTo, type Db } from "./scope.ts";
export { uuidv7 } from "./ids.ts";

/**
 * `next`: also the migrations written for the next release and held back from this one (migrations/next/<layer>/), a
 * rollout's second step. The deploy never applies them; the integration suites do, so code that isn't ready for them
 * fails now. A held file moves into migrations/<layer>/ unchanged when its release comes.
 */
export const migrationFiles = (layer: Layer, o: { next?: boolean } = {}) => {
  const dirs = [new URL(`../migrations/${layer}/`, import.meta.url), ...(o.next ? [new URL(`../migrations/next/${layer}/`, import.meta.url)] : [])];
  return dirs.flatMap(dir => existsSync(dir) ? readdirSync(dir).filter(f => /^\d{4}_.+\.sql$/.test(f)).map(name => ({ name, dir })) : [])
    .sort((a, b) => a.name.localeCompare(b.name)).map(({ name, dir }) => {
      const sql = readFileSync(new URL(name, dir), "utf8");
      return { name, sql, hash: createHash("sha256").update(sql).digest("hex").slice(0, 16) };
    });
};

export async function migrate(url: string, layer: Layer, o: { next?: boolean } = {}): Promise<string[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, hash text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    const done = new Map((await client.query<{ name: string; hash: string }>("SELECT name, hash FROM schema_migrations")).rows.map(r => [r.name, r.hash]));
    const applied: string[] = [];
    for (const f of migrationFiles(layer, o)) {
      if (done.has(f.name)) {
        if (done.get(f.name) !== f.hash) throw new Error(`${layer}/${f.name} changed after it was applied; write a new migration instead`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(f.sql);
        await client.query("INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)", [f.name, f.hash]);
        await client.query("COMMIT");
        applied.push(f.name);
      } catch (e) {
        await client.query("ROLLBACK");
        throw new Error(`${layer}/${f.name}: ${(e as Error).message}`);
      }
    }
    return applied;
  } finally {
    await client.end();
  }
}
