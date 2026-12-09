import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { withLock } from "../src/lock.ts";

const lockFile = () => join(mkdtempSync(join(tmpdir(), "na-lock-")), "mcp-auth.lock");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

describe("the lock", () => {
  it("runs two holders one after the other", async () => {
    const f = lockFile(), spans: [number, number][] = [];
    const job = async () => { const a = Date.now(); await sleep(60); spans.push([a, Date.now()]); };
    await Promise.all([withLock(f, job, { pollMs: 10 }), withLock(f, job, { pollMs: 10 })]);
    spans.sort((x, y) => x[0] - y[0]);
    expect(spans[1]![0]).toBeGreaterThanOrEqual(spans[0]![1]);
  });
  it("takes over a lock whose process is gone", async () => {
    const f = lockFile();
    writeFileSync(f, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    const t = Date.now();
    expect(await withLock(f, async () => "ok", { pollMs: 10, waitMs: 2000 })).toBe("ok");
    expect(Date.now() - t).toBeLessThan(1000);
  });
  it("takes over a lock older than 30 seconds", async () => {
    const f = lockFile();
    writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() - 31_000 }));
    expect(await withLock(f, async () => "ok", { pollMs: 10, waitMs: 2000 })).toBe("ok");
  });
  it("gives up on a live lock after waitMs, in words", async () => {
    const f = lockFile();
    writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await expect(withLock(f, async () => "never", { pollMs: 10, waitMs: 100 })).rejects.toThrow("another nextanalytica sign-in is still running");
  });
  it("removes its lock when the work throws", async () => {
    const f = lockFile();
    await expect(withLock(f, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(existsSync(f)).toBe(false);
  });
});

describe("the lock while its holder is alive", () => {
  it("a live holder past staleMs keeps the lock: it renews its time", async () => {
    const f = lockFile(), order: string[] = [];
    // held for twice staleMs, renewed every 50 ms: a busy machine can pause the timers for well over 100 ms, so staleMs
    // leaves room for that (the case is about renewal, not about how short a stale time can be)
    const slow = withLock(f, async () => { order.push("a start"); await sleep(3000); order.push("a end"); }, { staleMs: 1500, heartbeatMs: 50, pollMs: 10 });
    await sleep(20);
    const second = withLock(f, async () => { order.push("b"); }, { staleMs: 1500, heartbeatMs: 50, pollMs: 10 });
    await Promise.all([slow, second]);
    expect(order).toEqual(["a start", "a end", "b"]);
  });
  it("a holder never removes a lock that is no longer its own", async () => {
    const f = lockFile();
    await withLock(f, async () => { writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now(), id: "someone-else" })); });
    expect(existsSync(f)).toBe(true);
  });
});
