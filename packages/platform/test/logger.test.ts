import { describe, expect, it } from "vitest";
import { findToken, logger, redact, scrubText } from "../src/logger.ts";
import { canScrape, Metrics } from "../src/metrics.ts";

describe("logs keep secrets out", () => {
  it("replaces secret fields and masks secret-looking values anywhere", () => {
    const lines: string[] = [];
    const log = logger({ service: "mcp" }, l => lines.push(l));
    log("warn", "fire failed for sk-ant-oat01-abcdefghijklmnopqrstuvwxyz", {
      token: "anything", headers: { Authorization: "Bearer abc.def.ghi", "x-ok": "1" }, ticket: "rt_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345",
      note: "sent to anna@northwind.io", link: "https://app/x?t=nal_0123456789abcdefghijkl",
    });
    const l = JSON.parse(lines[0]!);
    expect(l).toMatchObject({ level: "warn", service: "mcp", msg: "fire failed for sk-ant-…", token: "[redacted]", headers: { Authorization: "[redacted]", "x-ok": "1" },
      ticket: "rt_…", note: "sent to [email]", link: "https://app/x?t=nal_…" });
    expect(lines[0]).not.toMatch(/abcdefghij|northwind\.io|ABCDEFGH/);
  });
  it("masks vendors' keys, signed tokens, tokens in a query string and passwords in an address", () => {
    const raw = "ghp_ABCDEFGHIJKLMNOPQRSTUVWX lin_api_ABCDEFGHIJKLMNOPQRST eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlXzEyMzQ "
      + "https://x.io/cb?code=SPLxlOBeZQQYbYS6WxSbIA&state=1 postgres://na:hunter22@db:5432/x nas_ABCDEFGHIJKLMNOPQRSTUVWXYZ"
      + " https://ssl.bing.com/webmaster/api.svc/json/GetUserSites?apikey=BINGkey1234567890abcd"; // Bing's key goes as `apikey`
    const out = scrubText(raw);
    expect(out).not.toMatch(/ABCDEFGH|eyJzdWIi|SPLxlOBe|hunter22|BINGkey/);
    expect(out).toContain("state=1");
    expect(findToken(out)).toBeNull();
    expect(findToken(raw)).not.toBeNull();
    expect(findToken("anna@northwind.io wrote 12 skills")).toBeNull(); // an address is personal data, not a token
  });
  it("masks the tokens our connectors and sources handle (security review 2026-11-29)", () => {
    const tokens = [
      "ya29.a0AfB_byC1x2y3z4w5v6u7t8s9r0q", "1//0gLz3Kd9xYwVqPq-Abc123defGhi456", "EAAGm0PX4ZCpsBAKZCx1y2z3w4v5u6t7s8r9q0p",
      "whsec_5WbX5kEWLlfzsGNjH64I8lOOqUB6e8FH", "sk_test_51Habc123def456ghi789", "re_123456789_abcdefghijklmnop", "AKIAIOSFODNN7EXAMPLE",
      "sk-proj-abcdefghij1234567890KLMNOP",
    ];
    for (const t of tokens) {
      expect(scrubText(`provider said: ${t} was refused`)).not.toContain(t);
      expect(findToken(`x ${t} y`)).toBe(t);
    }
  });
  it("keeps plain values as they are", () => {
    expect(redact({ kind: "rollups", ms: 12, projects: ["a", "b"] })).toEqual({ kind: "rollups", ms: 12, projects: ["a", "b"] });
  });
});

describe("metrics", () => {
  it("counts and renders the Prometheus text format; scraping needs the token", () => {
    const m = new Metrics();
    m.inc("na_http_requests_total", "Requests", { route: "api", status: "2xx" });
    m.inc("na_http_requests_total", "Requests", { route: "api", status: "2xx" });
    m.set("na_jobs_waiting", "Jobs waiting", { kind: "rollups" }, 3);
    expect(m.render()).toBe('# HELP na_http_requests_total Requests\n# TYPE na_http_requests_total counter\nna_http_requests_total{route="api",status="2xx"} 2\n# HELP na_jobs_waiting Jobs waiting\n# TYPE na_jobs_waiting gauge\nna_jobs_waiting{kind="rollups"} 3\n');
    expect(canScrape("Bearer s3cret", "s3cret")).toBe(true);
    expect(canScrape("Bearer nope", "s3cret")).toBe(false);
    expect(canScrape("Bearer s3cret", undefined)).toBe(false);
  });
});
