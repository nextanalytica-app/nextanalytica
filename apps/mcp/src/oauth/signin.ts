/**
 * Sign-in and consent for an agent's connection (BACKLOG E7.2; full sign-in with Google, GitHub and Microsoft is E5.2).
 * Email link only for now: we send a one-time link, the link signs the member in (and creates the account on first
 * use, as the sign-in page promises), and the member allows the client. The browser keeps a session cookie
 * (`auth_session`), so the next connection skips the email. The consent form carries a token tied to the session.
 */
import express, { type Request, type Response, type Router } from "express";
import type pg from "pg";
import { asMember } from "@nextanalytica/db/scope";
import { normalizeEmail, sha256, validEmail, type Auth } from "@nextanalytica/auth";
import type { Scope } from "@nextanalytica/auth/agentkeys";
import type { PgOAuthProvider } from "./provider.ts";

export { DevMailer, type Mailer } from "@nextanalytica/auth";
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{margin:0;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1d1d1f;background:#fff;display:grid;place-items:center;min-height:100vh}
main{width:min(380px,100% - 32px)}h1{font-size:24px;font-weight:600;margin:0 0 8px}p{color:#6e6e73;margin:0 0 20px}
input{width:100%;box-sizing:border-box;height:44px;padding:0 14px;border:1px solid #d2d2d7;border-radius:12px;font:inherit;margin-bottom:12px}
button{height:44px;padding:0 18px;border-radius:22px;border:0;background:#1d1d1f;color:#fff;font:inherit;cursor:pointer}
button.ghost{background:#f2f2f4;color:#1d1d1f}.row{display:flex;gap:8px;justify-content:flex-end}b{color:#1d1d1f;font-weight:600}
label.opt{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border:1px solid #d2d2d7;border-radius:12px;margin-bottom:8px;color:#6e6e73;cursor:pointer}
label.opt input{width:auto;height:auto;margin:5px 0 0}label.opt:has(input:checked){border-color:#1d1d1f}
</style></head><body><main>${body}</main></body></html>`;

/** What the agent will read, by name: up to five projects, then how many more, and the ones still to come. */
export function reads(domains: string[]): string {
  if (!domains.length) return "You have no projects yet. It will read the analytics of the ones you add or join";
  const shown = domains.slice(0, 5).map(d => `<b>${esc(d)}</b>`), more = domains.length - shown.length;
  const list = more ? `${shown.join(", ")} and ${more} more` : shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
  return `It will read the analytics of ${list}, and of any project you add or join later`;
}

/**
 * Who is asking and where the access goes, as far as we can vouch for it. Anyone can register a client named "Claude",
 * so a name is shown as the client's own claim unless a client id metadata document on its host stands behind it, and
 * the host that receives the access is always shown: it is the one part of the client the code is bound to.
 */
export function identity(q: { client_id: string; client_name: string | null; kind: "dcr" | "cimd"; redirect_uri: string }): { who: string; from: string } {
  let to: string;
  try {
    const u = new URL(q.redirect_uri);
    to = u.hostname ? `<b>${esc(u.hostname)}</b>${["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) ? " (on your computer)" : ""}` : `the app that opens <b>${esc(u.protocol)}</b> links`;
  } catch { to = `<b>${esc(q.redirect_uri)}</b>`; }
  const sends = `The access goes to ${to}.`;
  if (q.kind === "cimd") {
    const host = esc(new URL(q.client_id).hostname), name = q.client_name ? esc(q.client_name) : "";
    return { who: name ? `${name} (${host})` : host, from: `Verified by <b>${host}</b>. ${sends}` };
  }
  const name = q.client_name ? esc(q.client_name) : "an agent";
  return { who: name, from: `The name "${name}" is not verified: any agent can give itself any name. ${sends}` };
}

type Request_ = { client_id: string; client_name: string | null; kind: "dcr" | "cimd"; redirect_uri: string };
/** Agents' own sites that receive the access over https: the code goes to them, whoever registered the client. */
const AGENT_HOSTS = new Set(["claude.ai", "chatgpt.com", "chat.openai.com"]);

/**
 * Whether the access goes somewhere we know (security review 2026-11-29): this computer (a loopback address), an app
 * on it (its own link scheme), a known agent's site, or a client whose host vouches for it (a client id metadata
 * document). Anyone can register a client named "Claude", but the code is bound to where it is sent.
 */
export function knownDestination(q: Request_): boolean {
  if (q.kind === "cimd") return true;
  let u: URL;
  try { u = new URL(q.redirect_uri); } catch { return false; }
  if (u.protocol === "http:" || u.protocol === "https:") {
    if (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return true;
    return u.protocol === "https:" && AGENT_HOSTS.has(u.hostname);
  }
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !["javascript:", "data:", "file:"].includes(u.protocol);
}

/**
 * The access picked before the person chooses: Read and set up only while they set up, and only to somewhere known.
 * Otherwise none, and the page needs a choice: a preselected Read only was kept, again and again, by a person who
 * wanted their agent to set an app up (dry run 2026-11-30), and the agent could then do nothing.
 */
export const preselect = (setup: boolean, q: Request_): Scope | null => (setup && knownDestination(q) ? "write" : null);

/**
 * needsSetup: whether the person has no live or seen project yet (Store.needsSetup). Such a person is still setting
 * up, so the consent page preselects Read and set up: their agent must be able to set the site up with one sign-in.
 */
export function signinRouter(db: pg.Pool, provider: PgOAuthProvider, auth: Auth, needsSetup?: (memberId: string) => Promise<boolean>): Router {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false }));
  const sessionOf = (req: Request) => auth.sessionOf(req.headers.cookie);
  const csrf = (sid: string, requestId: string) => sha256(`${sid}:${requestId}`).slice(0, 32);
  const requestOf = async (id: string) => (await db.query<{ client_id: string; client_name: string | null; kind: "dcr" | "cimd"; redirect_uri: string }>(
    `SELECT q.client_id, c.metadata->>'client_name' AS client_name, c.kind, q.params->>'redirectUri' AS redirect_uri
     FROM oauth_request q JOIN oauth_client c USING (client_id) WHERE q.id = $1 AND q.expires_at > now()`, [id])).rows[0];
  const expired = (res: Response) => res.status(400).send(page("Expired", "<h1>This sign-in has expired</h1><p>Go back to your agent and connect again.</p>"));

  r.get("/signin", async (req, res) => {
    const id = String(req.query.r ?? "");
    const q = await requestOf(id);
    if (!q) return expired(res);
    const { who, from } = identity(q);
    const s = await sessionOf(req);
    if (!s) return res.send(page("Sign in to nextanalytica", `<h1>Sign in to nextanalytica</h1><p>${who} wants to read your analytics. ${from} We'll email you a link. This also creates your account.</p>
      <form method="post" action="/signin/email"><input type="hidden" name="r" value="${esc(id)}"><input name="email" type="email" required autocomplete="email" placeholder="you@company.com" autofocus><div class="row"><button>Continue</button></div></form>`));
    const mine = (await asMember(db, s.memberId).query<{ domain: string }>( // their own roles (global 0029)
      "SELECT COALESCE(r.domain, r.name) AS domain FROM project_role pr JOIN project_registry r USING (project_id) WHERE pr.member_id = $1 ORDER BY 1", [s.memberId])).rows.map(x => x.domain);
    // a project that isn't set up yet counts as none; if that can't be read, only having no project at all does
    const setup = !mine.length || (await needsSetup?.(s.memberId).catch(() => false) ?? false);
    const picked = preselect(setup, q);
    const unknown = knownDestination(q) ? "" : `<p><b>We don't recognize where this access goes.</b> If you didn't just connect an agent yourself, press Cancel.</p>`;
    res.send(page("Allow access", `<h1>Allow ${who}?</h1><p>${from} Allow it only if you started this from your own agent.</p>${unknown}<p>${reads(mine)}, as <b>${esc(s.email)}</b>.</p>
      <form method="post" action="/signin/allow"><input type="hidden" name="r" value="${esc(id)}"><input type="hidden" name="t" value="${csrf(s.sid, id)}">
      <label class="opt"><input type="radio" name="access" value="read" required${picked === "read" ? " checked" : ""}><span><b>Read only</b> Reads numbers and reports. Changes nothing.</span></label>
      <label class="opt"><input type="radio" name="access" value="write"${picked === "write" ? " checked" : ""}><span><b>Read and set up</b> Also creates projects, attaches their addresses, makes server keys and saves notes and memory you ask for.</span></label>
      <p>It can't delete a project, hand it over or change anyone's access.</p>
      <div class="row"><button class="ghost" name="deny" value="1">Cancel</button><button>Allow</button></div></form>`));
  });

  r.post("/signin/email", async (req, res) => {
    const id = String(req.body.r ?? ""), email = normalizeEmail(req.body.email);
    if (!(await requestOf(id))) return expired(res);
    if (!validEmail(email)) return res.status(400).send(page("Check the address", "<h1>That doesn't look like an email address</h1><p>Go back and try again.</p>"));
    // the requester is the address Cloudflare vouches for, so one machine can't send links to address after address
    const requester = req.get("cf-connecting-ip") ?? req.ip;
    if (!(await auth.sendLink(email, { linkPath: "/signin/link", requestId: id, requester })))
      return res.status(429).send(page("Too many links", "<h1>Too many links</h1><p>We sent several sign-in links in the last 15 minutes. Use the newest one, or try again later.</p>"));
    res.send(page("Check your email", `<h1>Check your email</h1><p>We sent a sign-in link to <b>${esc(email)}</b>. It works once, for 15 minutes.</p>`));
  });

  // the email link lands on a page and signs in only on its button, posted from that page (security review 2026-11-29):
  // a mail scanner that opens links spends nothing, and a link someone else sent can't sign this browser in unnoticed
  r.get("/signin/link", async (req, res) => {
    const t = String(req.query.t ?? "");
    const link = await auth.peekLink(t);
    if (!link) return expired(res);
    res.send(page("Sign in", `<h1>Sign in to nextanalytica</h1><p>As <b>${esc(link.email)}</b>. If you didn't ask for this link, close this page.</p>
      <form method="post"><div class="row"><button>Sign in</button></div></form>`));
  });
  r.post("/signin/link", async (req, res) => {
    let from = "";
    try { from = new URL(req.get("origin") ?? "").host; } catch { /* no origin: refused below */ }
    if (!from || from !== req.get("host")) return res.status(403).send(page("Not allowed", "<h1>Open the link from your email</h1><p>This request didn't come from nextanalytica.</p>"));
    const link = await auth.useLink(String(req.query.t ?? "")); // the page posts back to its own address, the link's
    if (!link) return expired(res);
    res.setHeader("Set-Cookie", auth.sessionCookie(await auth.startSession(link.memberId)));
    res.redirect(303, link.requestId ? `/signin?r=${link.requestId}` : "/");
  });

  r.post("/signin/allow", async (req, res) => {
    const id = String(req.body.r ?? "");
    const s = await sessionOf(req);
    if (!s || String(req.body.t ?? "") !== csrf(s.sid, id)) return res.status(403).send(page("Not allowed", "<h1>Something went wrong</h1><p>Go back to your agent and connect again.</p>"));
    const q = (await db.query<{ params: { redirectUri: string; state?: string } }>("SELECT params FROM oauth_request WHERE id = $1 AND expires_at > now()", [id])).rows[0];
    if (!q) return expired(res);
    if (req.body.deny) {
      await db.query("DELETE FROM oauth_request WHERE id = $1", [id]);
      const to = new URL(q.params.redirectUri);
      to.searchParams.set("error", "access_denied");
      if (q.params.state !== undefined) to.searchParams.set("state", q.params.state);
      return res.redirect(to.href);
    }
    const scope: Scope = req.body.access === "write" ? "write" : "read"; // no choice posted means read only
    res.redirect(await provider.issueCode(id, s.memberId, scope));
  });

  return r;
}
