/**
 * The services' settings, checked at start (BACKLOG E2.3). Locally every setting has a dev default; in production
 * (`NODE_ENV=production`) a service refuses to start until each one it needs is set, and names all that are missing or
 * wrong at once. Nothing secret is echoed back: `describeEnv` says which settings are set, never their values.
 */
export type Service = "api" | "mcp" | "worker";
type Env = Record<string, string | undefined>;

export class ConfigError extends Error {}

/** The regions a service opens; the global App API (API_ROLE=global, on dash) opens none, whatever REGIONS says. */
const REGIONS = (env: Env) => (env.API_ROLE === "global" ? [] : (env.REGIONS ?? "eu,us").split(",").map(r => r.trim()).filter(Boolean));
const up = (r: string) => r.toUpperCase();

const EDGE_ADMIN = ["EDGE_ADMIN_URL", "EDGE_ADMIN_TOKEN"], CF_KV = ["CF_ACCOUNT_ID", "CF_KV_NAMESPACE", "CF_KV_TOKEN"];
/**
 * How the API writes the edge's key list: the Worker's admin door (EDGE_ADMIN_URL, EDGE_ADMIN_TOKEN; preferred, no
 * Cloudflare token), or Cloudflare's KV REST API (the three CF_*). Whichever is begun is the one required; neither, the
 * Worker's.
 */
const edgeKeys = (env: Env) => (EDGE_ADMIN.some(k => env[k]) || !CF_KV.some(k => env[k]) ? EDGE_ADMIN : CF_KV);

/** What each service needs in production, beyond the mail provider and the secrets key every one of them needs. */
function needs(service: Service, env: Env): string[] {
  const regions = REGIONS(env);
  const per = (f: (R: string) => string[]) => regions.flatMap(r => f(up(r)));
  switch (service) {
    case "api": return ["PG_GLOBAL_URL", "PUBLIC_URL", "COOKIE_DOMAIN", "EDGE_VERIFY_TOKEN", ...edgeKeys(env),
      ...per(R => [`PG_${R}_URL`, `CLICKHOUSE_${R}_READ_URL`])];
    case "mcp": return ["PG_GLOBAL_URL", "PUBLIC_URL", "COOKIE_DOMAIN", "API_INTERNAL_URL", "MCP_SERVICE_TOKEN", ...per(R => [`PG_${R}_URL`, `CLICKHOUSE_${R}_URL`, `CLICKHOUSE_${R}_READ_URL`])];
    case "worker": return ["PG_GLOBAL_URL", "APP_URL", "REGIONS", ...per(R => [`PG_${R}_URL`, `PG_${R}_RETENTION_URL`, `PG_${R}_SYNC_URL`, `CLICKHOUSE_${R}_URL`])];
  }
}

/** The Stripe adapter's four settings (in ee/: src/api/stripe.ts): the payment provider billing needs to be enforced. */
const STRIPE_BILLING = ["STRIPE_BILLING_SECRET_KEY", "STRIPE_BILLING_WEBHOOK_SECRET", "STRIPE_BILLING_PRICE_BUSINESS", "STRIPE_BILLING_PRICE_STUDIO"];

/**
 * Billing's switch (billing design 2026-11-30), checked in every environment: on, the App API needs a payment provider,
 * or every Upgrade it offers would lead nowhere.
 */
function billingProblems(service: Service, env: Env): string[] {
  const v = env.BILLING_ENFORCE;
  if (v !== undefined && v !== "" && v !== "on" && v !== "off") return [`BILLING_ENFORCE is "on" or "off", not "${v}"`];
  if (v === "on" && service === "api" && STRIPE_BILLING.some(k => !env[k]?.trim()))
    return [`BILLING_ENFORCE=on needs a payment provider: set ${STRIPE_BILLING.slice(0, -1).join(", ")} and ${STRIPE_BILLING.at(-1)}`];
  return [];
}

/**
 * What a start without ee/ must refuse: EE_REQUIRED on (our cloud's compose file sets it), billing's switch on, or a
 * payment provider set in the API in production. Billing's two would otherwise start open. With ee/ found, nothing.
 */
export function eeProblems(service: Service, env: Env, found: boolean): string[] {
  if (found) return [];
  const out: string[] = [];
  if (env.BILLING_ENFORCE === "on") out.push("BILLING_ENFORCE=on needs ee/ (billing), which isn't in this install");
  if (service === "api" && env.NODE_ENV === "production" && Object.entries(env).some(([k, v]) => k.startsWith("STRIPE_BILLING_") && v?.trim())) out.push("STRIPE_BILLING_* are set, and billing (ee/) isn't in this install");
  if (env.EE_REQUIRED === "on") out.push("EE_REQUIRED=on needs ee/, which isn't in this install");
  return out;
}

/**
 * The self-host switch (self-host design 2026-12-06), checked in every environment: only "on" turns anything on, so any
 * other word is a mistake to name, not a silent "off".
 */
function selfHostedProblems(service: Service, env: Env): string[] {
  const v = env.SELF_HOSTED;
  if (v !== "on") return v !== undefined && v !== "" && v !== "off" ? [`SELF_HOSTED is "on" or "off", not "${v}"`] : [];
  // the install's own addresses (packages/core/src/hosts.ts): unset, each would fall back to ours, so a half-set install stops here
  const hosts: [string, string][] = [["TAG_HOST", "the host that serves the tag"], ["APP_URL", "the web app's address"]];
  if (service !== "worker") hosts.push(["MCP_URL", "the MCP server's address, /mcp included"]); // the worker shows no MCP address
  const out = hosts.filter(([k]) => !env[k]?.trim()).map(([k, what]) => `SELF_HOSTED=on needs ${k}: ${what}`);
  if (service === "worker") return out; // the worker makes no accounts
  // a self-host is closed: only these addresses (and invited ones) may make an account; without the list it would be open to anyone
  const list = (env.SIGNUP_EMAILS ?? "").split(",").map(e => e.trim()).filter(Boolean);
  if (!list.length) return [...out, "SELF_HOSTED=on needs SIGNUP_EMAILS: the addresses that may make an account"];
  return list.some(e => !/^[^@\s;]+@[^@\s;]+$/.test(e)) ? [...out, "SIGNUP_EMAILS has an entry that is not an email address"] : out;
}

/** EE_REQUIRED, checked in every environment: only "on" or "off" (unset means off), so a mistyped value stops a start while ee/ is there. */
function eeRequiredProblems(env: Env): string[] {
  const v = env.EE_REQUIRED;
  return v !== undefined && v !== "" && v !== "on" && v !== "off" ? [`EE_REQUIRED is "on" or "off", not "${v}"`] : [];
}

/** Every problem with a service's settings for production (billing's, the self-host and ee/ switches everywhere); empty when it may start. */
export function problems(service: Service, env: Env = process.env): string[] {
  if (env.NODE_ENV !== "production") return [...billingProblems(service, env), ...selfHostedProblems(service, env), ...eeRequiredProblems(env)];
  const out: string[] = [...billingProblems(service, env), ...selfHostedProblems(service, env), ...eeRequiredProblems(env)];
  const missing = [...needs(service, env), "SECRETS_KEY", "METRICS_TOKEN"].filter(k => !env[k]?.trim());
  if (missing.length) out.push(`Not set: ${missing.join(", ")}`);
  if (!env.MAILER || env.MAILER === "dev") out.push("MAILER: postmark, resend or edge (the console mailer is for development)");
  else if (env.MAILER === "postmark" && !env.POSTMARK_TOKEN) out.push("POSTMARK_TOKEN is not set");
  else if (env.MAILER === "resend" && !env.RESEND_API_KEY) out.push("RESEND_API_KEY is not set");
  else if (env.MAILER === "log" && env.SELF_HOSTED !== "on") out.push("MAILER=log writes mail to the log: allowed in production only with SELF_HOSTED=on");
  else if (env.MAILER === "edge") for (const k of EDGE_ADMIN) if (!env[k]) out.push(`${k} is not set (MAILER=edge)`);
  // the edge Worker sends from its own MAIL_FROM; the log mailer sends from nowhere
  if (env.MAILER && env.MAILER !== "dev" && env.MAILER !== "edge" && env.MAILER !== "log" && !env.MAIL_FROM) out.push("MAIL_FROM is not set");
  if (env.SECRETS_KEY && Buffer.from(env.SECRETS_KEY, "base64").length !== 32) out.push("SECRETS_KEY must be 32 bytes, base64");
  // a self-host reaches the edge's admin door over its own network, so http:// is allowed there and nowhere else
  for (const k of ["PUBLIC_URL", "APP_URL", "SITE_URL", "EDGE_ADMIN_URL"]) if (env[k] && !env[k]!.startsWith("https://") && !(k === "EDGE_ADMIN_URL" && env.SELF_HOSTED === "on" && env[k]!.startsWith("http://"))) out.push(`${k} must be https://`);
  // a dev password or a local host in a production address is a copied .env, not a deploy
  for (const [k, v] of Object.entries(env)) if (/_URL$/.test(k) && v && (/:dev-only@/.test(v) || /\/\/(127\.0\.0\.1|localhost)[:/]/.test(v))) out.push(`${k} points at the local stack`);
  if (service === "api" && env.API_ROLE !== undefined && !["all", "global", "region"].includes(env.API_ROLE)) out.push(`API_ROLE must be all, global or region, not "${env.API_ROLE}"`);
  if (service === "api" && env.API_ROLE === "region" && REGIONS(env).length !== 1) out.push("API_ROLE=region serves one region: set REGIONS to eu or us");
  if (service === "mcp" && env.NA_DEV_TOKENS) out.push("NA_DEV_TOKENS must not be set in production");
  // the services use their own roles; the owner bypasses row-level security (§12)
  const roles: Record<Service, [string, string][]> = { api: [["URL", "app_api"]], mcp: [["URL", "connector"]], worker: [["URL", "scheduler"], ["RETENTION_URL", "retention"], ["SYNC_URL", "sync"]] };
  const own = roles[service][0]![1];
  const checks: [string, string][] = [["PG_GLOBAL_URL", own], ...REGIONS(env).flatMap(r => roles[service].map(([suffix, role]) => [`PG_${up(r)}_${suffix}`, role] as [string, string]))];
  for (const [k, role] of checks) {
    const u = env[k];
    if (u) { try { const user = decodeURIComponent(new URL(u).username); if (user !== role) out.push(`${k} must sign in as ${role}, not ${user || "nobody"}`); } catch { out.push(`${k} isn't a URL`); } }
  }
  // ClickHouse: each service as its own user, never the owner that runs the migrations (E4.4, E4.7)
  const chUsers: Record<Service, [string, string][]> = { api: [["READ_URL", "na_report"]], mcp: [["URL", "na_mcp"], ["READ_URL", "na_agent"]], worker: [["URL", "na_worker"]] };
  for (const r of REGIONS(env)) for (const [suffix, user] of chUsers[service]) {
    const k = `CLICKHOUSE_${up(r)}_${suffix}`, u = env[k];
    if (u) { try { const name = decodeURIComponent(new URL(u).username); if (name !== user) out.push(`${k} must sign in as ${user}, not ${name || "default"}`); } catch { out.push(`${k} isn't a URL`); } }
  }
  return out;
}

/** Throws with every problem at once, so a deploy is fixed in one go. */
export function checkEnv(service: Service, env: Env = process.env): void {
  const p = problems(service, env);
  if (p.length) throw new ConfigError(`${service} can't start in production:\n  ${p.join("\n  ")}`);
}

/** For the start line: which settings are set, never their values. */
export function describeEnv(service: Service, env: Env = process.env) {
  const names = [...new Set([...needs(service, env), "SECRETS_KEY", "METRICS_TOKEN", "MAILER", "SENTRY_DSN", "BILLING_ENFORCE"])];
  return { service, production: env.NODE_ENV === "production", regions: REGIONS(env), set: names.filter(k => !!env[k]), mailer: env.MAILER ?? "dev" };
}
