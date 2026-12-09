/**
 * The page the browser comes back to after the sign-in: http://127.0.0.1:<port>/callback?code=…&state=…. It answers
 * with a short page and hands the code over. Only this computer can reach it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Loopback { port: number; redirectUrl: URL; code(timeoutMs: number): Promise<{ code: string; state: string | null }>; close(): void }

const page = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;margin:15vh auto;max-width:28rem;text-align:center"><h1 style="font-size:20px">${title}</h1><p>${text}</p>`;

function listen(server: Server, port: number): Promise<number> {
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => { server.off("error", fail); ok((server.address() as AddressInfo).port); });
  });
}

/** Listens on `port` if it's free, else on any free port. */
export async function startLoopback(port?: number): Promise<Loopback> {
  let got: ((r: { code: string; state: string | null }) => void) | undefined, lost: ((e: Error) => void) | undefined;
  const result = new Promise<{ code: string; state: string | null }>((ok, fail) => { got = ok; lost = fail; });
  result.catch(() => {});
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname !== "/callback") { res.writeHead(404).end(); return; }
    const code = u.searchParams.get("code"), error = u.searchParams.get("error");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (code) { res.end(page("Signed in", "nextanalytica is connected. You can close this tab.")); got?.({ code, state: u.searchParams.get("state") }); }
    else { res.end(page("Not signed in", "The sign-in didn't finish. Go back to your MCP client and try again.")); lost?.(new Error(u.searchParams.get("error_description") ?? error ?? "the sign-in didn't finish")); }
  });
  let actual: number;
  try { actual = await listen(server, port ?? 0); } catch { actual = await listen(server, 0); }
  return {
    port: actual,
    redirectUrl: new URL(`http://127.0.0.1:${actual}/callback`),
    code: timeoutMs => Promise.race([result, new Promise<never>((_, fail) => setTimeout(() => fail(new Error("the sign-in didn't finish within 5 minutes")), timeoutMs).unref())]),
    close: () => { server.close(); server.closeAllConnections?.(); },
  };
}
