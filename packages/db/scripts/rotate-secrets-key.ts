/**
 * Re-wraps every project's data key under the current master key, in each region (`pnpm --filter @nextanalytica/db
 * rotate-secrets-key`; docs/RUNBOOK.md "Rotating SECRETS_KEY"). The keys come from SECRETS_KEY, SECRETS_KEY_ID and the
 * older SECRETS_KEY_<id>, as the services read them; the regions' owner addresses as the migrate job reads them
 * (MIGRATE_PG_<REGION>_URL, else PG_<REGION>_URL, else the local stack). Prints counts only, never a key. Safe to run
 * again: a data key already under the current key is left as it is.
 */
import pg from "pg";
import { masterKey, rewrapProjectKeys } from "../src/secrets.ts";

const env = process.env, regions = (env.REGIONS ?? "eu,us").split(",").map(r => r.trim()).filter(Boolean);
const master = masterKey(env);
for (const r of regions) {
  const url = env[`MIGRATE_PG_${r.toUpperCase()}_URL`] ?? env[`PG_${r.toUpperCase()}_URL`] ?? `postgres://na:dev-only@127.0.0.1:15432/na_${r}`;
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const { rewrapped, byVersion } = await rewrapProjectKeys(c, master);
    const left = Object.entries(byVersion).filter(([v]) => Number(v) !== master.keyId).reduce((n, [, x]) => n + x, 0);
    console.log(`${r}: re-wrapped ${rewrapped} data ${rewrapped === 1 ? "key" : "keys"} under master key ${master.keyId}; ` +
      `by master key: ${Object.entries(byVersion).map(([v, n]) => `${v}: ${n}`).join(", ") || "none"}${left ? `; ${left} still under an older key: run it again` : ""}`);
  } finally { await c.end(); }
}
