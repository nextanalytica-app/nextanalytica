import { describe, expect, it } from "vitest";
import { ReadCache } from "../src/cache.ts";

describe("agents' repeated reads (E4.7)", () => {
  it("the same read within a minute is answered once; another project or other arguments are not; a write clears the project", async () => {
    let t = 0, calls = 0;
    const c = new ReadCache(60_000, 3, () => t), read = (p: string, args: unknown) => c.get(p, "query", args, async () => ++calls);
    expect(await read("a", { m: 1 })).toBe(1);
    expect(await read("a", { m: 1 })).toBe(1);
    expect(await read("b", { m: 1 })).toBe(2);
    expect(await read("a", { m: 2 })).toBe(3);
    t = 61_000;
    expect(await read("a", { m: 1 })).toBe(4); // a minute on: read again
    c.clear("a");
    expect(await read("a", { m: 1 })).toBe(5);
    expect(await read("b", { m: 1 })).toBe(6); // b expired too
    await read("c", 1); await read("d", 1);
    expect(c.size).toBe(3); // the oldest goes first
  });
});
