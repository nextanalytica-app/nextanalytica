/**
 * The weekly email's unsubscribe link (owner decision 2026-11-30): it works without signing in, so it carries a token
 * that names one project and one member, an HMAC under a key derived from the secrets store's master key
 * (`SECRETS_KEY`, which the worker that signs and the App API that checks both have). The key's id goes in front, so
 * a link sent before the key was rotated still works while the old key is on the ring (`SECRETS_KEY_<id>`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

/** The master key as packages/db's `masterKey()` gives it: the current key, its id and the older keys by id. */
export type SigningKey = Buffer & { keyId?: number; ring?: ReadonlyMap<number, Buffer> };

const mac = (k: Buffer, projectId: string, memberId: string) =>
  createHmac("sha256", createHmac("sha256", k).update("nextanalytica weekly email unsubscribe").digest()).update(`${projectId}:${memberId}`).digest("base64url").slice(0, 32);

export const unsubscribeToken = (key: SigningKey, projectId: string, memberId: string) => `${key.keyId ?? 1}.${mac(key, projectId, memberId)}`;

/** Whether `token` is this project's and member's, under the current key or one still on the ring. */
export function checkUnsubscribe(key: SigningKey, projectId: string, memberId: string, token: string): boolean {
  const m = /^([1-9]\d{0,8})\.([\w-]{32})$/.exec(token);
  if (!m) return false;
  const id = Number(m[1]), k = id === (key.keyId ?? 1) ? key : key.ring?.get(id);
  if (!k) return false;
  const want = Buffer.from(mac(k, projectId, memberId)), got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got);
}
