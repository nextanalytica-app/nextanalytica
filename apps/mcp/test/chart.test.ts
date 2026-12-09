/** The chart view (spec 2026-11-20 charts): a ui:// resource every connection can read, and `query` points at it. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import type { Store } from "../src/store.ts";
import { buildServer } from "../src/tools.ts";
import { CHART_MIME, CHART_URI } from "../src/chart.ts";
import { TOOL_LIST_PATH, toolListing } from "../src/toollist.ts";

async function connect(scope?: "read" | "write") {
  const server = buildServer({ store: {} as Store, ch: { eu: {} as ClickHouseClient }, memberId: "11111111-1111-4111-8111-111111111111", scope });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("the chart view", () => {
  it("lists the chart resource", async () => {
    const { resources } = await (await connect()).listResources();
    expect(resources).toContainEqual(expect.objectContaining({ uri: CHART_URI, mimeType: CHART_MIME }));
  });

  it("reads the chart as one HTML document", async () => {
    const { contents } = await (await connect()).readResource({ uri: CHART_URI });
    expect(contents).toHaveLength(1);
    expect(contents[0]!.mimeType).toBe(CHART_MIME);
    expect(String((contents[0] as { text?: string }).text)).toMatch(/^\s*<!doctype html>/i);
    expect((contents[0]!._meta as { ui?: { prefersBorder?: boolean } }).ui?.prefersBorder).toBe(true);
  });

  it("query, dev_report and check_release point at the chart, and no other tool does", async () => {
    const { tools } = await (await connect()).listTools();
    const ui = (t: { _meta?: unknown }) => (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui;
    const viewed = ["query", "dev_report", "check_release"];
    for (const name of viewed) expect(ui(tools.find(t => t.name === name)!)?.resourceUri, name).toBe(CHART_URI);
    expect(tools.filter(t => !viewed.includes(t.name) && ui(t))).toEqual([]);
  });

  it("the published tool list doesn't carry the view (hosts without apps see the same list)", async () => {
    const l = await toolListing();
    expect(JSON.stringify(l)).not.toContain("ui://");
    // the saved list is the cloud's, listed with ee/ (a test there holds it equal to the server's)
    const saved = await readFile(fileURLToPath(new URL(`../../../${TOOL_LIST_PATH}`, import.meta.url)), "utf8");
    expect(saved).not.toContain("ui://");
  });

  it("a read-only connection still gets the chart", async () => {
    const client = await connect("read");
    expect((await client.listResources()).resources.map(r => r.uri)).toContain(CHART_URI);
    const { tools } = await client.listTools();
    expect((tools.find(t => t.name === "query")!._meta as { ui: { resourceUri: string } }).ui.resourceUri).toBe(CHART_URI);
  });
});
