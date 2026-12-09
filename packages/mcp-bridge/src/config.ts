/** Where the bridge connects, where it keeps the sign-in, and what it calls itself. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_SERVER = "https://mcp.nextanalytica.app/mcp";
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The package's version, read from its package.json (one folder up from src/ and from dist/). */
export const VERSION: string = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

export const userAgent = () => `nextanalytica-mcp/${VERSION}`;

/** Our server, or NEXTANALYTICA_MCP_URL's: https, or http on this computer only. */
export function serverUrl(env: NodeJS.ProcessEnv): URL {
  const raw = env.NEXTANALYTICA_MCP_URL?.trim() || DEFAULT_SERVER;
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`NEXTANALYTICA_MCP_URL isn't an address: ${raw}`); }
  if (u.protocol === "https:" || (u.protocol === "http:" && LOCAL.has(u.hostname))) return u;
  throw new Error("NEXTANALYTICA_MCP_URL must be https (http only for localhost).");
}

/** <config>/nextanalytica: $XDG_CONFIG_HOME or ~/.config on Linux and macOS, %APPDATA% on Windows. */
export function configDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string {
  const base = platform === "win32" ? (env.APPDATA || join(home, "AppData", "Roaming")) : (env.XDG_CONFIG_HOME || join(home, ".config"));
  return join(base, "nextanalytica");
}
