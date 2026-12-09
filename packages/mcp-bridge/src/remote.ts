/** The connection to nextanalytica's MCP server: streamable HTTP, with an agent key or the browser sign-in. */
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { userAgent } from "./config.js";

/** With `auth`, pass its locked `fetch` too: the SDK makes its refresh requests through the transport's fetch. */
export function remoteTransport(url: URL, o: { key?: string; auth?: OAuthClientProvider; fetch?: FetchLike }): StreamableHTTPClientTransport {
  const headers: Record<string, string> = { "User-Agent": userAgent() };
  if (o.key) headers.Authorization = `Bearer ${o.key}`;
  return new StreamableHTTPClientTransport(url, { requestInit: { headers }, ...(o.key ? {} : o.auth ? { authProvider: o.auth } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) });
}

export const KEYS_PLACE = "Site > For developers > Keys";

/** One sentence for a person, for what went wrong talking to the server. Never includes a token or key. */
export function explainRemoteError(e: unknown, o: { url: URL; key?: boolean }): string {
  const refused = e instanceof UnauthorizedError || (e instanceof StreamableHTTPError && e.code === 401);
  if (refused && o.key) return `nextanalytica refused the key in NEXTANALYTICA_KEY. Make a new agent key in ${KEYS_PLACE} and set it as NEXTANALYTICA_KEY, or remove NEXTANALYTICA_KEY to sign in in the browser.`;
  if (refused) return "nextanalytica needs a sign-in. Restart your MCP client to sign in in the browser, or set NEXTANALYTICA_KEY to an agent key.";
  const msg = e instanceof Error ? e.message : String(e);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|network/i.test(msg) || (e as { cause?: unknown })?.cause)
    return `nextanalytica can't be reached at ${o.url.href}. Check the connection and try again.`;
  return `nextanalytica answered with an error: ${msg.slice(0, 200)}`;
}
