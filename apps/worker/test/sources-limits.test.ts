import { describe, expect, it } from "vitest";
import { syncLimit } from "../src/sources/sync.ts";

describe("a sync's limits", () => {
  it("cuts every request at the sync's deadline, and fails the pull", async () => {
    const limit = syncLimit({ ms: 200, rows: 10 });
    let cut = false;
    const stall = (async (_u: string, init: RequestInit) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => { cut = true; reject(init.signal!.reason); }))) as unknown as typeof fetch;
    try {
      const started = Date.now();
      await expect(limit.within((async () => { await limit.cut(stall)("https://erp.shop.io/x", { signal: AbortSignal.timeout(30_000) }); return []; })())).rejects.toThrow(/took longer than/);
      expect(cut).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
      // a pull that ignores the signal still ends at the deadline
      await expect(syncLimit({ ms: 100, rows: 10 }).within(new Promise<never[]>(() => {}))).rejects.toThrow(/took longer than/);
    } finally { limit.stop(); }
  });

  it("refuses a pull with more rows than its budget, before anything is written", async () => {
    const limit = syncLimit({ ms: 60_000, rows: 3 });
    try {
      expect(await limit.within(Promise.resolve([{}, {}, {}]))).toHaveLength(3);
      await expect(limit.within(Promise.resolve([{}, {}, {}, {}]))).rejects.toThrow(/more than 3 rows/);
    } finally { limit.stop(); }
  });
});
