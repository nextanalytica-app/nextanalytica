/**
 * A read-only connection (spec 2026-11-20 access): the person chose Read only at sign-in, or made an agent key with
 * Read only. A tool is read when its annotations say readOnlyHint: true; every other tool is a write. Such a
 * connection lists only the read tools and refuses a write tool called by name, before anything runs.
 */
import type { ToolServer } from "./tool-server.ts";

/** Where the person reads how to sign in again with Read and set up. */
export const READ_ONLY_HOW = "How: https://nextanalytica.app/docs/model-context-protocol/agent-keys#can-my-agent-only-read";
export const READ_ONLY_REFUSAL = `This connection is read only. To change anything, sign in again and choose Read and set up (or, with an agent key, make one in Site > For developers > Keys with Read and change). ${READ_ONLY_HOW}`;

/**
 * Hides the write tools from tools/list and refuses them in tools/call. Call it once a tool is registered; one registered
 * later is decided the same way, by its annotations in the server's own registry (tool-server.ts).
 */
export function readOnly(server: ToolServer, refusal: string) {
  const isRead = (a?: { readOnlyHint?: boolean }) => a?.readOnlyHint === true;
  server.wrapTools("tools/list", list => async (request, extra) => {
    const out = await list(request, extra) as { tools: { annotations?: { readOnlyHint?: boolean } }[] };
    return { ...out, tools: out.tools.filter(t => isRead(t.annotations)) };
  });
  server.wrapTools("tools/call", call => async (request, extra) => {
    const tool = server.tools.get(String((request as { params?: { name?: unknown } }).params?.name));
    if (tool && !isRead(tool.annotations)) return { content: [{ type: "text", text: refusal }], isError: true };
    return call(request, extra);
  });
}
