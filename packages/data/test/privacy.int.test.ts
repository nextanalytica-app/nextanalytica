/**
 * What the analytics store never holds (BACKLOG E13.6, DATA-ARCHITECTURE §12 PII): no column for an IP address, a raw
 * user agent or an email, in any table of either region. The tag never reads form values (tracker tests) and cleans
 * URLs (tracker and edge tests); this checks the store itself.
 */
import { createClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";
import { STACK } from "../../../vitest.shared.ts";

describe("the analytics store", () => {
  it("has no column for an IP address, a user agent or an email", async () => {
    const ch = createClient({ url: STACK.clickhouse });
    try {
      const cols = await (await ch.query({ query: "SELECT database, table, name FROM system.columns WHERE database = currentDatabase()", format: "JSONEachRow" })).json<{ table: string; name: string }>();
      expect(cols.length).toBeGreaterThan(50);
      // the one exception, by name: a Shopify order's email as a SHA-256 hash, never the email (spec 2026-11-30-shopify-pixel,
      // approved by the owner for ad platforms' matching); any other such column still fails here
      const HASHED = new Set(["src_revenue.email_hash"]);
      const bad = cols.filter(c => /(^|_)(ip|ip_address|ipv4|ipv6|user_agent|ua|email|e_mail)(_|$)/i.test(c.name) && !HASHED.has(`${c.table}.${c.name}`));
      expect(bad).toEqual([]);
    } finally { await ch.close(); }
  });
});
