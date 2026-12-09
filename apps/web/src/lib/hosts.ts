/**
 * Two hosts in production (/api/config): the public site (the bare domain) and the dashboard (dash.). On the site, the
 * signed in, Sign in and every app address go to the dashboard; on the dashboard, the signed out at its first page or a
 * public page go to the site. Returns the origin to go to, or null to stay (one host, as locally: never).
 */
type Hosts = { site?: string; app?: string; hosts?: Partial<Record<"eu" | "us", string>> };
type Who = { projects?: { id: string; region: "eu" | "us" }[] };
/**
 * Plus, with region hosts (eu., us.; docs/superpowers/specs/2026-11-18-regional-hosts-design.md): a project opens on its
 * region's host, and a region host sends everything else (the list, Admin, the signed out) to the dashboard and the
 * public pages to the site. Only hosts /api/config names are ever gone to.
 */
export function hostFor(cfg: Hosts | undefined, me: Who | null | undefined, here: string, path: string, pub: string | null): string | null {
  const to = route(cfg, me, here, path, pub);
  return to === here ? null : to; // never a page to the host it is on: that would reload forever
}
function route(cfg: Hosts | undefined, me: Who | null | undefined, here: string, path: string, pub: string | null): string | null {
  if (!cfg?.site || !cfg.app || cfg.site === cfg.app || me === undefined) return null;
  const regions = cfg.hosts ?? {};
  const onRegion = Object.values(regions).includes(here);
  const id = /^\/projects\/([^/?#]+)/.exec(path)?.[1];
  const region = id && me ? me.projects?.find(p => p.id === id)?.region : undefined;
  const home = region ? regions[region] : undefined;
  if (onRegion) {
    if (pub) return cfg.site;
    if (!me || !id) return cfg.app;
    return home && home !== here ? home : null;
  }
  if (home && home !== here) return home;
  if (here === cfg.site && (me || (!pub && path !== "/"))) return cfg.app;
  if (here === cfg.app && me === null && (pub || path === "/")) return cfg.site;
  return null;
}

/**
 * Whether to show the public, signed-out view: no session (`null`), or the sign-in check failed on the landing or a
 * public page. A crawler that may not call /api (Googlebot with an old robots.txt) or an outage still gets the page,
 * not "Can't reach nextanalytica", which Google files as a soft 404. The app's own pages keep the error.
 */
export function signedOut(me: { data: unknown; isError: boolean }, path: string, pub: string | null): boolean {
  return me.data === null || (me.isError && (path === "/" || pub !== null));
}

/** Whether the page is on one of our own hosts (nextanalytica.app and its subdomains), where /api/config needn't be waited for. */
export const ourHost = (hostname: string): boolean => hostname === "nextanalytica.app" || hostname.endsWith(".nextanalytica.app");

/**
 * What a signed-out visitor sees: the landing at /, a public page at its address, Sign in anywhere else. A self-host
 * has no public site: Sign in is its first screen, at / and at the public pages' addresses too.
 */
export function signedOutView(path: string, pub: string | null, selfHosted: boolean): "public" | "landing" | "signin" {
  if (selfHosted) return "signin";
  if (pub) return "public";
  return path === "/" ? "landing" : "signin";
}

/** What `hostFor` gets: nothing on a self-host, so nobody is sent to another host whatever SITE_URL or APP_URL an operator set. */
export const routingConfig = <C extends { selfHosted?: boolean }>(cfg: C | undefined): C | undefined => (cfg?.selfHosted ? undefined : cfg);

/** A self-host has no public pages: a signed-in member at one of their old addresses goes to `/`. */
export const leavesPublic = (selfHosted: boolean, pub: string | null, signedIn: boolean): boolean => selfHosted && pub !== null && signedIn;

/** How often a failed /api/config is asked again: on our hosts as the query client's default always did (3 times); elsewhere never, so a self-host isn't kept waiting. */
export const configRetry = (hostname: string): number | false => (ourHost(hostname) ? 3 : false);
