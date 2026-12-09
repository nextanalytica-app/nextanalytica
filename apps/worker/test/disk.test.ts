import { describe, expect, it } from "vitest";
import { diskWarning } from "../src/disk.ts";

const GiB = 1024 ** 3;

describe("diskWarning", () => {
  it("says nothing while more than the minimum share is free", () => {
    expect(diskWarning(27 * GiB, 59 * GiB)).toBeNull();
  });
  it("warns once less than 10% is free, with the numbers as extras and one fixed message", () => {
    const w = diskWarning(4 * GiB, 59 * GiB);
    expect(w?.msg).toBe("disk almost full");
    expect(w?.extra).toEqual({ free_pct: 6.8, free_gib: 4, total_gib: 59 });
  });
  it("takes another minimum (DISK_FREE_MIN_PCT)", () => {
    expect(diskWarning(15 * GiB, 100 * GiB, 20)?.msg).toBe("disk almost full");
    expect(diskWarning(25 * GiB, 100 * GiB, 20)).toBeNull();
  });
  it("ignores a disk it can't measure", () => {
    expect(diskWarning(0, 0)).toBeNull();
  });
});
