/**
 * Sign in with Google, GitHub or Microsoft (BACKLOG E5.2, A17): the authorization code flow with PKCE (and the app's
 * secret, server side), then the person's email from the provider. One member per email: a login is linked to the
 * member with that address. Only an address the provider says is verified signs in at once; Microsoft doesn't say it for
 * every account, so an unverified address gets our emailed link instead, which proves it (an attacker can't take over a
 * member by registering their address at a provider).
 *
 * Each provider is an app of ours, set in the environment: GOOGLE_SIGNIN_CLIENT_ID and _SECRET (or the sources' Google
 * app, GOOGLE_OAUTH_CLIENT_ID), GITHUB_CLIENT_ID and _SECRET, MICROSOFT_CLIENT_ID and _SECRET. Unset, no button.
 */
import { createHash, randomBytes } from "node:crypto";

export type ProviderId = "google" | "github" | "microsoft";
export interface Identity { subject: string; email: string; verified: boolean }
export interface SignInProvider {
  authorize(o: { redirectUri: string; state: string; challenge: string }): string;
  identify(o: { code: string; redirectUri: string; verifier: string }, http: typeof fetch): Promise<Identity>;
}

type Env = Record<string, string | undefined>;
const b64url = (b: Buffer) => b.toString("base64url");
/** PKCE: a verifier kept with the state, and its S256 challenge sent to the provider. */
export const pkce = () => { const verifier = b64url(randomBytes(32)); return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) }; };

async function json(http: typeof fetch, url: string, init: RequestInit = {}) {
  const r = await http(url, { ...init, headers: { accept: "application/json", "user-agent": "nextanalytica", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({})) as Record<string, unknown>;
  if (!r.ok || j.error) throw new Error(String(j.error_description ?? j.error ?? `answered ${r.status}`).slice(0, 200));
  return j;
}
const form = (body: Record<string, string>) => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

export function signInProviders(env: Env = process.env): Partial<Record<ProviderId, SignInProvider>> {
  const out: Partial<Record<ProviderId, SignInProvider>> = {};
  const gid = env.GOOGLE_SIGNIN_CLIENT_ID ?? env.GOOGLE_OAUTH_CLIENT_ID, gsecret = env.GOOGLE_SIGNIN_CLIENT_SECRET ?? env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (gid && gsecret) out.google = {
    authorize: ({ redirectUri, state, challenge }) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: gid, redirect_uri: redirectUri, response_type: "code", scope: "openid email", state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account" })}`,
    identify: async ({ code, redirectUri, verifier }, http) => {
      const t = await json(http, "https://oauth2.googleapis.com/token", form({ code, client_id: gid, client_secret: gsecret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier }));
      const u = await json(http, "https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${t.access_token}` } });
      return { subject: String(u.sub), email: String(u.email ?? ""), verified: u.email_verified === true };
    },
  };
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) out.github = {
    authorize: ({ redirectUri, state, challenge }) => `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID!, redirect_uri: redirectUri, scope: "read:user user:email", state, code_challenge: challenge, code_challenge_method: "S256", allow_signup: "true" })}`,
    identify: async ({ code, redirectUri, verifier }, http) => {
      const t = await json(http, "https://github.com/login/oauth/access_token", form({ client_id: env.GITHUB_CLIENT_ID!, client_secret: env.GITHUB_CLIENT_SECRET!, code, redirect_uri: redirectUri, code_verifier: verifier }));
      const auth = { headers: { authorization: `Bearer ${t.access_token}` } };
      const user = await json(http, "https://api.github.com/user", auth);
      const emails = await (await http("https://api.github.com/user/emails", { headers: { ...auth.headers, accept: "application/vnd.github+json", "user-agent": "nextanalytica" }, signal: AbortSignal.timeout(15_000) })).json() as { email: string; primary: boolean; verified: boolean }[];
      const e = Array.isArray(emails) ? emails.find(x => x.primary && x.verified) ?? emails.find(x => x.verified) : undefined;
      return { subject: String(user.id), email: e?.email ?? "", verified: !!e };
    },
  };
  if (env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET) out.microsoft = {
    authorize: ({ redirectUri, state, challenge }) => `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${new URLSearchParams({ client_id: env.MICROSOFT_CLIENT_ID!, redirect_uri: redirectUri, response_type: "code", scope: "openid email profile", state, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account" })}`,
    identify: async ({ code, redirectUri, verifier }, http) => {
      const t = await json(http, "https://login.microsoftonline.com/common/oauth2/v2.0/token", form({ client_id: env.MICROSOFT_CLIENT_ID!, client_secret: env.MICROSOFT_CLIENT_SECRET!, code, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: verifier, scope: "openid email profile" }));
      const u = await json(http, "https://graph.microsoft.com/oidc/userinfo", { headers: { authorization: `Bearer ${t.access_token}` } });
      // Microsoft's email claim isn't verified for every account (the "nOAuth" problem): never trusted on its own
      return { subject: String(u.sub), email: String(u.email ?? ""), verified: false };
    },
  };
  return out;
}
