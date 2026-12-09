import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { eeBuild } from "../ee.mjs";

/** A repository root of its own, with `entry` (plain JavaScript) as the build step's entry when given. */
const dirs: string[] = [];
function rootWith(entry?: string): URL {
  const dir = mkdtempSync(join(tmpdir(), "tracker-ee-"));
  dirs.push(dir);
  if (entry !== undefined) {
    mkdirSync(join(dir, "ee", "src", "tracker"), { recursive: true });
    writeFileSync(join(dir, "ee", "src", "tracker", "index.ts"), entry);
  }
  return pathToFileURL(`${dir}/`);
}
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("the tracker's door to ee/", () => {
  it("no step in a build without ee/", async () => expect(await eeBuild({ root: rootWith(), env: {} })).toBeNull());

  it("with EE_REQUIRED=on a build without it stops", async () =>
    await expect(eeBuild({ root: rootWith(), env: { EE_REQUIRED: "on" } })).rejects.toThrow("tracker: EE_REQUIRED=on needs ee/, which isn't in this install"));

  it("the step is the entry's default export", async () => {
    const root = rootWith('export default async () => ({ sri: { q: "sha384-x" }, lazy: {} });');
    expect(await (await eeBuild({ root, env: {} }))!({ make: async () => {}, pin: () => ({ sri: "", name: "" }) })).toEqual({ sri: { q: "sha384-x" }, lazy: {} });
  });

  it("an entry without a step stops the build", async () =>
    await expect(eeBuild({ root: rootWith("export const nothing = 1;"), env: {} })).rejects.toThrow("tracker: ee/'s build step has no default export"));
});
