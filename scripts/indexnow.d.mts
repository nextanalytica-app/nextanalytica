/** Types for scripts/indexnow.mjs. */
export function indexNowKey(publicDir?: string): string;
export function sitemapEntries(xml: string): Record<string, string>;
export function toSubmit(entries: Record<string, string>, sent: Record<string, string>): string[];
