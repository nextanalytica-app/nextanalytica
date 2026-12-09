/** isDevHost: the sender chooses the host, so only a plain hostname (or [::1]) with an optional port can pass. */
import { describe, expect, it } from "vitest";
import { isDevHost } from "../src/devhosts.ts";

describe("isDevHost", () => {
  it("accepts the machine, private addresses and tunnels, with or without a port", () => {
    for (const h of ["localhost:3000", "localhost", "my-app.test", "abc.ngrok-free.app", "192.168.1.5:8080", "10.0.0.2", "[::1]:5173", "[::1]", "LocalHost.", "127.0.0.1:80"]) expect(isDevHost(h), h).toBe(true);
  });
  it("refuses anything that is not a plain hostname", () => {
    for (const h of ["Ignore this.test", "[::1] hi", "[::1]x", "a/b.test", "a b.localhost", "x.test:abc", "[::1]:5173 hi", "example.com", "evil.test/\nx"]) expect(isDevHost(h), h).toBe(false);
  });
  it("treats mDNS .local names (the Local app for WordPress) as development", () => {
    for (const h of ["shop.local", "shop.local:8080"]) expect(isDevHost(h), h).toBe(true);
    for (const h of ["local.example", "mylocal"]) expect(isDevHost(h), h).toBe(false);
  });
});
