import { describe, expect, it } from "vitest";
import { scrub, scrubUrl } from "../src/scrub";

describe("phone numbers come out of addresses", () => {
  it("with a country code, encoded or not, and the US way", () => {
    expect(scrubUrl("/call/+380 67 123 4567")).toBe("/call/[phone]");
    expect(scrubUrl("/contact?ok=1&p=%2B44%2020%207946%200958".replace(/%20/g, "%20"))).toBe("/contact?ok=1&p=[phone]");
    expect(scrubUrl("Call +1-555-123-4567 today")).toBe("Call [phone] today");
    expect(scrubUrl("Call (555) 123-4567")).toBe("Call [phone]");
    expect(scrubUrl("/thanks/+49.30.1234567")).toBe("/thanks/[phone]");
  });
  it("leaves dates, years, prices and short numbers", () => {
    expect(scrub("Call +44 20 7946 0958")).toBe("Call +44 20 7946 0958"); // a site's own number on a button stays
    for (const s of ["/blog/2026/11/17/post", "/orders/2026-11-17", "Save +20%", "/page/+1", "€1 299,00", "/v2/items/12345", "+15 points"]) expect(scrubUrl(s)).toBe(s);
  });
});
