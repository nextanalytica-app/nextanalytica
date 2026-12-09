/**
 * The OAuth server's guards that need no database: the client id metadata document's size cap, and the bounds on what
 * an unsigned /authorize may store.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import type pg from "pg";
import type { Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { fetchClientDocument } from "../src/oauth/clients.ts";
import { PgOAuthProvider } from "../src/oauth/provider.ts";
import { scopeOf } from "@nextanalytica/auth/agentkeys";

describe("cimd-body-buffered-before-size-check", () => {
  let server: Server, base: string;
  beforeAll(async () => {
    // an endless gzip body of spaces: a few bytes on the wire per kilobyte decoded, so only a cap on the decoded bytes stops it
    server = createServer((req, res) => {
      if (req.url === "/long.json") {
        res.writeHead(200, { "content-type": "application/json", "content-length": "20000" });
        return void res.end(" ".repeat(20_000));
      }
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      const spaces = Buffer.alloc(64 * 1024, " ");
      const endless = new Readable({ read() { this.push(spaces); } });
      const gz = createGzip();
      endless.pipe(gz).pipe(res);
      res.on("close", () => { endless.destroy(); gz.destroy(); });
    });
    base = await new Promise(r => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  it("a gzip body that decodes past 10,000 bytes is refused as soon as it passes them, not after it is all read", async () => {
    const started = Date.now();
    await expect(fetchClientDocument(`${base}/bomb.json`, { allowInsecureLocal: true })).rejects.toThrow(/too large/);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("a Content-Length over 10,000 is refused before the body is read", async () => {
    let read = false;
    const fake = (async () => new globalThis.Response(new ReadableStream({ pull() { read = true; } }, { highWaterMark: 0 }), { headers: { "content-length": "10001" } })) as typeof fetch;
    await expect(fetchClientDocument("http://127.0.0.1/x.json", { allowInsecureLocal: true, fetch: fake })).rejects.toThrow(/too large/);
    expect(read).toBe(false);
    await expect(fetchClientDocument(`${base}/long.json`, { allowInsecureLocal: true })).rejects.toThrow(/too large/);
  });

  it("a document under the cap still parses", async () => {
    const id = "http://127.0.0.1/ok.json";
    const fake = (async () => new globalThis.Response(JSON.stringify({ client_id: id, client_name: "Claude", redirect_uris: ["https://claude.ai/cb"] }))) as typeof fetch;
    expect(await fetchClientDocument(id, { allowInsecureLocal: true, fetch: fake })).toMatchObject({ client_id: id, client_name: "Claude", token_endpoint_auth_method: "none" });
  });
});

describe("expired-oauth-rows-never-purged: what an unsigned /authorize may store", () => {
  const inserted: unknown[] = [];
  const db = { query: async (_sql: string, params: unknown[]) => { inserted.push(params); return { rows: [], rowCount: 1 }; } } as unknown as pg.Pool;
  const provider = new PgOAuthProvider(db, { mcpUrl: new URL("https://mcp.test/mcp"), publicUrl: new URL("https://mcp.test") });
  const client = { client_id: "c1", redirect_uris: ["https://claude.ai/cb"] } as OAuthClientInformationFull;
  const res = { redirect: () => {} } as unknown as Response;
  const ok = { redirectUri: "https://claude.ai/cb", codeChallenge: "a".repeat(43), state: "s", scopes: ["mcp"] };

  it("refuses a state or scope over 1,000 characters and a code_challenge outside 43-128, before anything is stored", async () => {
    await expect(provider.authorize(client, { ...ok, state: "x".repeat(1001) }, res)).rejects.toThrow(/state/);
    await expect(provider.authorize(client, { ...ok, scopes: ["x".repeat(1001)] }, res)).rejects.toThrow(/scope/);
    await expect(provider.authorize(client, { ...ok, codeChallenge: "a".repeat(42) }, res)).rejects.toThrow(/code_challenge/);
    await expect(provider.authorize(client, { ...ok, codeChallenge: "a".repeat(129) }, res)).rejects.toThrow(/code_challenge/);
    expect(inserted).toHaveLength(0);
    await provider.authorize(client, { ...ok, state: "x".repeat(1000), codeChallenge: "a".repeat(128) }, res);
    expect(inserted).toHaveLength(1);
  });
});

describe("scopeOf", () => {
  it("is write when it has write, read when it has only read, and write for old tokens", () => {
    expect(scopeOf(["read"])).toBe("read");
    expect(scopeOf(["read", "write"])).toBe("write");
    expect(scopeOf(["mcp"])).toBe("write");
    expect(scopeOf([])).toBe("write");
  });
});
