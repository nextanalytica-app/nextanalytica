#!/usr/bin/env node
/**
 * nextanalytica-mcp: nextanalytica's MCP server for clients that run only local servers. It passes every message to
 * https://mcp.nextanalytica.app/mcp, signed in with NEXTANALYTICA_KEY (an agent key) or, without one, in the browser.
 * stdout carries only MCP messages; everything for people goes to stderr.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { BridgeAuth, ENDED } from "./auth.js";
import { openBrowser } from "./browser.js";
import { configDir, serverUrl, VERSION } from "./config.js";
import { pump } from "./pump.js";
import { explainRemoteError, KEYS_PLACE, remoteTransport } from "./remote.js";
import { TokenStore } from "./store.js";

const say = (line: string) => { process.stderr.write(`nextanalytica: ${line}\n`); };

const HELP = `nextanalytica-mcp ${VERSION}: nextanalytica's web analytics for MCP clients that run only local servers.

In your client's MCP settings:
  "command": "npx", "args": ["-y", "@nextanalytica/mcp"]

Sign-in:
  NEXTANALYTICA_KEY=na_key_...   an agent key (${KEYS_PLACE}); no browser
  (no key)                       signs in in your browser once and keeps the sign-in on this computer

Commands:
  nextanalytica-mcp logout       forgets the sign-in on this computer
  nextanalytica-mcp --version

NEXTANALYTICA_MCP_URL changes the server address (for development).
Docs: https://nextanalytica.app/docs/model-context-protocol/other-clients
`;

/** Why the start-up sign-in failed, in one sentence: the server out of reach, or the sign-in itself. */
function signInFailed(e: unknown, url: URL): string {
  const words = explainRemoteError(e, { url });
  if (/can't be reached|answered with an error/.test(words)) return words;
  return `The sign-in didn't finish: ${e instanceof Error ? e.message : String(e)}. Start your MCP client again to retry, or set NEXTANALYTICA_KEY to an agent key (${KEYS_PLACE}).`;
}

/** Answers every request with the same words, for a bridge that can't reach or sign in to the server. */
async function refuse(local: StdioServerTransport, words: string) {
  say(words);
  local.onmessage = (m: JSONRPCMessage) => {
    if ("method" in m && "id" in m) void local.send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: words } });
  };
  local.onclose = () => process.exit(1);
  await local.start();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2), env = process.env;
  if (args.includes("--version") || args.includes("-v")) { process.stdout.write(`${VERSION}\n`); return; }
  if (args.includes("--help") || args.includes("-h")) { process.stdout.write(HELP); return; }

  const url = serverUrl(env);
  const dir = configDir(env, process.platform, homedir());
  const store = new TokenStore(join(dir, "mcp-auth.json"), url);
  if (args[0] === "logout") { store.clear(); say("signed out on this computer."); return; }
  if (args.length) { process.stderr.write(HELP); process.exitCode = 2; return; }

  const local = new StdioServerTransport();
  const key = env.NEXTANALYTICA_KEY?.trim();
  let remote;
  if (key) remote = remoteTransport(url, { key });
  else {
    const auth = new BridgeAuth({ store, lockFile: join(dir, "mcp-auth.lock"), open: openBrowser, say });
    // a client that gives up waiting (stdin closed, SIGTERM) doesn't stop a sign-in under way: the person may be in
    // the browser now, and finishing it means the next start needs no second sign-in
    let gaveUp = false;
    const stay = () => { gaveUp = true; };
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    for (const sig of signals) process.on(sig, stay);
    process.stdin.once("end", stay);
    try { await auth.signIn(url); }
    catch (e) { if (gaveUp) { say(signInFailed(e, url)); process.exit(1); } return refuse(local, signInFailed(e, url)); }
    finally { for (const sig of signals) process.off(sig, stay); process.stdin.off("end", stay); }
    if (gaveUp) { say("signed in. Your MCP client stopped waiting: start it again."); process.exit(0); }
    auth.started = true;
    remote = remoteTransport(url, { auth, fetch: auth.fetch });
  }
  local.onclose = () => process.exit(0);
  await pump(local, remote, {
    explain: e => (e instanceof Error && e.message === ENDED ? ENDED : explainRemoteError(e, { url, key: !!key })),
    onRemoteError: e => say(e instanceof Error && e.message === ENDED ? ENDED : explainRemoteError(e, { url, key: !!key })),
  });
}

main().catch(e => { say(e instanceof Error ? e.message : String(e)); process.exit(1); });
