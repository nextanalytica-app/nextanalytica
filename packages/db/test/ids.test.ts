import { describe, expect, it } from "vitest";
import { uuidv7, uuidv7Time } from "../src/ids.ts";

describe("uuidv7", () => {
  it("is a version 7 uuid with the time first", () => {
    const at = Date.UTC(2026, 10, 17, 9, 30, 0, 123);
    const id = uuidv7(at);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidv7Time(id).getTime()).toBe(at);
  });

  it("sorts by creation time, and two in the same millisecond differ", () => {
    const ids = [3, 1, 2].map(s => uuidv7(Date.UTC(2026, 0, 1, 0, 0, s)));
    expect([...ids].sort()).toEqual([ids[1], ids[2], ids[0]]);
    expect(uuidv7(1)).not.toBe(uuidv7(1));
  });
});
