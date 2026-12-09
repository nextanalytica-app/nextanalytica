/**
 * Connect a site from a CMS plugin (the WordPress plugin's "Connect nextanalytica" button): the plugin sends the admin
 * to `/connect?site=…&return=…&state=…`; the person picks or makes a project, and the browser goes back to `return` with
 * the project key and the same state. The key is public (it's in every page), so only the browser carries it; the
 * checks here make sure it only goes back to the site being connected.
 */
import { isDevHost } from "@nextanalytica/core/devhosts";
import type { Region } from "./api.ts";

/** Who a mode of the Connect screen answers, instead of sending the project key back to a site. */
export interface ConnectVia {
  /** Where the browser goes back to, in words: "Cancel and go back to <name>". */
  name: string;
  /** The one region its projects are in. */
  region: Region;
  /** The lead's second sentence. */
  then: string;
  /** What goes back for the chosen project, in place of `na_key`. `host`: the region's API. */
  answer(projectId: string, host?: string): Promise<Record<string, string>>;
}

/** A mode of the Connect screen (ee/'s): its request from the link's query, an error to show, or null when the link isn't its own. */
export interface ConnectMode { parse(q: URLSearchParams): ConnectRequest | { error: string } | null }

export type ConnectRequest = {
  /** The site's origin. */
  site: string;
  /** Its host: lower case, no port, no leading `www.`. */
  host: string;
  /** A development host: the project is made by name, with no domain. */
  dev: boolean;
  /** Where the browser goes back to: the plugin's settings page, on the site's host. */
  ret: string;
  state: string;
  /** A mode's link: who answers for the chosen project, in place of the key. */
  via?: ConnectVia;
};

export const INCOMPLETE = "This link to connect a site is incomplete. Start again from your site's nextanalytica settings.";
const ELSEWHERE = "This link would send your project key to another address than the site, so it was stopped.";
const TOO_LONG = "This site's address is too long to connect here. Paste the project key in the plugin instead.";
const RETURN_MAX = 300;
export const STATE = /^[A-Za-z0-9_-]{32,64}$/;

const url = (s: string) => { try { return new URL(s); } catch { return null; } };
/** A host as projects keep it: lower case, no `www.` (the URL parser already drops the port from `hostname`). */
export const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, "");
/** https, or http on a development host. */
const allowed = (u: URL) => u.protocol === "https:" || (u.protocol === "http:" && isDevHost(u.host));

/** The link's request: a mode that knows the link answers for it; any other link gets the checks below. */
export function parseConnect(search: string, modes: ConnectMode[] = []): ConnectRequest | { error: string } {
  const q = new URLSearchParams(search);
  for (const m of modes) { const r = m.parse(q); if (r) return r; }
  const siteRaw = q.get("site"), ret = q.get("return"), state = q.get("state");
  if (!siteRaw || !ret || !state || !STATE.test(state)) return { error: INCOMPLETE };
  const site = url(siteRaw);
  if (!site || (site.protocol !== "https:" && site.protocol !== "http:")) return { error: INCOMPLETE };
  if (ret.length > RETURN_MAX) return { error: TOO_LONG };
  const back = url(ret);
  if (!back || !allowed(site) || !allowed(back) || back.host.toLowerCase() !== site.host.toLowerCase()) return { error: ELSEWHERE };
  return { site: site.origin, host: bareHost(site.hostname), dev: isDevHost(site.host), ret, state };
}

/** The return address with our answer added to its query. */
export function backTo(ret: string, params: Record<string, string>): string {
  return ret + (ret.includes("?") ? "&" : "?") + new URLSearchParams(params).toString();
}

/** The project whose domain is the site's comes first; the rest keep their order. */
export function sortForHost<T extends { domain: string | null }>(projects: T[], host: string): T[] {
  const mine = (p: T) => p.domain != null && bareHost(p.domain) === host;
  return [...projects.filter(mine), ...projects.filter(p => !mine(p))];
}
