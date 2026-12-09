/**
 * The project's windows are addressed by `?w=`: four windows (Site, Connections, Agent, Access) and Storage (keep),
 * each with inner pages after a slash. `parseWindow` is the one parser: it takes a new address or an old link
 * (`tracking`, `sources`, `skill:<uuid>` …) and gives the new address, or undefined for anything else.
 */
export type Win = "site" | "connections" | "agent" | "access" | "keep" | "start";
export type WinPage = `${"site" | "connections" | "agent" | "access"}/${string}`;

const UUID = "[0-9a-f-]{36}";
const TOOL = "[a-z0-9-]{1,60}";
const NEW = new RegExp(`^(site|keep|connections|agent|access|start)$|^(?:`
  + `site/(?:tags|keys|keys/server|keys/new|other-tool|delete|confirm:(?:token|server-key|server-key-delete))`
  + `|connections/(?:all|activity|tool:${TOOL}(?:/actions|/disconnect)?)`
  + `|agent/(?:connect|about|answers|memory|skills|add|write|schedules|skill:${UUID})`
  + `|access/(?:rules|requests|request:${UUID}|incident:${UUID}|confirm:[a-z0-9-]{1,30}:[A-Za-z0-9_-]{1,60})`
  + `)$`);

/** Old `?w=` values, so links and bookmarks from before the four windows keep working. */
const OLD: Record<string, string> = {
  tracking: "site", tags: "site/tags", sources: "connections", connectors: "connections",
  skills: "agent", knows: "agent/about", security: "access",
};
const OLD_ONE = new RegExp(`^(?:(?:skill|team):(${UUID})|src:([a-z0-9-]{1,40})|conn:(${TOOL}))$`);

export function parseWindow(w: unknown): string | undefined {
  if (typeof w !== "string" || w.length > 120) return undefined;
  if (NEW.test(w)) return w;
  if (Object.hasOwn(OLD, w)) return OLD[w];
  const m = OLD_ONE.exec(w);
  if (!m) return undefined;
  return m[1] ? `agent/skill:${m[1]}` : `connections/tool:${m[2] ?? m[3]}`;
}


/** Storage (`keep`) is the cloud's "keep a longer history" ask; a self-host has no paid option, so it never opens there. */
export const showsKeep = (w: string | undefined, selfHosted: boolean): boolean => w === "keep" && !selfHosted;
