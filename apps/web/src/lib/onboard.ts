/**
 * What the Install button copies. The connection belongs to the person (one per agent, for all their projects), so:
 * once their agent is connected, a short message about this project, with nothing to install (pasting it again can't
 * break a working connection); before that, the setup message, which signs in in the browser. "Install with your agent"
 * in Site always gives the setup message (a second computer, Cursor). A key is only for where nobody can sign in, made
 * on purpose in Site > For developers > Keys (`newKey`): a key in a client's settings keeps that client from offering the sign-in again.
 */
import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api.ts";
import { qc } from "./client.ts";
import type { Config } from "./queries.ts";
import { askText, keyText, onboardText } from "./tag.ts";

/**
 * The install's addresses: what the app already has (the config query's cache), else asked now. A failed answer is not
 * kept, so the next message asks again; this one names ours (the defaults).
 */
const install = (client: QueryClient): Promise<Partial<Config>> =>
  client.fetchQuery({ queryKey: ["config"], queryFn: () => api<Config>("/config"), staleTime: Infinity }).catch((): Partial<Config> => ({}));

export const setupMessage = async (domain: string, client: QueryClient = qc): Promise<string> => {
  const c = await install(client);
  return onboardText(domain, { mcp: c.mcp, app: c.selfHosted ? c.app : undefined, wizard: c.selfHosted ? false : undefined, mobile: c.selfHosted ? false : undefined });
};

/** A new key and what to do with it, for a server or a script; named after the project it was made from, unless named. */
export async function newKey(domain: string, scope: "read" | "write" = "write", named?: string, client: QueryClient = qc): Promise<string> {
  const date = new Date().toLocaleDateString("en", { month: "short", day: "numeric" });
  const name = named || (scope === "read" ? `Read-only key, from ${domain}, ${date}` : `Key for a server, from ${domain}, ${date}`);
  const k = await api<{ key: string }>("/agent-keys", { method: "POST", body: { name, access: scope } });
  return keyText(k.key, (await install(client)).mcp);
}

export const onboardMessage = (domain: string, connected: boolean): Promise<string> =>
  connected ? Promise.resolve(askText(domain)) : setupMessage(domain);
