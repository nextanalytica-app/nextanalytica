/**
 * Joins the client's transport (stdio) and ours (streamable HTTP): every message passes through unchanged, both ways,
 * so the server's tools, instructions and notifications reach the client as they are. A request the server can't take
 * gets an error answer in words, so the client never waits for nothing.
 */
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

export interface PumpOptions {
  /** The words a request gets when sending it to the server failed. */
  explain?: (e: unknown) => string;
  /** Told about every failure, for stderr. */
  onRemoteError?: (e: unknown) => void;
}

const isRequest = (m: JSONRPCMessage): m is JSONRPCMessage & { id: string | number; method: string } => "method" in m && "id" in m;

export async function pump(local: Transport, remote: Transport, o: PumpOptions = {}): Promise<void> {
  let closing = false;
  const closeBoth = () => { if (closing) return; closing = true; void local.close().catch(() => {}); void remote.close().catch(() => {}); };
  local.onclose = closeBoth;
  remote.onclose = closeBoth;
  remote.onerror = e => o.onRemoteError?.(e);
  remote.onmessage = m => { void local.send(m).catch(e => o.onRemoteError?.(e)); };
  local.onmessage = m => {
    remote.send(m).catch(e => {
      o.onRemoteError?.(e);
      if (isRequest(m)) void local.send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: o.explain?.(e) ?? String(e) } }).catch(() => {});
    });
  };
  await remote.start();
  await local.start();
}
