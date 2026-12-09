import { describe, expect, it } from "vitest";
import { keyIn } from "../src/guard";
import worker from "../src/index";

/**
 * edge/collect/blocked-keys-uncapped-body: with BLOCKED_KEYS set, the key a body names is read before `collect`, so it
 * must be read under the same 64 KB cap, never by parsing the whole body.
 */
const ctx = { waitUntil: () => {} } as never;
const env = { KEYS: { get: async (k: string) => (k.startsWith("salt:") ? "day" : null), put: async () => {} }, KAFKA_REST_URL: "https://kafka.example", BLOCKED_KEYS: "sk_flooded" };
const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request("https://t.nextanalytica.app/e", { method: "POST", body, headers: { "cf-connecting-ip": "192.0.2.5", ...headers }, duplex: "half" } as RequestInit);

/** A body of `total` bytes in 16 KB chunks, counting how much of it was pulled. */
const counted = (total: number) => {
  const chunk = new TextEncoder().encode("a".repeat(16_384));
  const head = new TextEncoder().encode('{"k":"sk_flooded","pad":"');
  const seen = { pulled: 0 };
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (seen.pulled >= total) return c.close();
      const part = sent ? chunk : head;
      sent = true;
      seen.pulled += part.byteLength;
      c.enqueue(part);
    },
  }, { highWaterMark: 0 });
  return { stream, seen };
};

describe("edge/collect/blocked-keys-uncapped-body", () => {
  it("a small body's key is still found, so a blocked key is refused", async () => {
    const flooded = JSON.stringify({ k: "sk_flooded", e: [] });
    expect(await keyIn(post(flooded))).toBe("sk_flooded");
    expect((await worker.fetch(post(flooded), env as never, ctx)).status).toBe(403);
  });
  it("a declared Content-Length past 64 KB is refused without reading the body", async () => {
    const big = JSON.stringify({ k: "sk_flooded", pad: "a".repeat(200_000) });
    expect(await keyIn(post(big, { "content-length": String(big.length) }))).toBe("");
    expect((await worker.fetch(post(big, { "content-length": String(big.length) }), env as never, ctx)).status).toBe(413);
  });
  it("a streamed body with no Content-Length is read only up to 64 KB, not to its end", async () => {
    const { stream, seen } = counted(8 * 1024 * 1024);
    expect(await keyIn(post(stream))).toBe("");
    expect(seen.pulled).toBeLessThan(128 * 1024);
  });
});
