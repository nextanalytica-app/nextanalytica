/**
 * A stand-in for mcp.nextanalytica.app in tests: an SDK McpServer (tools echo and list_projects, instructions
 * "fixture instructions") behind streamable HTTP on 127.0.0.1, with a Bearer key, or (Task 4) OAuth.
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

export interface Fixture { url: URL; close(): Promise<void>; seenUserAgents: string[]; tokenCalls: number; app: express.Express }

function mcp(): McpServer {
  const s = new McpServer({ name: "fixture", version: "0.0.0" }, { instructions: "fixture instructions" });
  s.registerTool("echo", { description: "Echo", inputSchema: { text: z.string() } }, async ({ text }) => ({ content: [{ type: "text" as const, text }] }));
  s.registerTool("list_projects", { description: "Projects", inputSchema: {} }, async () => ({ content: [{ type: "text" as const, text: "[\"example.com\"]" }] }));
  return s;
}

export async function startFixture(o: { key?: string; check?: (bearer: string | undefined) => boolean; mount?: (app: express.Express, base: URL) => void } = {}): Promise<Fixture> {
  const app = express();
  const f = { seenUserAgents: [] as string[], tokenCalls: 0 } as Fixture;
  app.use((req, _res, next) => { if (req.path === "/mcp") f.seenUserAgents.push(String(req.headers["user-agent"] ?? "")); next(); });
  let base!: URL;
  const server: Server = await new Promise(r => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  o.mount?.(app, base);
  app.post("/mcp", express.json(), async (req, res) => {
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    const ok = o.check ? o.check(bearer) : o.key === undefined || bearer === o.key;
    if (!ok) {
      res.status(401).set("WWW-Authenticate", `Bearer resource_metadata="${new URL("/.well-known/oauth-protected-resource/mcp", base).href}"`)
        .json({ error: "invalid_token", error_description: "This isn't a nextanalytica key." });
      return;
    }
    const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const s = mcp();
    res.on("close", () => { void t.close(); void s.close(); });
    await s.connect(t);
    await t.handleRequest(req, res, req.body);
  });
  app.get("/mcp", (_req, res) => { res.status(405).end(); });
  app.delete("/mcp", (_req, res) => { res.status(405).end(); });
  return Object.assign(f, { url: new URL("/mcp", base), app, close: () => new Promise<void>(r => server.close(() => r())) });
}
