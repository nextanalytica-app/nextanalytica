/**
 * Skills: the member's and the team's, one skill's instructions, and the plugin address for coding agents.
 */
import { z } from "zod";
import { AccessError } from "../store.ts";
import { mcpFeatures, wordsAt } from "../ee.ts";
import { domainSlug, marketplaceName, newLink } from "../skillsplugin.ts";
import { type Kit, project, replaces, ro } from "./kit.ts";

export function registerSkillTools(k: Kit) {
  const { s, d, run, now } = k;
  // what a feature (in ee/) adds to the skills' answers: the first feature's that has any
  const more = mcpFeatures(d.ee).find(f => f.skills)?.skills;
  s.registerTool("list_skills", {
    title: "List skills",
    description: `Your skills on this project${wordsAt(d.ee, "list_skills.yours")}, the skills your teammates use, and built-in skills nobody has on yet. Names and descriptions only: get_skill gives one skill's instructions. Skills are switched on, written and copied in the Agent window.`,
    inputSchema: { project }, annotations: ro,
  }, async a => run("list_skills", a.project, "read", async p => {
    const v = await d.store.skills(p.id, d.memberId);
    const brief = (x: { slug: string; name: string; description: string; origin: string; needs: string | null; check_rule: string | null }) =>
      ({ skill: x.slug, name: x.name, description: x.description, origin: x.origin, ...(x.needs ? { needs: x.needs } : {}), ...(x.check_rule ? { daily_check: x.check_rule } : {}) });
    return {
      yours: v.yours.map(x => ({ ...brief(x), on: x.on, ...more?.yours(x) })),
      your_team_uses: v.team.map(x => ({ ...brief(x), ...(x.author ? { written_by: x.author.name } : {}), used_by: x.used_by.map(u => more ? more.usedBy(u) : u.name) })),
      add_more: v.more.map(brief),
      ...(more ? { note: more.note } : {}),
    };
  }));

  s.registerTool("get_skills_plugin", {
    title: "Get skills plugin",
    description: "For coding agents that take plugins (Claude Code): a private address that installs your skills on this project as a plugin, kept in step with the Agent window, and the two commands that install it. Each call makes a new address, and the old one stops working.",
    inputSchema: { project }, annotations: replaces,
  }, async a => run("get_skills_plugin", a.project, "read", async p => {
    const { domain: own, name } = (await d.store.load(p.id, now())).project;
    const domain = own ?? name; // a project with no domain yet is known by its name
    const token = await newLink(d.store.global, d.memberId, p.id);
    const url = new URL(`/skills/${token}/${marketplaceName(domain)}.git`, d.publicUrl ?? "https://mcp.nextanalytica.app").href;
    return {
      run: [`/plugin marketplace add ${url}`, `/plugin install ${domainSlug(domain)}@${marketplaceName(domain)}`],
      skills_run_as: `/${domainSlug(domain)}:<skill>`,
      updates: `New and edited skills arrive with /plugin marketplace update ${marketplaceName(domain)}, or on their own once auto-update is on for it in /plugin.`,
      note: "The address is private to this person: don't share it or put it in code.",
    };
  }));

  const getSkill = (tool: string) => async (a: { project: string; skill: string }) => run(tool, a.project, "read", async p => {
    const sk = await d.store.skill(p.id, d.memberId, a.skill.trim().toLowerCase(), more && ((db, skillId) => more.one(db, { projectId: p.id, memberId: d.memberId, skillId })));
    if (!sk) throw new AccessError(`No skill named "${a.skill}" on this project. list_skills shows the names.`);
    return sk;
  });
  const skillArgs = { project, skill: z.string().min(1).max(64).describe("The skill's name, like weekly-check-up, from list_skills or get_context.") };
  s.registerTool("get_skill", {
    title: "Get skill",
    description: `One skill's instructions${wordsAt(d.ee, "get_skill.what")}. The project instructions win over a skill's.`,
    inputSchema: skillArgs, annotations: ro,
  }, getSkill("get_skill"));
  s.registerTool("load_skill", { title: "Load skill", description: "The old name of get_skill; same answer.", inputSchema: skillArgs, annotations: ro }, getSkill("load_skill"));
}
