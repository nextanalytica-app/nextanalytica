import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileVault, MemoryLog, MemoryVault, redact } from "../src";
import { checkEnv, ConfigError, describeEnv, eeProblems, problems } from "../src/config";

describe("the services' settings (E2.3)", () => {
  const ok = {
    NODE_ENV: "production", SECRETS_KEY: Buffer.alloc(32, 7).toString("base64"), METRICS_TOKEN: "m", MAILER: "postmark", POSTMARK_TOKEN: "p", MAIL_FROM: "hello@nextanalytica.app",
    PG_GLOBAL_URL: "postgres://app_api:x@db.internal/na_global", PUBLIC_URL: "https://dash.nextanalytica.app", COOKIE_DOMAIN: ".nextanalytica.app",
    EDGE_VERIFY_TOKEN: "e", CF_ACCOUNT_ID: "a", CF_KV_NAMESPACE: "n", CF_KV_TOKEN: "t",
    PG_EU_URL: "postgres://app_api:x@eu.internal/na_eu", PG_US_URL: "postgres://app_api:x@us.internal/na_us",
    CLICKHOUSE_EU_READ_URL: "https://na_report:x@ch-eu.internal/nextanalytica", CLICKHOUSE_US_READ_URL: "https://na_report:x@ch-us.internal/nextanalytica",
  };
  // a self-host's own addresses (packages/core/src/hosts.ts)
  const hosts = { TAG_HOST: "t.shop.io", APP_URL: "https://shop.io", MCP_URL: "https://mcp.shop.io/mcp" };
  it("locally nothing is required", () => {
    expect(problems("api", {})).toEqual([]);
    expect(() => checkEnv("worker", {})).not.toThrow();
  });
  it("in production a complete API starts; anything missing is named, all at once", () => {
    expect(problems("api", ok)).toEqual([]);
    const { CF_KV_TOKEN, PG_US_URL, ...less } = ok; void CF_KV_TOKEN; void PG_US_URL;
    expect(() => checkEnv("api", less)).toThrow(ConfigError);
    expect(problems("api", less)[0]).toBe("Not set: CF_KV_TOKEN, PG_US_URL");
    expect(problems("api", { ...ok, REGIONS: "eu", PG_US_URL: "" })).toEqual([]); // one region, one set of addresses
  });
  it("the edge keys: the Worker's admin door (preferred) or the three Cloudflare KV settings", () => {
    const { CF_ACCOUNT_ID, CF_KV_NAMESPACE, CF_KV_TOKEN, ...noCf } = ok; void CF_ACCOUNT_ID; void CF_KV_NAMESPACE; void CF_KV_TOKEN;
    const worker = { ...noCf, EDGE_ADMIN_URL: "https://t.nextanalytica.app", EDGE_ADMIN_TOKEN: "a" };
    expect(problems("api", worker)).toEqual([]);
    expect(problems("api", noCf)[0]).toBe("Not set: EDGE_ADMIN_URL, EDGE_ADMIN_TOKEN"); // neither: the Worker's is named
    expect(problems("api", { ...noCf, EDGE_ADMIN_URL: "https://t.nextanalytica.app" })[0]).toBe("Not set: EDGE_ADMIN_TOKEN");
    expect(problems("api", { ...worker, EDGE_ADMIN_URL: "http://t.nextanalytica.app" })).toContain("EDGE_ADMIN_URL must be https://");
    expect(problems("api", { ...ok, ...worker })).toEqual([]); // both: the Worker's wins, CF_* are fine to leave
  });
  it("MAILER=edge sends through the Worker: its admin settings, not a provider's token or MAIL_FROM", () => {
    const { POSTMARK_TOKEN, MAIL_FROM, ...noMail } = ok; void POSTMARK_TOKEN; void MAIL_FROM;
    const edge = { ...noMail, MAILER: "edge", EDGE_ADMIN_URL: "https://t.nextanalytica.app", EDGE_ADMIN_TOKEN: "a" };
    expect(problems("api", edge)).toEqual([]);
    expect(problems("worker", { ...edge, EDGE_ADMIN_TOKEN: "" })).toContain("EDGE_ADMIN_TOKEN is not set (MAILER=edge)");
    expect(problems("mcp", { MAILER: "edge", NODE_ENV: "production" })).toEqual(expect.arrayContaining(["EDGE_ADMIN_URL is not set (MAILER=edge)", "EDGE_ADMIN_TOKEN is not set (MAILER=edge)"]));
  });
  it("refuses the console mailer, a short key, http, the local stack, the owner role and dev tokens", () => {
    const p = problems("api", { ...ok, MAILER: "dev", SECRETS_KEY: "c2hvcnQ=", PUBLIC_URL: "http://app", PG_EU_URL: "postgres://na:dev-only@127.0.0.1:15432/na_eu" });
    expect(p).toEqual(expect.arrayContaining([expect.stringMatching(/^MAILER/), "SECRETS_KEY must be 32 bytes, base64", "PUBLIC_URL must be https://",
      "PG_EU_URL points at the local stack", "PG_EU_URL must sign in as app_api, not na"]));
    expect(problems("mcp", { ...ok, NA_DEV_TOKENS: "x" })).toContain("NA_DEV_TOKENS must not be set in production");
    expect(problems("api", { ...ok, PG_GLOBAL_URL: "postgres://na:x@db.internal/na_global" })).toContain("PG_GLOBAL_URL must sign in as app_api, not na");
    expect(problems("api", { ...ok, CLICKHOUSE_EU_READ_URL: "https://na:x@ch-eu.internal/nextanalytica" })).toContain("CLICKHOUSE_EU_READ_URL must sign in as na_report, not na");
  });
  it("eeProblems: only ee/'s absence with the switch on, or a provider in production", () => {
    const gone = "BILLING_ENFORCE=on needs ee/ (billing), which isn't in this install";
    const provider = "STRIPE_BILLING_* are set, and billing (ee/) isn't in this install";
    expect(eeProblems("api", { BILLING_ENFORCE: "on" }, false)).toEqual([gone]);
    expect(eeProblems("worker", {}, false)).toEqual([]);
    expect(eeProblems("api", { NODE_ENV: "production", STRIPE_BILLING_SECRET_KEY: "sk" }, false)).toEqual([provider]);
    expect(eeProblems("api", { STRIPE_BILLING_SECRET_KEY: "sk" }, false)).toEqual([]);
    expect(eeProblems("mcp", { NODE_ENV: "production", STRIPE_BILLING_SECRET_KEY: "sk" }, false)).toEqual([]);
    expect(eeProblems("api", { NODE_ENV: "production", STRIPE_BILLING_TAX: "on" }, false)).toEqual([provider]);
    expect(eeProblems("api", { NODE_ENV: "production", STRIPE_BILLING_TAX: "  ", STRIPE_BILLING_X: "" }, false)).toEqual([]);
    const required = "EE_REQUIRED=on needs ee/, which isn't in this install";
    for (const s of ["api", "mcp", "worker"] as const) expect(eeProblems(s, { EE_REQUIRED: "on" }, false)).toEqual([required]);
    expect(eeProblems("api", { EE_REQUIRED: "on" }, true)).toEqual([]);
    expect(eeProblems("api", { EE_REQUIRED: "off" }, false)).toEqual([]);
    expect(eeProblems("api", { BILLING_ENFORCE: "on", EE_REQUIRED: "on" }, false)).toEqual([gone, required]);
    expect(eeProblems("api", { BILLING_ENFORCE: "on", NODE_ENV: "production", STRIPE_BILLING_SECRET_KEY: "sk" }, true)).toEqual([]);
  });
  it("EE_REQUIRED is on or off: any other word is named, in every environment", () => {
    expect(problems("api", { EE_REQUIRED: "true" })).toEqual(['EE_REQUIRED is "on" or "off", not "true"']);
    expect(problems("worker", { EE_REQUIRED: "1" })).toEqual(['EE_REQUIRED is "on" or "off", not "1"']);
    for (const v of ["on", "off", ""]) expect(problems("mcp", { EE_REQUIRED: v })).toEqual([]);
  });
  it("billing's enforcement (BILLING_ENFORCE): on only with a provider, here or in production; off or unset is fine", () => {
    const stripe = { STRIPE_BILLING_SECRET_KEY: "sk", STRIPE_BILLING_WEBHOOK_SECRET: "wh", STRIPE_BILLING_PRICE_BUSINESS: "pb", STRIPE_BILLING_PRICE_STUDIO: "ps" };
    const noProvider = "BILLING_ENFORCE=on needs a payment provider: set STRIPE_BILLING_SECRET_KEY, STRIPE_BILLING_WEBHOOK_SECRET, STRIPE_BILLING_PRICE_BUSINESS and STRIPE_BILLING_PRICE_STUDIO";
    expect(problems("api", { BILLING_ENFORCE: "on" })).toEqual([noProvider]); // locally too: the API won't start
    expect(problems("api", { ...ok, BILLING_ENFORCE: "on" })).toContain(noProvider);
    expect(problems("api", { ...ok, BILLING_ENFORCE: "on", ...stripe, STRIPE_BILLING_PRICE_STUDIO: "" })).toContain(noProvider);
    expect(problems("api", { ...ok, BILLING_ENFORCE: "on", ...stripe })).toEqual([]);
    expect(problems("api", { ...ok, BILLING_ENFORCE: "off" })).toEqual([]);
    // the MCP server and the worker read the switch too, but hold no provider keys
    expect(problems("mcp", { BILLING_ENFORCE: "on" })).toEqual([]);
    expect(problems("worker", { BILLING_ENFORCE: "yes" })).toEqual(['BILLING_ENFORCE is "on" or "off", not "yes"']);
  });
  it("neither exception applies without SELF_HOSTED=on", () => {
    const { CF_ACCOUNT_ID, CF_KV_NAMESPACE, CF_KV_TOKEN, ...noCf } = ok; void CF_ACCOUNT_ID; void CF_KV_NAMESPACE; void CF_KV_TOKEN;
    const worker = { ...noCf, EDGE_ADMIN_URL: "https://t.nextanalytica.app", EDGE_ADMIN_TOKEN: "a" };
    for (const SELF_HOSTED of [undefined, "off", ""]) {
      expect(problems("api", { ...ok, SELF_HOSTED, MAILER: "log", MAIL_FROM: undefined })).toContain("MAILER=log writes mail to the log: allowed in production only with SELF_HOSTED=on");
      expect(problems("api", { ...worker, SELF_HOSTED, EDGE_ADMIN_URL: "http://capture:8080" })).toContain("EDGE_ADMIN_URL must be https://");
    }
    expect(problems("api", { ...ok, SELF_HOSTED: "yes", MAILER: "log" })).toContain("MAILER=log writes mail to the log: allowed in production only with SELF_HOSTED=on");
    expect(problems("api", { ...worker, SELF_HOSTED: "true", EDGE_ADMIN_URL: "http://capture:8080" })).toContain("EDGE_ADMIN_URL must be https://");
    // nor the install's addresses: unset, each is ours, as today
    for (const SELF_HOSTED of [undefined, "off", ""]) {
      expect(problems("api", { ...ok, SELF_HOSTED, TAG_HOST: undefined, APP_URL: undefined, MCP_URL: undefined })).toEqual([]);
      for (const s of ["api", "mcp", "worker"] as const) {
        expect(problems(s, { SELF_HOSTED, TAG_HOST: undefined, APP_URL: undefined, MCP_URL: undefined }), `${s} ${SELF_HOSTED}`).toEqual([]);
        expect(problems(s, { ...ok, SELF_HOSTED }).join("\n")).not.toContain("SELF_HOSTED=on needs");
      }
    }
  });
  it("a self-host may log its mail and push keys over its own network", () => {
    const { CF_ACCOUNT_ID, CF_KV_NAMESPACE, CF_KV_TOKEN, ...noCf } = ok; void CF_ACCOUNT_ID; void CF_KV_NAMESPACE; void CF_KV_TOKEN;
    const { MAIL_FROM, POSTMARK_TOKEN, ...noMail } = noCf; void MAIL_FROM; void POSTMARK_TOKEN;
    const worker = { ...noMail, ...hosts, EDGE_ADMIN_TOKEN: "a", SIGNUP_EMAILS: "owner@shop.io" };
    expect(problems("api", { ...worker, SELF_HOSTED: "on", MAILER: "log", EDGE_ADMIN_URL: "http://capture:8080" })).toEqual([]);
    expect(problems("api", { ...worker, SELF_HOSTED: "on", MAILER: "log", EDGE_ADMIN_URL: "http://capture:8080", PUBLIC_URL: "http://example.com" })).toContain("PUBLIC_URL must be https://");
    expect(problems("api", { ...worker, SELF_HOSTED: "on", MAILER: "log", EDGE_ADMIN_URL: "ftp://x" })).toContain("EDGE_ADMIN_URL must be https://");
  });
  it("SELF_HOSTED is on or off", () => {
    expect(problems("api", { ...ok, SELF_HOSTED: "yes" })).toContain('SELF_HOSTED is "on" or "off", not "yes"');
    expect(problems("api", { SELF_HOSTED: "yes" })).toEqual(['SELF_HOSTED is "on" or "off", not "yes"']);
    expect(problems("api", { ...ok, SELF_HOSTED: "off" })).toEqual([]);
  });
  it("a self-host must list who may sign up; our cloud, without SELF_HOSTED, is open as today", () => {
    const need = "SELF_HOSTED=on needs SIGNUP_EMAILS: the addresses that may make an account";
    for (const SIGNUP_EMAILS of [undefined, "", " , "]) {
      expect(problems("api", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS })).toEqual([need]);
      expect(problems("mcp", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS })).toEqual([need]);
      expect(problems("api", { ...ok, SELF_HOSTED: SIGNUP_EMAILS === undefined ? undefined : "off", SIGNUP_EMAILS })).toEqual([]);
    }
    expect(problems("api", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS: "owner@shop.io" })).toEqual([]);
    expect(problems("api", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS: " Owner@Shop.io, b@x.io" })).toEqual([]);
    expect(problems("api", ok)).toEqual([]);
  });
  it("an entry in SIGNUP_EMAILS that isn't an address is named, never echoed", () => {
    for (const bad of ["owner", "a b@x.io", "a@x.io;b@x.io", "good@x.io,secretvalue", "@", "a@", "@x", "a@@x.io", "a@b@x.io"]) {
      const out = problems("api", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS: bad });
      expect(out).toEqual(["SIGNUP_EMAILS has an entry that is not an email address"]);
      expect(JSON.stringify(out)).not.toContain("secretvalue");
    }
    expect(problems("api", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS: "a@x" })).toEqual([]);
    expect(problems("api", { SIGNUP_EMAILS: "owner" })).toEqual([]); // not self-hosted: not read
  });
  it("only the services that make accounts need SIGNUP_EMAILS", () => {
    expect(problems("worker", { ...hosts, SELF_HOSTED: "on" })).toEqual([]);
    expect(problems("worker", { ...hosts, SELF_HOSTED: "on", SIGNUP_EMAILS: "owner" })).toEqual([]);
    expect(problems("worker", { SELF_HOSTED: "yes" })).toEqual(['SELF_HOSTED is "on" or "off", not "yes"']);
    expect(problems("api", { ...hosts, SELF_HOSTED: "on" })).toHaveLength(1);
    expect(problems("mcp", { ...hosts, SELF_HOSTED: "on" })).toHaveLength(1);
  });
  it("a half-set self-host fails at start: each missing address is named, never a value, so nothing falls back to ours", () => {
    const tag = "SELF_HOSTED=on needs TAG_HOST: the host that serves the tag";
    const app = "SELF_HOSTED=on needs APP_URL: the web app's address";
    const mcp = "SELF_HOSTED=on needs MCP_URL: the MCP server's address, /mcp included";
    const signup = { SIGNUP_EMAILS: "owner@shop.io" };
    expect(problems("api", { SELF_HOSTED: "on", ...signup })).toEqual([tag, app, mcp]);
    expect(problems("mcp", { SELF_HOSTED: "on", ...signup })).toEqual([tag, app, mcp]);
    expect(problems("worker", { SELF_HOSTED: "on" })).toEqual([tag, app]); // the worker shows no MCP address
    for (const s of ["api", "mcp", "worker"] as const) {
      expect(problems(s, { ...hosts, ...signup, SELF_HOSTED: "on", TAG_HOST: " " }), s).toEqual([tag]);
      expect(problems(s, { ...hosts, ...signup, SELF_HOSTED: "on", APP_URL: "" }), s).toEqual([app]);
    }
    expect(problems("api", { ...hosts, ...signup, SELF_HOSTED: "on", MCP_URL: undefined })).toEqual([mcp]);
    expect(problems("mcp", { ...hosts, ...signup, SELF_HOSTED: "on", MCP_URL: undefined })).toEqual([mcp]);
    expect(problems("worker", { ...hosts, SELF_HOSTED: "on", MCP_URL: undefined })).toEqual([]);
    // in production too, alongside the rest
    expect(problems("api", { ...ok, ...signup, SELF_HOSTED: "on", APP_URL: undefined })).toContain(app);
  });
  it("says which settings are set, never their values", () => {
    const d = describeEnv("api", ok);
    expect(d.set).toContain("SECRETS_KEY");
    expect(JSON.stringify(d)).not.toMatch(/postgres:|https:\/\/|AAAA|BwcH/);
  });
});

describe("vault", () => {
  it("keeps secrets by reference; a file vault encrypts them at rest", async () => {
    const v = new MemoryVault();
    const ref = await v.put("northwind", "webflow-token", "abc123secret");
    expect(ref).toBe("vault:northwind/webflow-token");
    expect(await v.reveal(ref)).toBe("abc123secret");
    const dir = mkdtempSync(join(tmpdir(), "vault-"));
    const f = new FileVault(join(dir, "v.json"), "a long dev passphrase");
    const r2 = await f.put("kava", "shopify", "shpat_supersecret");
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(join(dir, "v.json"), "utf8")).not.toMatch(/supersecret/);
    expect(await f.reveal(r2)).toBe("shpat_supersecret");
  });
  it("redacts things that look like keys before they're logged or shown to a model", () => {
    expect(redact("token: sk-ant-abcdefghijklmnop and Bearer abcdefghijklmnopqrstu")).not.toMatch(/abcdefghijklmnop/);
  });
});

describe("the log fake", () => {
  it("a consumer group reads each message once, in order", async () => {
    const log = new MemoryLog(); const seen: string[] = [];
    await log.publish("t", [{ key: "s1", value: "a" }, { key: "s1", value: "b" }]);
    await log.drain("t", "g", async (b) => { seen.push(...b.map((m) => m.value)); });
    await log.publish("t", [{ key: "s1", value: "c" }]);
    await log.drain("t", "g", async (b) => { seen.push(...b.map((m) => m.value)); });
    expect(seen).toEqual(["a", "b", "c"]);
  });
});

describe("sealed secrets", () => {
  it("open only under the same key and the same reference", async () => {
    const { seal, open, masterKeyFrom } = await import("../src");
    const { randomBytes } = await import("node:crypto");
    const k = randomBytes(32), other = randomBytes(32);
    const s = seal(k, "vault:northwind/webflow", "wf-token");
    expect(open(k, "vault:northwind/webflow", s)).toBe("wf-token");
    expect(() => open(k, "vault:kava/webflow", s)).toThrow();
    expect(() => open(other, "vault:northwind/webflow", s)).toThrow();
    expect(() => masterKeyFrom("short")).toThrow(/32 bytes/);
  });
});
