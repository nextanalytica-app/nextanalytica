import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "../src/config";
import { eeEntry, loadEe } from "../src/ee";

/** A repository root of its own, with `entry` (plain JavaScript) as ee/src/<service>/index.ts when given. */
const dirs: string[] = [];
function rootWith(service: string, entry?: string): URL {
  const dir = mkdtempSync(join(tmpdir(), "ee-root-"));
  dirs.push(dir);
  if (entry !== undefined) {
    mkdirSync(join(dir, "ee", "src", service), { recursive: true });
    writeFileSync(join(dir, "ee", "src", service, "index.ts"), entry);
  }
  return pathToFileURL(dir + "/");
}

beforeEach(() => { vi.spyOn(console, "log").mockImplementation(() => {}); });
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("loadEe", () => {
  it("no ee/ here: null, and the start line says so", async () => {
    const log = vi.mocked(console.log);
    expect(await loadEe("api", { root: rootWith("api"), env: {} })).toBeNull();
    expect(log).toHaveBeenCalledWith('{"level":"info","msg":"ee","service":"api","loaded":false}');
  });

  it("ee/ here: its entry's default export", async () => {
    const log = vi.mocked(console.log);
    expect(await loadEe("api", { root: rootWith("api", 'export default { name: "ee-api" };'), env: {} })).toEqual({ name: "ee-api" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"loaded":true'));
  });

  it("an error inside ee/ stops the service", async () => {
    await expect(loadEe("api", { root: rootWith("api", 'throw new Error("boom");'), env: {} })).rejects.toThrow(/boom/);
    const err = await loadEe("api", { root: rootWith("api", 'import "@nextanalytica/not-a-package"; export default {};'), env: {} }).then(() => null, e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code === "ERR_MODULE_NOT_FOUND" || /not-a-package/.test(err.message)).toBe(true);
  });

  it("an entry with a syntax error stops the service", async () => {
    const err = await loadEe("api", { root: rootWith("api", "export default {"), env: {} }).then(() => null, e => e);
    expect(err).toBeInstanceOf(Error);
  });

  it("an entry whose default isn't an object or a function stops the service, and logs no start line", async () => {
    for (const entry of ["export const x = 1;", "export default undefined;", "export default null;", "export default 0;", 'export default "x";', "export default true;"]) {
      await expect(loadEe("api", { root: rootWith("api", entry), env: {} })).rejects.toThrow(/has no default export/);
    }
    expect(console.log).not.toHaveBeenCalled();
    expect(await loadEe("api", { root: rootWith("api", "export default () => 1;"), env: {} })).toBeInstanceOf(Function);
  });

  it("EE_REQUIRED=on with no ee/ refuses to start, for each service", async () => {
    for (const s of ["api", "mcp", "worker"] as const) {
      const err = await loadEe(s, { root: rootWith(s), env: { EE_REQUIRED: "on" } }).then(() => null, e => e);
      expect(err).toBeInstanceOf(ConfigError);
      expect(err.message).toBe(`${s} can't start:\n  EE_REQUIRED=on needs ee/, which isn't in this install`);
    }
    expect(console.log).not.toHaveBeenCalled(); // no start line for a service that didn't start
    expect(await loadEe("api", { root: rootWith("api", "export default {};"), env: { EE_REQUIRED: "on" } })).toEqual({});
  });

  it("BILLING_ENFORCE=on with no ee/ refuses to start, for each service", async () => {
    for (const service of ["api", "mcp", "worker"] as const) {
      const err = await loadEe(service, { root: rootWith(service), env: { BILLING_ENFORCE: "on" } }).then(() => null, e => e);
      expect(err).toBeInstanceOf(ConfigError);
      expect(err.message).toContain("can't start");
      expect(err.message).toContain("BILLING_ENFORCE=on needs ee/ (billing), which isn't in this install");
      const root = rootWith(service, "export default { n: 7 };");
      expect(await loadEe(service, { root, env: { BILLING_ENFORCE: "on" } })).toEqual({ n: 7 });
    }
  });

  it("a payment provider without ee/ refuses to start in production", async () => {
    const env = { NODE_ENV: "production", STRIPE_BILLING_SECRET_KEY: "sk" };
    await expect(loadEe("api", { root: rootWith("api"), env })).rejects.toThrow(/STRIPE_BILLING_\* are set/);
    expect(await loadEe("api", { root: rootWith("api"), env: { STRIPE_BILLING_SECRET_KEY: "sk" } })).toBeNull();
    expect(await loadEe("mcp", { root: rootWith("mcp"), env })).toBeNull();
  });

  it("the entry is ee/src/<service>/index.ts at the repository's root", () => {
    const entry = eeEntry("worker");
    expect(entry.pathname.endsWith("/ee/src/worker/index.ts")).toBe(true);
    expect(existsSync(new URL("../../../pnpm-workspace.yaml", entry))).toBe(true);
  });
});
