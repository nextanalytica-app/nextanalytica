/**
 * OAuth for the fixture server, like apps/mcp/src/oauth/provider.ts where it matters: public clients with PKCE,
 * auto-approved sign-in, access tokens with a set lifetime, refresh tokens that rotate, and one used twice revokes
 * its whole family.
 */
import { randomBytes } from "node:crypto";
import type express from "express";
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { OAuthServerProvider, AuthorizationParams } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";

const id = () => randomBytes(12).toString("hex");

export class FixtureOAuth implements OAuthServerProvider {
  clients = new Map<string, OAuthClientInformationFull>();
  codes = new Map<string, { client: string; challenge: string; family: string }>();
  access = new Map<string, { family: string; expires: number }>();
  refresh = new Map<string, { family: string; used: boolean }>();
  revoked = new Set<string>();
  refreshCalls = 0;
  registrations = 0;
  constructor(public accessTtlMs = 3_600_000) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: async cid => this.clients.get(cid),
      registerClient: async c => { this.registrations++; const full = { ...c, client_id: id(), client_id_issued_at: Math.floor(Date.now() / 1000) } as OAuthClientInformationFull; this.clients.set(full.client_id, full); return full; },
    };
  }
  async authorize(client: OAuthClientInformationFull, p: AuthorizationParams, res: express.Response) {
    const code = id();
    this.codes.set(code, { client: client.client_id, challenge: p.codeChallenge, family: id() });
    const to = new URL(p.redirectUri);
    to.searchParams.set("code", code);
    if (p.state) to.searchParams.set("state", p.state);
    res.redirect(to.href);
  }
  async challengeForAuthorizationCode(_c: OAuthClientInformationFull, code: string) { return this.codes.get(code)!.challenge; }
  private issue(family: string): OAuthTokens {
    const a = id(), r = id();
    this.access.set(a, { family, expires: Date.now() + this.accessTtlMs });
    this.refresh.set(r, { family, used: false });
    return { access_token: a, token_type: "bearer", expires_in: Math.round(this.accessTtlMs / 1000), refresh_token: r };
  }
  async exchangeAuthorizationCode(_c: OAuthClientInformationFull, code: string) {
    const c = this.codes.get(code); if (!c) throw new InvalidGrantError("bad code");
    this.codes.delete(code);
    return this.issue(c.family);
  }
  async exchangeRefreshToken(_c: OAuthClientInformationFull, token: string) {
    this.refreshCalls++;
    const r = this.refresh.get(token);
    if (!r || this.revoked.has(r.family)) throw new InvalidGrantError("invalid refresh token");
    if (r.used) { this.revoked.add(r.family); throw new InvalidGrantError("refresh token already used; sign in again"); }
    r.used = true;
    return this.issue(r.family);
  }
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const a = this.access.get(token);
    if (!a || a.expires < Date.now() || this.revoked.has(a.family)) throw new InvalidTokenError("invalid token");
    return { token, clientId: "x", scopes: [] };
  }
  /** For checks on /mcp. */
  valid(token: string | undefined) { const a = token ? this.access.get(token) : undefined; return !!a && a.expires >= Date.now() && !this.revoked.has(a.family); }
  revokeAll() { for (const r of this.refresh.values()) this.revoked.add(r.family); for (const a of this.access.values()) this.revoked.add(a.family); }
}

export function mountOAuth(oauth: FixtureOAuth) {
  return (app: express.Express, base: URL) => {
    app.use(mcpAuthRouter({ provider: oauth, issuerUrl: base, resourceServerUrl: new URL("/mcp", base) }));
  };
}
