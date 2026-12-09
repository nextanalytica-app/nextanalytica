/**
 * How the edge turns the tracker's ids into the 64-bit ids it stores, here so the API can find the same rows
 * (an erasure request names a visitor or a signed-in person by the id the project knows). Not part of the script.
 */
/** FNV-1a, 64 bits, as a decimal string: the tracker's random session, visitor and page view ids. */
export function hash64(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) { h ^= BigInt(b); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h.toString();
}
/** The first 64 bits of SHA-256, as a decimal string: for ids that must not be reversible (a person's, the day's). */
export async function sha64(...parts: string[]): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\u0000"))));
  let h = 0n;
  for (let i = 0; i < 8; i++) h = (h << 8n) | BigInt(d[i]!);
  return h.toString();
}
