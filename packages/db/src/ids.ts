/**
 * Row ids (BACKLOG E2.5): UUIDv7 (RFC 9562), the creation time in milliseconds first and 74 random bits after, so new
 * rows land at the end of an index instead of all over it, and ids sort by age. Not for secrets: a session id or a
 * token stays fully random.
 */
import { randomFillSync } from "node:crypto";

export function uuidv7(now = Date.now()): string {
  const b = randomFillSync(new Uint8Array(16));
  let ms = now;
  for (let i = 5; i >= 0; i--) { b[i] = ms % 256; ms = Math.floor(ms / 256); }
  b[6] = (b[6]! & 0x0f) | 0x70;   // version 7
  b[8] = (b[8]! & 0x3f) | 0x80;   // RFC 9562 variant
  const h = Buffer.from(b).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The creation time inside a UUIDv7. */
export const uuidv7Time = (id: string) => new Date(parseInt(id.replace(/-/g, "").slice(0, 12), 16));
