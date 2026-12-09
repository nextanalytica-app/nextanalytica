/**
 * The authorization server's provider (BACKLOG E7.2): codes and tokens in the global Postgres, hashed. `authorize`
 * hands the browser to our sign-in page; the sign-in page (signin.ts) issues the code once the member allows the client.
 * Access tokens live an hour; refresh tokens rotate on every use, and a refresh token used twice revokes its family.
 */
import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type pg from "pg";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { InvalidGrantError, InvalidRequestError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { PgClientsStore, type CimdOptions } from "./clients.ts";

import { secret, sha256 } from "@nextanalytica/auth";
import type { Scope } from "@nextanalytica/auth/agentkeys";
export { secret, sha256 };

export const ACCESS_TTL_S = 3600;
const REFRESH_TTL_MS = 60 * 86_400_000;
const CODE_TTL_MS = 5 * 60_000;
const REQUEST_TTL_MS = 15 * 60_000;

export interface ProviderOptions { mcpUrl: URL; publicUrl: URL; cimd?: CimdOptions }

export class PgOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: PgClientsStore;
  constructor(private db: pg.Pool, private o: ProviderOptions) {
    this.clientsStore = new PgClientsStore(db, o.cimd);
  }

  /** Keep the request and send the browser to sign in; signin.ts finishes it. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response) {
    if (params.resource && params.resource.href !== this.o.mcpUrl.href) throw new InvalidRequestError(`unknown resource ${params.resource.href}`);
    // Anyone can start a request without signing in, and it is stored until it expires: only sizes a real client sends
    // (RFC 7636 puts an S256 challenge at 43 to 128 characters).
    if ((params.state?.length ?? 0) > 1000) throw new InvalidRequestError("state is longer than 1,000 characters");
    if ((params.scopes ?? []).join(" ").length > 1000) throw new InvalidRequestError("scope is longer than 1,000 characters");
    if (params.codeChallenge.length < 43 || params.codeChallenge.length > 128) throw new InvalidRequestError("code_challenge must be 43 to 128 characters");
    const id = randomUUID();
    await this.db.query(
      "INSERT INTO oauth_request (id, client_id, params, expires_at) VALUES ($1, $2, $3, $4)",
      [id, client.client_id, JSON.stringify({ ...params, resource: params.resource?.href }), new Date(Date.now() + REQUEST_TTL_MS)]);
    res.redirect(new URL(`/signin?r=${id}`, this.o.publicUrl).href);
  }

  /** Called by signin.ts when the signed-in member allows the client. Returns the redirect with the code. */
  async issueCode(requestId: string, memberId: string, scope: Scope): Promise<string> {
    const r = (await this.db.query<{ client_id: string; params: AuthorizationParams & { redirectUri: string; resource?: string; codeChallenge: string; state?: string; scopes?: string[] } }>(
      "DELETE FROM oauth_request WHERE id = $1 AND expires_at > now() RETURNING client_id, params", [requestId])).rows[0];
    if (!r) throw new InvalidRequestError("this sign-in has expired; start again from your agent");
    const code = secret("nac");
    await this.db.query(
      `INSERT INTO oauth_code (code_hash, client_id, member_id, redirect_uri, code_challenge, scopes, resource, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [sha256(code), r.client_id, memberId, r.params.redirectUri, r.params.codeChallenge, scope === "write" ? ["read", "write"] : ["read"], r.params.resource ?? null, new Date(Date.now() + CODE_TTL_MS)]);
    const to = new URL(r.params.redirectUri);
    to.searchParams.set("code", code);
    if (r.params.state !== undefined) to.searchParams.set("state", r.params.state);
    return to.href;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const r = (await this.db.query<{ code_challenge: string }>(
      "SELECT code_challenge FROM oauth_code WHERE code_hash = $1 AND client_id = $2 AND used_at IS NULL AND expires_at > now()", [sha256(code), client.client_id])).rows[0];
    if (!r) throw new InvalidGrantError("invalid or expired code");
    return r.code_challenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    const r = (await this.db.query<{ member_id: string; redirect_uri: string; scopes: string[]; resource: string | null }>(
      `UPDATE oauth_code SET used_at = now() WHERE code_hash = $1 AND client_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING member_id, redirect_uri, scopes, resource`, [sha256(code), client.client_id])).rows[0];
    if (!r) throw new InvalidGrantError("invalid or expired code");
    if (redirectUri && redirectUri !== r.redirect_uri) throw new InvalidGrantError("redirect_uri does not match");
    if (resource && r.resource && resource.href !== r.resource) throw new InvalidGrantError("resource does not match");
    return this.issue(client.client_id, r.member_id, r.scopes, r.resource ?? this.o.mcpUrl.href, randomUUID());
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, _scopes?: string[]): Promise<OAuthTokens> {
    const t = (await this.db.query<{ id: string; family: string; member_id: string; scopes: string[]; resource: string | null; used_at: Date | null; revoked_at: Date | null; expires_at: Date }>(
      "SELECT id, family, member_id, scopes, resource, used_at, revoked_at, expires_at FROM oauth_token WHERE token_hash = $1 AND kind = 'refresh' AND client_id = $2",
      [sha256(refreshToken), client.client_id])).rows[0];
    if (!t) throw new InvalidGrantError("invalid refresh token");
    if (t.used_at || t.revoked_at) {
      // a rotated token came back: someone else may hold it, so the whole family goes
      await this.db.query("UPDATE oauth_token SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL", [t.family]);
      throw new InvalidGrantError("refresh token already used; sign in again");
    }
    if (t.expires_at < new Date()) throw new InvalidGrantError("refresh token expired; sign in again");
    const claimed = await this.db.query("UPDATE oauth_token SET used_at = now() WHERE id = $1 AND used_at IS NULL", [t.id]);
    if (!claimed.rowCount) throw new InvalidGrantError("refresh token already used; sign in again");
    // the person chose these on the consent page; the client cannot ask for more or fewer
    return this.issue(client.client_id, t.member_id, t.scopes, t.resource ?? this.o.mcpUrl.href, t.family);
  }

  private async issue(clientId: string, memberId: string, scopes: string[], resource: string, family: string): Promise<OAuthTokens> {
    const access = secret("naa"), refresh = secret("nar");
    await this.db.query(
      `INSERT INTO oauth_token (id, family, kind, token_hash, client_id, member_id, scopes, resource, expires_at) VALUES
       ($1, $3, 'access', $4, $6, $7, $8, $9, $10), ($2, $3, 'refresh', $5, $6, $7, $8, $9, $11)`,
      [randomUUID(), randomUUID(), family, sha256(access), sha256(refresh), clientId, memberId, scopes, resource,
        new Date(Date.now() + ACCESS_TTL_S * 1000), new Date(Date.now() + REFRESH_TTL_MS)]);
    return { access_token: access, token_type: "bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = (await this.db.query<{ client_id: string; member_id: string; family: string; scopes: string[]; resource: string | null; expires_at: Date }>(
      "SELECT client_id, member_id, family, scopes, resource, expires_at FROM oauth_token WHERE token_hash = $1 AND kind = 'access' AND revoked_at IS NULL AND expires_at > now()",
      [sha256(token)])).rows[0];
    if (!t) throw new InvalidTokenError("invalid or expired token");
    return { token, clientId: t.client_id, scopes: t.scopes, expiresAt: Math.floor(t.expires_at.getTime() / 1000), resource: t.resource ? new URL(t.resource) : undefined, extra: { memberId: t.member_id, family: t.family } }; // family: the connection steering counts by, the same across refreshes
  }

  async revokeToken(client: OAuthClientInformationFull, request: { token: string }) {
    const t = (await this.db.query<{ family: string }>("SELECT family FROM oauth_token WHERE token_hash = $1 AND client_id = $2", [sha256(request.token), client.client_id])).rows[0];
    if (t) await this.db.query("UPDATE oauth_token SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL", [t.family]);
  }
}
