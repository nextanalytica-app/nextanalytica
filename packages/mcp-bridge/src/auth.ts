/**
 * The browser sign-in (OAuthClientProvider for the SDK): the registered client, the tokens and the loopback port live
 * in the token store; one process at a time signs in or refreshes, under the lock. Our refresh tokens rotate and one
 * used twice revokes the whole sign-in, so a refresh first re-reads the store: another bridge may have refreshed already.
 */
import { randomBytes } from "node:crypto";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { TokenStore } from "./store.js";
import { withLock } from "./lock.js";
import { startLoopback, type Loopback } from "./loopback.js";

export const ENDED = "Your nextanalytica sign-in ended. Restart your MCP client to sign in again.";
/** A start-up refresh found it needs the browser after all: the loopback starts only then. */
class NeedsBrowser extends Error {}
const SIGN_IN_MS = 5 * 60_000;

export interface BridgeAuthOptions {
  store: TokenStore;
  lockFile: string;
  open: (url: URL, say: (line: string) => void) => void;
  say: (line: string) => void;
}

export class BridgeAuth implements OAuthClientProvider {
  /** Set once the bridge runs: from then on a lost sign-in never opens the browser. */
  started = false;
  private loopback?: Loopback;
  private refreshOnly = false;
  private verifier = "";
  private expectedState = "";

  constructor(private o: BridgeAuthOptions) {}

  get redirectUrl(): string { return this.loopback?.redirectUrl.href ?? `http://127.0.0.1:${this.o.store.read().port ?? 0}/callback`; }

  get clientMetadata(): OAuthClientMetadata {
    return { client_name: "nextanalytica-mcp", redirect_uris: [this.redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }

  state(): string { this.expectedState = randomBytes(16).toString("hex"); return this.expectedState; }

  clientInformation(): OAuthClientInformationMixed | undefined { return this.o.store.read().client; }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    this.o.store.write({ ...this.o.store.read(), client, port: this.loopback?.port });
  }

  tokens(): OAuthTokens | undefined {
    const t = this.o.store.read().tokens;
    if (!t) return undefined;
    const { obtained_at: _, ...tokens } = t;
    return tokens;
  }

  saveTokens(tokens: OAuthTokens): void { this.o.store.write({ ...this.o.store.read(), tokens: { ...tokens, obtained_at: Date.now() } }); }

  redirectToAuthorization(url: URL): void {
    if (this.refreshOnly) throw new NeedsBrowser();
    if (this.started) throw new Error(ENDED);
    this.o.open(url, this.o.say);
  }

  saveCodeVerifier(v: string): void { this.verifier = v; }
  codeVerifier(): string { return this.verifier; }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    const s = this.o.store.read();
    if (scope === "all") this.o.store.clear();
    else if (scope === "client") { delete s.client; delete s.tokens; this.o.store.write(s); }
    else if (scope === "tokens") { delete s.tokens; this.o.store.write(s); }
    else if (scope === "verifier") this.verifier = "";
  }

  /**
   * fetch for the SDK: a refresh runs under the lock, and if the store already holds a newer refresh token (another
   * bridge refreshed meanwhile), those tokens are answered instead of spending ours.
   */
  fetch: FetchLike = async (input, init) => {
    const params = init?.body instanceof URLSearchParams ? init.body : typeof init?.body === "string" ? new URLSearchParams(init.body) : undefined;
    if (init?.method !== "POST" || params?.get("grant_type") !== "refresh_token") return fetch(input, init);
    return withLock(this.o.lockFile, async () => {
      const saved = this.o.store.read().tokens, sent = params.get("refresh_token");
      if (saved?.refresh_token && saved.refresh_token !== sent) {
        const { obtained_at: _, ...tokens } = saved;
        return new Response(JSON.stringify(tokens), { status: 200, headers: { "content-type": "application/json" } });
      }
      const res = await fetch(input, init);
      if (res.ok) this.saveTokens(await res.clone().json() as OAuthTokens);
      return res;
    });
  };

  /** Whether the stored access token is past its lifetime (a refresh is due before the first request). */
  expired(now = Date.now()): boolean {
    const t = this.o.store.read().tokens;
    return !!t?.expires_in && t.obtained_at + t.expires_in * 1000 <= now;
  }

  /**
   * At start-up: signs in, or refreshes an expired sign-in, under the lock. A bridge that waited for another's sign-in
   * uses its tokens. Opens the browser only when there is no sign-in that a refresh can keep.
   */
  async signIn(serverUrl: URL): Promise<void> {
    await withLock(this.o.lockFile, async () => {
      const kept = this.o.store.read().tokens;
      if (kept && !this.expired()) return;
      // an expired sign-in with a refresh token is refreshed first, with no loopback: a taken port must not cost the
      // person their sign-in (a new port means a new client, which drops the refresh token)
      if (kept?.refresh_token) {
        this.refreshOnly = true;
        try { if (await auth(this, { serverUrl, fetchFn: this.plainFetch }) === "AUTHORIZED") return; }
        catch (e) { if (!(e instanceof NeedsBrowser)) throw e; }
        finally { this.refreshOnly = false; }
      }
      this.loopback = await startLoopback(this.o.store.read().port);
      try {
        const saved = this.o.store.read();
        if (saved.client && saved.port !== this.loopback.port) this.invalidateCredentials("client"); // registered for another port
        const first = await auth(this, { serverUrl, fetchFn: this.plainFetch });
        if (first === "AUTHORIZED") return;
        const back = await this.loopback.code(SIGN_IN_MS);
        if (this.expectedState && back.state !== this.expectedState) throw new Error("the sign-in came back for another request; try again");
        await auth(this, { serverUrl, authorizationCode: back.code, fetchFn: this.plainFetch });
      } finally { this.loopback.close(); this.loopback = undefined; }
    }, { waitMs: SIGN_IN_MS + 30_000 });
  }

  /** Inside signIn the lock is already held: the refresh there must not take it again. */
  private plainFetch: FetchLike = (input, init) => fetch(input, init);
}
