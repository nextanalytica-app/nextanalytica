/**
 * Service logs (BACKLOG E2.8, DATA-ARCHITECTURE §12 Logs): one JSON line per event, with secrets taken out before the
 * line is written. A field whose name says it holds a secret is replaced; a value that looks like one of our tokens,
 * a bearer header, an API key or an email address is masked wherever it appears.
 */
const SECRET_KEY = /(token|secret|password|passwd|authorization|cookie|api[_-]?key|private[_-]?key|credential|sealed)/i;
const SECRET_VALUE: [RegExp, string][] = [
  [/sk-ant-[a-z0-9]{2,8}-[A-Za-z0-9_-]{8,}/g, "sk-ant-…"],     // Anthropic keys and routine tokens
  [/\b(nal|nai|nat|naa|nac|nar|nas|nask|nak|rt)_[A-Za-z0-9_-]{16,}/g, "$1_…"],   // our sign-in links, invites, tokens, run tickets, plugin links
  [/\b(ghp|gho|ghu|ghs|ghr|github_pat|lin_api|lin_oauth|shpat|shpca|xox[abpr]|sk_live|rk_live|pat)[_-][A-Za-z0-9_-]{16,}/g, "$1_…"], // vendors' keys
  // the sources' and connectors' tokens (security review 2026-11-29): Google access and refresh, Meta, Stripe's test
  // keys and webhook secrets, Resend, AWS access key ids, OpenAI
  [/\b(ya29\.|1\/\/|EAA|whsec_|sk_test_|rk_test_|re_|AKIA|sk-proj-)[A-Za-z0-9_-]{16,}/g, "$1…"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[jwt]"],                    // signed tokens
  [/([?&](?:access_token|refresh_token|code|token|key|apikey|api_key|client_secret)=)[^&\s"']+/gi, "$1…"], // in a query string
  [/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://[redacted]@"],                                                   // a password in an address
  [/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer …"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
];

/** The first token-shaped value in a text, or null; an email address is not one (the leak checks, BACKLOG E2.2). */
export function findToken(s: string): string | null {
  for (const [re] of SECRET_VALUE.slice(0, -1)) { const m = s.match(new RegExp(re.source, re.flags.replace("g", ""))); if (m && !m[0].includes("…")) return m[0]; }
  return null;
}

/** A text with every secret-looking value masked. */
export function scrubText(s: string): string {
  let out = s;
  for (const [re, to] of SECRET_VALUE) out = out.replace(re, to);
  return out;
}

/** A value with secret fields replaced and secret-looking strings masked, at any depth. */
export function redact(v: unknown, depth = 0): unknown {
  if (depth > 6) return "[deep]";
  if (typeof v === "string") return scrubText(v);
  if (Array.isArray(v)) return v.map(x => redact(x, depth + 1));
  if (v instanceof Error) return scrubText(v.message);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) ? "[redacted]" : redact(x, depth + 1)]));
  return v;
}

export type Level = "debug" | "info" | "warn" | "error";
export interface Logger { (level: Level, msg: string, fields?: Record<string, unknown>): void; child(base: Record<string, unknown>): Logger }

/** A logger that writes redacted JSON lines; `write` is for tests. */
export function logger(base: Record<string, unknown> = {}, write: (line: string) => void = l => process.stdout.write(l + "\n")): Logger {
  const log = ((level: Level, msg: string, fields: Record<string, unknown> = {}) => {
    write(JSON.stringify({ at: new Date().toISOString(), level, msg: scrubText(msg), ...(redact({ ...base, ...fields }) as object) }));
  }) as Logger;
  log.child = more => logger({ ...base, ...more }, write);
  return log;
}

/**
 * One read of a project's data, for the access log (Shopify protected customer data: "we log access to personal
 * data"): who, which project, through what, and the answer. Ids only, and typed so nothing else fits: never a call's
 * arguments, an address or a token.
 */
export interface Access {
  /** `agent`: an MCP tool call; `web`: the web app through the App API (as `audit_log.via`). */
  via: "agent" | "web";
  /** The MCP tool. */
  tool?: string;
  /** The App API route's pattern (`/api/projects/:id/pulse`), never the path with its values. */
  route?: string;
  /** Absent when the project named couldn't be resolved for this person. */
  project_id?: string;
  member_id: string;
  /** The agent's connection as `kind:id` (an agent key's id, an OAuth family's id), never its token. */
  connection?: string;
  result: "ok" | "refused" | "error";
}

/** The access log's line, written to stdout so it is kept with the container's logs (docs/RUNBOOK.md, Access log). */
export function accessLine(a: Access, at = new Date()): string {
  return JSON.stringify({ at: at.toISOString(), level: "info", msg: "data_access", ...(redact(a) as object) });
}
