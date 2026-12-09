/**
 * Connectors (BACKLOG E11, A34): we are the MCP client of a tool's own MCP server (Linear, HubSpot, Wix, a team's own).
 *
 * - Sign-in, as the MCP authorization spec has it: the server's protected-resource metadata names its authorization
 *   server; we register once (dynamic registration) and send the person there with PKCE and the server as the
 *   resource; the code comes back to our callback and becomes tokens, which the caller seals in the secrets store.
 * - Calls: a fresh connection per call with the access token as a bearer, `tools/list` (every page) or `tools/call`,
 *   bounded in time and size. No error or result carries the token.
 *
 * Every request goes through `publicFetch`: https only, a host by its name (never an IP), no redirect followed by the
 * fetch itself, an answer of at most 5 MB, and an address that resolves to a private network is refused inside the
 * connection's own DNS lookup (SSRF). Tests may allow plain http on loopback.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  discoverAuthorizationServerMetadata, discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization, UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { Agent, fetch as undiciFetch } from "undici";
import { scrubText } from "./logger.ts";
import { ipHost, publicLookup } from "./sitecheck.ts";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const agent = new Agent({ connect: { lookup: publicLookup as never } });
const MAX_BODY = 5 * 1024 * 1024;

/**
 * A fetch that reaches only public https addresses (`loopback` lets tests use http://127.0.0.1). Node connects to an IP
 * without calling the lookup that refuses private addresses, so a host given as an IP is refused here, on every call.
 * A redirect is never followed by the fetch itself, where no hop would be checked: the SDK follows same-origin ones
 * through this fetch again, and anything else gets the redirect refused.
 */
export function publicFetch(o: { loopback?: boolean } = {}): typeof fetch {
  return (async (u: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof u === "string" || u instanceof URL ? u : u.url);
    const local = o.loopback && url.protocol === "http:" && LOOPBACK.has(url.hostname);
    if (url.protocol !== "https:" && !local) throw new Error("Only https addresses can be connected.");
    if (!local && ipHost(url)) throw new Error("Use the server's public host name, not an IP address.");
    const fenced = { ...init, redirect: init?.redirect === "manual" ? "manual" : "error" } as RequestInit;
    return capped(local ? await fetch(u, fenced) : (await undiciFetch(url, { ...(fenced as object), dispatcher: agent } as never) as unknown as Response));
  }) as typeof fetch;
}

/**
 * The answer with its body cut at 5 MB: the server is someone else's and chooses how much it sends, while the SDK reads
 * a JSON answer whole and parses it in a process every customer shares.
 */
function capped(res: Response): Response {
  if (!res.body) return res;
  const tooLarge = () => new ConnectorError("Its answer is too large (over 5 MB)", "http");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BODY) { void res.body.cancel().catch(() => {}); throw tooLarge(); }
  // read by hand rather than piped: a pipe left behind by an aborted call rejects with no one listening
  const reader = res.body.getReader();
  let size = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (done) return c.close();
        size += value.byteLength;
        if (size > MAX_BODY) { c.error(tooLarge()); void reader.cancel().catch(() => {}); return; }
        c.enqueue(value);
      } catch (e) { c.error(e); }
    },
    cancel(reason) { return reader.cancel(reason).catch(() => {}); },
  });
  const out = new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  Object.defineProperty(out, "url", { value: res.url }); // the SDK reads where a redirect came from
  return out;
}

/** A connector's server address as typed: https, a host by its name (not an IP), no credentials in it, no fragment. Null if it isn't one. */
export function serverUrl(input: unknown, o: { loopback?: boolean } = {}): URL | null {
  try {
    const u = new URL(String(input ?? "").trim());
    const local = o.loopback && u.protocol === "http:" && LOOPBACK.has(u.hostname);
    if ((u.protocol !== "https:" && !local) || (!local && ipHost(u)) || u.username || u.password || u.hash) return null;
    return u;
  } catch { return null; }
}

export type McpTool = { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, unknown> };

/** A connector call that failed, typed: "auth" (sign in again), "timeout", "http" (a status), "provider" (its own error, in `reason`). `message` is ours. */
export class ConnectorError extends Error {
  constructor(message: string, readonly kind: "auth" | "timeout" | "http" | "provider", readonly status?: number, readonly reason?: string) { super(scrubText(message)); this.name = "ConnectorError"; } // a tool's words may carry a token: scrubbed before anyone stores or shows them
}

export const CALL_TIMEOUT_MS = 30_000;
const MAX_RESULT = 20_000;
/** What we keep of a server's tools (they are stored with the connector and read back for every agent's context). */
const MAX_TOOLS = 500, MAX_TOOLS_SIZE = 1_000_000;

async function withClient<T>(url: string, auth: { bearer?: string; headers?: Record<string, string> }, http: typeof fetch, timeoutMs: number, fn: (c: Client, signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  const client = new Client({ name: "nextanalytica", version: "1.0.0" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { ...auth.headers, ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}) } },
    fetch: (u, init) => http(u, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new ConnectorError("It didn't answer in time", "timeout")); }, timeoutMs); });
  try {
    return await Promise.race([(async () => { await client.connect(transport); return fn(client, ac.signal); })(), late]);
  } catch (e) {
    throw tidy(e, auth.bearer);
  } finally {
    clearTimeout(timer);
    void client.close().catch(() => {});
  }
}

function tidy(e: unknown, secret?: string): Error {
  if (e instanceof ConnectorError) return e;
  const code = e instanceof StreamableHTTPError ? e.code : undefined;
  if (e instanceof UnauthorizedError || code === 401 || code === 403) return new ConnectorError("It needs signing in again", "auth", code);
  if ((e instanceof Error && e.name === "AbortError") || (e instanceof McpError && e.code === -32001)) return new ConnectorError("It didn't answer in time", "timeout");
  if (typeof code === "number") return new ConnectorError(`It couldn't complete the request (HTTP ${code})`, "http", code);
  if (e instanceof McpError) {
    const reason = (secret ? String(e.message).replaceAll(secret, "[token]") : String(e.message)).slice(0, 200);
    return new ConnectorError("It couldn't complete the request", "provider", undefined, reason);
  }
  return new ConnectorError("It couldn't complete the request (no answer)", "http");
}

/** The server's tools, every page: the first 500, and only while they fit in 1 MB as JSON. */
export async function listTools(url: string, auth: { bearer?: string; headers?: Record<string, string> }, http: typeof fetch): Promise<McpTool[]> {
  return withClient(url, auth, http, CALL_TIMEOUT_MS, async (c, signal) => {
    const out: McpTool[] = [];
    let cursor: string | undefined, size = 1; // the list's JSON: "[", then each tool and the comma or "]" after it
    for (let page = 0; page < 20; page++) {
      const r = await c.listTools(cursor ? { cursor } : undefined, { signal });
      for (const t of r.tools) {
        const tool: McpTool = { name: t.name, description: (t.description ?? "").slice(0, 1000), inputSchema: t.inputSchema as Record<string, unknown>, ...(t.annotations ? { annotations: t.annotations as Record<string, unknown> } : {}) };
        size += JSON.stringify(tool).length + 1;
        if (out.length >= MAX_TOOLS || size > MAX_TOOLS_SIZE) return out;
        out.push(tool);
      }
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    return out;
  });
}

type Part = { type: string; text?: string; uri?: string; resource?: { uri?: string; mimeType?: string; text?: string } };
const partText = (p: Part) => p.type === "text" && typeof p.text === "string" ? p.text
  : p.type === "resource" && p.resource ? (typeof p.resource.text === "string" ? `${p.resource.uri ?? ""}:\n${p.resource.text}` : `[file ${p.resource.uri ?? ""}, not shown]`)
  : p.type === "resource_link" && typeof p.uri === "string" ? `[link: ${p.uri}]` : `[${p.type} content]`;

/** One tool call: its text (cut at 20,000 characters) and whether the tool reported an error. */
export async function callTool(url: string, auth: { bearer?: string; headers?: Record<string, string> }, tool: string, args: unknown, http: typeof fetch, timeoutMs = CALL_TIMEOUT_MS): Promise<{ text: string; isError: boolean }> {
  return withClient(url, auth, http, timeoutMs, async (c, signal) => {
    const r = await c.callTool({ name: tool, arguments: (args && typeof args === "object" ? args : {}) as Record<string, unknown> }, undefined, { timeout: timeoutMs, signal });
    let text = (Array.isArray(r.content) ? (r.content as Part[]) : []).map(partText).join("\n");
    if (!text && r.structuredContent) text = JSON.stringify(r.structuredContent);
    if (text.length > MAX_RESULT) text = text.slice(0, MAX_RESULT) + "[… cut at 20,000 characters]";
    return { text, isError: r.isError === true };
  });
}

// ---- sign-in (OAuth 2.1 with PKCE, as the MCP spec has clients do it)

/** What a sign-in keeps: the tokens, where to refresh them, and the resource they were given for. Sealed whole by the caller. */
export interface Kept { access: string; refresh?: string; expiresAt?: number; as: string; clientId: string; resource?: string }

/**
 * The resource a sign-in asks for: the server's address without its query (Klaviyo's `?read-only=true`, LaunchDarkly's
 * `?toolsets=`), which only chooses what the server offers. RFC 8707 says a resource should carry no query, and the
 * servers' own metadata names it without one.
 */
export const resourceOf = (server: string): URL => { const u = new URL(server); u.search = ""; u.hash = ""; return u; };
/** Our client registrations at authorization servers (one per server), kept by the caller. */
export interface Clients { get(as: string): Promise<OAuthClientInformationMixed | null>; set(as: string, c: OAuthClientInformationMixed): Promise<void> }

/**
 * Whether to register again: none kept, or the kept one doesn't name this host's callback (it was made on dash, before
 * the regional app servers; or on the other region's host).
 */
export function needsRegistration(client: { client_id: string; redirect_uris?: unknown } | null, redirectUri: string): boolean {
  return !client || !Array.isArray(client.redirect_uris) || !client.redirect_uris.map(String).includes(redirectUri);
}
/**
 * The client to refresh a kept token with: the one that got it. Our registrations are public clients (PKCE, no secret),
 * so its id is all a server needs, even after a new registration replaced the kept one.
 */
export function clientFor<C extends { client_id: string }>(kept: C | null, clientId: string): C | { client_id: string } {
  return kept?.client_id === clientId ? kept : { client_id: clientId };
}

/**
 * Begins a sign-in: discovery, our registration (again only when the kept one lacks this callback), the authorization
 * address to send the person to. `redirectUris` are every host's callback, so one registration serves them all.
 */
export async function startSignIn(o: { server: string; redirectUri: string; redirectUris?: string[]; state: string; clients: Clients; http: typeof fetch; clientName?: string }) {
  const unavailable = () => new ConnectorError("Its sign-in isn't available", "auth");
  const info = await discoverOAuthServerInfo(o.server, { fetchFn: o.http }).catch(() => { throw unavailable(); });
  const meta = info.authorizationServerMetadata, as = info.authorizationServerUrl;
  let client = await o.clients.get(as);
  if (needsRegistration(client as { client_id: string; redirect_uris?: unknown } | null, o.redirectUri)) {
    if (meta && !meta.registration_endpoint) throw new ConnectorError("It doesn't let new apps sign in by themselves: ask its maker, or use an API key", "auth");
    client = await registerClient(as, {
      metadata: meta, fetchFn: o.http,
      clientMetadata: { client_name: o.clientName ?? "nextanalytica", redirect_uris: [...new Set([o.redirectUri, ...(o.redirectUris ?? [])])], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
    }).catch(() => { throw unavailable(); });
    await o.clients.set(as, client);
  }
  if (!client) throw unavailable(); // registered above when none was kept
  const scope = info.resourceMetadata?.scopes_supported?.join(" ");
  const begun = await startAuthorization(as, { metadata: meta, clientInformation: client, redirectUrl: o.redirectUri, state: o.state, resource: resourceOf(o.server), ...(scope ? { scope } : {}) })
    .catch(() => { throw unavailable(); });
  return { url: begun.authorizationUrl.toString(), verifier: begun.codeVerifier, as, clientId: client.client_id };
}

const keep = (t: OAuthTokens, as: string, clientId: string, resource: URL): Kept => ({ access: t.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), ...(t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1000 } : {}), as, clientId, resource: resource.href });

/** Ends a sign-in: the code for tokens, by the client that asked. */
export async function finishSignIn(o: { server: string; as: string; clientId: string; code: string; verifier: string; redirectUri: string; clients: Clients; http: typeof fetch }): Promise<Kept> {
  // the client that began it (its id kept with the sign-in), even if another host has registered since
  const client = clientFor(await o.clients.get(o.as), o.clientId) as OAuthClientInformationMixed;
  try {
    const meta = await discoverAuthorizationServerMetadata(o.as, { fetchFn: o.http });
    const resource = resourceOf(o.server);
    const t = await exchangeAuthorization(o.as, { metadata: meta, clientInformation: client, authorizationCode: o.code, codeVerifier: o.verifier, redirectUri: o.redirectUri, resource, fetchFn: o.http });
    return keep(t, o.as, client.client_id, resource);
  } catch { throw new ConnectorError("It didn't give access", "auth"); }
}

/** A working access token: the kept one with more than five minutes left, else refreshed (`next` is what to seal again). */
export async function freshToken(o: { server: string; kept: Kept; clients: Clients; http: typeof fetch }): Promise<{ access: string; next?: Kept }> {
  const k = o.kept;
  if (!k.expiresAt || k.expiresAt - Date.now() > 300_000) return { access: k.access };
  const client = clientFor(await o.clients.get(k.as), k.clientId) as OAuthClientInformationMixed;
  if (!k.refresh) throw new ConnectorError("It needs signing in again", "auth");
  try {
    const meta = await discoverAuthorizationServerMetadata(k.as, { fetchFn: o.http });
    // a token kept before the resource was (2026-11-30) was given for the whole address, query and all
    const resource = new URL(k.resource ?? o.server);
    const t = await refreshAuthorization(k.as, { metadata: meta, clientInformation: client, refreshToken: k.refresh, resource, fetchFn: o.http });
    const next = { ...keep(t, k.as, client.client_id, resource), refresh: t.refresh_token ?? k.refresh };
    return { access: next.access, next };
  } catch { throw new ConnectorError("It needs signing in again", "auth"); }
}

/** Takes the tokens back at the server (RFC 7009), best effort: never an error. */
export async function revoke(o: { kept: Kept; clients: Clients; http: typeof fetch }): Promise<"revoked" | "not-offered" | "failed"> {
  try {
    const meta = await discoverAuthorizationServerMetadata(o.kept.as, { fetchFn: o.http });
    const end = (meta as { revocation_endpoint?: string } | undefined)?.revocation_endpoint;
    if (!end) return "not-offered";
    // The authorization server names this address, so it is fenced as a connector's own is (plain http on loopback only
    // where the authorization server itself is, in tests), and a redirect from it is refused: followed, it would carry
    // the token's POST on to an address nobody checked.
    const at = serverUrl(end, { loopback: new URL(o.kept.as).protocol === "http:" });
    if (!at) return "failed";
    const res = await o.http(at, { method: "POST", redirect: "error", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: o.kept.refresh ?? o.kept.access, token_type_hint: o.kept.refresh ? "refresh_token" : "access_token", client_id: o.kept.clientId }) });
    return res.ok ? "revoked" : "failed";
  } catch { return "failed"; }
}
