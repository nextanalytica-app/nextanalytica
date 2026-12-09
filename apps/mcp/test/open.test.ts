/**
 * The MCP server as a build without ee/ has it: no scheduled runs and no survey tool; core's steering lists hold only
 * core's tools. Listed as the saved tool list is (toollist.ts), over nothing.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CORE_CLASSES, NO_OUTSIDE_TEXT, previewOnly, RUN_TOOLS, riskyWrite, TAINTED_WRITE_EXEMPT } from "@nextanalytica/core/steering";
import { TOOL_LIST_PATH, toolListing, type ToolListing } from "../src/toollist.ts";

describe("the MCP server without ee/", () => {
  it("lists none of the run tools", async () => {
    const names = (await toolListing()).tools.map(t => t.name);
    for (const t of ["set_runner_consent", "start_run", "post_finding", "suggest_memory", "finish_run"]) expect(names, t).not.toContain(t);
    expect(names.indexOf("describe_data")).toBe(names.indexOf("suggest_ideas") + 1);
  });
  it("its instructions and descriptions say nothing of schedules or runs", async () => {
    const l = await toolListing();
    const text = l.instructions + l.tools.map(t => t.description).join("\n");
    expect(text).not.toMatch(/schedul|set_runner_consent|start_run|finish_run|post_finding/i);
    expect(l.tools.find(t => t.name === "list_skills")!.description).toBe("Your skills on this project, the skills your teammates use, and built-in skills nobody has on yet. Names and descriptions only: get_skill gives one skill's instructions. Skills are switched on, written and copied in the Agent window.");
    expect(l.tools.find(t => t.name === "get_skill")!.description).toBe("One skill's instructions. The project instructions win over a skill's.");
    expect(l.instructions).toContain("says so. When the app can't put its release on the tag");
  });
  it("lists no survey tool", async () => {
    const names = (await toolListing()).tools.map(t => t.name);
    expect(names).not.toContain("set_survey");
    expect(names.indexOf("add_note")).toBe(names.indexOf("set_conversions") + 1);
  });
  it("its instructions and descriptions say nothing of the survey tool", async () => {
    const l = await toolListing();
    expect(l.instructions + l.tools.map(t => t.description).join("\n")).not.toMatch(/set_survey|switch the survey/);
    expect(l.instructions).toContain("set conversions, erase a visitor or act through a connector");
    expect(l.tools.find(t => t.name === "get_dashboard")!.description).toContain("right after converting, from the site's own heard_from events,");
  });
  it("core's steering lists hold core's tools only", () => {
    for (const t of ["set_runner_consent", "start_run", "post_finding", "suggest_memory", "finish_run"]) {
      expect(NO_OUTSIDE_TEXT.has(t), t).toBe(false); expect(RUN_TOOLS.has(t), t).toBe(false); expect(Object.hasOwn(TAINTED_WRITE_EXEMPT, t), t).toBe(false);
    }
    expect(CORE_CLASSES.opensRun.size).toBe(0);
    expect(NO_OUTSIDE_TEXT.has("set_survey")).toBe(false);
    expect(riskyWrite("set_survey", { on: true, confirm: true })).toBe(false);
    expect(previewOnly("set_survey", {})).toBe(false);
  });
  it("every tool the open server lists is in the saved list, in the same order", async () => {
    const saved = (JSON.parse(await readFile(fileURLToPath(new URL(`../../../${TOOL_LIST_PATH}`, import.meta.url)), "utf8")) as ToolListing).tools.map(t => t.name);
    const open = (await toolListing()).tools.map(t => t.name);
    expect(saved.filter(n => open.includes(n))).toEqual(open);
  });
});
