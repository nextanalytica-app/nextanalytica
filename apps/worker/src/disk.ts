/**
 * The disk filling up (docs/RUNBOOK.md): every few minutes the worker measures the filesystem it runs on, which in
 * Docker is the host's disk that also holds the databases' volumes. Under the minimum share free, one error with a
 * fixed message goes to the error tracker (one issue, however often it fires), the numbers as extras.
 */
import { statfs } from "node:fs/promises";

const GiB = 1024 ** 3;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function diskWarning(free: number, total: number, minPct = 10): { msg: string; extra: Record<string, number> } | null {
  if (!(total > 0)) return null;
  const pct = (free / total) * 100;
  if (pct >= minPct) return null;
  return { msg: "disk almost full", extra: { free_pct: round1(pct), free_gib: round1(free / GiB), total_gib: round1(total / GiB) } };
}

export async function checkDisk(path = "/", minPct = 10) {
  const s = await statfs(path);
  return diskWarning(s.bavail * s.bsize, s.blocks * s.bsize, minPct);
}
