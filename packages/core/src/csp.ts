import { OUR_HOSTS } from "./hosts.ts";

/**
 * Does a site's Content-Security-Policy let our tag in (DATA-ARCHITECTURE A21, §7.16; BACKLOG E4.2)? The tag is an
 * external script from our host, and it sends events back to the same host, so a policy must allow that host in
 * `script-src` and `connect-src` (each falls back to `default-src`). Returns the lines to add, or none.
 */
export const TAG_HOST = OUR_HOSTS.tagHost;

type Policy = Map<string, string[]>;
const parse = (p: string): Policy => new Map(p.split(";").map(d => d.trim().split(/\s+/)).filter(x => x[0]).map(([k, ...v]) => [k!.toLowerCase(), v.map(t => t.toLowerCase())]));

function allows(sources: string[] | undefined, host: string): boolean {
  if (!sources) return true;                    // no directive and no default-src: nothing restricted
  if (sources.includes("'none'")) return false;
  return sources.some(s => s === "*" || s === "https:" || s === host || s === `https://${host}` || s === `https://${host}/`
    || (s.startsWith("*.") && host.endsWith(s.slice(1))) || (s.startsWith("https://*.") && host.endsWith(s.slice(9))));
}

/** The directives to add so every given policy (header and meta, all enforced together) lets the tag work. */
export function cspFixes(policies: string[], host = TAG_HOST): string[] {
  const fixes = new Set<string>();
  for (const raw of policies.filter(p => p.trim())) {
    const p = parse(raw), dflt = p.get("default-src");
    for (const dir of ["script-src", "connect-src"]) {
      const list = p.get(dir) ?? dflt;
      if (!allows(list, host)) fixes.add(`${dir} https://${host}`);
      // with 'strict-dynamic', host sources are ignored: our script needs the page's nonce instead
      if (dir === "script-src" && list?.includes("'strict-dynamic'")) fixes.add(`script-src: give our script tag your nonce ('strict-dynamic' ignores hosts)`);
    }
  }
  return [...fixes];
}
