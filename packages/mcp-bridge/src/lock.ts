/**
 * One process at a time signs in or refreshes (our refresh tokens rotate on every use, and one used twice revokes the
 * whole sign-in). The lock is a file created exclusively, holding the holder's pid, its own id and a time the holder
 * renews every few seconds while it works (a browser sign-in can take minutes). A lock whose process is gone, or whose
 * time is older than 30 s (its holder stopped renewing), was left by a process that died and is taken over. A holder
 * removes the lock only while it is still its own.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Held = { pid: number; at: number; id?: string };

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

const readLock = (file: string): Held | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as Held; } catch { return undefined; } };

function stale(file: string, staleMs: number): boolean {
  const h = readLock(file);
  if (!h) return true; // unreadable: its writer died between create and write
  return Date.now() - h.at > staleMs || !alive(h.pid);
}

export async function withLock<T>(file: string, fn: () => Promise<T>, o: { staleMs?: number; waitMs?: number; pollMs?: number; heartbeatMs?: number } = {}): Promise<T> {
  const staleMs = o.staleMs ?? 30_000, waitMs = o.waitMs ?? 300_000, pollMs = o.pollMs ?? 200, heartbeatMs = o.heartbeatMs ?? 10_000;
  const id = randomBytes(8).toString("hex");
  const mine = () => JSON.stringify({ pid: process.pid, at: Date.now(), id });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const until = Date.now() + waitMs;
  for (;;) {
    try { writeFileSync(file, mine(), { flag: "wx", mode: 0o600 }); break; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (stale(file, staleMs)) { rmSync(file, { force: true }); continue; }
      if (Date.now() >= until) throw new Error("another nextanalytica sign-in is still running");
      await new Promise(r => setTimeout(r, pollMs));
    }
  }
  const stillMine = () => readLock(file)?.id === id;
  const beat = setInterval(() => { if (stillMine()) { try { writeFileSync(file, mine(), { mode: 0o600 }); } catch { /* gone */ } } }, heartbeatMs);
  beat.unref();
  try { return await fn(); }
  finally {
    clearInterval(beat);
    if (stillMine()) rmSync(file, { force: true });
  }
}
