// Writes contents/docs/updated.json: each docs page's last commit date, from git. The site build runs in Docker
// without .git, so the dates travel in this file; a test fails when it falls behind git. Run after committing docs.
import { docsGitDates } from "./docs-git-dates.mjs";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../contents/docs/", import.meta.url).pathname;
const files = [];
const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (n !== "_snippets") walk(p); } else if (n.endsWith(".mdx")) files.push(relative(root, p)); } };
walk(root);
const today = new Date().toISOString().slice(0, 10);
const git = docsGitDates(join(root, "../.."));
const out = Object.fromEntries(files.sort().map(f => [f, git[f] || today]));
writeFileSync(join(root, "updated.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`${files.length} pages → contents/docs/updated.json`);
