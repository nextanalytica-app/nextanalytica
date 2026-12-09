import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const SKIP = new Set(["node_modules", "dist", "coverage", ".turbo", ".git"]);
const CODE = /\.(ts|tsx|mts|mjs|cjs|js)$/;

function walk(dir: string, keep: (name: string) => boolean, out: string[] = []): string[] {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, keep, out);
    else if (keep(e.name)) out.push(p);
  }
  return out;
}
/** The top-level folders' children: `apps/*`, `packages/*` (the repository's code), plus the loose ones. */
const children = (d: string) => readdirSync(join(root, d), { withFileTypes: true }).filter(e => e.isDirectory() && !SKIP.has(e.name)).map(e => join(root, d, e.name));
const text = (p: string) => readFileSync(p, "utf8");
const rel = (ps: string[]) => ps.map(p => relative(root, p)).sort().join("\n");

const IMPORTS_EE = /@nextanalytica\/ee\b|(^|[^\w.-])ee\/(src|test)\b/m;
const DYNAMIC = /\bimport\(\s*[^"'\s]/;
const ALLOWED = ["packages/platform/src/ee.ts", "packages/platform/test/ee.test.ts", "packages/platform/test/ee-boundary.test.ts", "apps/web/src/lib/ee.ts", "apps/web/src/lib/ee-site.ts", "apps/web/src/lib/ee-agent.ts", "apps/web/test/ee.test.ts", "packages/tracker/ee.mjs"];

const outsideEe = [...children("apps"), ...children("packages"), join(root, "services"), join(root, "scripts"), join(root, "integrations")];
const rootConfigs = readdirSync(root).filter(n => n === "package.json" || /^tsconfig.*\.json$/.test(n)).map(n => join(root, n));

describe("ee/ stays behind its seam", () => {
  it("nothing outside ee/ imports it, save the loader and the web's three globs", () => {
    const files = outsideEe.flatMap(d => walk(d, n => CODE.test(n)));
    expect(rel(files.filter(p => !ALLOWED.includes(relative(root, p)) && IMPORTS_EE.test(text(p))))).toBe("");
  });

  it("every dynamic import in the services' and packages' code names a literal, save the loader's", () => {
    const files = [...children("apps"), ...children("packages")].flatMap(d => walk(join(d, "src"), n => CODE.test(n)));
    expect(rel(files.filter(p => relative(root, p) !== "packages/platform/src/ee.ts" && DYNAMIC.test(text(p))))).toBe("");
  });

  it("no package.json or tsconfig outside ee/ names it", () => {
    const files = [...outsideEe.flatMap(d => walk(d, n => n === "package.json" || /^tsconfig.*\.json$/.test(n))), ...rootConfigs];
    const bad = files.filter(p => {
      const t = text(p);
      if (p.endsWith("package.json")) {
        const pkg = JSON.parse(t);
        return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some(f => pkg[f] && "@nextanalytica/ee" in pkg[f]);
      }
      return /["/]ee["/]/.test(t);
    });
    expect(rel(bad)).toBe("");
  });

  it("the rules fire (controls)", () => {
    expect(IMPORTS_EE.test('import x from "../../../ee/src/api/index.ts"')).toBe(true);
    expect(IMPORTS_EE.test('"@nextanalytica/ee"')).toBe(true);
    expect(IMPORTS_EE.test('"free/src"')).toBe(false);
    expect(DYNAMIC.test("import(path)")).toBe(true);
    expect(DYNAMIC.test('import("node:fs")')).toBe(false);
  });
});
