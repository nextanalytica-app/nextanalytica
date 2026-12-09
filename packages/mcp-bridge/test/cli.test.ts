import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFixture, type Fixture } from "./fixtures/server.ts";
import { FixtureOAuth, mountOAuth } from "./fixtures/oauth.ts";

const pkg = fileURLToPath(new URL("..", import.meta.url));
const cli = join(pkg, "dist", "cli.js");
// built with the compiler itself, not a package manager's script: the public copy of this package uses npm, this repo pnpm
beforeAll(() => {
  rmSync(join(pkg, "dist"), { recursive: true, force: true });
  execFileSync(process.execPath, [join(pkg, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json"], { cwd: pkg, stdio: "ignore" });
}, 120_000);

let fx: Fixture | undefined;
afterEach(async () => { await fx?.close(); fx = undefined; });

function envFor(url: string, extra: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "na-cli-"));
  return { home, env: { PATH: process.env.PATH ?? "", HOME: home, XDG_CONFIG_HOME: join(home, "cfg"), APPDATA: join(home, "cfg"), NEXTANALYTICA_MCP_URL: url, ...extra } };
}

async function run(env: Record<string, string>) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env, stderr: "pipe" });
  const client = new Client({ name: "agent", version: "1" });
  const errors: unknown[] = [];
  client.onerror = e => errors.push(e);
  return { client, errors, connecting: client.connect(transport) };
}

describe("the nextanalytica-mcp command", () => {
  it("lists the tools with a key; stdout holds only MCP messages", async () => {
    fx = await startFixture({ key: "na_key_test" });
    const { env } = envFor(fx.url.href, { NEXTANALYTICA_KEY: "na_key_test" });
    const { client, errors, connecting } = await run(env);
    await connecting;
    expect((await client.listTools()).tools.map(t => t.name)).toContain("list_projects");
    await client.close();
    expect(errors).toEqual([]);
  }, 20_000); // a cold Node start of the command: on a busy CI runner it took over the default 5 seconds

  it("the key wins: the sign-in file isn't touched", async () => {
    fx = await startFixture({ key: "na_key_test" });
    const { env } = envFor(fx.url.href, { NEXTANALYTICA_KEY: "na_key_test" });
    const file = join(env.XDG_CONFIG_HOME, "nextanalytica", "mcp-auth.json");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ server: fx.url.href, port: 1 }));
    const before = statSync(file).mtimeMs;
    const { client, connecting } = await run(env);
    await connecting; await client.listTools(); await client.close();
    expect(statSync(file).mtimeMs).toBe(before);
  }, 20_000);

  it("logout forgets the sign-in", () => {
    const { env } = envFor("https://mcp.nextanalytica.app/mcp");
    const file = join(env.XDG_CONFIG_HOME, "nextanalytica", "mcp-auth.json");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ server: "https://mcp.nextanalytica.app/mcp" }));
    execFileSync(process.execPath, [cli, "logout"], { env, stdio: "pipe" });
    expect(existsSync(file)).toBe(false);
  }, 20_000);

  it("--version and --help", () => {
    expect(execFileSync(process.execPath, [cli, "--version"]).toString().trim()).toMatch(/^\d+\.\d+\.\d+/);
    const help = execFileSync(process.execPath, [cli, "--help"]).toString();
    expect(help).toContain("NEXTANALYTICA_KEY");
    expect(help).toContain("logout");
  }, 20_000); // two cold Node starts: on a busy CI runner they took over the default 5 seconds

  it("an unreachable server: an error answer naming the address, not a hang", async () => {
    const { env } = envFor("http://127.0.0.1:1/mcp", { NEXTANALYTICA_KEY: "na_key_test" });
    const t = Date.now();
    const { connecting } = await run(env);
    await expect(connecting).rejects.toThrow(/127\.0\.0\.1:1/);
    expect(Date.now() - t).toBeLessThan(10_000);
  }, 15_000);

  it("an unreachable server without a key: the same, no browser", async () => {
    const { env } = envFor("http://127.0.0.1:1/mcp");
    const { connecting } = await run(env);
    await expect(connecting).rejects.toThrow(/127\.0\.0\.1:1/);
  }, 15_000);
});

/** A stand-in browser on PATH as open and xdg-open: follows the auto-approved sign-in back to the loopback, slowly. */
function fakeBrowser(dir: string, delayMs: number) {
  const bin = join(dir, "bin"); mkdirSync(bin, { recursive: true });
  const script = `#!${process.execPath}\nconst u = process.argv[2];\n(async () => { const r = await fetch(u, { redirect: "manual" }); await new Promise(z => setTimeout(z, ${delayMs})); await fetch(r.headers.get("location")); })();\n`;
  for (const n of ["open", "xdg-open"]) { writeFileSync(join(bin, n), script); chmodSync(join(bin, n), 0o755); }
  return bin;
}

describe("browser sign-in from the command", () => {
  it("finishes the sign-in even when the client stops waiting, so the next start needs no browser", async () => {
    const oauth = new FixtureOAuth();
    fx = await startFixture({ check: b => oauth.valid(b), mount: mountOAuth(oauth) });
    const { home, env } = envFor(fx.url.href);
    env.PATH = `${fakeBrowser(home, 1500)}:${env.PATH}`;
    const child = spawn(process.execPath, [cli], { env, stdio: ["pipe", "pipe", "pipe"] });
    const exited = new Promise<number | null>(r => child.on("exit", code => r(code)));
    // the sign-in is under way once the command names the sign-in page; the browser is still on its way back then
    await new Promise<void>(r => { let err = ""; child.stderr.on("data", d => { err += String(d); if (err.includes("Sign in to nextanalytica in your browser")) r(); }); });
    child.stdin.end(); child.kill("SIGTERM"); // the client gave up on initialize
    expect(await exited).toBe(0);
    const saved = JSON.parse(readFileSync(join(env.XDG_CONFIG_HOME, "nextanalytica", "mcp-auth.json"), "utf8"));
    expect(saved.tokens.access_token).toBeTruthy();
  }, 20_000);
});
