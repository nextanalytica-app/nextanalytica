/**
 * Sending email (BACKLOG E5.8, D10): one `Mailer` for every service, picked by `MAILER`. The provider is the owner's
 * choice (D10 recommends one in the EU); each here takes plain text from one sender address, `MAIL_FROM`.
 *
 * - `MAILER=postmark`: `POSTMARK_TOKEN` (a server token).
 * - `MAILER=resend`: `RESEND_API_KEY`.
 * - `MAILER=edge`: our edge Worker's `POST /_admin/mail` (Cloudflare Email Service), `EDGE_ADMIN_URL` and
 *   `EDGE_ADMIN_TOKEN`; the Worker sends from its own `MAIL_FROM`.
 * - `MAILER=log`: one JSON line per email on stdout, for a self-hosted install with no mail provider; in production
 *   only with `SELF_HOSTED=on`. The line carries the sign-in link, which is the point, and is the only place it goes.
 * - unset or `dev`: printed to the console; refused in production.
 *
 * An email may also carry an HTML version and a few headers (`MailExtra`: the weekly email's List-Unsubscribe); each
 * provider gets them in its own shape, and an email without them is sent exactly as before.
 *
 * A send that fails throws with the provider's status, never with the message or the address in it.
 */
import { DevMailer, type MailExtra, type Mailer } from "./index.ts";

type Env = Record<string, string | undefined>;

async function post(url: string, headers: Record<string, string>, body: unknown, f: typeof fetch) {
  const res = await f(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`mail provider answered ${res.status}`);
}

/** `html` and `headers` as they are, each only when given. */
const only = (x: MailExtra) => ({ ...(x.html ? { html: x.html } : {}), ...(x.headers ? { headers: x.headers } : {}) });

export class PostmarkMailer implements Mailer {
  constructor(private token: string, private from: string, private f: typeof fetch = fetch) {}
  send(to: string, subject: string, text: string, extra: MailExtra = {}) {
    return post("https://api.postmarkapp.com/email", { "X-Postmark-Server-Token": this.token }, { From: this.from, To: to, Subject: subject, TextBody: text, MessageStream: "outbound",
      ...(extra.html ? { HtmlBody: extra.html } : {}), ...(extra.headers ? { Headers: Object.entries(extra.headers).map(([Name, Value]) => ({ Name, Value })) } : {}) }, this.f);
  }
}

export class ResendMailer implements Mailer {
  constructor(private key: string, private from: string, private f: typeof fetch = fetch) {}
  send(to: string, subject: string, text: string, extra: MailExtra = {}) {
    return post("https://api.resend.com/emails", { authorization: `Bearer ${this.key}` }, { from: this.from, to: [to], subject, text, ...only(extra) }, this.f);
  }
}

/** Through the edge Worker's admin door (apps/edge/src/admin.ts): no provider token here, only the Worker's admin token. */
export class EdgeMailer implements Mailer {
  constructor(private url: string, private token: string, private f: typeof fetch = fetch) {}
  send(to: string, subject: string, text: string, extra: MailExtra = {}) {
    return post(`${this.url.replace(/\/+$/, "")}/_admin/mail`, { authorization: `Bearer ${this.token}` }, { to, subject, text, ...only(extra) }, this.f);
  }
}

/** One line on stdout per email, to, subject and text only (no HTML, no headers): the install script reads the sign-in link there. */
export class LogMailer implements Mailer {
  async send(to: string, subject: string, text: string) {
    console.log(JSON.stringify({ level: "info", msg: "mail", to, subject, text }));
  }
}

/** The mailer the environment names. */
export function mailerFromEnv(env: Env = process.env, f: typeof fetch = fetch): Mailer {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`${k} is not set`); return v; };
  switch (env.MAILER ?? "dev") {
    case "postmark": return new PostmarkMailer(need("POSTMARK_TOKEN"), need("MAIL_FROM"), f);
    case "resend": return new ResendMailer(need("RESEND_API_KEY"), need("MAIL_FROM"), f);
    case "edge": return new EdgeMailer(need("EDGE_ADMIN_URL"), need("EDGE_ADMIN_TOKEN"), f);
    case "log":
      if (env.NODE_ENV === "production" && env.SELF_HOSTED !== "on") throw new Error("MAILER=log needs SELF_HOSTED=on in production");
      return new LogMailer();
    case "dev":
      if (env.NODE_ENV === "production") throw new Error("MAILER is not set: production needs a real mail provider");
      return new DevMailer();
    default: throw new Error(`Unknown MAILER "${env.MAILER}": use postmark, resend or edge`);
  }
}
