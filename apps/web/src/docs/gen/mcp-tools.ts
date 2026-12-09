/**
 * Reference > MCP tools: every tool a customer's agent calls, from the server's own `tools/list` (saved in
 * lib/mcp-tools.json; a test in ee/ fails when it drifts), with the example prompts of `contents/docs/model-context-protocol/_snippets/tool-examples.mdx`.
 * The scheduled-run plumbing and old names are left out; Skills and schedules explains the run tools once.
 */
import TOOLS from "../../lib/mcp-tools.json";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { CLOUD_NOTE, CLOUD_TOOLS } from "./cloud.ts";
import { DOC_FILES, NEWEST, pathOf, type DocPage } from "../content.ts";

/** Tools only a scheduled run calls (Skills and schedules says so), not for a person's questions. */
export const HIDDEN_TOOLS = ["set_runner_consent", "start_run", "post_finding", "suggest_memory", "finish_run"];
/** Tools that erase something for good, or change something outside nextanalytica. */
const DESTRUCTIVE: Record<string, string> = {
  forget_person: "This erases the person and every id they had, for good. Your agent should call it only when the person asked to be forgotten.",
  delete_cohort: "This deletes the cohort's definition and its list of people. It can't be undone.",
  act_with_connector: "This changes something in the connected tool, such as an issue, a deal or a page of your site. Without your yes (`confirm: true`) nothing runs.",
};

type Tool = { name: string; title: string; description: string; readOnly: boolean; destructive: boolean; args: { name: string; type: string; required: boolean; description: string }[] };
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The examples file: `## tool` sections, each with prompts and a "Returns" line. */
function examples(): Map<string, string> {
  const raw = DOC_FILES["model-context-protocol/_snippets/tool-examples.mdx"] ?? "", out = new Map<string, string>();
  for (const part of raw.split(/^## /m).slice(1)) { const nl = part.indexOf("\n"); out.set(part.slice(0, nl).trim(), part.slice(nl + 1).trim()); }
  return out;
}

export function mcpToolsPage(): DocPage {
  const ex = examples();
  const tools = (TOOLS.tools as Tool[]).filter(t => !HIDDEN_TOOLS.includes(t.name) && !t.description.startsWith("The old name"));
  const body = [
    "Your agent reads and acts through these tools on the nextanalytica MCP server. Each one below says what it does, the arguments it takes, and the kind of question that makes an agent call it. The list comes from the server itself, so it is always the current one.",
    "",
    "> **Tip:** Your agent picks the tools on its own. You don't name them: ask your question in your own words.",
    "",
    `Tools marked **Changes data** add something (a note, a memory, a project); **Changes or replaces data** marks the ones that replace or remove what is there (the list of conversions, the goal, a cohort) or act in a connected tool. The rest only read. The tools a scheduled run uses are on [How a run works](/docs/skills/how-a-run-works). A tool that carries the note "${IN_CLOUD}" belongs to a feature only nextanalytica Cloud offers.`,
    "",
    ...tools.flatMap(t => [
      `## \`${t.name}\``,
      "",
      `**${t.title}.** ${t.description}${t.readOnly ? "" : t.destructive ? " **Changes or replaces data.**" : " **Changes data.**"}`,
      "",
      ...(CLOUD_TOOLS.includes(t.name) ? [CLOUD_NOTE, ""] : []),
      ...(DESTRUCTIVE[t.name] ? [`> **Warning:** ${DESTRUCTIVE[t.name]}`, ""] : []),
      ...(t.args.length
        ? ["| Argument | Type | Required | Description |", "| --- | --- | --- | --- |", ...t.args.map(a => `| \`${a.name}\` | ${cell(a.type)} | ${a.required ? "Yes" : "No"} | ${cell(a.description)} |`), ""]
        : ["No arguments.", ""]),
      ex.get(t.name) ?? "",
      "",
    ]),
    "## Keep exploring",
    "",
    "- [Use cases](/docs/model-context-protocol/use-cases)",
    "- [Your agent](/docs/model-context-protocol)",
    "",
  ].join("\n");
  const slug = "model-context-protocol/tools";
  return { slug, path: pathOf(slug), md: `${pathOf(slug)}.md`, title: "MCP tools reference", seoTitle: "Analytics MCP tools reference | nextanalytica", updated: NEWEST,
    description: "Every tool your agent can call on the nextanalytica MCP server, with its arguments and example prompts.",
    body };
}
