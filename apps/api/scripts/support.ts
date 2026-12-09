/**
 * Support's runbook commands (BACKLOG E13.4). Reads the same settings as the API (PG_*_URL, CLICKHOUSE_*_URL, the
 * edge admin settings or else the Cloudflare KV settings for the edge keys). Without --yes, delete-account only prints what it would do.
 *
 *   pnpm --filter @nextanalytica/api support delete-account someone@example.com [--yes]
 *   pnpm --filter @nextanalytica/api support export <project id> --out ./export-<id>
 *   pnpm --filter @nextanalytica/api support erase <project id> <person id, user id or distinct id> [--yes]
 *   pnpm --filter @nextanalytica/api support retention 400 (--all | <project id>) [--yes]
 *     (moves projects to a longer history, never a shorter one: projects already keeping that many days or more are
 *     written again as they are, which repairs a change that stopped halfway; --all queues one extend_retention job a
 *     region for the stored rows, a project id its own set_retention job; --yes needs the edge settings and every
 *     region's PG_ and CLICKHOUSE_ URLs; without --yes it only lists them and the jobs it would queue)
 *   pnpm --filter @nextanalytica/api support reapply-erasures   (after a restore, in each region)
 *   pnpm --filter @nextanalytica/api support after-restore eu --since <the backup's time, ISO 8601> [--yes]
 *     (the restore drill: deleted projects, erasures, disconnects and other revocations since the backup, schema;
 *     --yes needs --since)
 */
import pg from "pg";
import { createClient } from "@clickhouse/client";
import { DevMailer } from "@nextanalytica/auth";
import { cloudflareEdgeKeys, MemoryEdgeKeys, workerEdgeKeys } from "@nextanalytica/platform/edge-keys";
import { loadEe } from "@nextanalytica/platform/ee";
import type { ApiEe } from "../src/ee.ts";
import { Projects, REGIONS, type Region } from "../src/projects.ts";
import { deleteAccount, eraseVisitor, exportProject, planAccountDeletion, reapplyAll } from "../src/support.ts";
import { afterRestore } from "../src/restore.ts";

const env = (k: string, d: string) => process.env[k] ?? d;
// The regions open where this runs: REGIONS (as the services and the migrate job name them, e.g. "eu"), or both
// locally. A region that isn't open has no stores in that environment, so nothing is asked of it or queued there.
const open: Region[] = (process.env.REGIONS ?? REGIONS.join(",")).split(",").map(s => s.trim()).filter(Boolean).map(s => {
  if (!(REGIONS as readonly string[]).includes(s)) throw new Error(`REGIONS: ${s} isn't a region (${REGIONS.join(", ")}).`);
  return s as Region;
});
const [cmd, subject] = process.argv.slice(2);
const flag = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? (process.argv[i + 1] ?? "") : undefined; };
const edgeAdmin = process.env.EDGE_ADMIN_URL && process.env.EDGE_ADMIN_TOKEN;
const cf = process.env.CF_ACCOUNT_ID && process.env.CF_KV_NAMESPACE && process.env.CF_KV_TOKEN;
const edge = edgeAdmin ? workerEdgeKeys({ url: process.env.EDGE_ADMIN_URL!, token: process.env.EDGE_ADMIN_TOKEN! })
  : cf ? cloudflareEdgeKeys({ accountId: process.env.CF_ACCOUNT_ID!, namespaceId: process.env.CF_KV_NAMESPACE!, token: process.env.CF_KV_TOKEN! }) : new MemoryEdgeKeys();
const pools = { global: new pg.Pool({ connectionString: env("PG_GLOBAL_URL", "postgres://na:dev-only@127.0.0.1:15432/na_global") }), eu: new pg.Pool({ connectionString: env("PG_EU_URL", "postgres://na:dev-only@127.0.0.1:15432/na_eu") }), us: new pg.Pool({ connectionString: env("PG_US_URL", "postgres://na:dev-only@127.0.0.1:15432/na_us") }) };
const ch = { eu: createClient({ url: env("CLICKHOUSE_EU_URL", "http://na:dev-only@127.0.0.1:18123/nextanalytica") }), us: createClient({ url: env("CLICKHOUSE_US_URL", "http://na:dev-only@127.0.0.1:18123/nextanalytica_us") }) };
// the edge entry is written whole, so the survey's part (`sv`) must come from ee/ here as in the API, or retention would drop it
const ee = (await loadEe<ApiEe>("api")) ?? undefined;
const projects = new Projects({ survey: ee?.conversionSurvey, global: pools.global, regions: { eu: pools.eu, us: pools.us }, edge, mailer: new DevMailer(), publicUrl: new URL(env("PUBLIC_URL", "http://localhost:5173")), ch });
if (!edgeAdmin && !cf) console.warn("No edge admin or Cloudflare KV settings: edge keys of deleted projects are not removed (fine locally).");

try {
  if (cmd === "delete-account" && subject) {
    const plan = await planAccountDeletion(projects, subject);
    if (!plan) { console.log("No account with that address."); process.exitCode = 1; }
    else {
      console.log(`Account ${plan.memberId}`);
      for (const p of plan.owned) console.log(`  owns ${p.domain}: will be deleted${p.others ? `, and ${p.others} other people lose access (offer a transfer first)` : ""}`);
      for (const p of plan.joined) console.log(`  ${p.role} on ${p.domain}: will leave it`);
      if (process.argv.includes("--yes")) { await deleteAccount(projects, plan); console.log("Deleted. Owned projects' data goes within 30 days (worker: purge_projects)."); }
      else console.log("Nothing done. Run again with --yes to delete.");
    }
  } else if (cmd === "export" && subject) {
    const reg = (await pools.global.query<{ region: "eu" | "us" }>("SELECT region FROM project_registry WHERE project_id = $1", [subject])).rows[0];
    const out = flag("out") || `./export-${subject}`;
    console.table(await exportProject(projects, reg ? ch[reg.region] : undefined, subject, out));
    console.log(`Written to ${out}`);
  } else if (cmd === "erase" && subject && process.argv[4]) {
    const reg = (await pools.global.query<{ region: "eu" | "us"; domain: string }>("SELECT region, COALESCE(domain, name) AS domain FROM project_registry WHERE project_id = $1", [subject])).rows[0];
    if (!reg) { console.log("No such project."); process.exitCode = 1; }
    else if (!process.argv.includes("--yes")) console.log(`Would erase visitor ${process.argv[4]} on ${reg.domain}. It can't be undone. Run again with --yes.`);
    else console.log(await eraseVisitor({ global: pools.global, regional: pools[reg.region], ch: ch[reg.region] }, subject, process.argv[4]));
  } else if (cmd === "after-restore" && (subject === "eu" || subject === "us")) {
    const at = process.argv[process.argv.indexOf("--since") + 1];
    const since = process.argv.includes("--since") && at ? new Date(at) : undefined;
    if (since && Number.isNaN(since.getTime())) throw new Error("--since takes the backup's time, like 2026-11-18T03:00:00Z.");
    if (process.argv.includes("--yes") && !since) throw new Error("--yes needs --since, the backup's time: a guessed one replays too little, or undoes what the backup holds.");
    const r = await afterRestore({ region: subject, global: pools.global, regional: pools[subject], ch: ch[subject], edge: projects.o.edge, apply: process.argv.includes("--yes"), force: process.argv.includes("--force"), since });
    const v = r.revoked;
    console.log(`${r.region}: ${r.projectsGone.length} projects deleted since the backup, ${r.disconnects.sources.length + r.disconnects.connectors.length} disconnects to redo, ${r.erasures} erasures, ${v.runners.length} runners to disconnect, ${v.blocked.length + v.blockAll.length} blocks to redo, ${v.serverKeys.length} server keys to drop${r.schemaBehind.length ? `; schema behind by ${r.schemaBehind.join(", ")}: run migrate first` : ""}.`);
    if (v.check.length) console.log(`Check by hand (the audit log didn't keep the new state, so these were left as restored):\n  ${v.check.join("\n  ")}`);
    console.log(r.applied ? "Applied: run the worker's purge_projects and purge_people next (they also run daily)." : "Nothing done. Run again with --since and --yes to apply.");
  } else if (cmd === "retention" && subject) {
    const days = Number(subject), target = process.argv[4], all = target === "--all";
    if (!Number.isInteger(days) || days < 1 || days > 65535) throw new Error("retention takes a whole number of days, 1 to 65535.");
    if (!target || (!all && target.startsWith("--"))) throw new Error("retention <days> needs --all or a project id.");
    const yes = process.argv.includes("--yes");
    if (yes && !edgeAdmin && !cf) throw new Error("retention --yes needs the edge settings (EDGE_ADMIN_URL and EDGE_ADMIN_TOKEN, or the Cloudflare KV ones): without them the edge would keep the old days.");
    // the defaults are the local stack's: a change must name every store it writes to
    const unset = ["PG_GLOBAL_URL", ...open.flatMap(r => [`PG_${r.toUpperCase()}_URL`, `CLICKHOUSE_${r.toUpperCase()}_URL`])].filter(k => !process.env[k]);
    if (yes && unset.length) throw new Error(`retention --yes needs every region's stores named: ${unset.join(", ")} not set.`);
    const regs = (await pools.global.query<{ project_id: string; region: Region; name: string }>(
      `SELECT project_id, region, COALESCE(domain, name) AS name FROM project_registry${all ? "" : " WHERE project_id = $1"} ORDER BY created_at`, all ? [] : [target])).rows;
    if (!regs.length) { console.log("No such project."); process.exitCode = 1; }
    else {
      let done = 0; const failed: string[] = [];
      for (const r of regs) {
        if (!open.includes(r.region)) { console.log(`${r.project_id} ${r.region} ${r.name}: skipped, ${r.region} isn't open here (REGIONS=${open.join(",")})`); continue; }
        const cur = (await pools[r.region].query<{ retention_days: number }>("SELECT retention_days FROM project WHERE id = $1 AND deleted_at IS NULL", [r.project_id])).rows[0]?.retention_days;
        if (cur === undefined) continue;
        // never shorter; a project already there is still written again, which repairs a change that stopped halfway.
        // With --all the region's extend_retention job raises the rows to `days`: only a project above that needs its own
        const next = Math.max(cur, days), own = !all || cur > days;
        console.log(`${r.project_id} ${r.region} ${r.name}: ${cur >= days ? `already ${cur}, will re-sync${all && own ? " (its own set_retention job)" : ""}` : `${cur} -> ${days} days`}`);
        if (!yes) continue;
        try { await projects.setRetention(r.region, r.project_id, next, { queue: own }); done++; }
        catch (e) { failed.push(r.project_id); console.error(`  FAILED: ${(e as Error).message}`); }
      }
      if (all && !yes) console.log(`Would queue extend_retention (${days} days) in ${open.join(" and ")}: one mutation a table raises every row below ${days} days.`);
      if (all && yes) for (const region of open) await projects.queueExtendRetention(region, days);
      console.log(yes ? `Done for ${done} projects${failed.length ? `, failed for ${failed.length}: ${failed.join(", ")}` : ""}. The worker rewrites their stored rows (${all ? `extend_retention in ${open.join(" and ")}` : "set_retention"}, in ten minutes).` : "Nothing done. Run again with --yes to apply.");
      if (failed.length) process.exitCode = 1;
    }
  } else if (cmd === "reapply-erasures") {
    for (const r of ["eu", "us"] as const) console.log(r, await reapplyAll({ region: r, global: pools.global, regional: pools[r], ch: ch[r] }));
  } else { console.log("Usage: support delete-account <email> [--yes] | export <project id> [--out dir] | erase <project id> <id> [--yes] | retention <days> (--all | <project id>) [--yes] | reapply-erasures | after-restore eu|us --since <time> [--yes]"); process.exitCode = 2; }
} finally { await Promise.all([...Object.values(pools).map(p => p.end()), ...Object.values(ch).map(c => c.close())]); }
