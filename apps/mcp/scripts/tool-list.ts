/** Saves the server's tool list for the public MCP brief (src/toollist.ts). Run after changing a tool. */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { loadEe } from "@nextanalytica/platform/ee";
import type { McpEe } from "../src/ee.ts";
import { TOOL_LIST_PATH, toolListing, toolListingJson } from "../src/toollist.ts";

// the saved list is what the cloud lists: with ee/
const ee = await loadEe<McpEe>("mcp");
if (!ee) {
  console.error("The saved tool list is the cloud's: run this where ee/ is.");
  process.exit(1);
}
const to = fileURLToPath(new URL(`../../../${TOOL_LIST_PATH}`, import.meta.url));
const l = await toolListing(ee);
await writeFile(to, toolListingJson(l));
console.log(`${l.tools.length} tools → ${TOOL_LIST_PATH}`);
