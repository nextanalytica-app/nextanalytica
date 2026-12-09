/**
 * The project's context, the first call for a project, and the ideas an agent leaves on the person's project page.
 */
import { z } from "zod";
import { adsMissingParameter, historyLine } from "@nextanalytica/data";
import { scrubText } from "@nextanalytica/platform/logger";
import { checkAgentIdea, IDEA_KINDS, IDEA_LIMITS, THUMBS } from "@nextanalytica/core/ideas";
import { FEATURE_NAMES, IN_CLOUD } from "@nextanalytica/core/features";
import { buildContext } from "../context.ts";
import { cloudOnly, mcpFeatures } from "../ee.ts";
import { type Kit, project, replaces, ro } from "./kit.ts";

const IDEAS_NOTE = "When the numbers in your conversations support it, leave up to 6 ideas for this person's project page with suggest_ideas: tasks that leave something behind, never questions.";

export function registerContextTools(k: Kit) {
  const { s, d, run, now, tellIdeas } = k;
  // what a feature (in ee/) adds to each skill: the first feature's that has any
  const more = mcpFeatures(d.ee).find(f => f.skills)?.skills;
  // the money features this build has no part for, and where they are
  const missing = cloudOnly(d.ee);
  const cloud = missing.length ? { cloud_only: Object.fromEntries(missing.map(f => [FEATURE_NAMES[f], IN_CLOUD])) } : {};
  s.registerTool("get_context", {
    title: "Get project context",
    description: "A project's context: its facts (region, time zone, currency, kept days, tag status), its goal (null when none is set), the layers in the order they win (our base rules, the team's instructions, your skills, your own instructions), the team's memory as information with who wrote each note, conversions, cohorts, source freshness, Meta ads that lack our URL parameter and new insights for you.",
    inputSchema: { project }, annotations: ro,
  }, async a => run("get_context", a.project, "read", async p => {
    const l = await d.store.load(p.id, now());
    const c = await d.store.context(p.id, d.memberId, l);
    const sources = await d.store.sources(p.id);
    const built = buildContext({
      project: { name: l.project.name, domain: l.project.domain, id: p.id, your_role: p.role, time_zone: l.project.tz, today: l.ctx.today, currency: l.project.currency, keep_days: l.ctx.keepDays, region: p.region, tag: l.project.verified_at ? `live since ${l.project.verified_at.toISOString().slice(0, 10)}` : "not seen yet" },
      ...c,
      goal: await d.store.goal(p.id),
      conversions: l.defs.map(x => ({ key: x.key, label: x.label, kind: x.kind })),
      cohorts: (await d.store.cohorts(p.id)).map(x => ({ key: x.key, name: x.name, people: x.size })),
      sources,
      history: historyLine(sources, l.ctx.keepDays),
      // optional: a failed read (a table not migrated yet, a memory limit) leaves the section out, never the first call
      ads_missing_parameter: await adsMissingParameter(p.ch, p.id).catch(e => {
        console.error(JSON.stringify({ level: "error", msg: "mcp: ads_missing_parameter failed", error: scrubText((e as Error)?.message ?? String(e)).slice(0, 300) }));
        return null;
      }) ?? undefined,
      skills: (await d.store.skills(p.id, d.memberId)).yours.filter(x => x.on).map(x => ({ skill: x.slug, description: x.description, ...more?.inContext(x) })),
      connectors: (await d.store.connectors(p.id)).map(c => ({ connector: c.kind, name: c.name, actions: c.tools.length })),
    });
    // the money features this build has no part for: where they are, so the agent can say so (none, nothing said)
    const missing = cloudOnly(d.ee);
    const ctx = missing.length ? { ...built, cloud_only: Object.fromEntries(missing.map(f => [FEATURE_NAMES[f], IN_CLOUD])) } : built;
    // once per connection: the agent may leave ideas for this person's project page (A38)
    if (tellIdeas()) return { ...ctx, ...cloud, ideas: IDEAS_NOTE };
    return { ...ctx, ...cloud };
  }));
}

export function registerIdeaTools(k: Kit) {
  const { s, d, run } = k;
  s.registerTool("suggest_ideas", {
    title: "Suggest ideas",
    description: `Saves up to ${IDEA_LIMITS.perMember} ideas on this person's project page, made from what the numbers showed in your conversations: tasks that leave something behind (knowledge, a report, a check, a change), not questions. Each is a card they copy back to you. A new set replaces your old one; ideas go after 14 days or once copied. Title: a verb first, up to ${IDEA_LIMITS.title} characters. Grey line: what comes out, up to ${IDEA_LIMITS.sub}. Prompt: the message they paste back to you, naming the project and what to hand back.`,
    inputSchema: {
      project,
      ideas: z.array(z.object({
        kind: z.enum(IDEA_KINDS), q: z.string().describe("The title."), sub: z.string().describe("The grey line."),
        thumb: z.enum(THUMBS).describe("The picture of what comes out."), prompt: z.string(), when: z.string().optional(),
      })).min(1).max(IDEA_LIMITS.perMember),
    }, annotations: replaces,
  }, async a => run("suggest_ideas", a.project, "read", async p => {
    const checked = a.ideas.map(checkAgentIdea);
    const kept = checked.flatMap(c => (c.ok ? [c.idea] : []));
    if (kept.length) await d.store.setIdeas(p.id, d.memberId, kept);
    return { kept: kept.length, dropped: checked.flatMap((c, i) => (c.ok ? [] : [{ idea: i + 1, why: c.why }])) };
  }));
}
