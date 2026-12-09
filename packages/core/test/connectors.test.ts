import { describe, expect, it } from "vitest";
import { CONNECTOR_CATEGORIES, CONNECTORS, catalogueWith, keptTools, NO_CONNECTOR_EXTRAS, type CatalogConnector } from "../src/connectors.ts";

const OPEN_IDS = ["browserbase", "calendly", "clickhouse", "cloudflare", "datadog-eu", "gitlab", "granola", "hex", "hubspot", "ld-ai", "ld-flags", "ld-obs", "linear", "mem0", "neon", "notion", "planetscale", "postman", "semgrep", "sentry", "sourcegraph", "stripe", "supabase", "wix"];
const reader: CatalogConnector = { id: "reader", name: "Reader", category: "biz", description: "Reads issues.", auth: "oauth", readOnly: true };
const second: CatalogConnector = { ...reader, id: "second", name: "Second" };

describe("connector catalogue", () => {
  it("has unique ids, a known category, a sentence and an https address where it has one", () => {
    expect(new Set(CONNECTORS.map(c => c.id)).size).toBe(CONNECTORS.length);
    const cats = new Set(CONNECTOR_CATEGORIES.map(([id]) => id));
    for (const c of CONNECTORS) {
      expect(c.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(cats.has(c.category)).toBe(true);
      expect(c.description).toMatch(/^[A-Z].*\.$/);
      if (c.url) expect(new URL(c.url).protocol).toBe("https:");
    }
  });

  it("the open catalogue: these rows, in this order", () => expect(CONNECTORS.map(c => c.id)).toEqual(OPEN_IDS));
});

describe("what a build adds to the catalogue", () => {
  it("nothing added is the open catalogue", () => expect(catalogueWith([])).toEqual(CONNECTORS));
  it("a row stands right after the row it names; rows naming the same one keep their order", () => {
    const ids = catalogueWith([{ after: "hex", row: reader }, { after: "hex", row: second }]).map(c => c.id);
    expect(ids.slice(ids.indexOf("hex"), ids.indexOf("hex") + 4)).toEqual(["hex", "reader", "second", "hubspot"]);
    expect(ids).toHaveLength(OPEN_IDS.length + 2);
  });
  it("a row that names no row of the catalogue goes last", () => expect(catalogueWith([{ after: "nope", row: reader }]).at(-1)).toBe(reader));
  it("the open default adds no row and makes no connector a money feature, whatever its host", () => {
    expect(NO_CONNECTOR_EXTRAS.rows).toEqual([]);
    expect(NO_CONNECTOR_EXTRAS.feature("klaviyo", "mcp.klaviyo.com")).toBeNull();
    expect(NO_CONNECTOR_EXTRAS.feature("own-x", "mcp.gorgias.com")).toBeNull();
  });
});

describe("the tools a connector keeps", () => {
  const tools = [
    { name: "list_tickets", annotations: { readOnlyHint: true } },
    { name: "create_message", annotations: { readOnlyHint: false, destructiveHint: true } },
    { name: "update_customer" },
  ];

  it("a read-only row a build adds keeps only the tools its server marks read only", () => expect(keptTools("reader", tools, catalogueWith([{ after: "hex", row: reader }])).map(t => t.name)).toEqual(["list_tickets"]));

  it("any other connector keeps every tool: a write still waits for the person's yes", () => {
    expect(keptTools("linear", tools)).toEqual(tools);
    expect(keptTools("own-gorgias", tools)).toEqual(tools);
    expect(keptTools("klaviyo", tools)).toEqual(tools); // the open catalogue has no such row
  });
});
