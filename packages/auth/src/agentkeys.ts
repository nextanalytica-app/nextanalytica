/**
 * Agent keys: a person's own key for a coding agent that connects with one command (`claude mcp add … --header
 * "Authorization: Bearer na_key_…"`) instead of the browser sign-in. It carries that person's access and nothing more.
 * Shown once; only its SHA-256 and last four characters are kept; it ends after 90 days or when revoked in Access. The
 * `na_key_` prefix lets secret scanners (GitHub's among them) spot one that leaked into code.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";

export const KEY_PREFIX = "na_key_";
export const KEY_DAYS = 90;
const MAX_ACTIVE = 20;
const B62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const KEY_SHAPE = new RegExp(`^${KEY_PREFIX}[0-9A-Za-z]{32}$`);

export type Scope = "read" | "write";
export interface AgentKey { id: string; name: string; hint: string; scope: Scope; createdAt: Date; expiresAt: Date; lastUsedAt: Date | null }

/** What a token's scopes allow: write if it has write; read if it has read; anything else (old tokens, `mcp`, none) stays write. */
export function scopeOf(scopes: readonly string[]): Scope {
  return scopes.includes("write") ? "write" : scopes.includes("read") ? "read" : "write";
}

export function isAgentKey(token: string): boolean { return token.startsWith(KEY_PREFIX); }

/** A new key for this person: the key itself (shown once) and its row. */
export async function createAgentKey(db: pg.Pool, memberId: string, name: string, scope: Scope = "write"): Promise<{ key: string } & AgentKey> {
  const n = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM agent_key WHERE member_id = $1 AND revoked_at IS NULL AND expires_at > now()", [memberId])).rows[0]!.n;
  if (n >= MAX_ACTIVE) throw Object.assign(new Error(`You have ${MAX_ACTIVE} agent keys. Revoke one you no longer use in Site > For developers > Keys first.`), { status: 409 });
  const bytes = randomBytes(32), key = KEY_PREFIX + Array.from(bytes, b => B62[b % 62]).join("");
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60) || "Agent";
  const r = (await db.query<{ id: string; created_at: Date; expires_at: Date }>(
    `INSERT INTO agent_key (id, member_id, name, key_hash, hint, expires_at, scope) VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7)
     RETURNING id, created_at, expires_at`, [randomUUID(), memberId, clean, hash(key), key.slice(-4), KEY_DAYS, scope])).rows[0]!;
  return { key, id: r.id, name: clean, hint: key.slice(-4), scope, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: null };
}

/** This person's keys still in force, newest first. */
export async function listAgentKeys(db: pg.Pool, memberId: string): Promise<AgentKey[]> {
  return (await db.query<{ id: string; name: string; hint: string; scope: Scope; created_at: Date; expires_at: Date; last_used_at: Date | null }>(
    "SELECT id, name, hint, scope, created_at, expires_at, last_used_at FROM agent_key WHERE member_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC",
    [memberId])).rows.map(r => ({ id: r.id, name: r.name, hint: r.hint, scope: r.scope, createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at }));
}

/** Ends one of this person's keys at once; false when there is no such key of theirs. */
export async function revokeAgentKey(db: pg.Pool, memberId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  return !!(await db.query("UPDATE agent_key SET revoked_at = now() WHERE id = $1 AND member_id = $2 AND revoked_at IS NULL", [id, memberId])).rowCount;
}

/** How long a client still holding an ended key is told how to reconnect, before it gets a plain 401. */
export const ENDED_TOLD_DAYS = 90;

/**
 * A key of ours that ended (revoked in Access, or past its 90 days) within the last {@link ENDED_TOLD_DAYS} days: why
 * and when. A client that keeps such a key in its settings never offers sign-in, so the MCP server tells its agent how
 * to reconnect instead of only refusing it. Null for anything else, a made-up key included.
 */
export async function endedAgentKey(db: pg.Pool, key: string): Promise<{ why: "revoked" | "expired"; at: Date } | null> {
  if (!KEY_SHAPE.test(key)) return null;
  const r = (await db.query<{ revoked_at: Date | null; expires_at: Date }>(
    "SELECT revoked_at, expires_at FROM agent_key WHERE key_hash = $1", [hash(key)])).rows[0];
  if (!r) return null;
  const why = r.revoked_at ? "revoked" : r.expires_at.getTime() <= Date.now() ? "expired" : null;
  const at = r.revoked_at ?? r.expires_at;
  if (!why || Date.now() - at.getTime() > ENDED_TOLD_DAYS * 86_400_000) return null;
  return { why, at };
}

/**
 * The person a key belongs to, what it may do and the key's id (the connection steering counts by), or null
 * (malformed, unknown, revoked or expired). Notes the use, at most once a minute.
 */
export async function memberOfAgentKey(db: pg.Pool, key: string): Promise<{ memberId: string; scope: Scope; keyId: string } | null> {
  if (!KEY_SHAPE.test(key)) return null;
  const r = (await db.query<{ id: string; member_id: string; scope: Scope }>(
    "SELECT id, member_id, scope FROM agent_key WHERE key_hash = $1 AND revoked_at IS NULL AND expires_at > now()", [hash(key)])).rows[0];
  if (!r) return null;
  void db.query("UPDATE agent_key SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')", [r.id]).catch(() => {});
  return { memberId: r.member_id, scope: r.scope, keyId: r.id };
}
