import { previewHost } from "@nextanalytica/core/preview";
import { describe, expect, it } from "vitest";
import { fromSite } from "../src/collect";

/**
 * Visits seen through the preview proxy aren't the project's visitors: the project's own tracker runs on the page in
 * Preview, but its batches come from the preview host, which is none of the project's hosts, so the edge drops them.
 */
describe("the preview host isn't counted", () => {
  it("a batch from a project's preview host is not from the project", () => {
    const host = previewHost("abcdefghij0123456789", "nextanalytica.app");
    expect(fromSite(`https://${host}`, { domain: "northwind.com" })).toBe(false);
    expect(fromSite(null, { domain: "northwind.com" }, `https://${host}/pricing`)).toBe(false);
    expect(fromSite("https://www.northwind.com", { domain: "northwind.com" })).toBe(true);
  });
});
