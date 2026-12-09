/**
 * The steering wrapper (spec 2026-11-20 agentic-steering §1, §2): it takes over the SDK's tools/list and tools/call
 * handlers, so every tool, one registered last included, is decided before it runs. On a steered connection it
 * replaces access.ts's readOnly: one layer decides what is listed and what runs. Like readOnly, it wraps the handlers
 * and reads the tools through tool-server.ts (the SDK's public API only); without the handlers it throws.
 *
 * The order of a call: frozen → the tool's own schema (a refused argument goes on to the SDK's usual error) → a write
 * on a read connection → the yellow detectors over the connection's last hour → the tool. An enforced TAINTED_EGRESS,
 * TAINTED_WRITE, BULK_PEOPLE_READ or PEOPLE_SWEEP on a known project asks the project's owners and admins first (spec §4): the call
 * runs under their grant, waits (AWAITING_APPROVAL, no budget spent), or, once that hour's request is spent, is steered. A role the project doesn't
 * allow is found inside run() (tools.ts) and reported back through `denied`. Errors a tool throws (SpecError,
 * AccessError) are the agent's to correct and spend nothing.
 *
 * Steering fails closed: when the global database can't be read, the call fails before the tool runs (sign-in needs
 * that database too). Only the record written after a tool has run is allowed to fail, logged, without the answer.
 */
import type { Scope } from "@nextanalytica/auth/agentkeys";
import {
  APPROVABLE, approvalAnswer, canonicalJson, defaultState, detectYellow, frozenAnswer, guardedWrite, previewOnly, OUTSIDE_TEXT_NOTE, riskyWrite, RULES,
  shapeKey, steeringAnswer, toResult, type Connection, type RuleState, type SteeringAnswer, type ToolClasses, type Violation,
} from "@nextanalytica/core/steering";
import type { SteeringStore } from "./steering-store.ts";
import { READ_ONLY_REFUSAL } from "./access.ts";
import { AccessError } from "./store.ts";
import type { Handler, ToolServer } from "./tool-server.ts";

export const WHY_FROZEN = "why_frozen";
export const FROZEN_TEXT = "This agent's connection to nextanalytica is frozen: it was steered 3 times in 30 minutes. Tell the person in one line. An owner or admin of the project can release it in nextanalytica, under Security. Until then every call answers this; call why_frozen for the details.";

type Schema = { safeParse(v: unknown): { success: boolean; data?: unknown } };
type Result = { content?: { type: string; text?: string }[]; isError?: boolean; structuredContent?: { status?: string } };

export interface SteerDeps {
  store: SteeringStore;
  connection: Connection;
  memberId: string;
  scope: Scope;
  /** The project a tool names, by id or domain, or null when the member has none such. */
  resolve: (project: string) => Promise<string | null>;
  /** The project's connector action an agent names (null when no connected connector offers it); a write after outside text waits for a yes. */
  connectorAction?: (projectId: string, connector: string, action: string) => Promise<{ id: string; name: string; readOnly: boolean } | null>;
  /** Every tool's steering class in this build: core's lists (NO_OUTSIDE_TEXT, RUN_TOOLS, riskyWrite's, previewOnly's) with ee/'s tools'. */
  classes: ToolClasses;
  /** Whether a scheduled run started on this connection is still open: then only the run's tools run (security review 2026-11-29). */
  openRun?: () => Promise<boolean>;
  /** Called when a call is done, whatever happened: drops what was resolved for it. */
  afterCall?: () => void;
  now: () => Date;
}

const STEERED = new Set(["STEERING_INTERVENTION", "FROZEN"]);
const isRead = (a?: { readOnlyHint?: boolean }) => a?.readOnlyHint === true;

/** Counts the people a call returned, for BULK_PEOPLE_READ; never their values. get_person finding no one is none. */
export function peopleIn(tool: string, r: Result): number {
  if (r.isError || (tool !== "get_person" && tool !== "find_people")) return 0;
  try {
    const o = JSON.parse(r.content?.[0]?.text ?? "null") as { people?: unknown[] } | null;
    if (tool === "get_person") return o ? 1 : 0;
    return Array.isArray(o?.people) ? o.people.length : 0;
  } catch { return 0; }
}

export function steer(server: ToolServer, d: SteerDeps) {
  const tools = server.tools;
  let list: Handler, call: Handler;
  server.wrapTools("tools/list", inner => { list = inner; return listTools; });
  server.wrapTools("tools/call", inner => { call = inner; return async (request, extra) => { try { return await decideAndCall(request, extra); } finally { d.afterCall?.(); } }; });

  const listedOn = (name: string) => name !== WHY_FROZEN && (d.scope !== "read" || isRead(tools.get(name)?.annotations));
  const listed = () => new Set([...tools.keys()].filter(n => tools.get(n)?.enabled !== false && listedOn(n)));
  let newClient: Promise<boolean> | undefined;
  const isNewClient = () => (newClient ??= d.store.isNewClient(d.connection, d.memberId).catch(() => false));

  /** Spends budget (or logs, in shadow) and builds the answer; the store records the call itself. */
  async function answer(tool: string, v: Violation, o: { projectId?: string; project?: string; argsHash?: string; enforced: boolean }): Promise<SteeringAnswer | null> {
    const r = await d.store.steer(d.connection, { memberId: d.memberId, projectId: o.projectId, tool, violation: v, lane: RULES[v].lane, enforced: o.enforced, argsHash: o.argsHash });
    if (!o.enforced) return null;
    if (r.frozen) return frozenAnswer(FROZEN_TEXT);
    const a = steeringAnswer({ violation: v, budgetLeft: r.budgetLeft, project: o.project, tool, listed: listed() });
    return v === "WRITE_ON_READ" ? { ...a, reason: READ_ONLY_REFUSAL } : a;
  }

  async function stateOf(v: Violation, projectId: string | undefined): Promise<RuleState> {
    const set = projectId ? (await d.store.ruleStates(projectId))[v] : undefined;
    const state = set ?? defaultState(v, d.now(), (await d.store.ruleSince())[v]);
    if (state === "enforce" && RULES[v].lane === "yellow" && (await isNewClient())) return "shadow"; // a new client's first day (§6)
    return state;
  }

  async function listTools(request: unknown, extra: unknown) {
    const out = await list(request, extra) as { tools: { name: string }[] };
    if (await d.store.frozen(d.connection, d.memberId)) return { ...out, tools: out.tools.filter(t => t.name === WHY_FROZEN) };
    return { ...out, tools: out.tools.filter(t => listedOn(t.name)) };
  }

  async function decideAndCall(request: unknown, extra: unknown) {
    const params = (request as { params?: { name?: unknown; arguments?: unknown } }).params ?? {};
    const name = String(params.name), tool = tools.get(name);
    if (!tool || name === WHY_FROZEN) return call(request, extra);
    if (await d.store.frozen(d.connection, d.memberId)) {
      await d.store.recordCall(d.connection, { memberId: d.memberId, tool: name, result: "frozen" });
      return toResult(frozenAnswer(FROZEN_TEXT));
    }
    // an unwatched run gets its own tools only, on every project: text in the data can't turn it into a write
    if (!d.classes.opensRun.has(name) && !d.classes.run.has(name) && (await d.openRun?.())) {
      await d.store.recordCall(d.connection, { memberId: d.memberId, tool: name, result: "error" });
      return { content: [{ type: "text" as const, text: `A scheduled run is open on this connection, so only its tools can be called until it ends: ${[...d.classes.run].join(", ")}. Nothing changed. Report what you found with post_finding, then finish_run.` }], isError: true };
    }
    const schema = tool.inputSchema as Schema | undefined;
    const parsed = schema ? schema.safeParse(params.arguments ?? {}) : { success: true, data: params.arguments ?? {} };
    if (!parsed.success) return call(request, extra); // the SDK says what's wrong with the arguments
    const args = (parsed.data ?? {}) as Record<string, unknown>;
    const argsHash = d.store.hash(canonicalJson(args)), shapeHash = d.store.hash(shapeKey(name, args));
    const project = typeof args.project === "string" ? args.project : undefined;
    // a project the member has no such access to is the agent's to correct (the tool says so); any other failure to look it
    // up fails the call here, closed, rather than skipping the checks that need the project
    let projectId: string | undefined;
    if (project) {
      try { projectId = (await d.resolve(project)) ?? undefined; } catch (e) {
        if (!(e instanceof AccessError)) return { content: [{ type: "text" as const, text: "Steering couldn't check this call right now. Try again in a minute." }], isError: true };
      }
    }

    if (d.scope === "read" && !isRead(tool.annotations)) {
      const a = await answer(name, "WRITE_ON_READ", { projectId, project, argsHash, enforced: true });
      return toResult(a!);
    }
    // without confirm, a connector action that isn't read only changes nothing (the tool asks for the person's yes);
    // an action no connected connector offers counts as a write (call_connector runs only read-only ones: no egress)
    const action = name === "act_with_connector" && args.confirm === true && projectId
      ? await (d.connectorAction?.(projectId, String(args.connector), String(args.action)) ?? Promise.resolve(null)) : undefined;
    // and a write that can't be taken back (forget_person, a replaced server key, conversions) is treated the same way
    const egress = (action !== undefined && !action?.readOnly) || riskyWrite(name, args, d.classes.risky);
    // one of our own tools that changes something: after outside text it waits for a yes too (TAINTED_WRITE_EXEMPT says which don't)
    const write = guardedWrite(name, isRead(tool.annotations), d.classes.exempt) && !previewOnly(name, args, d.classes.confirms);
    const w = await d.store.window(d.connection, d.memberId, { tool: name, argsHash, shapeHash }, d.classes.noOutsideText);
    const v = detectYellow({ tool: name, args, argsHash, shapeHash, egress, write }, w);
    if (v) {
      const state = await stateOf(v, projectId);
      const asked = state === "enforce" && APPROVABLE.has(v) && projectId
        ? await d.store.approval(d.connection, { memberId: d.memberId, projectId, tool: name, violation: v, argsHash, people: w.people,
            connector: v === "TAINTED_EGRESS" && action ? { id: action.id, name: action.name, action: String(args.action) } : undefined })
        : null;
      if (asked?.kind === "awaiting") return toResult(approvalAnswer(v, asked.until));
      if (state !== "off" && asked?.kind !== "allowed") {
        const a = await answer(name, v, { projectId, project, argsHash, enforced: state === "enforce" });
        if (a) return toResult(a);
      }
    }
    const r = await call(request, extra) as Result;
    // a role refusal from run() is already recorded by the store
    // the tool has run: a failed record must not turn its answer into an error (an agent would retry a write)
    if (!STEERED.has(String(r.structuredContent?.status))) {
      await d.store.recordCall(d.connection, { memberId: d.memberId, projectId, tool: name, result: r.isError ? "error" : "ok", argsHash, shapeHash, people: peopleIn(name, r) })
        .catch(e => console.error(JSON.stringify({ level: "error", msg: "steering: call record failed", tool: name, error: (e as Error)?.message ?? String(e) })));
    }
    // text from outside the team is marked as data, on every tool that may return it (a tool added later included)
    if (!r.isError && !d.classes.noOutsideText.has(name) && Array.isArray(r.content) && !r.content.some(c => c.text?.includes("page_data_notice")))
      return { ...r, content: [...r.content, { type: "text", text: OUTSIDE_TEXT_NOTE }] };
    return r;
  }

  return {
    /** run()'s role refusal, as a steering answer that spends budget. */
    async denied(tool: string, projectId: string, project: string) {
      return toResult((await answer(tool, "ROLE_DENIED", { projectId, project, enforced: true }))!);
    },
    /** For why_frozen: the open incident in words. */
    async whyFrozen() {
      const i = await d.store.currentIncident(d.connection, d.memberId);
      if (!i) return "This connection isn't frozen.";
      return `Frozen at ${i.openedAt.toISOString()} after ${i.violation}: ${RULES[i.violation as Violation]?.reason ?? i.violation} ${FROZEN_TEXT}`;
    },
  };
}
