/** Types for release.mjs. */
export type FileEntry = { path: string; integrity: string; size: number; gzip: number; br: number };
export type Manifest = { id: string; tag: string; commit: string; files: Record<string, FileEntry> };
export const FILES: string[];
export const ALIAS_CACHE: string;
export const IMMUTABLE_CACHE: string;
export function headersFor(): string;
export function sriOf(bytes: Uint8Array | string): string;
export function release(dir: string, o?: { tag?: string; commit?: string }): Manifest;
