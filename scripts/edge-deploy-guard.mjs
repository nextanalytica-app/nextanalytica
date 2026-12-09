#!/usr/bin/env node
/**
 * The edge deploys only from the release workflow. `wrangler deploy` uploads the Worker and whatever is in
 * packages/tracker/dist at that moment, and that file runs on every customer's pages, so `pnpm --filter @nextanalytica/edge
 * deploy` goes through this first: it passes only inside `.github/workflows/edge-release.yml` running for an `edge-v*`
 * tag of this repository (pushing the tag is the owner's approval), and only when dist matches its
 * manifest. An emergency by hand needs `EDGE_EMERGENCY_DEPLOY=yes-i-know`, says so loudly, and still needs
 * dist to match a manifest, so what went out is on record by its hashes.
 *   node scripts/edge-deploy-guard.mjs <dist>
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyLocal } from "./bundle-check.mjs";

export function decide(env, dist) {
  const tag = /^refs\/tags\/edge-v[0-9A-Za-z.\-]+$/.test(env.GITHUB_REF ?? "");
  const ref = env.GITHUB_WORKFLOW_REF ?? "";
  const wf = env.GITHUB_REPOSITORY ? ref.startsWith(`${env.GITHUB_REPOSITORY}/.github/workflows/edge-release.yml@refs/tags/edge-v`) : /\/\.github\/workflows\/edge-release\.yml@refs\/tags\/edge-v/.test(ref);
  const inRelease = env.GITHUB_ACTIONS === "true" && tag && wf;
  const emergency = env.EDGE_EMERGENCY_DEPLOY === "yes-i-know";
  if (!inRelease && !emergency) return { ok: false, why: "The edge (and the tracker every customer's pages load) deploys only from the edge-release workflow, for an edge-v* tag. Push a tag: that is the release's approval. In a real emergency: EDGE_EMERGENCY_DEPLOY=yes-i-know." };
  const mf = join(dist, "manifest.json");
  if (!existsSync(mf)) return { ok: false, why: `No ${mf}: build and run the tracker's release step first (pnpm --filter @nextanalytica/tracker build && pnpm --filter @nextanalytica/tracker release).` };
  let m;
  try { m = JSON.parse(readFileSync(mf, "utf8")); } catch { return { ok: false, why: `${mf} isn't a manifest` }; }
  const bad = verifyLocal(dist, m);
  if (bad.length) return { ok: false, why: `dist doesn't match its manifest: ${bad.map((x) => x.path).join(", ")}` };
  return { ok: true, warn: inRelease ? "" : `EMERGENCY DEPLOY BY HAND: release ${m.id} (${m.tag || "no tag"}) goes to every website outside the release workflow, with no tag to approve it. Record it in the incident and tag the commit afterwards.` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = decide(process.env, process.argv[2] ?? "../../packages/tracker/dist");
  if (!r.ok) { console.error(`edge deploy refused: ${r.why}`); process.exit(1); }
  if (r.warn) console.error(`\n!!!!!!!!!!\n${r.warn}\n!!!!!!!!!!\n`);
}
