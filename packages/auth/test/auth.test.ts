import { describe, expect, it } from "vitest";
import { ipKey, mailbox, normalizeEmail, safeNext, validEmail, welcome } from "../src/index.ts";

describe("a new account's first landing", () => {
  it("is where it was going, marked welcome=1, still a safe path", () => {
    expect(welcome(null)).toBe("/?welcome=1");
    expect(welcome("/projects/abc")).toBe("/projects/abc?welcome=1");
    expect(welcome("/projects/abc?w=tracking")).toBe("/projects/abc?w=tracking&welcome=1");
    expect(welcome("/changes#top")).toBe("/changes?welcome=1#top");
    expect(welcome("https://evil.example/")).toBe("/?welcome=1");
    for (const to of ["/projects/abc?w=tracking", "/changes#top", null]) expect(safeNext(welcome(to))).toBe(welcome(to));
  });
});

describe("sign-in input", () => {
  it("keeps only paths on our own host as the place to go next", () => {
    expect(safeNext("/projects/abc?tab=tracking")).toBe("/projects/abc?tab=tracking");
    for (const bad of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "", 5, undefined, "/a b"]) expect(safeNext(bad)).toBeUndefined();
  });
  it("reads addresses the way people type them", () => {
    expect(normalizeEmail("  Ann@Example.COM ")).toBe("ann@example.com");
    expect(validEmail("ann@example.com")).toBe(true);
    expect(validEmail("ann@example")).toBe(false);
    expect(validEmail("a".repeat(250) + "@x.io")).toBe(false);
  });
  it("auth/sendlink/per-address-limit-only: counts plus-tag variants as the one mailbox they land in", () => {
    expect(mailbox("Vic+1@Example.com")).toBe("vic@example.com");
    expect(mailbox("vic+a+b@example.com")).toBe("vic@example.com");
    expect(mailbox(" vic@example.com ")).toBe("vic@example.com");
  });
  it("auth/sendlink/per-address-limit-only: one IPv6 subscriber's block is one requester (its /56); IPv4 stays as is", () => {
    expect(ipKey("2001:db8:1234:5601::1")).toBe(ipKey("2001:db8:1234:56ff:abcd::9"));
    expect(ipKey("2001:db8:1234:5601::1")).toBe("2001:db8:1234:5600::/56");
    expect(ipKey("2001:db8:1234:5701::1")).not.toBe(ipKey("2001:db8:1234:5601::1"));
    expect(ipKey("198.51.100.7")).toBe("198.51.100.7");
    expect(ipKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
  });
});
