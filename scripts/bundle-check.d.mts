/** Types for scripts/bundle-check.mjs. */
import type { Manifest } from "../packages/tracker/release.d.mts";
/** `path` carries ` (br)` or ` (gzip)` when the live check asked for that encoding. */
export type Difference = { path: string; want: string; got: string; alias: boolean };
export function sriOf(bytes: Uint8Array | string): string;
export function expected(m: Manifest, o?: { aliases?: boolean }): { path: string; want: string; alias: boolean }[];
export function verifyLocal(dir: string, m: Manifest): Difference[];
export function addressOf(bytes: Uint8Array | string): string;
export function verifyReleaseDir(dir: string, m: Manifest, o?: { onlyListed?: boolean }): Difference[];
export function checkLive(base: string, m: Manifest, f?: typeof fetch): Promise<Difference[]>;
