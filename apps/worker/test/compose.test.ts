/** Production's compose (infra/compose.prod.yaml): the Shopify app's keys reach the services that use them, and only those. */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// production's compose is in the private repository only. The public copy (scripts/publish-public.sh) carries the
// .public-copy marker and skips these checks; here a missing or empty file fails.
const publicCopy = existsSync(new URL("../../../.public-copy", import.meta.url));
const compose = publicCopy ? "" : readFileSync(new URL("../../../infra/compose.prod.yaml", import.meta.url), "utf8");
if (!publicCopy && !compose.trim()) throw new Error("infra/compose.prod.yaml is empty");
/** A service's block: from `  <name>:` to the next service at the same indent. */
const block = (name: string) => { const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][\\w-]*:\\n|(?![\\s\\S]))`, "m").exec(compose); return m?.[1] ?? ""; };

describe.skipIf(publicCopy)("SHOPIFY_APPS in production", () => {
  it("is set on the EU API (link, webhooks) and the worker (token refresh), and nowhere else", () => {
    expect(block("api-eu")).toMatch(/SHOPIFY_APPS:/);
    expect(block("worker")).toMatch(/SHOPIFY_APPS:/);
    expect(compose.match(/^ +SHOPIFY_APPS:/gm)).toHaveLength(2);
  });
});

describe.skipIf(publicCopy)("the ad sources' settings in production", () => {
  it("Meta's app reaches both APIs (sign-in) and the worker (appsecret_proof); its Login for Business configuration only the APIs", () => {
    for (const s of ["api-global", "worker"]) for (const name of ["META_APP_ID", "META_APP_SECRET"]) expect(block(s), `${s} ${name}`).toMatch(new RegExp(`^ +${name}: "\\$\\{${name}:-\\}"$`, "m"));
    expect(block("api-eu")).toMatch(/<<: \*api-env/); // the EU API inherits the global one's
    expect(block("api-global")).toMatch(/^ +META_LOGIN_CONFIG_ID: "\$\{META_LOGIN_CONFIG_ID:-\}"$/m);
    expect(block("mcp")).not.toMatch(/META_/);
  });
  it("Google Ads opens with the Cloud project's access level; no developer token is passed any more (sunset 2026-09-09)", () => {
    expect(compose).not.toMatch(/GOOGLE_ADS_DEVELOPER_TOKEN/);
    expect(block("api-global")).toMatch(/^ +GOOGLE_ADS_ACCESS_LEVEL: "\$\{GOOGLE_ADS_ACCESS_LEVEL:-\}"$/m);
  });
});

const services = [...compose.slice(compose.indexOf("\nservices:\n"), compose.indexOf("\nnetworks:\n")).matchAll(/^ {2}([a-z][\w-]*):\n/gm)].map(m => m[1]!);
/** A service's networks: its own `networks: [...]` line, or the node services' (`<<: *node`) shared one. */
const nodeNets = /^x-node:[\s\S]*?^ {2}networks: \[([^\]]*)\]/m.exec(compose)?.[1] ?? "";
const networksOf = (s: string) => (/^ {4}networks: \[([^\]]*)\]/m.exec(block(s))?.[1] ?? (block(s).includes("<<: *node") ? nodeNets : ""))
  .split(",").map(n => n.trim()).filter(Boolean);

describe.skipIf(publicCopy)("Redpanda's network in production", () => {
  it("is its own: only the services that speak Kafka share it", () => {
    expect(services).toContain("redpanda");
    expect(networksOf("redpanda")).toEqual(["kafka"]);
    // the ingest reads the events, the worker's watchdog sizes the dead-letter topic, Caddy is the edge's REST path, and redpanda-init sets it up
    expect(services.filter(s => networksOf(s).includes("kafka")).sort()).toEqual(["caddy", "ingest", "redpanda", "redpanda-init", "worker"]);
  });
  it("leaves every other service on the internal network", () => {
    for (const s of services.filter(s => s !== "redpanda" && s !== "redpanda-init")) expect(networksOf(s), s).toContain("internal");
    expect(networksOf("redpanda-init")).toEqual(["kafka"]);
  });
  it("puts every service that names the brokers on it", () => {
    for (const s of services.filter(s => s !== "redpanda" && /KAFKA_BROKERS:/.test(block(s)))) expect(networksOf(s), s).toContain("kafka");
  });
});

describe.skipIf(publicCopy)("production's images keep ee/", () => {
  it("neither production's compose file nor the images workflow passes WITHOUT_EE", () => {
    expect(compose).not.toMatch(/WITHOUT_EE/);
    expect(readFileSync(new URL("../../../.github/workflows/images.yml", import.meta.url), "utf8")).not.toMatch(/WITHOUT_EE|build-args/);
  });
});

describe.skipIf(publicCopy)("EE_REQUIRED in production", () => {
  it("is on for both APIs, the MCP server and the worker, as a literal the settings file can't change", () => {
    for (const s of ["api-global", "mcp", "worker"]) expect(block(s), s).toMatch(/^ +EE_REQUIRED: "on"( +#.*)?$/m);
    expect(block("api-eu")).toMatch(/<<: \*api-env/); // the EU API inherits the global one's
    expect(compose.match(/^ +EE_REQUIRED:/gm)).toHaveLength(3);
  });
});
