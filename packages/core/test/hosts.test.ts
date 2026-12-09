import { describe, expect, it } from "vitest";
import { installHosts, OUR_HOSTS } from "../src/hosts.ts";

describe("the hosts an install shows", () => {
  it("unset, the hosts are ours", () => {
    expect(installHosts({})).toEqual(OUR_HOSTS);
    expect(installHosts({ APP_URL: "https://dash.nextanalytica.app", NODE_ENV: "production" })).toEqual(OUR_HOSTS);
    expect(installHosts({ TAG_HOST: " ", MCP_URL: "", APP_URL: "" })).toEqual(OUR_HOSTS);
  });

  it("a self-host names its own", () => {
    expect(installHosts({ SELF_HOSTED: "on", TAG_HOST: "t.example.com", MCP_URL: "https://mcp.example.com/mcp", APP_URL: "https://example.com/" }))
      .toEqual({ selfHosted: true, tag: "https://t.example.com", tagHost: "t.example.com", mcp: "https://mcp.example.com/mcp", app: "https://example.com" });
    expect(installHosts({ TAG_HOST: "t.selfhost.localhost:18443" })).toMatchObject({ tag: "https://t.selfhost.localhost:18443", tagHost: "t.selfhost.localhost:18443" });
  });

  it("refuses a tag host that is more than a host: it ends up in the HTML a customer pastes", () => {
    for (const bad of ['t.example.com"><script>', "https://t.example.com", "t.example.com/x", "t example.com", "t.example.com'", "<t.example.com>", "t.example.com:", "t.example.com:99999x", "-t.example.com", "t..example.com"])
      expect(() => installHosts({ TAG_HOST: bad }), bad).toThrow(/TAG_HOST/);
  });

  it("lowercases the tag host: hosts are case-insensitive, and the CSP advice compares lowercase", () => {
    expect(installHosts({ TAG_HOST: "T.Example.COM:8443" })).toMatchObject({ tag: "https://t.example.com:8443", tagHost: "t.example.com:8443" });
  });

  it("caps a host at 253 characters and a port at 65535", () => {
    const label = "a".repeat(60), long = `${label}.${label}.${label}.${label}.${label}`; // 304
    expect(() => installHosts({ TAG_HOST: long })).toThrow(/TAG_HOST/);
    const ok = `${label}.${label}.${label}.${"a".repeat(60)}`; // 243
    expect(installHosts({ TAG_HOST: ok }).tagHost).toBe(ok);
    expect(installHosts({ TAG_HOST: "t.example.com:65535" }).tagHost).toBe("t.example.com:65535");
    expect(() => installHosts({ TAG_HOST: "t.example.com:65536" })).toThrow(/TAG_HOST/);
    expect(() => installHosts({ TAG_HOST: "t.example.com:0" })).toThrow(/TAG_HOST/);
  });

  it("refuses an MCP address or app address that is not an http(s) URL", () => {
    for (const bad of ["mcp.example.com", "javascript:alert(1)", "ftp://mcp.example.com/mcp", "not a url"]) {
      expect(() => installHosts({ MCP_URL: bad }), bad).toThrow(/MCP_URL/);
      expect(() => installHosts({ APP_URL: bad }), bad).toThrow(/APP_URL/);
    }
    expect(installHosts({ MCP_URL: 'https://mcp.example.com/mcp?a="x"' }).mcp).not.toContain('"');
  });
});
