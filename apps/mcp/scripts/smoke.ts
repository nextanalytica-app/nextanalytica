/**
 * The read path, end to end over Streamable HTTP (BACKLOG E7.9), as each agent client would walk it: connect with
 * that client's name, list the tools, then list_projects, get_context, get_dashboard, query and get_tag on one
 * project. Every step must answer without an error and within its time; exits 1 otherwise.
 *
 *   pnpm --filter @nextanalytica/mcp smoke --url https://mcp.nextanalytica.app/mcp --token <access token> [--project example.com]
 *
 * The token is a member's OAuth access token (or a dev token locally); the script never prints it. It reads only.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const url = new URL(arg("url", "http://localhost:8787/mcp")!);
const token = arg("token", process.env.NA_TOKEN);
if (!token) { console.error("Give --token (or NA_TOKEN): a member's access token."); process.exit(2); }
// the clientInfo names the real clients send (recorded in spike 1), so member_client shows the smoke as that client
const CLIENTS = (arg("clients", "claude-code,claude-ai,cursor,codex")!).split(",");

const step = async <T>(name: string, ms: number, f: () => Promise<T>) => {
  const t = Date.now();
  try {
    const out = await f();
    const took = Date.now() - t;
    console.log(`${took > ms ? "SLOW" : "ok  "} ${name} ${took} ms`);
    return { out, ok: took <= ms };
  } catch (e) { console.log(`FAIL ${name}: ${(e as Error).message}`); return { out: undefined, ok: false }; }
};

let failed = 0;
for (const name of CLIENTS) {
  console.log(`\n${name}`);
  const client = new Client({ name, version: "smoke" });
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  const r = await step("connect", 5000, () => client.connect(transport));
  if (!r.ok) { failed++; continue; }
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name: tool, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (res.isError) throw new Error(res.content[0]?.text ?? "error");
    return JSON.parse(res.content[0]!.text);
  };
  const results = [
    await step("tools/list", 3000, async () => { const t = await client.listTools(); if (t.tools.length < 10) throw new Error(`only ${t.tools.length} tools`); }),
  ];
  const projects = await step("list_projects", 3000, () => call("list_projects"));
  results.push(projects);
  const project = arg("project") ?? (projects.out as { project: string }[] | undefined)?.[0]?.project;
  if (!project) { console.log("FAIL no project to read"); failed++; await client.close(); continue; }
  results.push(
    await step(`get_context ${project}`, 3000, () => call("get_context", { project })),
    await step("get_dashboard last_7_days", 8000, () => call("get_dashboard", { project, period: "last_7_days" })),
    await step("query visits by channel", 3000, () => call("query", { project, spec: { metrics: ["acq_visits"], dimensions: ["channel"], period: "last_7_days" } })),
    await step("get_tag", 3000, () => call("get_tag", { project })),
  );
  failed += results.filter(x => !x.ok).length;
  await client.close();
}
console.log(failed ? `\n${failed} step(s) failed or were slow.` : "\nAll clients: the read path answered.");
process.exit(failed ? 1 : 0);
