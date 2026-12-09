/**
 * The unit tests' coverage, one row per package, from each package's coverage/coverage-summary.json (written by a
 * `COVERAGE=1 pnpm test`, vitest.shared.ts). Printed, and on CI added to the job's summary. A report only: it never fails.
 */
import { appendFile, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const rows = [];
for (const group of ["apps", "packages"]) {
  for (const name of (await readdir(group)).sort()) {
    const file = join(group, name, "coverage", "coverage-summary.json");
    const total = await readFile(file, "utf8").then(s => JSON.parse(s).total, () => null);
    if (total) rows.push([`${group}/${name}`, ...["lines", "statements", "functions", "branches"].map(k => `${total[k].pct}%`)]);
  }
}
const table = ["| package | lines | statements | functions | branches |", "| --- | --- | --- | --- | --- |", ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n");
const out = `### Unit test coverage\n\n${rows.length ? table : "No coverage reports found."}\n`;
console.log(out);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, out);
