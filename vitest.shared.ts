/**
 * Two test tracks: `pnpm test` runs the unit tests with every outside service faked, and never needs Docker;
 * `pnpm test:integration` runs `*.int.test.ts` against the local stack.
 */
import { randomBytes } from "node:crypto";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";

/**
 * How many test workers a package starts. Alone (`pnpm --filter <pkg> test`) Vitest takes every core. Under `pnpm test`
 * turbo runs up to ten packages at once (it sets TURBO_HASH in each), and ten packages with a worker per core each were
 * about a hundred workers on an 11-core Mac beside the local stack: every test ran up to twenty times slower than alone
 * and the suite failed somewhere new each run, for no faster finish. Under turbo each package takes a third of the
 * cores (four on that Mac, two on CI); the whole run took as long and its slowest tests a fraction of the time.
 */
export const workers = process.env.TURBO_HASH ? Math.max(2, Math.round(availableParallelism() / 3)) : undefined;
/**
 * On CI (a shared runner with two cores, every package's tests at once under turbo) the same test runs several times
 * slower than on a laptop, so the per-test limit there is 30 s. Under turbo locally (`pnpm test`: every package at once,
 * TURBO_HASH set) it is CI's 30 s too (the first import of the big modules paid in every file under that load is no
 * fault of a test); a package run alone keeps Vitest's 5 s, so a test that really got slow still shows up where it's
 * written.
 */
export const testTimeout = process.env.CI || process.env.TURBO_HASH ? 30_000 : 5_000;
/**
 * Vitest's module cache, one folder per package: its default is one folder at the workspace's root, which every package
 * started at once by turbo wrote to together (ENOTEMPTY). Each package's run keeps its own, under its own
 * `node_modules` (turbo and `pnpm --filter` start a package's tests in its own folder).
 */
export const fsModuleCachePath = join(process.cwd(), "node_modules", ".vitest-cache");
/**
 * Coverage of the unit tests (v8), when COVERAGE=1 (CI's unit run): a report only, no threshold yet. Each package
 * prints its totals and writes `coverage/coverage-summary.json`, which scripts/coverage-summary.mjs gathers.
 */
const coverage = {
  enabled: process.env.COVERAGE === "1", provider: "v8" as const, reportsDirectory: "coverage",
  reporter: ["text-summary", "json-summary"], include: ["src/**/*.{ts,tsx}"],
};
export const unit = { exclude: ["**/node_modules/**", "**/dist/**", "**/*.int.test.ts"], testTimeout, maxWorkers: workers, fsModuleCachePath, coverage };
/**
 * The limit of a test that does a lot of real work on purpose: a growth measurement, the first import of a big module.
 * Under `pnpm test` on a loaded Mac such a test ran twenty times slower than alone and missed the 5 s default though
 * nothing in it was wrong. It passes this as its own timeout, so every other test keeps the default and a test that
 * really got slow still shows up.
 */
export const SLOW_MS = 60_000;
/**
 * "It stays linear" without a stopwatch budget: the same work on an input `factor` times larger, against the smaller
 * one read `factor` times as often, in the process's CPU time (the wall clock inside a worker thread). About 1 for
 * linear work (a little over for n log n), about `factor` for quadratic; the median of `reps` samples counts.
 */
export function growth<T>(make: (n: number) => T, read: (input: T) => unknown, n: number, { factor = 8, reps = 9 } = {}): number {
  const small = make(n), large = make(n * factor);
  const clock = isMainThread ? () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; } : () => performance.now();
  const time = (input: T, times: number) => { const t0 = clock(); for (let i = 0; i < times; i++) read(input); return clock() - t0; };
  let times = 1;
  while (time(large, times) < 2 && times < 1 << 20) times *= 2;
  const samples: number[] = [];
  for (let i = 0; i < reps; i++) {
    const a = time(small, times * factor), b = time(large, times), c = time(small, times * factor);
    samples.push(b / ((a + c) / 2));
  }
  return samples.sort((x, y) => x - y)[reps >> 1]!;
}
/**
 * Every integration run is a stranger to every other: runs from several worktrees, agents or CI jobs share one local
 * stack, so everything a run makes there carries the run's id, `IT.run` — `r`, its start in seconds (base 36, seven
 * digits) and four random characters, e.g. `rt3k9qz0a7xm`. The id goes first, so a leftover's age reads from its name
 * alone, whatever a test appends after it:
 *   ClickHouse databases          IT.db("pipe")      → nextanalytica_it_<run>_pipe
 *   Kafka topics and groups, S3 key prefixes, project ids
 *                                 IT.name("pipe")    → it-<run>-pipe
 * The S3 bucket is shared on purpose (SeaweedFS reserves gigabytes per bucket): IT_BUCKETS, keys under the run's
 * prefix. The vitest process makes the id once and hands it to its test files (IT_RUN). Each test drops what it made.
 */
const RUN_SHAPE = /^r[0-9a-z]{11}$/;
const newRun = (now = Date.now()) => `r${Math.floor(now / 1000).toString(36).padStart(7, "0")}${[...randomBytes(4)].map((b) => (b % 36).toString(36)).join("")}`;
const run = RUN_SHAPE.test(process.env.IT_RUN ?? "") ? process.env.IT_RUN! : newRun();
process.env.IT_RUN = run;
const kindOk = (kind: string, re: RegExp) => { if (!re.test(kind)) throw new Error(`Not a name for a test resource: ${kind}`); return kind; };
export const IT = {
  run,
  /** A ClickHouse database of this run's own. */
  db: (kind: string) => `nextanalytica_it_${run}_${kindOk(kind, /^[a-z][a-z0-9_]{0,23}$/)}`,
  /** A Kafka topic or group, an S3 key prefix or a project id of this run's own. */
  name: (kind: string) => `it-${run}-${kindOk(kind, /^[a-z][a-z0-9-]{0,30}$/)}`,
};
/** The bucket every run shares, each run under its own key prefix (`${IT.name(…)}/`). */
export const IT_BUCKETS = { objects: "nextanalytica-it-objects" };

export const integration = {
  include: ["**/*.int.test.ts"], testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false,
  env: { IT_RUN: run },
};

/** The local stack's addresses; dev-only credentials, never used anywhere else. */
export const STACK = {
  kafka: ["127.0.0.1:9092"],
  kafkaRest: "http://127.0.0.1:8082",
  clickhouse: "http://na:dev-only@127.0.0.1:18123/nextanalytica",
  postgres: "postgres://na:dev-only@127.0.0.1:15432/nextanalytica",
};

/**
 * Drops a test's Postgres database once its connections are gone. A pool's `end()` resolves before its clients' sockets
 * close, and a forced drop terminates a client still ending: with no error listener on its pool, that is an unhandled
 * error that fails the run although every test passed. So wait (up to 5 seconds) until the server lists no connection
 * to it; FORCE still ends one a test leaked.
 */
export async function dropDatabase(admin: { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }> }, name: string): Promise<void> {
  for (const start = Date.now(); Date.now() - start < 5_000; await new Promise(r => setTimeout(r, 20)))
    if (Number((await admin.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1", [name])).rows[0]?.n) === 0) break;
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
}
