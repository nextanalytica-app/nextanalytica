/**
 * The skills plugin for coding agents (BACKLOG E9.5, §8.1, D22): a member's skills on a project as a Claude Code plugin
 * marketplace in git, at a secret address their agent gets through `get_skills_plugin`. The repository holds one
 * plugin named after the project's domain, so the skills run as /<domain>:<skill>. It is generated from the database
 * on each read; a change to the member's skills becomes a new commit on top of the last, so updates move forward.
 *
 * Layout (Claude Code docs, "Create and distribute a plugin marketplace", read 2026-11-17): `.claude-plugin/
 * marketplace.json` at the root with the plugin's `source` "./", `.claude-plugin/plugin.json` with the same `name`
 * and no `version` (so commits are tracked), and `skills/<skill>/SKILL.md`.
 */
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { sha256 } from "@nextanalytica/auth";
import { scoped, type Db } from "@nextanalytica/db/scope";
import { skillsOf } from "@nextanalytica/db/skills";
import { buildTree, commit, serveWith } from "./gitrepo.ts";

/** A domain as a plugin or marketplace name: letters, digits and dashes ("northwind.io" → "northwind-io"). */
export const domainSlug = (domain: string) => domain.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project";
/** The marketplace's name; never starts with "claude" or "anthropic" (reserved). */
export const marketplaceName = (domain: string) => `nextanalytica-${domainSlug(domain)}`;

/** The repository's files for this member's skills that are on. */
export function pluginFiles(domain: string, skills: { slug: string; md: string }[]): Record<string, string> {
  const name = domainSlug(domain), desc = `Your nextanalytica skills for ${domain}. Edit them in nextanalytica, under Skills.`;
  const files: Record<string, string> = {
    ".claude-plugin/marketplace.json": JSON.stringify({ name: marketplaceName(domain), owner: { name: "nextanalytica", url: "https://nextanalytica.app" }, plugins: [{ name, source: "./", description: desc }] }, null, 2) + "\n",
    ".claude-plugin/plugin.json": JSON.stringify({ name, description: desc, author: { name: "nextanalytica" }, homepage: "https://nextanalytica.app" }, null, 2) + "\n",
    "README.md": `# ${domain}: your nextanalytica skills\n\nMade from your skills in nextanalytica. Edit them there, under Skills; this copy follows.\n\n${skills.map(s => `- /${name}:${s.slug}`).join("\n") || "No skills on yet."}\n`,
  };
  for (const s of skills) files[`skills/${s.slug}/SKILL.md`] = s.md.endsWith("\n") ? s.md : s.md + "\n";
  return files;
}

/** The repository's head for these files: the stored one when nothing changed, a new commit on top of it otherwise. */
export async function syncRepo(db: Db, projectId: string, memberId: string, files: Record<string, string>, now = new Date()): Promise<string> {
  const t = buildTree(files);
  return db.tx(async c => {
    const have = (await c.query<{ head: string; tree: string }>("SELECT head, tree FROM skills_repo WHERE project_id = $1 AND member_id = $2 FOR UPDATE", [projectId, memberId])).rows[0];
    if (have?.tree === t.tree) return have.head;
    const cm = commit(t.tree, have?.head ?? null, now.getTime() / 1000);
    for (const [sha, data] of [...t.objects, [cm.sha, cm.data] as const])
      await c.query("INSERT INTO skills_object (project_id, member_id, sha, data) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [projectId, memberId, sha, data]);
    await c.query(`INSERT INTO skills_repo (project_id, member_id, head, tree, updated_at) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (project_id, member_id) DO UPDATE SET head = EXCLUDED.head, tree = EXCLUDED.tree, updated_at = EXCLUDED.updated_at`, [projectId, memberId, cm.sha, t.tree, now]);
    return cm.sha;
  });
}

/** A new secret address for this member and project; the old one stops working. Returns the token (shown once). */
export async function newLink(global: pg.Pool, memberId: string, projectId: string): Promise<string> {
  const token = `nas_${randomBytes(24).toString("base64url")}`;
  const c = await global.connect();
  try {
    await c.query("BEGIN");
    await c.query("UPDATE skills_link SET revoked_at = now() WHERE member_id = $1 AND project_id = $2 AND revoked_at IS NULL", [memberId, projectId]);
    await c.query("INSERT INTO skills_link (token_hash, member_id, project_id) VALUES ($1, $2, $3)", [sha256(token), memberId, projectId]);
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  return token;
}

/**
 * GET /skills/<token>/<name>.git/<path>: the dumb git protocol for the link's member and project, while the member is
 * still on the project. Anything else is 404, the same as a wrong token.
 */
export async function serveSkills(o: { global: pg.Pool; regions: Partial<Record<string, pg.Pool>> }, token: string, path: string) {
  if (!/^nas_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const link = (await o.global.query<{ member_id: string; project_id: string; region: string; domain: string }>(
    `SELECT l.member_id, l.project_id, r.region, COALESCE(r.domain, r.name) AS domain FROM skills_link l
     JOIN project_registry r ON r.project_id = l.project_id
     WHERE l.token_hash = $1 AND l.revoked_at IS NULL
       AND na_role_of(l.project_id, l.member_id) IS NOT NULL`, [sha256(token)])).rows[0]; // still on it (global 0029)
  const pool = link && o.regions[link.region];
  if (!link || !pool) return null;
  const db = scoped(pool, link.project_id);
  let head: string;
  if (path === "info/refs" || path === "HEAD") {
    const names = async (ids: string[]) => new Map((await o.global.query<{ id: string; name: string }>("SELECT id, coalesce(nullif(name, ''), email) AS name FROM member WHERE id = ANY($1)", [ids])).rows.map(r => [r.id, r.name]));
    const v = await skillsOf(db, link.project_id, link.member_id, names);
    const on = v.yours.filter(x => x.on);
    const md = on.length ? (await db.query<{ id: string; md: string }>("SELECT id, md FROM skill WHERE project_id = $1 AND id = ANY($2)", [link.project_id, on.map(x => x.id)])).rows : [];
    head = await syncRepo(db, link.project_id, link.member_id, pluginFiles(link.domain, on.map(x => ({ slug: x.slug, md: md.find(m => m.id === x.id)?.md ?? "" }))));
  } else head = "";
  return serveWith(head, path, async sha => (await db.query<{ data: Buffer }>("SELECT data FROM skills_object WHERE project_id = $1 AND member_id = $2 AND sha = $3", [link.project_id, link.member_id, sha])).rows[0]?.data);
}
