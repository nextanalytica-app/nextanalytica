/**
 * The master keys (secrets.ts): SECRETS_KEY seals, under its id SECRETS_KEY_ID (1 unless set); an older key stays
 * able to open what it wrapped as SECRETS_KEY_<id> until the rotation script has re-wrapped everything.
 */
import { describe, expect, it } from "vitest";
import { masterKey } from "../src/secrets.ts";

const k = (n: number) => Buffer.alloc(32, n).toString("base64");

describe("the master keys", () => {
  it("SECRETS_KEY alone is key 1, the only one in the ring", () => {
    const m = masterKey({ SECRETS_KEY: k(1) });
    expect(m.equals(Buffer.alloc(32, 1))).toBe(true);
    expect(m.keyId).toBe(1);
    expect([...m.ring!.keys()]).toEqual([1]);
  });

  it("the current key under its own id, and older keys from SECRETS_KEY_<id>", () => {
    const m = masterKey({ SECRETS_KEY: k(2), SECRETS_KEY_ID: "2", SECRETS_KEY_1: k(1) });
    expect(m.keyId).toBe(2);
    expect(m.equals(Buffer.alloc(32, 2))).toBe(true);
    expect(m.ring!.get(1)!.equals(Buffer.alloc(32, 1))).toBe(true);
    expect(m.ring!.get(2)!.equals(Buffer.alloc(32, 2))).toBe(true);
  });

  it("the dev key outside production is key 1; production needs SECRETS_KEY", () => {
    expect(masterKey({}).keyId).toBe(1);
    expect(() => masterKey({ NODE_ENV: "production" })).toThrow(/SECRETS_KEY is not set/);
    expect(() => masterKey({ NODE_ENV: "production", SECRETS_KEY_1: k(1) })).toThrow(/SECRETS_KEY is not set/);
  });

  it("refuses a malformed id or key, and an older key that contradicts the current one", () => {
    expect(() => masterKey({ SECRETS_KEY: k(1), SECRETS_KEY_ID: "two" })).toThrow(/SECRETS_KEY_ID/);
    expect(() => masterKey({ SECRETS_KEY: k(1), SECRETS_KEY_ID: "0" })).toThrow(/SECRETS_KEY_ID/);
    expect(() => masterKey({ SECRETS_KEY: k(2), SECRETS_KEY_ID: "2", SECRETS_KEY_1: "c2hvcnQ=" })).toThrow(/SECRETS_KEY_1 must be 32 bytes/);
    expect(() => masterKey({ SECRETS_KEY: k(2), SECRETS_KEY_ID: "2", SECRETS_KEY_2: k(3) })).toThrow(/SECRETS_KEY_2 differs from SECRETS_KEY/);
    expect(masterKey({ SECRETS_KEY: k(2), SECRETS_KEY_ID: "2", SECRETS_KEY_2: k(2) }).keyId).toBe(2);
  });
});
