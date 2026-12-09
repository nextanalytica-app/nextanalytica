/**
 * The self-host's stack (infra/compose.selfhost.yaml) and front door (infra/docker/Caddyfile.selfhost), read as text
 * (self-host design 2026-12-06, "The front door" and "The stack"): no client can forge its address to the rate limits,
 * the front door serves the app's shell and none of our site's pages, its policy names no host of ours, and the stack
 * fits an 8 GB server with nothing of our cloud's in it.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const caddy = read("../../../infra/docker/Caddyfile.selfhost");
const compose = read("../../../infra/compose.selfhost.yaml");
const nodeImage = read("../../../infra/docker/node.Dockerfile");
const shell = read("../index.html");
const manifest = JSON.parse(read("../public/site.webmanifest")) as { icons: { src: string }[] };
const plugin = read("../site.plugin.ts");

// the inlineScripts and sha helpers of csp.test.ts
/** The inline scripts a page runs: every <script> without a src whose type is JavaScript's (none, or text/javascript). */
const inlineScripts = (html: string) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter(m => !/\bsrc\s*=/.test(m[1]!) && (!/\btype\s*=/.test(m[1]!) || /\btype\s*=\s*"(text\/javascript|module)"/.test(m[1]!)))
  .map(m => m[2]!);
const sha = (s: string) => `'sha256-${createHash("sha256").update(s, "utf8").digest("base64")}'`;

/** The text inside the braces that open at the end of `head` (the first match), comments left out. */
function block(text: string, head: RegExp): string {
  const m = head.exec(text);
  if (!m) throw new Error(`no block ${head}`);
  let depth = 1, i = m.index + m[0].length;
  const start = i;
  for (; i < text.length && depth; i++) depth += text[i] === "{" ? 1 : text[i] === "}" ? -1 : 0;
  return text.slice(start, i - 1).replace(/^\s*#.*$/gm, "");
}
/** Every block opened by `head` (global regex), each one's inside. */
const blocks = (text: string, head: RegExp) => [...text.matchAll(head)].map(m => block(text.slice(m.index), new RegExp(head.source)));

const site = block(caddy, /^\{\$NA_DOMAIN\} \{/m);
const mcpSite = block(caddy, /^mcp\.\{\$NA_DOMAIN\} \{/m);
const tagSite = block(caddy, /^t\.\{\$NA_DOMAIN\} \{/m);
const policy = /header Content-Security-Policy "([^"]+)"/.exec(site)?.[1] ?? "";
const directive = (name: string) => new RegExp(`(?:^|;\\s*)${name} ([^;]+)`).exec(policy)?.[1]!.trim().split(/\s+/) ?? [];

/**
 * A top-level section's two-space keys and their lines (`services:`, `networks:`). A key line must be the key alone: one
 * with anything after its colon (a comment, a flow value) fails here rather than folding into the key before it.
 */
function section(name: string): Record<string, string> {
  const body = new RegExp(`^${name}:\\n([\\s\\S]*?)(?=^\\S|(?![\\s\\S]))`, "m").exec(compose)?.[1];
  if (body === undefined) throw new Error(`no ${name}: section`);
  const out: Record<string, string> = {};
  let key: string | undefined;
  for (const line of body.split("\n")) {
    const m = /^ {2}([^\s#][^:]*):(.*)$/.exec(line);
    if (m) {
      if (m[2]!.trim()) throw new Error(`${name}.${m[1]}: put nothing after the key's colon, not "${m[2]!.trim()}"`);
      key = m[1]!; out[key] = "";
    } else if (key) out[key] += `${line}\n`;
  }
  return out;
}
/** Each compose service's lines, by name. */
const services = section("services");
const networksOf = (svc: string) => /^ {4}networks: \[([^\]]*)\]/m.exec(services[svc] ?? "")?.[1]!.split(",").map(n => n.trim()) ?? [];
const sets = (svc: string, key: string) => new RegExp(`^\\s+${key}:`, "m").test(services[svc] ?? "");

describe("the self-host's front door", () => {
  it("every proxy overwrites the client's address", () => {
    const proxies = (to: string) => blocks(caddy, new RegExp(`reverse_proxy ${to} \\{`, "g"));
    expect(proxies("api:8790").length).toBeGreaterThan(0);
    expect(proxies("mcp:8787").length).toBeGreaterThan(0);
    expect(proxies("capture:8080")).toHaveLength(1);
    for (const p of [...proxies("api:8790"), ...proxies("mcp:8787")]) {
      expect(p).toContain("header_up Cf-Connecting-IP {remote_host}");
      expect(p).toContain("header_up X-Forwarded-For {remote_host}");
    }
    expect(proxies("capture:8080")[0]).toContain("header_up X-Na-Client-Ip {remote_host}");
    expect(proxies("capture:8080")[0]).toContain("header_up -Cf-Connecting-IP");
    // no proxy without its header lines, and no other upstream (Kafka's REST proxy stays inside)
    expect(caddy.match(/reverse_proxy .*$/gm)!.every(l => /^reverse_proxy (api:8790|mcp:8787|capture:8080) \{$/.test(l))).toBe(true);
    expect(caddy).not.toMatch(/trusted_proxies|client_ip_headers/);
  });

  it("the front door serves the app, not our site", () => {
    expect(site).toMatch(/rewrite \* \/app-shell\.html/);
    expect(site).toContain("redir /docs https://nextanalytica.app/docs 302");
    expect(site).toContain("redir /docs/* https://nextanalytica.app{uri} 302");
    expect(site).toMatch(/respond \/api\/internal\* 404/);
    const common = block(caddy, /^\(common\) \{/m);
    expect(common).toMatch(/@metrics path \/metrics\s+handle @metrics \{\s+respond 404\s+\}/);
    for (const s of [site, mcpSite, tagSite]) expect(s).toMatch(/^\s*import common$/m); // each site block answers /metrics with 404
    expect(common).toContain('Strict-Transport-Security "max-age=31536000"');
    expect(caddy).not.toContain("includeSubDomains");
    expect(block(caddy, /^\{/m)).toMatch(/^\s*admin off$/m);
    expect(block(tagSite, /request_body \{/)).toMatch(/^\s*max_size 5MB$/m);
    // the app's host: same-origin referrers only (a /docs link doesn't hand our site the install's address)
    expect(site).toMatch(/^\s*header Referrer-Policy "same-origin"$/m);
    for (const s of [mcpSite, tagSite]) expect(s).toMatch(/^\s*header Referrer-Policy strict-origin-when-cross-origin$/m);
  });

  it("no header is set both in common and by a host", () => {
    // common's header block is deferred (its -Server), so it is applied last and would replace a host's own value for the
    // same header at the response (the trial saw strict-origin-when-cross-origin on the app's host, not its same-origin)
    const common = block(caddy, /^\(common\) \{/m);
    const shared = block(common, /^\s*header \{/m).split("\n").map(l => /^\s*[-+>]?([A-Za-z][A-Za-z0-9-]*)/.exec(l)?.[1]).filter(Boolean)
      .map(n => n!.toLowerCase());
    expect(shared).toContain("strict-transport-security");
    for (const [name, s] of [["app", site], ["mcp.", mcpSite], ["t.", tagSite]] as const) {
      const own = [...s.matchAll(/^\s*header\s+(?:\/\S*\s+)?[-+>]?([A-Za-z][A-Za-z0-9-]*)/gm)].map(m => m[1]!.toLowerCase());
      expect(own.length, name).toBeGreaterThan(0);
      expect(own.filter(n => shared.includes(n)), name).toEqual([]);
    }
    expect(tagSite).toContain("respond /_admin/* 404");
    expect(tagSite).not.toContain("encode"); // capture sends its own compressed copies
    // a self-host's app is not for crawlers
    expect(block(site, /handle \/robots\.txt \{/)).toMatch(/User-agent: \*\s+Disallow: \/\s/);
  });

  it("only the app's own files are files; every other address is the app", () => {
    const statics = /@static path ([^\n]+)/.exec(site)![1]!.trim().split(/\s+/);
    // what the shell links to (its built script and style are under /assets) and the icons its manifest names
    const linked = [...shell.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map(m => m[1]!).filter(p => !p.startsWith("/src/"));
    expect(statics.sort()).toEqual(["/assets/*", ...linked, ...manifest.icons.map(i => i.src)].sort());
    const isStatic = (path: string) => statics.some(s => (s.endsWith("*") ? path.startsWith(s.slice(0, -1)) : path === s));
    // pages and files of our site that the build puts in dist: none may be served as itself
    for (const path of ["/", "/pricing", "/privacy", "/security", "/index.html", "/404.html", "/llms.txt", "/llms-full.txt", "/sitemap.xml",
      "/pricing.md", "/index.md", "/og.png", "/signin", "/projects/abc", "/connect"]) expect(isStatic(path), path).toBe(false);
    expect(block(site, /handle @static \{/)).toMatch(/@missing not file\s+respond @missing 404/); // an old asset is a 404, not the shell
    expect(block(site, /handle \{/)).toMatch(/rewrite \* \/app-shell\.html\s+file_server/);
  });

  it("the app's shell asks crawlers to keep it out of search, and changes no other page", async () => {
    // app-shell.html is in every build, so production's hosts answer /app-shell.html too
    const { appShell } = await import("../site.plugin.ts");
    const out = appShell(shell);
    expect(out.match(/<meta name="robots" content="noindex">/g)).toHaveLength(1);
    expect(out.indexOf('<meta name="robots" content="noindex">')).toBeLessThan(out.indexOf("</head>"));
    expect(out.replace('\n<meta name="robots" content="noindex">', "")).toBe(shell); // that line and nothing else
    expect(inlineScripts(out)).toEqual(inlineScripts(shell)); // the policy's hashes still hold
    // the landing's index.html and every other page are made from the shell as built, not from the app's copy
    expect(plugin).toMatch(/writeFile\(join\(outDir, "app-shell\.html"\), appShell\(shell\)\)/);
    expect(plugin).toMatch(/const files = site\.buildFiles\(shell\);/);
    expect(plugin.match(/\bshell = /g)).toHaveLength(1);
  });

  it("its policy names no host of ours", () => {
    expect(policy).not.toBe("");
    expect(policy).not.toContain("nextanalytica.app");
    expect(policy).not.toContain("googletagmanager");
    expect(directive("script-src")).not.toContain("'unsafe-inline'");
    // exactly the shell's inline scripts, by hash: change one in index.html and this fails until the Caddyfile follows
    const hashes = inlineScripts(shell).map(sha);
    expect(hashes.length).toBeGreaterThan(0);
    expect(directive("script-src").filter(s => s.startsWith("'sha256-")).sort()).toEqual([...hashes].sort());
    expect(directive("connect-src")).toEqual(["'self'"]);
    expect(directive("frame-ancestors")).toEqual(["'none'"]);
    expect(directive("default-src")).toEqual(["'self'"]);
    expect(directive("object-src")).toEqual(["'none'"]);
    expect(directive("base-uri")).toEqual(["'self'"]);
    expect(directive("form-action")).toEqual(["'self'"]);
  });
});

describe("the self-host's stack", () => {
  it("the stack fits 8 GB", () => {
    const limits: Record<string, string> = { postgres: "768m", clickhouse: "2560m", redpanda: "1280m", ingest: "256m",
      api: "512m", mcp: "512m", worker: "640m", capture: "192m", caddy: "128m" };
    const running = Object.keys(services).filter(s => s !== "migrate" && s !== "redpanda-init");
    expect(running.sort()).toEqual(Object.keys(limits).sort());
    for (const s of running) expect(/^\s+mem_limit: (\S+)(?:\s+#.*)?$/m.exec(services[s]!)?.[1], s).toBe(limits[s]);
    const total = running.reduce((n, s) => n + Number(/^\s+mem_limit: (\d+)m(?:\s+#.*)?$/m.exec(services[s]!)![1]), 0);
    expect(total).toBeLessThanOrEqual(7300);
    expect(services.clickhouse).toMatch(/^\s+cpus: 1\.5$/m);
    expect(Object.keys(services).filter(s => sets(s, "ports"))).toEqual(["caddy"]);
    expect(/^\s+ports: \[(.*)\]$/m.exec(services.caddy!)![1]!.split(",").map(p => p.trim())).toEqual(
      ['"${NA_HTTP_PORT:-80}:80"', '"${NA_HTTPS_PORT:-443}:443"', '"${NA_HTTPS_PORT:-443}:443/udp"']);
    // logs capped on every service, for a small disk
    expect(compose).toMatch(/^x-logging: &logging\n\s+driver: json-file\n\s+options: \{ max-size: "10m", max-file: "5" \}$/m);
    for (const s of Object.keys(services)) expect(services[s], s).toMatch(/^ {4}(logging: \*logging|<<: \*node)$/m);
    expect(compose).toMatch(/^x-node: &node\n(?: {2}.*\n)*? {2}logging: \*logging$/m);
    expect(services.capture).toMatch(/^\s+stop_grace_period: (4[5-9]|[5-9]\d|\d{3,})s(?:\s+#.*)?$/m); // its drain takes up to 30 s
  });

  it("is our code, set for one region, with nothing of our cloud's", () => {
    for (const s of ["api", "mcp", "worker", "migrate"]) expect(services[s], s).toMatch(/^\s+REGIONS: eu$/m);
    for (const s of ["api", "mcp", "worker"]) expect(services[s], s).toMatch(/^\s+SELF_HOSTED: "on"$/m);
    for (const s of ["api", "mcp", "worker"]) for (const k of ["TAG_HOST", "APP_URL"]) expect(sets(s, k), `${s} ${k}`).toBe(true);
    // only the API pushes keys to capture; config.ts asks the others for these only with MAILER=edge
    expect(services.api).toMatch(/^\s+EDGE_ADMIN_URL: http:\/\/capture:8080$/m);
    expect(sets("api", "EDGE_ADMIN_TOKEN")).toBe(true);
    for (const s of ["mcp", "worker"]) for (const k of ["EDGE_ADMIN_URL", "EDGE_ADMIN_TOKEN"]) expect(sets(s, k), `${s} ${k}`).toBe(false);
    for (const s of ["api", "mcp"]) for (const k of ["MCP_URL", "SIGNUP_EMAILS"]) expect(sets(s, k), `${s} ${k}`).toBe(true);
    expect(sets("worker", "SIGNUP_EMAILS")).toBe(false);
    expect(compose).not.toMatch(/ghcr\.io|R2_|SENTRY_DSN|SHOPIFY_APPS|STRIPE_|BILLING_ENFORCE|EE_REQUIRED/);
    // both have our cloud's host built in; and no site of ours: /api/config answers the install's own origin for both
    expect(compose).not.toMatch(/\b(TAG_WIZARD_PUBLISHED|RN_PACKAGE_PUBLISHED|SITE_URL|EU_URL|REGION_API_EU|ADMIN_EMAILS)\b/);
    for (const [name, lines] of Object.entries(services)) for (const img of lines.match(/^\s+image: (\S+)$/gm) ?? []) {
      if (name.startsWith("redpanda")) continue; // Redpanda's own image, pinned
      if (name === "postgres") { expect(img.trim()).toBe("image: postgres:17.10-bookworm"); continue; } // the official image, pinned
      expect(img.trim(), name).toMatch(/^image: "?\$\{NA_IMAGE_PREFIX:-nextanalytica-selfhost\}-(node|clickhouse|ingest|caddy):\$\{NA_VERSION:-local\}"?$/);
    }
    expect(compose).not.toMatch(/^name:/m); // the script passes -p
  });

  it("capture runs the Worker under Node, as its own role, with Kafka inside", () => {
    expect(services.capture).toMatch(/command: \["node_modules\/\.bin\/tsx", "src\/node-main\.ts"\]/);
    expect(services.capture).toMatch(/^\s+PG_GLOBAL_URL: "postgres:\/\/capture:\$\{PG_PASSWORD_CAPTURE:\?set in infra\/selfhost\.env\}@postgres:5432\/na_global"$/m);
    expect(services.caddy).not.toMatch(/kafka/); // Kafka's REST proxy is capture's alone, inside
    expect(sets("migrate", "PG_PASSWORD_CAPTURE")).toBe(true);
    expect(nodeImage).toMatch(/^FROM deps AS tracker\nCOPY --from=manifests \/src \/app\nRUN pnpm --filter @nextanalytica\/tracker build$/m);
    expect(nodeImage).toMatch(/^COPY --from=manifests --chown=node:node \/src \/app\nCOPY --from=tracker --chown=node:node \/app\/packages\/tracker\/dist \/app\/packages\/tracker\/dist$/m);
  });

  it("ClickHouse sends no crash reports", () => {
    // its image's own config.xml sends them to crash.clickhouse.com, and ClickHouse has a way out (the internal network)
    expect(services.clickhouse).toContain('"./clickhouse/no-crash-reports.xml:/etc/clickhouse-server/config.d/no-crash-reports.xml:ro"');
    expect(read("../../../infra/clickhouse/no-crash-reports.xml")).toMatch(/<send_crash_reports>\s*<enabled>false<\/enabled>\s*<\/send_crash_reports>/);
  });

  it("ClickHouse is healthy only once the real server answers on the network", () => {
    // on a first start its entrypoint runs a setup server on 127.0.0.1 alone (creating CLICKHOUSE_DB), then restarts:
    // a check on 127.0.0.1 passed during that window and migrate met "connect ECONNREFUSED …:8123" (the trial's 3rd run)
    const check = /^\s+healthcheck: \{ test: \["CMD-SHELL", "([^"]+)"\]/m.exec(services.clickhouse!)?.[1] ?? "";
    expect(check).toBe("wget -qO- http://clickhouse:8123/ping | grep -q Ok");
  });

  it("Redpanda's usage reporter is off", () => {
    // its network has no way out today; off as well, so a later change to the networks can't start it reporting.
    // After the shared init script (production's, unchanged) and only if it succeeded: the service still exits 0.
    expect(services["redpanda-init"]).toMatch(/^\s+entrypoint: \["sh", "-c", "sh \/opt\/na-redpanda\/init\.sh && rpk cluster config set enable_metrics_reporter false"\]$/m);
    expect(services["redpanda-init"]).toMatch(/^\s+RPK_ADMIN_HOSTS: "?redpanda:9644"?$/m);
  });

  it("has no backups: they are the cloud's", () => {
    // no backup service, no backups volume or mount, no WAL archive (pgBackRest to R2 is production's point-in-time
    // recovery); the upgrade's one dump before it moves the install forward is scripts/selfhost.sh's, not a service
    expect(Object.keys(services)).not.toContain("backup");
    const volumes = [.../^volumes: \{(.*)\}$/m.exec(compose)![1]!.matchAll(/([\w-]+): \{\}/g)].map(m => m[1]);
    expect(volumes).toEqual(["postgres", "clickhouse", "redpanda", "caddy_data", "caddy_config"]);
    expect(compose.replace(/^\s*#.*$/gm, "")).not.toMatch(/\bbackups:|:\/backups\b|backup\.Dockerfile|infra\/backup|pgbackrest|archive_mode|archive_command/);
    expect(sets("postgres", "command")).toBe(false);
    expect(sets("postgres", "build")).toBe(false);
  });

  it("no blank secret starts the stack", () => {
    const required = ["PG_OWNER_PASSWORD", "CH_OWNER_PASSWORD", "PG_PASSWORD_APP_API", "PG_PASSWORD_CONNECTOR", "PG_PASSWORD_SCHEDULER",
      "PG_PASSWORD_SYNC", "PG_PASSWORD_RETENTION", "PG_PASSWORD_CAPTURE", "CH_PASSWORD_NA_AGENT", "CH_PASSWORD_NA_REPORT", "CH_PASSWORD_NA_INGEST",
      "CH_PASSWORD_NA_WORKER", "CH_PASSWORD_NA_MCP", "SECRETS_KEY", "METRICS_TOKEN", "EDGE_VERIFY_TOKEN", "EDGE_ADMIN_TOKEN", "MCP_SERVICE_TOKEN",
      "NA_DOMAIN", "NA_EMAIL", "APP_ORIGIN", "MCP_ORIGIN", "TAG_HOST", "COOKIE_DOMAIN", "SIGNUP_EMAILS"];
    const optional = ["NA_IMAGE_PREFIX", "NA_VERSION", "NA_HTTP_PORT", "NA_HTTPS_PORT", "MAILER", "MAIL_FROM", "POSTMARK_TOKEN", "RESEND_API_KEY",
      "GOOGLE_SIGNIN_CLIENT_ID", "GOOGLE_SIGNIN_CLIENT_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GOOGLE_OAUTH_CLIENT_ID",
      "GOOGLE_OAUTH_CLIENT_SECRET", "META_APP_ID", "META_APP_SECRET", "META_LOGIN_CONFIG_ID"];
    const uses = [...compose.matchAll(/\$\{([A-Z0-9_]+)([^}]*)\}/g)].map(m => ({ name: m[1]!, rest: m[2]! }));
    for (const u of uses) {
      if (required.includes(u.name)) expect(u.rest, u.name).toBe(":?set in infra/selfhost.env");
      else expect(optional, `${u.name} is neither required nor optional`).toContain(u.name);
      if (optional.includes(u.name)) expect(u.rest, u.name).toMatch(/^:-/);
    }
    for (const n of required) expect(uses.some(u => u.name === n), n).toBe(true);
  });

  it("Redpanda has no way out", () => {
    const nets = section("networks");
    expect(nets.kafka).toMatch(/^\s+internal: true$/m);
    expect(nets.internal).not.toMatch(/internal: true/); // the services that call out (mail, sources, ACME) keep egress
    expect(networksOf("redpanda")).toEqual(["kafka"]);
    expect(networksOf("redpanda-init")).toEqual(["kafka"]);
    for (const s of ["postgres", "clickhouse", "caddy", "api", "mcp", "migrate"]) expect(networksOf(s), s).not.toContain("kafka");
    // what is on kafka also has internal, apart from Redpanda and its init
    for (const s of Object.keys(services)) if (networksOf(s).includes("kafka") && !s.startsWith("redpanda")) expect(networksOf(s), s).toContain("internal");
  });

  it("the settings file stays out of git and out of every image, copies included", () => {
    const gitignore = read("../../../.gitignore").split("\n"), dockerignore = read("../../../.dockerignore").split("\n");
    for (const f of [gitignore, dockerignore]) expect(f).toContain("infra/selfhost.env*");
    expect(gitignore).toContain("infra/selfhost-backups/");
    expect(dockerignore).toContain("infra/selfhost-backups");
  });

  it("is the open build: every image of our code is built without ee/", () => {
    const builds = [...compose.matchAll(/^ +build: \{ context: \.\., dockerfile: infra\/docker\/(node|caddy)\.Dockerfile(.*) \}$/gm)];
    expect(builds.map(b => b[1])).toEqual(["node", "node", "caddy"]); // the node services' anchor, migrate, the front door
    expect(compose.match(/(?:node|caddy)\.Dockerfile/g)).toHaveLength(3); // a build written in another form isn't missed above
    for (const b of builds) expect(b[2], b[0]).toMatch(/^, args: \{ (?:[^}]+, )?WITHOUT_EE: "1" \}$/);
  });
});
