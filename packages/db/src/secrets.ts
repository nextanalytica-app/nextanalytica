/**
 * The secrets store (BACKLOG E2.6, DATA-ARCHITECTURE §4 Secrets store, §12 Secrets): envelope encryption in the
 * region's Postgres. A project's data key (AES-256) is kept wrapped by the master key; a secret is sealed with its
 * project's data key, bound to the project and its kind, so a sealed value copied to another row doesn't open.
 *
 * The master key comes from `SECRETS_KEY` (32 bytes, base64). In production it is required (a KMS-held key in front of
 * it is the next step); locally a fixed dev key stands in. A secret is opened for one call and never logged or returned.
 *
 * Rotation (docs/RUNBOOK.md "Rotating SECRETS_KEY"): each wrapped data key records the id of the master key that
 * wrapped it (`project_key.key_version`). SECRETS_KEY is the key with id SECRETS_KEY_ID (1 unless set), which wraps
 * every new data key; an older key stays readable as SECRETS_KEY_<id> until `rotate-secrets-key` has re-wrapped every
 * data key under the current one. The secrets themselves are sealed by the data keys, so they never change.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "./ids.ts";
import type { Db } from "./scope.ts";

type Q = Pick<Db, "query">;
export type SecretKind = "routine_token" | "source_token" | "connector_token";

/**
 * The current master key, which wraps, carrying every master key that may unwrap, by id (its ring). A plain Buffer is
 * a ring of one, key 1.
 */
export type MasterKey = Buffer & { readonly keyId?: number; readonly ring?: ReadonlyMap<number, Buffer> };

const key32 = (b64: string, name: string) => {
  const b = Buffer.from(b64, "base64");
  if (b.length !== 32) throw new Error(`${name} must be 32 bytes, base64`);
  return b;
};

/** The master key: SECRETS_KEY (or the dev key outside production) as key SECRETS_KEY_ID, with older keys SECRETS_KEY_<id>. */
export function masterKey(env: Record<string, string | undefined> = process.env): MasterKey {
  const idText = env.SECRETS_KEY_ID ?? "1";
  if (!/^[1-9]\d{0,8}$/.test(idText)) throw new Error("SECRETS_KEY_ID must be a whole number from 1");
  const id = Number(idText), k = env.SECRETS_KEY;
  if (!k && env.NODE_ENV === "production") throw new Error("SECRETS_KEY is not set");
  const current = k ? key32(k, "SECRETS_KEY") : createHash("sha256").update("nextanalytica dev secrets, never for production").digest();
  const ring = new Map<number, Buffer>();
  for (const [name, v] of Object.entries(env)) {
    const m = /^SECRETS_KEY_([1-9]\d{0,8})$/.exec(name);
    if (m && v) ring.set(Number(m[1]), key32(v, name));
  }
  if (ring.has(id) && !ring.get(id)!.equals(current)) throw new Error(`SECRETS_KEY_${id} differs from SECRETS_KEY, whose id is ${id}`);
  ring.set(id, current);
  return Object.assign(Buffer.from(current), { keyId: id, ring });
}
const idOf = (m: MasterKey) => m.keyId ?? 1;
const keyFor = (m: MasterKey, version: number) => {
  const k = (m.ring ?? new Map([[idOf(m), m as Buffer]])).get(version);
  if (!k) throw new Error(`master key ${version} is not set (SECRETS_KEY_${version})`);
  return k;
};

/** AES-256-GCM: iv (12) | tag (16) | ciphertext, with `aad` bound in. */
export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
export function unseal(key: Buffer, sealed: Buffer, aad: string): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}

/** The project's data key, made on first use. */
async function dataKey(db: Q, projectId: string, master: MasterKey): Promise<Buffer> {
  const read = async () => (await db.query<{ wrapped: Buffer; key_version: number }>("SELECT wrapped, key_version FROM project_key WHERE project_id = $1", [projectId])).rows[0];
  const have = await read();
  if (have) return unseal(keyFor(master, have.key_version), have.wrapped, `project:${projectId}`);
  const key = randomBytes(32);
  await db.query("INSERT INTO project_key (project_id, wrapped, key_version) VALUES ($1, $2, $3) ON CONFLICT (project_id) DO NOTHING",
    [projectId, seal(master, key, `project:${projectId}`), idOf(master)]);
  // another writer may have won the race: read back what is stored
  const w = (await read())!;
  return unseal(keyFor(master, w.key_version), w.wrapped, `project:${projectId}`);
}

/**
 * Re-wraps every data key not under the current master key with it (the rotation script, as the owner). Each data key
 * is unwrapped first, so a missing old key stops it before anything changes; a row changed meanwhile is left alone.
 * Running it again re-wraps nothing.
 */
export async function rewrapProjectKeys(db: Q, master: MasterKey): Promise<{ rewrapped: number; byVersion: Record<number, number> }> {
  const old = (await db.query<{ project_id: string; wrapped: Buffer; key_version: number }>(
    "SELECT project_id, wrapped, key_version FROM project_key WHERE key_version <> $1", [idOf(master)])).rows;
  const keys = old.map(r => unseal(keyFor(master, r.key_version), r.wrapped, `project:${r.project_id}`));
  let rewrapped = 0;
  for (const [i, r] of old.entries())
    rewrapped += (await db.query("UPDATE project_key SET wrapped = $3, key_version = $4 WHERE project_id = $1 AND key_version = $2",
      [r.project_id, r.key_version, seal(master, keys[i]!, `project:${r.project_id}`), idOf(master)])).rowCount ?? 0;
  const byVersion = Object.fromEntries((await db.query<{ v: number; n: number }>("SELECT key_version AS v, count(*)::int AS n FROM project_key GROUP BY 1 ORDER BY 1")).rows.map(r => [r.v, r.n]));
  return { rewrapped, byVersion };
}

/** Seals a value for a project; returns the secret's id, which is all anyone else keeps. */
export async function putSecret(db: Q, projectId: string, kind: SecretKind, value: string, master: MasterKey): Promise<string> {
  const key = await dataKey(db, projectId, master), id = uuidv7();
  await db.query("INSERT INTO secret (id, project_id, kind, sealed) VALUES ($1, $2, $3, $4)", [id, projectId, kind, seal(key, Buffer.from(value, "utf8"), `${projectId}:${kind}:${id}`)]);
  return id;
}

/** Opens one secret for one call. Only roles allowed to read sealed values get here (§12). */
export async function openSecret(db: Q, projectId: string, id: string, master: MasterKey): Promise<string> {
  const r = (await db.query<{ kind: string; sealed: Buffer }>("SELECT kind, sealed FROM secret WHERE project_id = $1 AND id = $2", [projectId, id])).rows[0];
  if (!r) throw new Error("no such secret");
  const key = await dataKey(db, projectId, master);
  return unseal(key, r.sealed, `${projectId}:${r.kind}:${id}`).toString("utf8");
}

export async function deleteSecret(db: Q, projectId: string, id: string) {
  await db.query("DELETE FROM secret WHERE project_id = $1 AND id = $2", [projectId, id]);
}

/**
 * Re-seals a secret in place, same id and kind: a source token its vendor rotates (the Shopify app's offline token,
 * refreshed by the worker). Only a source token, and only the sync role's grant reaches it (regional 0037).
 */
export async function rotateSecret(db: Q, projectId: string, id: string, value: string, master: Buffer): Promise<void> {
  const r = (await db.query<{ kind: string }>("SELECT kind FROM secret WHERE project_id = $1 AND id = $2 AND kind = 'source_token'", [projectId, id])).rows[0];
  if (!r) throw new Error("no such secret");
  const key = await dataKey(db, projectId, master);
  const n = await db.query("UPDATE secret SET sealed = $3 WHERE project_id = $1 AND id = $2 AND kind = 'source_token'", [projectId, id, seal(key, Buffer.from(value, "utf8"), `${projectId}:${r.kind}:${id}`)]);
  if (n.rowCount !== 1) throw new Error("no such secret");
}
