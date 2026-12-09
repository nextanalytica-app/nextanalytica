// Each docs page's last commit date, from one `git log` over contents/docs (not one per page: 125 pages and growing
// made the docs test slow enough to time out on a busy CI runner). `--cc` lists a merge's files only where the merge
// differs from every parent, which is when `git log -1 -- <file>` would name the merge too, so the dates are the same.
import { execSync } from "node:child_process";

/** { "tracking/index.mdx": "2026-11-30", … } for every file under contents/docs git knows; `repo` is the repo root. */
export function docsGitDates(repo) {
  const out = execSync("git log --format=%x00%cs --name-only --cc -- contents/docs", { cwd: repo, maxBuffer: 64 << 20 }).toString();
  const dates = {};
  for (const block of out.split("\0").slice(1)) {
    const [date, ...names] = block.trim().split("\n");
    for (const n of names) {
      if (!n.startsWith("contents/docs/")) continue;
      const f = n.slice("contents/docs/".length);
      if (!(f in dates)) dates[f] = date;
    }
  }
  return dates;
}
