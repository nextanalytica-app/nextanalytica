import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConnectorError, listTools, publicFetch, revoke, serverUrl } from "../src/mcpclient.ts";

/** A loopback http server for the cases the test switch allows; `hits` is every path it was asked for. */
let srv: Server, base = "";
const hits: string[] = [];
let answer: (path: string, res: import("node:http").ServerResponse) => void = (_p, res) => res.end("ok");
beforeAll(async () => {
  srv = createServer((q, res) => { hits.push(q.url ?? ""); q.resume(); q.on("end", () => answer(q.url ?? "", res)); });
  await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(async () => { srv.closeAllConnections(); await new Promise(r => srv.close(r)); });

describe("the connector fetch never reaches an address by its IP (platform/mcpclient/publicfetch-ip-literal-and-cross-origin-redirect)", () => {
  // Node connects to an IP literal without the DNS lookup that refuses private addresses, so an IP is refused by name.
  const literals = ["https://127.0.0.1/x", "https://10.0.0.5:8443/mcp", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://2130706433/", "https://0x7f.1/", "https://93.184.216.34/"];

  it("refuses an IP-literal host on every call, numeric forms the URL parser rewrites included", async () => {
    for (const u of literals) await expect(publicFetch()(u), u).rejects.toThrow(/public host name/);
  });

  it("refuses an IP-literal server address when a connector is added", () => {
    for (const u of literals) expect(serverUrl(u), u).toBeNull();
    expect(serverUrl("https://mcp.linear.app/mcp")?.host).toBe("mcp.linear.app");
    expect(serverUrl("https://mcp.example.com:8443/mcp")?.port).toBe("8443");
  });

  it("keeps the test switch: plain http on loopback, only when asked for", async () => {
    expect(serverUrl(`${base}/mcp`, { loopback: true })?.href).toBe(`${base}/mcp`);
    expect(serverUrl(`${base}/mcp`)).toBeNull();
    expect(await (await publicFetch({ loopback: true })(`${base}/hello`)).text()).toBe("ok");
    await expect(publicFetch()(`${base}/hello`)).rejects.toThrow(/https/);
  });

  it("revoke doesn't follow the revocation endpoint's redirect, and refuses an endpoint at an IP", async () => {
    const meta = (revocation: string) => ({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, response_types_supported: ["code"], revocation_endpoint: revocation });
    const kept = { access: "dummy", as: base, clientId: "c" }, clients = { get: async () => null, set: async () => {} };
    answer = (p, res) => {
      if (p.startsWith("/.well-known/oauth-authorization-server")) { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(meta(`${base}/r`))); }
      if (p === "/r") { res.writeHead(307, { location: `${base}/probe?q=1` }); return res.end(); }
      res.end("ok");
    };
    hits.length = 0;
    expect(await revoke({ kept, clients, http: publicFetch({ loopback: true }) })).toBe("failed");
    expect(hits).toContain("/r");
    expect(hits.some(h => h.startsWith("/probe"))).toBe(false);

    // an endpoint the authorization server names at an IP is refused before any request, whatever fetch is handed in
    const asked: string[] = [];
    const http = (async (u: string | URL | Request) => {
      asked.push(String(u));
      return Response.json(meta("https://10.0.0.5/r"));
    }) as typeof fetch;
    expect(await revoke({ kept: { ...kept, as: "https://as.example.com" }, clients, http })).toBe("failed");
    expect(asked.some(u => u.includes("10.0.0.5"))).toBe(false);
  });
});

/** A fake MCP server over fetch: answers initialize, and tools/list with `tools(page)`. */
function fakeServer(tools: (page: number) => { tools: unknown[]; nextCursor?: string }): typeof fetch {
  return (async (_u: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return new Response(null, { status: 405 });
    const m = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { protocolVersion?: string; cursor?: string } };
    if (m.id === undefined) return new Response(null, { status: 202 });
    const result = m.method === "initialize"
      ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
      : tools(Number(m.params?.cursor ?? 0));
    return Response.json({ jsonrpc: "2.0", id: m.id, result });
  }) as typeof fetch;
}

describe("a connector's answers are bounded in size (platform/mcpclient/connector-response-unbounded-buffering)", () => {
  it("refuses an answer over 5 MB before reading it whole", async () => {
    answer = (_p, res) => {
      res.setHeader("content-type", "application/json");
      const chunk = "[],".repeat(100_000);
      res.write('{"jsonrpc":"2.0","id":0,"result":{"x":[');
      let sent = 0;
      const more = () => { while (sent < 7_000_000) { sent += chunk.length; if (!res.write(chunk)) return void res.once("drain", more); } res.end("[]]}}"); };
      more();
    };
    await expect((await publicFetch({ loopback: true })(`${base}/big`)).text()).rejects.toThrow(/too large/);
    const e = await listTools(`${base}/mcp`, {}, publicFetch({ loopback: true })).catch(x => x);
    expect(e).toBeInstanceOf(ConnectorError);
    expect(e.message).toMatch(/too large/);
  });

  it("keeps at most 500 tools from a server that lists more", async () => {
    const page = (n: number) => ({ tools: Array.from({ length: 100 }, (_, i) => ({ name: `t${n}_${i}`, inputSchema: { type: "object" } })), nextCursor: String(n + 1) });
    expect((await listTools("https://mcp.example.com/mcp", {}, fakeServer(page))).length).toBe(500);
  });

  it("keeps the tools only up to 1 MB of their descriptions and schemas", async () => {
    const fat = { type: "object", properties: { x: { type: "string", description: "y".repeat(100_000) } } };
    const page = (n: number) => ({ tools: Array.from({ length: 5 }, (_, i) => ({ name: `t${n}_${i}`, inputSchema: fat })), nextCursor: String(n + 1) });
    const tools = await listTools("https://mcp.example.com/mcp", {}, fakeServer(page));
    expect(tools.length).toBeGreaterThan(0);
    expect(JSON.stringify(tools).length).toBeLessThanOrEqual(1_000_000);
  });
});
