import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/** The fenced fetch only reaches public https names: here its https requests go to a loopback http server instead. */
let port = 0;
vi.mock("node:https", () => ({
  request: (u: URL, o: { method: string; headers: Record<string, string>; timeout: number }, cb: (res: import("node:http").IncomingMessage) => void) =>
    httpRequest({ host: "127.0.0.1", port, path: u.pathname, method: o.method, headers: o.headers, timeout: o.timeout }, cb),
}));
const { publicFetch } = await import("../src/publicfetch.ts");

let srv: Server;
beforeAll(async () => {
  // headers and the start of a body, then nothing: a server that stalls mid-answer
  srv = createServer((_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.write('{"a":'); });
  await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
  port = (srv.address() as AddressInfo).port;
});
afterAll(async () => { srv.closeAllConnections(); await new Promise(r => srv.close(r)); });

describe("the fenced fetch (worker/sources/odoo-page-size-trusted-unbounded-sync)", () => {
  it("settles when its request is cut mid-body, so a stalled server can't hold the worker", async () => {
    const started = Date.now();
    await expect(publicFetch("https://erp.example.com/json/2/sale.order/search_read", { method: "POST", body: "{}", signal: AbortSignal.timeout(300) })).rejects.toThrow(/aborted/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
