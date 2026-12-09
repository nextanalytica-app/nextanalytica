/**
 * The self-host install builds in the public repository too: every file infra/compose.selfhost.yaml builds from or
 * mounts, every file the Dockerfiles it names copy in, the script and its test, and every file selfhost-infra.test.ts
 * reads pass the public filter (.publicpaths, applied by the filter in scripts/publish-public.sh: the most specific
 * entry wins). The filter script is private, so the public copy (its .public-copy marker) skips this, as does a copy
 * with no git.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";

const publicCopy = existsSync(new URL("../../../.public-copy", import.meta.url));
const root = new URL("../../../", import.meta.url).pathname;
// a copy with no git (scripts/without-ee.sh's) can't say what is tracked: skipped there, as docs.test.ts skips its dates
let git = true; try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "ignore" }); } catch { git = false; }
const read = (p: string) => readFileSync(join(root, p), "utf8");
// asked only inside the tests: the public copy has no git
let tracked: string[] | undefined;
const trackedFiles = () => (tracked ??= execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean));

/** The files the filter keeps of `files`, run with the filter publish-public.sh writes out. */
function kept(files: string[]): Set<string> {
  const filter = /<<'JS'\n([\s\S]*?)\nJS\n/.exec(read("scripts/publish-public.sh"))?.[1];
  if (!filter) throw new Error("no filter in scripts/publish-public.sh");
  const dir = mkdtempSync(join(tmpdir(), "publicpaths-"));
  try {
    writeFileSync(join(dir, "filter.cjs"), filter);
    execFileSync("node", [join(dir, "filter.cjs"), join(root, ".publicpaths"), join(dir, "out")], { input: files.join("\0") });
    return new Set(readFileSync(join(dir, "out"), "utf8").split("\n").filter(Boolean));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A path in the repository: the file itself, or each tracked file under a folder. */
const expand = (p: string) => {
  const tracked = trackedFiles();
  const clean = posix.normalize(p).replace(/\/+$/, "");
  return tracked.includes(clean) ? [clean] : tracked.filter(f => f.startsWith(`${clean}/`));
};

/** What the self-host stack builds from and mounts, each path from the repository's root. */
function stackFiles(): string[] {
  const tracked = trackedFiles();
  const compose = read("infra/compose.selfhost.yaml");
  const out = new Set<string>(["infra/compose.selfhost.yaml", "scripts/selfhost.sh", "scripts/selfhost.test.sh"]);
  // the Dockerfiles, and each one's COPY sources (not `.`, not another stage's), with the ${ARG}s the compose file passes
  for (const m of compose.matchAll(/build: \{ context: \.\., dockerfile: ([^\s,}]+)(?:, args: \{ ([^}]*) \})? \}/g)) {
    const args = Object.fromEntries((m[2] ?? "").split(",").filter(a => a.trim()).map(a => a.split(":").map(s => s.trim())));
    out.add(m[1]!);
    const file = read(m[1]!);
    for (const r of file.matchAll(/^RUN .*\b(scripts\/[\w.-]+\.sh)\b/gm)) out.add(r[1]!); // the scripts it runs
    const defaults = Object.fromEntries([...file.matchAll(/^ARG (\w+)=(\S+)$/gm)].map(a => [a[1], a[2]]));
    for (const c of file.matchAll(/^COPY (?!--from=)(?:--\S+ )*(.+)$/gm)) {
      const parts = c[1]!.trim().split(/\s+/).slice(0, -1);
      for (const s of parts) {
        if (s === ".") continue;
        const resolved = s.replace(/\$\{(\w+)\}/g, (_, n: string) => args[n] ?? defaults[n] ?? "");
        out.add(resolved);
      }
    }
  }
  // the bind mounts, from infra/ (a folder mount: the files the compose file names under its container path)
  for (const m of compose.matchAll(/"\.\/([^:"]+):([^:"]+)(?::ro)?"/g)) {
    const [host, inside] = [`infra/${m[1]}`, m[2]!];
    if (tracked.includes(host)) out.add(host);
    else for (const n of compose.matchAll(new RegExp(`${inside.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/([\\w.-]+)`, "g"))) out.add(`${host}/${n[1]}`);
  }
  // the smoke test's bootstrap, run in the api container (working_dir /app/apps/api)
  for (const m of read("scripts/selfhost.sh").matchAll(/exec -T api node_modules\/\.bin\/tsx (?!-)(\S+)/g)) out.add(`apps/api/${m[1]}`);
  return [...out];
}

/** The files selfhost-infra.test.ts reads, from the repository's root. */
const testFiles = () => [...read("apps/web/test/selfhost-infra.test.ts").matchAll(/read\("([^"]+)"\)/g)]
  .map(m => posix.normalize(posix.join("apps/web/test", m[1]!)));

describe.skipIf(publicCopy || !git)("the public repository's self-host", () => {
  it("has every file the install builds from, mounts or runs", () => {
    const files = stackFiles();
    for (const f of ["scripts/strip-ee.sh", "infra/docker/clickhouse.Dockerfile", "infra/docker/Caddyfile.selfhost", "infra/redpanda/init.sh",
      "infra/clickhouse/no-crash-reports.xml", "apps/api/scripts/selfhost-smoke.ts"]) expect(files, f).toContain(f);
    expect(files.filter(f => /backup|pgbackrest|postgres\.Dockerfile/.test(f) && f !== "infra/clickhouse/backups.xml")).toEqual([]);
    const all = files.flatMap(f => { const e = expand(f); expect(e.length, `${f} is in the repository`).toBeGreaterThan(0); return e; });
    const keep = kept(all);
    expect(all.filter(f => !keep.has(f))).toEqual([]);
  });

  it("has every file the self-host's tests read", () => {
    const files = testFiles();
    expect(files).toContain("infra/docker/Caddyfile.selfhost");
    expect(files).toContain("infra/compose.selfhost.yaml");
    for (const f of files) expect(trackedFiles(), f).toContain(f);
    const keep = kept(files);
    expect(files.filter(f => !keep.has(f))).toEqual([]);
  });

  it("keeps production's front door, compose and deploy scripts private", () => {
    const keep = kept(["infra/docker/Caddyfile.prod", "infra/compose.prod.yaml", "scripts/deploy.sh", "scripts/deploy-server.sh", "infra/redpanda/dlq.sh"]);
    expect([...keep]).toEqual([]);
  });

  it("keeps ee/ private: the public tree is the open build", () => {
    const ee = expand("ee");
    expect(ee).toContain("ee/LICENSE");
    expect([...kept(ee)]).toEqual([]);
  });

  it("keeps production's backups private: the self-host has none", () => {
    // infra/clickhouse/backups.xml stays public: the ClickHouse image and the local stack (infra/compose.yaml) load it,
    // and packages/db's tests BACKUP to that disk
    const backups = [...expand("infra/backup"), "infra/docker/backup.Dockerfile", "infra/docker/postgres.Dockerfile"];
    expect(backups).toContain("infra/backup/backup.sh");
    expect([...kept(backups)]).toEqual([]);
  });
});
