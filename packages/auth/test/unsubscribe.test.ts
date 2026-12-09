import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkUnsubscribe, unsubscribeToken } from "../src/unsubscribe.ts";

const key = (s: string, keyId = 1, ring = new Map<number, Buffer>()) => Object.assign(createHash("sha256").update(s).digest(), { keyId, ring });
const P = "0192f1a2-0000-7000-8000-000000000001", M = "0192f1a2-0000-7000-8000-000000000002";

describe("the weekly email's unsubscribe token", () => {
  it("is tied to one project and one member, signed with the secrets key", () => {
    const k = key("one");
    const t = unsubscribeToken(k, P, M);
    expect(t).toMatch(/^1\.[\w-]{32}$/);
    expect(checkUnsubscribe(k, P, M, t)).toBe(true);
    expect(checkUnsubscribe(k, M, P, t)).toBe(false);
    expect(checkUnsubscribe(k, P, "0192f1a2-0000-7000-8000-000000000003", t)).toBe(false);
    expect(checkUnsubscribe(key("two"), P, M, t)).toBe(false);
  });

  it("refuses anything malformed without throwing", () => {
    const k = key("one");
    for (const t of ["", "1", "1.", "x.abc", "9.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", `1.${"a".repeat(33)}`, `01.${unsubscribeToken(k, P, M).slice(2)}`])
      expect(checkUnsubscribe(k, P, M, t)).toBe(false);
  });

  it("a token signed before the key was rotated still works while the old key is on the ring", () => {
    const old = key("old", 1);
    const t = unsubscribeToken(old, P, M);
    const rotated = key("new", 2, new Map([[1, Buffer.from(old)]]));
    expect(checkUnsubscribe(rotated, P, M, t)).toBe(true);
    expect(unsubscribeToken(rotated, P, M)).toMatch(/^2\./);
    expect(checkUnsubscribe(key("new", 2), P, M, t)).toBe(false);
  });
});
