/** Types for served.mjs. */
export const FILES: string[];
export const ALIAS_CACHE: string;
export const IMMUTABLE_CACHE: string;
export const ENCODINGS: { br: ".br"; gzip: ".gz" };
export function zPathOf(path: string, enc: "br" | "gzip"): string;
