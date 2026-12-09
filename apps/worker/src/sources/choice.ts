/**
 * Which of a vendor account's properties a source reads (BACKLOG E8.1): each candidate is matched against every domain
 * of the project (its own and the extra ones in Tracking). One exact match is taken by itself; several, or none, and
 * the person chooses in Sources, from all the candidates, best matches first. A choice made once is kept while the
 * account can still read it; if it can't any more, the person chooses again.
 */
export type Match = "exact" | "sub" | "other";
export interface Candidate { id: string; name: string; uri: string; match: Match }

const bare = (h: string) => h.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");

/** How a host relates to the project's domains: the same site, one of its subdomains, or another site. */
export function matchHost(host: string, domains: readonly string[]): Match {
  const h = bare(host);
  if (!h) return "other";
  const ds = domains.map(bare);
  if (ds.includes(h)) return "exact";
  return ds.some(d => h.endsWith(`.${d}`)) ? "sub" : "other";
}

const RANK: Record<Match, number> = { exact: 0, sub: 1, other: 2 };
export const ranked = (c: Candidate[]) => [...c].sort((a, b) => RANK[a.match] - RANK[b.match] || a.name.localeCompare(b.name));

/** The candidate to read: the kept choice while it's still there, else the one exact match; null means ask. */
export function pick(candidates: Candidate[], kept: string | null): { id: string; lost?: false } | { id: null; lost: boolean } {
  if (kept) return candidates.some(c => c.id === kept) ? { id: kept } : { id: null, lost: true };
  const exact = candidates.filter(c => c.match === "exact");
  return exact.length === 1 ? { id: exact[0]!.id } : { id: null, lost: false };
}
