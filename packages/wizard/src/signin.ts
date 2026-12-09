/**
 * Sign-in from the terminal, with the MCP server's own OAuth: the wizard names itself by its client document on
 * nextanalytica.app (the sign-in page then says who vouches for it; another server, or a missing document, gets a
 * client registered on the spot), listens on a loopback port, opens the sign-in page (which creates the account for a new email) and trades the code that
 * comes back for an access token (PKCE). The token is kept in memory only, never written to a file, and revoked when
 * the wizard is done. With no browser on this computer, the person opens the address elsewhere and pastes back the
 * address the browser ends on.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export const MCP_URL = "https://mcp.nextanalytica.app/mcp";
/** The wizard's client document (apps/web/public/oauth/wizard.json): its address is the client id on the cloud. */
export const WIZARD_CLIENT = "https://nextanalytica.app/oauth/wizard.json";
/** The sign-in link in the email works for 15 minutes; so does the wait. */
const WAIT_MS = 15 * 60_000;

const b64 = (b: Buffer) => b.toString("base64url");
export const pkce = (verifier = b64(randomBytes(32))) => ({ verifier, challenge: b64(createHash("sha256").update(verifier).digest()) });

/** The code in the address the browser was sent back to. Throws what to tell the person when there is none. */
export function codeFrom(address: string, state: string): string {
  let u: URL;
  try { u = new URL(address.trim()); } catch { throw new Error("That isn't the address the browser ended on (it starts with http://127.0.0.1)."); }
  if (u.searchParams.get("error") === "access_denied") throw new Error("You pressed Cancel, so nothing was set up.");
  const code = u.searchParams.get("code");
  if (!code || u.searchParams.get("state") !== state) throw new Error("That sign-in isn't the one this wizard started. Run the wizard again.");
  return code;
}

export interface SignInOptions {
  mcpUrl?: string;
  fetch?: typeof fetch;
  /** Opens the address in the person's browser; a failure is fine, the address is printed too. */
  open: (url: string) => void;
  say: (s: string) => void;
  /** The address the person pastes when the browser is on another computer; absent with no keyboard. */
  paste?: (signal: AbortSignal) => Promise<string>;
  waitMs?: number;
}
export interface Session { token: string; mcpUrl: string; revoke: () => Promise<void> }

export async function signIn(o: SignInOptions): Promise<Session> {
  const mcpUrl = o.mcpUrl ?? MCP_URL, f = o.fetch ?? fetch, at = (path: string) => new URL(path, mcpUrl).href;
  const form = (path: string, body: Record<string, string>) => f(at(path), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), signal: AbortSignal.timeout(15_000) });
  const { verifier, challenge } = pkce(), state = b64(randomBytes(16)), done = new AbortController();

  let landed!: (address: string) => void;
  const back = new Promise<string>(resolve => { landed = resolve; });
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname !== "/callback") return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<!doctype html><meta charset=utf-8><title>nextanalytica</title><p style=\"font:16px/1.5 sans-serif;margin:48px\">You can close this page and go back to the terminal.</p>");
    landed(u.href);
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
  try {
    const known = mcpUrl === MCP_URL && (await f(WIZARD_CLIENT, { signal: AbortSignal.timeout(15_000) }).then(r => r.ok, () => false));
    const reg = known ? new Response(JSON.stringify({ client_id: WIZARD_CLIENT })) : await f(at("/register"), { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ client_name: "nextanalytica wizard", redirect_uris: [redirect], grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
    const clientId = reg.ok ? ((await reg.json()) as { client_id?: unknown }).client_id : undefined;
    if (typeof clientId !== "string") throw new Error(reg.status === 429 ? "Too many sign-ins from here: try again in an hour." : "Couldn't reach nextanalytica.");

    const url = new URL(at("/authorize"));
    for (const [k, v] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state, resource: mcpUrl })) url.searchParams.set(k, v);
    o.say(`Sign in to nextanalytica in your browser (a new email gets an account). If it didn't open, open this address:\n\n${url.href}\n`);
    if (o.paste) o.say("No browser on this computer? Open the address on another one. After Allow, its browser lands on a page that can't load: copy that page's address (http://127.0.0.1…) and paste it here.\n");
    o.open(url.href);

    const waits: Promise<string>[] = [back, new Promise((_, reject) => setTimeout(() => reject(new Error("Nobody signed in for 15 minutes. Run the wizard again.")), o.waitMs ?? WAIT_MS).unref())];
    // a paste that was aborted (the browser came back first) or closed is not an answer
    if (o.paste) waits.push(o.paste(done.signal).catch(() => new Promise<string>(() => {})));
    const code = codeFrom(await Promise.race(waits), state);

    const r = await form("/token", { grant_type: "authorization_code", code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: mcpUrl });
    const token = r.ok ? ((await r.json()) as { access_token?: unknown }).access_token : undefined;
    if (typeof token !== "string") throw new Error("The sign-in didn't finish. Run the wizard again.");
    // revoking the access token ends its refresh token too; if it can't be reached, the token ends by itself in an hour
    return { token, mcpUrl, revoke: async () => { await form("/revoke", { token, client_id: clientId }).catch(() => {}); } };
  } finally {
    done.abort();
    server.close();
    server.closeAllConnections?.();
  }
}

/** Calls one of the MCP server's tools as the signed-in person and gives its answer (the tools answer in JSON). */
export async function callTool<T>(s: Pick<Session, "token" | "mcpUrl">, name: string, args: Record<string, unknown> = {}, f: typeof fetch = fetch): Promise<T> {
  const r = await f(s.mcpUrl, { method: "POST", signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${s.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  if (!r.ok) throw new Error(r.status === 401 ? "The sign-in ended. Run the wizard again." : "Couldn't reach nextanalytica.");
  const body = await r.text();
  // one JSON answer, or the same as a server-sent event (`data: {…}`)
  const line = (r.headers.get("content-type") ?? "").includes("text/event-stream") ? body.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5)).find(l => l.includes('"id"')) ?? "" : body;
  let m: { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  try { m = JSON.parse(line); } catch { throw new Error("Couldn't read nextanalytica's answer."); }
  const text = m.result?.content?.[0]?.text ?? "";
  if (m.error || m.result?.isError) throw new Error(m.error?.message || text || "nextanalytica refused.");
  try { return JSON.parse(text) as T; } catch { throw new Error("Couldn't read nextanalytica's answer."); }
}

export interface Project { project: string; id: string; role?: string }
export const listProjects = (s: Session, f?: typeof fetch) => callTool<Project[]>(s, "list_projects", {}, f);

/** A project's tag key: a new project by this name (the same name gives the same project), or an existing one's. */
export async function tagKey(s: Session, p: { name: string } | { id: string }, f?: typeof fetch): Promise<string> {
  const text = "id" in p ? (await callTool<{ script?: string }>(s, "get_tag", { project: p.id }, f)).script : (await callTool<{ tag_key?: string }>(s, "create_project", { name: p.name }, f)).tag_key;
  const key = text?.match(/na_[A-Za-z0-9_-]{8,64}/)?.[0];
  if (!key) throw new Error("nextanalytica gave no tag key for the project.");
  return key;
}
