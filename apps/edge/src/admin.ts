/**
 * The edge's two admin doors, so the App API needs no Cloudflare API token: `POST /_admin/keys` writes the key list
 * (the same KV layout `cloudflareEdgeKeys` writes through Cloudflare's REST API) and `POST /_admin/mail` sends one
 * plain-text email through Cloudflare Email Service's `EMAIL` binding, from `MAIL_FROM`, with an HTML version and the
 * List-Unsubscribe headers when given (the weekly email), and no other header.
 *
 * Both want `Authorization: Bearer <ADMIN_TOKEN>` (a Worker secret), compared in constant time; without the secret
 * neither exists (404). No CORS: a browser never calls these. A failed send answers 502 with a short reason only,
 * never the message or the address; the log keeps the binding's error code.
 */

/** Cloudflare Email Service's send binding, as much of it as is used here (`SendEmail` in workers-types). */
export type MailBinding = { send(m: { from: string | { email: string; name: string }; to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }): Promise<unknown> };
export type AdminEnv = { ADMIN_TOKEN?: string; KEYS: Pick<KVNamespace, "put" | "delete">; EMAIL?: MailBinding; MAIL_FROM?: string };

const PATHS = new Set(["/_admin/keys", "/_admin/mail"]);
const OPS = new Set(["put", "remove", "putPreview", "removePreview", "putServerKey", "removeServerKey"]);
const MAX_BODY = 200_000;
/** The only headers a sender may add: one-click unsubscribe (RFC 8058). */
const MAIL_HEADERS = new Set(["List-Unsubscribe", "List-Unsubscribe-Post"]);
const enc = new TextEncoder();

/** Whether the given token is the admin token: both hashed, the digests compared byte by byte without an early exit. */
export async function sameToken(given: string, want: string): Promise<boolean> {
  const [a, b] = await Promise.all([given, want].map(async s => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))));
  let d = 0;
  for (let i = 0; i < a!.length; i++) d |= a![i]! ^ b![i]!;
  return d === 0;
}

const answer = (status: number, reason?: string) => new Response(reason ?? null, { status, headers: reason ? { "content-type": "text/plain" } : {} });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isKey = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 200;
/** One address, nothing else: no name, no list, no header breaks. */
const isAddress = (v: unknown): v is string => typeof v === "string" && v.length <= 320 && /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$/.test(v);

/** `MAIL_FROM` as the binding takes it: "Name <address>" becomes { name, email }, a bare address stays a string. */
export function fromAddress(v: string): string | { email: string; name: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v);
  return m && m[1] ? { name: m[1], email: m[2]!.trim() } : m ? m[2]!.trim() : v.trim();
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | null> {
  const t = await req.text();
  if (t.length > MAX_BODY) return null;
  try { const v: unknown = JSON.parse(t); return isObject(v) ? v : null; } catch { return null; }
}

async function keys(b: Record<string, unknown>, kv: AdminEnv["KEYS"]): Promise<Response> {
  const { op, key, value } = b;
  if (typeof op !== "string" || !OPS.has(op) || !isKey(key)) return answer(400, "bad request");
  switch (op) {
    case "put": case "putPreview":
      if (!isObject(value)) return answer(400, "bad request");
      await kv.put(op === "put" ? key : `pv:${key}`, JSON.stringify(value));
      break;
    case "putServerKey":
      if (!isObject(value) || !isKey(value.key)) return answer(400, "bad request");
      await kv.put(`srv:${key}`, JSON.stringify({ key: value.key }));
      break;
    case "remove": await kv.delete(key); break;
    case "removePreview": await kv.delete(`pv:${key}`); break;
    case "removeServerKey": await kv.delete(`srv:${key}`); break;
  }
  return answer(204);
}

/** The headers given, if each is one we allow with a one-line value; undefined for none, null for a bad one. */
function mailHeaders(v: unknown): Record<string, string> | undefined | null {
  if (v === undefined) return undefined;
  if (!isObject(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!MAIL_HEADERS.has(k) || typeof x !== "string" || !x || x.length > 1000 || /[\r\n]/.test(x)) return null;
    out[k] = x;
  }
  return out;
}

async function mail(b: Record<string, unknown>, env: AdminEnv): Promise<Response> {
  const { to, subject, text, html } = b, headers = mailHeaders(b.headers);
  if (!isAddress(to) || typeof subject !== "string" || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject)
    || typeof text !== "string" || !text || text.length > 20_000 || (html !== undefined && (typeof html !== "string" || html.length > 150_000)) || headers === null) return answer(400, "bad request");
  if (!env.EMAIL || !env.MAIL_FROM) return answer(503, "mail not configured");
  try {
    await env.EMAIL.send({ from: fromAddress(env.MAIL_FROM), to, subject, text, ...(html ? { html } : {}), ...(headers ? { headers } : {}) });
  } catch (e) {
    console.error(JSON.stringify({ level: "error", msg: "edge: mail not sent", code: String((e as { code?: unknown })?.code ?? (e instanceof TypeError ? "TypeError" : "unknown")) }));
    return answer(502, "mail not sent");
  }
  return answer(204);
}

/** The admin routes' answer, or null when the path isn't one of them. */
export async function admin(req: Request, path: string, env: AdminEnv): Promise<Response | null> {
  if (!path.startsWith("/_admin/")) return null;
  if (!env.ADMIN_TOKEN || !PATHS.has(path)) return answer(404, "Not found");
  const bearer = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!bearer || !(await sameToken(bearer, env.ADMIN_TOKEN))) return answer(401);
  if (req.method !== "POST") return answer(405);
  const b = await bodyOf(req);
  if (!b) return answer(400, "bad request");
  return path === "/_admin/keys" ? keys(b, env.KEYS) : mail(b, env);
}
