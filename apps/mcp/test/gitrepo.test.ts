/** The in-memory repository clones with real git, over its dumb HTTP protocol. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildRepo, buildTree, serve } from "../src/gitrepo.ts";

let server: Server, base: string, files: Record<string, string>;
const dir = mkdtempSync(join(tmpdir(), "na-git-"));

beforeAll(async () => {
  files = { "README.md": "hello\n", "skills/b/SKILL.md": "---\nname: b\n---\nB\n", "skills/a/SKILL.md": "---\nname: a\n---\nA\n", ".claude-plugin/plugin.json": "{}\n" };
  server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "").split("?")[0]!.replace(/^\/repo\.git\//, ""));
    void serve(buildRepo(files), path).then(out => {
      if (!out) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": out.type }).end(out.body);
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/repo.git`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

describe("a repository from files", () => {
  it("is the same commit for the same files, a new one when a file changes", () => {
    expect(buildRepo(files).head).toBe(buildRepo({ ...files }).head);
    expect(buildRepo({ ...files, "README.md": "hi\n" }).head).not.toBe(buildRepo(files).head);
    expect(buildTree({ "b/x": "1", "a": "2" }).tree).toBe(buildTree({ "a": "2", "b/x": "1" }).tree); // order doesn't matter
  });

  // async: the server answering git runs in this same process
  const run = promisify(execFile);
  it("clones with git", async () => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
    await run("git", ["clone", "-q", base, "c"], { cwd: dir, env, timeout: 20_000 });
    expect(readFileSync(join(dir, "c/skills/a/SKILL.md"), "utf8")).toBe("---\nname: a\n---\nA\n");
  });
});
