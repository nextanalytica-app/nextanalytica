/**
 * The addresses an install shows to people and their agents: the tag's host, the MCP server's address and the web
 * app's origin. Ours unless a self-host names its own (TAG_HOST, MCP_URL, APP_URL). The values are operator input that
 * ends up in HTML a customer pastes and in a pattern, so a bad one is refused at start-up, never passed on.
 */
export interface InstallHosts {
  selfHosted: boolean;
  /** The tag's origin, `https://` and its host. */
  tag: string;
  /** The tag's host with any port. */
  tagHost: string;
  /** The MCP server's full address, `/mcp` included. */
  mcp: string;
  /** The web app's origin. */
  app: string;
}

export const OUR_HOSTS: InstallHosts = { selfHosted: false, tag: "https://t.nextanalytica.app", tagHost: "t.nextanalytica.app", mcp: "https://mcp.nextanalytica.app/mcp", app: "https://dash.nextanalytica.app" };

/** A host name (letters, digits and hyphens in dot-separated labels) and an optional port: nothing a tag line could break on. */
const HOST = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*(:\d{1,5})?$/;

/** The URL parser every runtime has, declared here since this package compiles without DOM types (as channels.ts). */
declare class URL { constructor(url: string); readonly protocol: string; readonly href: string; readonly origin: string }

function httpUrl(name: string, value: string): URL {
  let u: URL;
  try { u = new URL(value); } catch { throw new Error(`${name} must be an http(s) address, like https://example.com`); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`${name} must be an http(s) address, like https://example.com`);
  return u;
}

export function installHosts(env: Record<string, string | undefined>): InstallHosts {
  const tagHost = (env.TAG_HOST?.trim() || OUR_HOSTS.tagHost).toLowerCase(); // hosts are case-insensitive; the CSP advice compares lowercase
  const [name = "", port] = tagHost.split(":");
  if (!HOST.test(tagHost) || name.length > 253 || (port !== undefined && (Number(port) < 1 || Number(port) > 65535))) throw new Error(`TAG_HOST must be a host name, like t.example.com (no https://, path or spaces; a port from 1 to 65535)`);
  const mcp = env.MCP_URL?.trim();
  const app = env.APP_URL?.trim();
  return {
    selfHosted: env.SELF_HOSTED === "on",
    tag: `https://${tagHost}`,
    tagHost,
    mcp: mcp ? httpUrl("MCP_URL", mcp).href : OUR_HOSTS.mcp,
    app: app ? httpUrl("APP_URL", app).origin : OUR_HOSTS.app,
  };
}
