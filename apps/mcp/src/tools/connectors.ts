/**
 * The tools the team connected to a project (E11.3), and going through them: reading in one tool (call_connector, the
 * actions a connector marks read only) and acting in another (act_with_connector, after the person's yes), as Claude's
 * connector directory asks (a tool that both reads and writes is rejected).
 */
import { z } from "zod";
import { AccessError } from "../store.ts";
import { publicFetch } from "@nextanalytica/platform/mcpclient";
import { READ_ONLY_HOW } from "../access.ts";
import { type Kit, confirm, project, ro } from "./kit.ts";

export function registerConnectorTools(k: Kit) {
  const { s, d, run } = k;
  s.registerTool("list_connectors", {
    title: "List connectors",
    description: "The tools your team connected to this project (Linear, HubSpot, Wix, their own…), with each one's actions, what they take and which are read only. Blocked ones are left out. call_connector runs a read-only action; act_with_connector runs one that can change something.",
    inputSchema: { project }, annotations: ro,
  }, async a => run("list_connectors", a.project, "use_connectors", async p => ({
    connectors: (await d.store.connectors(p.id)).map(c => ({ connector: c.kind, name: c.name, actions: c.tools.map(t => ({ action: t.name, description: t.description, input: t.inputSchema, ...(t.annotations?.readOnlyHint ? { read_only: true } : {}) })) })),
    // on a read connection act_with_connector is hidden: say how to get it instead of pointing to it
    note: d.scope === "read" ? `This connection is read only: call_connector runs the actions marked read_only, and nothing else. To act through a connector, the person signs in again and chooses Read and set up. ${READ_ONLY_HOW}`
      : "Every call is logged with your name. A connector may change things in that tool, including the site and its code: say what you will do and get a yes first.",
  })));

  const args = {
    project,
    connector: z.string().min(1).max(80).describe("The connector, as list_connectors names it."),
    action: z.string().min(1).max(100).describe("One of the connector's actions, as list_connectors names it."),
    arguments: z.record(z.string(), z.unknown()).optional().describe("The action's arguments, as its input in list_connectors describes them."),
  };
  const through = (tool: string, o: { readOnly: boolean }) => async (a: { project: string; connector: string; action: string; arguments?: Record<string, unknown>; confirm?: boolean }) =>
    run(tool, a.project, "use_connectors", async p => {
      if (!d.master) throw new AccessError("Connectors aren't available on this server.");
      // a connector the build marks as a money feature (the rule is in ee/), to read through and to act through
      // (nothing is looked up while billing isn't enforced)
      if (d.entitlements?.enforced) {
        const c = await d.store.connectorOf(p.id, a.connector);
        const f = c && d.store.extras.feature(c.kind, (() => { try { return new URL(c.url).hostname; } catch { return ""; } })());
        if (f) await k.money(p.id, f);
      }
      const r = await d.store.callConnector(p.id, d.memberId, a.connector, a.action, a.arguments ?? {},
        { master: d.master, http: d.connectorHttp ?? publicFetch(), confirm: a.confirm === true, readOnly: o.readOnly });
      return { ok: !r.isError, result: r.text };
    });

  s.registerTool("call_connector", {
    title: "Read through a connector",
    description: "Reads through one of the project's connectors: runs one of its actions that list_connectors marks read_only, with arguments as it describes them, and returns the connected tool's answer. Logged with your name. Refused for a blocked connector, and for an action that can change something (act_with_connector runs those).",
    inputSchema: args,
    annotations: { readOnlyHint: true, openWorldHint: true },
  }, through("call_connector", { readOnly: true }));

  s.registerTool("act_with_connector", {
    title: "Act through a connector",
    description: "Acts through one of the project's connectors: runs one of its actions that can change something in that tool (an issue, a deal, a page of the site), with arguments as list_connectors describes them, and returns the tool's answer. An action not marked read_only runs only with confirm: true; without it nothing changes, and the answer has the question for the person. Logged with your name; refused for a blocked connector.",
    inputSchema: { ...args, confirm },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, through("act_with_connector", { readOnly: false }));
}
