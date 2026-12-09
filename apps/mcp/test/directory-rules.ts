/**
 * The rules Claude's connector directory applies to a tool's title, hints and descriptions, shared by the open server's
 * test and by the test of the tools that exist only in ee/.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { expect } from "vitest";

/** A word an agent is told to do something with, at the start of a sentence: an instruction, not a description. */
export const ORDERS = ["Call", "Ask", "Use", "Load", "Check", "Run", "Get", "Say", "Show", "Give", "Break", "Read", "Leave", "Save", "Add", "Mark",
  "Erase", "Delete", "Record", "Start", "Report", "End", "Tell", "Act", "Pass", "Follow", "Aim", "Keep", "Never", "Always", "Don't", "Do"];
/** Phrases that steer the agent's behavior wherever they stand. */
export const STEERING = [/only when the person ask/i, /only after (the person's|their) yes/i, /before every answer/i, /get (the person's|a) yes/i,
  /never set it/i, /aim your answers/i, /\bask (them|the person)\b/i, /when you report/i, /say (its|that)\b/i, /\bshow (the|status)\b/i];

export const sentences = (text: string) => text.split(/(?<=[.;!?])\s+|:\s+(?=[A-Z])/).map(s => s.trim()).filter(Boolean);
/** The tool's description and every argument's description, nested ones included. */
export function texts(t: Tool): string[] {
  const out = [t.description ?? ""];
  const walk = (s: unknown) => {
    if (!s || typeof s !== "object") return;
    const o = s as Record<string, unknown>;
    if (typeof o.description === "string") out.push(o.description);
    for (const v of Object.values(o)) if (v && typeof v === "object") walk(v);
  };
  walk(t.inputSchema);
  return out;
}

/** A short, sentence-case title, the same at the top and in the annotations, unique among the tools. */
export function expectTitles(tools: Tool[]): void {
  for (const t of tools) {
    expect(t.title, t.name).toMatch(/^[A-Z][a-z]/);
    expect(t.title!.length, t.name).toBeLessThanOrEqual(32);
    // sentence case: after the first word, only names keep their capitals
    for (const word of t.title!.split(" ").slice(1)) expect(word, `${t.name}: ${t.title}`).toMatch(/^([a-z0-9'-]+|SEO|AI|MCP|Claude|Search|Console)$/);
    expect(t.annotations?.title, t.name).toBe(t.title);
  }
  expect(new Set(tools.map(t => t.title)).size).toBe(tools.length);
}

/** Read only or not is stated, a write says whether it is destructive, and open world is stated. */
export function expectHints(tools: Tool[]): void {
  for (const t of tools) {
    expect(typeof t.annotations?.readOnlyHint, t.name).toBe("boolean");
    if (!t.annotations!.readOnlyHint) expect(typeof t.annotations?.destructiveHint, t.name).toBe("boolean");
    expect(typeof t.annotations?.openWorldHint, t.name).toBe("boolean");
  }
}

/** Descriptions say what a tool does and don't tell the agent how to behave. */
export function expectDescriptions(tools: Tool[]): void {
  for (const t of tools) {
    for (const text of texts(t)) {
      for (const s of sentences(text)) expect(ORDERS, `${t.name}: "${s}"`).not.toContain(s.split(/[\s,]/)[0]);
      for (const p of STEERING) expect(text, t.name).not.toMatch(p);
    }
  }
}
