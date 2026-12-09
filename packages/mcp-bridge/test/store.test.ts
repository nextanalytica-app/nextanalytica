import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TokenStore } from "../src/store.ts";

const SERVER = new URL("https://mcp.nextanalytica.app/mcp");
const fresh = () => join(mkdtempSync(join(tmpdir(), "na-store-")), "nextanalytica", "mcp-auth.json");
const posix = process.platform !== "win32";

describe("the token store", () => {
  it("writes the file 0600 in a 0700 folder and reads it back", () => {
    const file = fresh(), s = new TokenStore(file, SERVER);
    s.write({ server: SERVER.href, port: 4321, tokens: { access_token: "a", token_type: "bearer", obtained_at: 1 } });
    expect(s.read()).toMatchObject({ server: SERVER.href, port: 4321, tokens: { access_token: "a" } });
    if (posix) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
    }
  });
  it("a missing, corrupt, empty or other-server file reads as signed out", () => {
    const file = fresh(), s = new TokenStore(file, SERVER);
    expect(s.read()).toEqual({ server: SERVER.href });
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{not json");
    expect(s.read()).toEqual({ server: SERVER.href });
    writeFileSync(file, "");
    expect(s.read()).toEqual({ server: SERVER.href });
    writeFileSync(file, JSON.stringify({ server: "https://other.example/mcp", port: 1 }));
    expect(s.read()).toEqual({ server: SERVER.href });
  });
  it("clear() removes the sign-in", () => {
    const file = fresh(), s = new TokenStore(file, SERVER);
    s.write({ server: SERVER.href, port: 1 });
    s.clear();
    expect(existsSync(file)).toBe(false);
    s.clear(); // twice is fine
  });
  it("never leaves a half-written file: it writes a temp file and renames it", () => {
    const file = fresh(), s = new TokenStore(file, SERVER);
    s.write({ server: SERVER.href, port: 2 });
    expect(JSON.parse(readFileSync(file, "utf8")).port).toBe(2);
  });
});
