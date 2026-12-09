/** The channel taxonomy, shared by the edge (visits) and the worker (Shopify orders): the same names for the same sources. */
import { describe, expect, it } from "vitest";
import { adSourceOf, classify } from "../src/channels.ts";

describe("classify", () => {
  it("names a visit's channel from its medium or its referrer", () => {
    expect(classify("", { s: "newsletter", m: "email" }).channel).toBe("Email");
    expect(classify("https://www.google.com/").channel).toBe("Organic search");
  });
});

describe("adSourceOf: the ad network a visit came from, as a source kind", () => {
  it("by its click id, else its utm_source", () => {
    expect(adSourceOf("gclid", "")).toBe("gads");
    expect(adSourceOf("wbraid", "")).toBe("gads");
    expect(adSourceOf("fbclid", "")).toBe("meta");
    expect(adSourceOf("", "Instagram")).toBe("meta");
    expect(adSourceOf("msclkid", "")).toBe("msads");
    expect(adSourceOf("ttclid", "")).toBe("tt");
    expect(adSourceOf("li_fat_id", "")).toBe("li");
    expect(adSourceOf("oppref", "")).toBe("chatgpt-ads");
    expect(adSourceOf("", "chatgpt")).toBe("chatgpt-ads");
    expect(adSourceOf("", "newsletter")).toBe("");
    expect(adSourceOf("", "")).toBe("");
  });
});
