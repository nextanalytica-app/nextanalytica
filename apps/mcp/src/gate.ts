/**
 * The tool-call slots (E14.2), at the transport: the SDK's public seam, in front of every handler. Each tools/call takes
 * one of the member's slots before the server sees it and keeps it until the server has answered it, so a batch of a
 * hundred calls (one POST) runs a few at a time instead of filling the shared ClickHouse pool for everyone, steering's
 * own checks included.
 *
 * Hanging up and cancelling keep what the handler-level gate did:
 * - a call still waiting for its slot when the caller hangs up, or cancels it (notifications/cancelled), never starts;
 * - a call that was given its slot runs to the end and keeps the slot until its work is done, so hanging up and asking
 *   again doesn't buy more at once; it isn't answered. To hear when it is done, the server is told of a cancel or a
 *   hang-up only once no call that was given a slot is still running (the SDK sends nothing for a call it was told is
 *   cancelled or closed); nothing more goes out after the hang-up.
 */
import type { Transport, TransportSendOptions } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  isJSONRPCErrorResponse, isJSONRPCNotification, isJSONRPCRequest, isJSONRPCResultResponse, type JSONRPCMessage, type MessageExtraInfo, type RequestId,
} from "@modelcontextprotocol/sdk/types.js";

/** Takes a slot (rejecting when the signal aborts first) and returns its release. */
export type TakeSlot = (signal: AbortSignal) => Promise<() => void>;

interface Call { id: RequestId; state: "waiting" | "running"; abort: AbortController; release?: () => void; unanswered: boolean }

/** `inner` with every tools/call request held until it has a slot; pass the result to `server.connect`. */
export function gateToolCalls(inner: Transport, take: TakeSlot): Transport {
  const calls = new Set<Call>();
  let closed = false, toldClosed = false;
  const find = (id: RequestId, state?: Call["state"]) => [...calls].find(c => c.id === id && (!state || c.state === state));
  // the server hears of the hang-up once every call that was given a slot has been answered (or dropped)
  const tellClosed = () => {
    if (!closed || toldClosed || calls.size) return;
    toldClosed = true;
    outer.onclose?.();
  };

  const outer: Transport = {
    start: () => inner.start(),
    close: () => inner.close(),
    async send(message: JSONRPCMessage, options?: TransportSendOptions) {
      const id = isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message) ? message.id : undefined;
      const c = id === undefined ? undefined : find(id, "running");
      if (c) {
        calls.delete(c);
        c.release!();
        tellClosed();
        if (c.unanswered) return;
      }
      if (closed) return;
      return inner.send(message, options);
    },
    get sessionId() { return inner.sessionId; },
    setProtocolVersion: inner.setProtocolVersion ? (v: string) => inner.setProtocolVersion!(v) : undefined,
  };

  inner.onerror = e => outer.onerror?.(e);
  inner.onclose = () => {
    if (closed) return;
    closed = true;
    for (const c of calls) if (c.state === "waiting") c.abort.abort(new Error("Connection closed"));
    tellClosed();
  };
  inner.onmessage = (message: JSONRPCMessage, extra?: MessageExtraInfo) => {
    if (isJSONRPCRequest(message) && message.method === "tools/call") {
      const c: Call = { id: message.id, state: "waiting", abort: new AbortController(), unanswered: false };
      calls.add(c);
      take(c.abort.signal).then(release => {
        // given a slot: it runs, even if it was cancelled or the caller hung up since (it is then not answered)
        c.state = "running";
        c.release = release;
        outer.onmessage?.(message, extra);
      }, () => {
        calls.delete(c); // gave up its place: never starts
        tellClosed();
      });
      return;
    }
    if (isJSONRPCNotification(message) && message.method === "notifications/cancelled") {
      const id = (message.params as { requestId?: RequestId } | undefined)?.requestId;
      const c = id === undefined ? undefined : find(id);
      if (c) {
        // waiting: it never starts. Given its slot: it runs unanswered, and the server isn't told, so its answer
        // still comes back here and frees the slot.
        if (c.state === "waiting") c.abort.abort(new Error("Request cancelled"));
        c.unanswered = true;
        return;
      }
    }
    outer.onmessage?.(message, extra);
  };
  return outer;
}
