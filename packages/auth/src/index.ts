/**
 * Sign-in on the global layer (DATA-ARCHITECTURE §8.2, BACKLOG E5.2): one-time email links, the account made on first
 * sign-in, and browser sessions. The App API (the web app) and the MCP server's OAuth sign-in share all of it, and the
 * same `na_session` cookie: in production it is set for the parent domain, so signing in on app. also signs in on mcp.
 *
 * Nothing secret is stored in clear: the session id (a random 122-bit UUID that is the cookie), links, codes and tokens
 * keep only their SHA-256 (sessions since global 0026).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { pkce, type ProviderId, type SignInProvider } from "./providers.ts";
export { signInProviders, type ProviderId, type SignInProvider } from "./providers.ts";
import type pg from "pg";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

/** What an email may carry beside its plain text: an HTML version, and headers (the weekly email's List-Unsubscribe). */
export interface MailExtra { html?: string; headers?: Record<string, string> }
export interface Mailer { send(to: string, subject: string, text: string, extra?: MailExtra): Promise<void> }
/** Prints each email; keeps the last text per address, and every send whole, for tests. Local use only. */
export class DevMailer implements Mailer {
  readonly last = new Map<string, string>();
  readonly sent: ({ to: string; subject: string; text: string } & MailExtra)[] = [];
  constructor(private quiet = false) {}
  async send(to: string, subject: string, text: string, extra: MailExtra = {}) {
    this.last.set(to, text); this.sent.push({ to, subject, text, ...extra });
    if (!this.quiet) console.log(`[mail to ${to}] ${subject}\n${text}${extra.html ? "\n(and an HTML version)" : ""}`);
  }
}

export const SESSION_DAYS = 30;
/**
 * The key a per-address limit counts by: an IPv6 address by its /56, since one subscriber is handed a whole block and
 * could otherwise take a new address for each try (as express-rate-limit's ipKeyGenerator does).
 */
export function ipKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  const [head, tail] = ip.toLowerCase().split("::"), h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const width = (g: string[]) => g.reduce((n, x) => n + (x.includes(".") ? 2 : 1), 0);
  const g = tail === undefined ? h : [...h, ...Array<string>(8 - width(h) - width(t)).fill("0"), ...t];
  const n = (x: string | undefined) => parseInt(x ?? "0", 16) || 0;
  return `${n(g[0]).toString(16)}:${n(g[1]).toString(16)}:${n(g[2]).toString(16)}:${(n(g[3]) & 0xff00).toString(16)}::/56`;
}

export const LINK_TTL_MS = 15 * 60_000;
/** At most this many sign-in links per mailbox in LINK_TTL_MS: enough for typos and a lost email, not for flooding an inbox. */
export const LINKS_PER_WINDOW = 5;
/** At most this many from one requester (one address on the internet, an office behind one included) in LINK_TTL_MS. */
export const LINKS_PER_REQUESTER = 30;
/**
 * At most this many in all in LINK_TTL_MS for addresses we don't know yet (not a member, not invited, not let in): a bound
 * on the mail anyone can make us send, whatever addresses they use. Known people are never held by it, so a flood of made-up
 * addresses can't lock members out of signing in.
 */
export const LINKS_IN_ALL = 1000;
export const COOKIE = "na_session";

export const normalizeEmail = (s: unknown) => String(s ?? "").trim().toLowerCase();
/** The inbox an address lands in, for counting: `vic+1@x.io` and `vic+2@x.io` are both `vic@x.io`. */
export const mailbox = (s: unknown) => { const e = normalizeEmail(s), at = e.lastIndexOf("@"); return at < 0 ? e : e.slice(0, at).replace(/\+.*$/, "") + e.slice(at); };
/** The same in SQL, for a stored address. */
const MAILBOX_SQL = "regexp_replace(email, '\\+[^@]*@', '@')";
export const validEmail = (e: string) => e.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
/** A path on our own host to go to after sign-in; anything else (a full URL, `//host`) is dropped. */
/**
 * Where a new account lands after its first sign-in: the same place, marked `welcome=1`, so the web app can count the
 * sign-up with our own tag (apps/web/src/lib/track.ts) and drop the mark.
 */
export function welcome(next: string | null | undefined): string {
  const to = safeNext(next) ?? "/";
  const [path, hash] = [to.split("#")[0]!, to.includes("#") ? to.slice(to.indexOf("#")) : ""];
  return path + (path.includes("?") ? "&" : "?") + "welcome=1" + hash;
}

export const safeNext = (s: unknown) => (typeof s === "string" && /^\/(?!\/)[\x21-\x7e]{0,500}$/.test(s) && !s.includes("\\") ? s : undefined);

/** The smoke test's reserved member (scripts/install): it signs in with a session made for it, never with a link. */
export const SMOKE_EMAIL = "smoke@selfhost.invalid";

/** SIGNUP_EMAILS: the addresses that may make an account on a self-hosted install; undefined (anyone may) when none is set. */
export function signupEmails(env: Record<string, string | undefined>): ReadonlySet<string> | undefined {
  const list = (env.SIGNUP_EMAILS ?? "").split(",").map(normalizeEmail).filter(Boolean);
  return list.length ? new Set(list) : undefined;
}

export interface Session { sid: string; memberId: string; email: string; name: string | null }
export interface AuthOptions {
  publicUrl: URL;
  mailer: Mailer;
  /** Production: the parent domain (".nextanalytica.app"), so one sign-in serves dash. and mcp.; absent, this host only. */
  cookieDomain?: string;
  /** Google, GitHub and Microsoft, where this environment has an app for them (E5.2); `http` for tests. */
  providers?: Partial<Record<ProviderId, SignInProvider>>;
  http?: typeof fetch;
  /** LINKS_PER_REQUESTER and LINKS_IN_ALL, lowered in tests. */
  linkLimits?: { perRequester?: number; total?: number };
  /** Self-hosted: only these addresses (normalized), an invited address or a known member may make an account. Absent, anyone may. */
  signupEmails?: ReadonlySet<string>;
}

export class Auth {
  readonly secure: boolean;
  constructor(readonly db: pg.Pool, readonly o: AuthOptions) { this.secure = o.publicUrl.protocol === "https:"; }

  sessionCookie(sid: string) {
    return `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${this.o.cookieDomain ? `; Domain=${this.o.cookieDomain}` : ""}${this.secure ? "; Secure" : ""}`;
  }
  clearCookie() {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${this.o.cookieDomain ? `; Domain=${this.o.cookieDomain}` : ""}${this.secure ? "; Secure" : ""}`;
  }

  /** The signed-in member behind a request's Cookie header, if the session is live. */
  async sessionOf(cookieHeader: string | undefined): Promise<Session | undefined> {
    const sid = (cookieHeader ?? "").split(/;\s*/).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!sid || !/^[0-9a-f-]{36}$/.test(sid)) return undefined;
    const row = (await this.db.query<{ member_id: string; email: string; name: string | null }>(
      "SELECT s.member_id, m.email, m.name FROM auth_session s JOIN member m ON m.id = s.member_id WHERE s.id_hash = $1 AND s.expires_at > now()", [sha256(sid)])).rows[0];
    return row ? { sid, memberId: row.member_id, email: row.email, name: row.name } : undefined;
  }

  async startSession(memberId: string): Promise<string> {
    const sid = randomUUID();
    await this.db.query("INSERT INTO auth_session (id_hash, member_id, expires_at) VALUES ($1, $2, $3)", [sha256(sid), memberId, new Date(Date.now() + SESSION_DAYS * 86_400_000)]);
    return sid;
  }
  async endSession(sid: string) { await this.db.query("DELETE FROM auth_session WHERE id_hash = $1", [sha256(sid)]); }

  /** The member who signs in with this address: found by their email login, or made now (sign-in creates the account). */
  async memberFor(email: string): Promise<string> {
    return (await this.findOrMake(email, { anyone: true }))!.id; // an invite being accepted, the smoke bootstrap: not a sign-up
  }

  /** Whether this address may make an account: anyone, unless SIGNUP_EMAILS is set; then a listed address, a member or an invited one. */
  private async mayJoin(email: string): Promise<boolean> {
    const e = normalizeEmail(email);
    if (!this.o.signupEmails || this.o.signupEmails.has(e)) return true;
    return (await this.db.query("SELECT 1 FROM member WHERE lower(email) = $1", [e])).rowCount! > 0 || this.isKnown(e);
  }

  /** memberFor, and whether the account was made just now (a sign-up, not a sign-in). Null where SIGNUP_EMAILS doesn't let this address make one. */
  private async findOrMake(email: string, o: { anyone?: true } = {}): Promise<{ id: string; created: boolean } | null> {
    if (!o.anyone && email === SMOKE_EMAIL) return null; // only the smoke bootstrap (memberFor) reaches it
    const found = (await this.db.query<{ member_id: string }>("SELECT member_id FROM member_login WHERE provider = 'email' AND subject = $1", [email])).rows[0];
    if (found) return { id: found.member_id, created: false };
    if (!o.anyone && !(await this.mayJoin(email))) return null;
    // xmax = 0 only on a row this statement inserted; a member row that was already there (an invite) is no sign-up
    const r = (await this.db.query<{ id: string; created: boolean }>(
      "INSERT INTO member (id, email) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id, (xmax = 0) AS created", [randomUUID(), email])).rows[0];
    await this.db.query("INSERT INTO member_login (member_id, provider, subject) VALUES ($1, 'email', $2) ON CONFLICT DO NOTHING", [r.id, email]);
    return { id: r.id, created: r.created };
  }

  /**
   * Emails a one-time sign-in link. `linkPath` is where the link lands on this host (the App API's and the MCP sign-in's
   * differ). Returns false when the mailbox, the requester or, for an address we don't know yet, everyone together has had
   * too many links lately; the
   * caller says so without saying whether the address has an account.
   *
   * `requester` is the address the request came from (Cf-Connecting-IP behind Cloudflare). A caller that doesn't give
   * one is held only by the mailbox's and the overall limits.
   */
  async sendLink(email: string, o: { linkPath: string; requestId?: string; next?: string; requester?: string }): Promise<boolean> {
    // the smoke member and an address SIGNUP_EMAILS keeps out go through the same limits, locks and counting as any other
    // (so the answer, 429 included, tells nothing about the list); the link is made and kept but never mailed or given out
    const silent = email === SMOKE_EMAIL || !(await this.mayJoin(email));
    const box = mailbox(email), requester = o.requester ? sha256(ipKey(o.requester)) : null;
    const perRequester = this.o.linkLimits?.perRequester ?? LINKS_PER_REQUESTER, total = this.o.linkLimits?.total ?? LINKS_IN_ALL;
    await this.db.query("DELETE FROM signin_link WHERE expires_at < now() - interval '1 day'"); // spent links: nothing reads them
    let mail: { subject: string; text: string } | undefined;
    const known = await this.isKnown(email); // a member or invited
    const c = await this.db.connect();
    try {
      await c.query("BEGIN");
      // one request at a time per requester and per mailbox (always in this order), so concurrent requests can't all
      // pass the counts below before any of them inserts its link
      if (requester) await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`signin_link requester ${requester}`]);
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`signin_link mailbox ${box}`]);
      const n = (await c.query<{ box: number; requester: number; total: number }>(
        `SELECT count(*) FILTER (WHERE ${MAILBOX_SQL} = $1)::int AS box, count(*) FILTER (WHERE requester = $2)::int AS requester, count(*)::int AS total
         FROM signin_link WHERE expires_at > now()`, [box, requester])).rows[0]!; // made in the last 15 minutes
      const flooded = n.total >= total && !known;
      if (n.box >= LINKS_PER_WINDOW || n.requester >= perRequester || flooded) {
        await c.query("ROLLBACK");
        // past the cap on new addresses, sign-up waits for everyone: someone should look (a flood, or a launch)
        if (flooded) console.error(JSON.stringify({ level: "error", msg: "sign-in links: the cap on new addresses was reached", total: n.total, cap: total }));
        return false;
      }
      const token = secret("nal");
      await c.query("INSERT INTO signin_link (token_hash, email, request_id, next, expires_at, requester) VALUES ($1, $2, $3, $4, $5, $6)",
        [sha256(token), email, o.requestId ?? null, safeNext(o.next) ?? null, new Date(Date.now() + LINK_TTL_MS), requester]);
      const url = new URL(o.linkPath, this.o.publicUrl);
      url.searchParams.set("t", token);
      mail = { subject: "Your nextanalytica sign-in link", text: `Sign in to nextanalytica: ${url.href}\nThe link works once, for 15 minutes. If you didn't ask for it, ignore this email.` };
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
    if (mail && !silent) await this.o.mailer.send(email, mail.subject, mail.text); // after the commit: the locks aren't held while the mail goes
    return true;
  }

  /**
   * Sign in with a provider: its address, with a state and a PKCE verifier kept ten minutes for the way back. The caller
   * gives the state to the browser too (a cookie), and hands it back to providerFinish from that browser.
   */
  async providerStart(provider: ProviderId, linkPath: string, next?: string): Promise<{ url: string; state: string } | null> {
    const p = this.o.providers?.[provider];
    if (!p) return null;
    const state = secret("nps"), { verifier, challenge } = pkce();
    await this.db.query("DELETE FROM provider_signin WHERE created_at < now() - interval '10 minutes'");
    await this.db.query("INSERT INTO provider_signin (state_hash, provider, verifier, next) VALUES ($1, $2, $3, $4)", [sha256(state), provider, verifier, safeNext(next) ?? null]);
    return { url: p.authorize({ redirectUri: new URL(linkPath, this.o.publicUrl).href, state, challenge }), state };
  }

  /**
   * The provider sent the person back. A login this member already has, or a verified address, signs in. An unverified
   * address gets our emailed link instead (the same as asking for one by email).
   *
   * `browserState` is the state the browser kept from providerStart. Without it, or with another, the answer is
   * "unbound" and the sign-in stays where it was: otherwise anyone could start a sign-in as themselves, stop before the
   * way back, and have someone else's browser open it, signing that browser in as them.
   */
  async providerFinish(provider: ProviderId, linkPath: string, emailLinkPath: string, state: string, code: string, browserState: string | undefined):
    Promise<{ kind: "session"; memberId: string; next: string | null } | { kind: "emailed" | "expired" | "failed" | "unbound" }> {
    if (!browserState || sha256(browserState) !== sha256(state)) return { kind: "unbound" }; // compared as hashes: no timing to learn from
    const s = (await this.db.query<{ verifier: string; next: string | null; created_at: Date }>(
      "DELETE FROM provider_signin WHERE state_hash = $1 AND provider = $2 RETURNING verifier, next, created_at", [sha256(state), provider])).rows[0];
    const p = this.o.providers?.[provider];
    if (!s || !p || Date.now() - s.created_at.getTime() > 10 * 60_000) return { kind: "expired" };
    let id;
    try { id = await p.identify({ code, redirectUri: new URL(linkPath, this.o.publicUrl).href, verifier: s.verifier }, this.o.http ?? fetch); }
    catch { return { kind: "failed" }; }
    const known = (await this.db.query<{ member_id: string }>("SELECT member_id FROM member_login WHERE provider = $1 AND subject = $2", [provider, id.subject])).rows[0];
    if (known) return { kind: "session", memberId: known.member_id, next: s.next };
    const email = normalizeEmail(id.email);
    if (!validEmail(email)) return { kind: "failed" };
    if (!id.verified) {
      await this.sendLink(email, { linkPath: emailLinkPath, next: s.next ?? undefined });
      return { kind: "emailed" };
    }
    const m = await this.findOrMake(email);
    if (!m) return { kind: "failed" };
    await this.db.query("INSERT INTO member_login (member_id, provider, subject) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [m.id, provider, id.subject]);
    return { kind: "session", memberId: m.id, next: m.created ? welcome(s.next) : s.next };
  }

  /** A member already, or invited to a project: not a new address, so the cap on new sign-ups doesn't hold them. */
  private async isKnown(email: string): Promise<boolean> {
    return (await this.db.query(
      `SELECT 1 FROM member_login WHERE provider = 'email' AND subject = $1
       UNION ALL SELECT 1 FROM invite WHERE lower(email) = $1 AND accepted_at IS NULL AND expires_at > now() LIMIT 1`, [email])).rowCount! > 0;
  }

  /** Uses a link once: the member it signs in (made on first use), the OAuth request it continues, where to go next. */
  /** The address a link that still works would sign in, without spending it (the page before its button). */
  async peekLink(token: string): Promise<{ email: string } | undefined> {
    return (await this.db.query<{ email: string }>(
      "SELECT email FROM signin_link WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()", [sha256(token)])).rows[0];
  }

  /** Whether someone has signed in with this address before, by any provider: an account with more than one project. */
  async hasAccount(email: string): Promise<boolean> {
    return !!(await this.db.query("SELECT 1 FROM member m JOIN member_login l ON l.member_id = m.id WHERE m.email = $1 LIMIT 1", [email])).rowCount;
  }

  async useLink(token: string): Promise<{ memberId: string; requestId: string | null; next: string | null } | undefined> {
    const link = (await this.db.query<{ email: string; request_id: string | null; next: string | null }>(
      "UPDATE signin_link SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING email, request_id, next",
      [sha256(token)])).rows[0];
    if (!link) return undefined;
    const m = await this.findOrMake(link.email);
    if (!m) return undefined;
    // the web app's own sign-in (no agent's OAuth request): a new account lands with the welcome mark
    return { memberId: m.id, requestId: link.request_id, next: m.created && !link.request_id ? welcome(link.next) : link.next };
  }
}
