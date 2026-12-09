/**
 * Skills > Built-in skills and the Skill guides: one page per built-in skill, from the same definitions the product
 * ships (packages/core/src/skills.ts: name, description, rule, default schedule, what it needs, the SKILL.md itself),
 * so a guide can't promise a schedule or an instruction the skill doesn't have.
 */
import { BUILTIN_SKILLS, type BuiltinSkill } from "@nextanalytica/core/skills";
import { NEWEST, pathOf, type DocPage } from "../content.ts";

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
/** The built-ins' schedules in words: "0 9 * * 1" → "Mondays, 09:00"; "0 6 * * *" → "Every day, 06:00". */
export function scheduleWords(cron: string | null): string {
  if (!cron) return "When you ask";
  const [m, h, , , dow] = cron.split(" ");
  const time = `${h!.padStart(2, "0")}:${m!.padStart(2, "0")}`;
  return dow === "*" ? `Every day, ${time}` : `${DAYS[Number(dow)]}, ${time}`;
}
export const guideSlug = (s: BuiltinSkill) => `skills/pocket-guide/${s.slug}`;

const page = (slug: string, title: string, description: string, body: string, seoTitle?: string): DocPage => ({ slug, path: pathOf(slug), md: `${pathOf(slug)}.md`, title, description, body, updated: NEWEST, ...(seoTitle ? { seoTitle } : {}) });

export function builtinPage(): DocPage {
  const body = [
    "Every project starts with these skills, and they're the quickest way to see what a skill is for. Turn on the ones you want in **Agent**: click the **See all** link under **What your agent does for you**; each person adds their own, with their own schedule.",
    "",
    "| Skill | What it does | Schedule when added | Needs |",
    "| --- | --- | --- | --- |",
    ...BUILTIN_SKILLS.map(s => `| [${s.name}](/docs/${guideSlug(s)}) | ${s.description} | ${scheduleWords(s.schedule)} | ${s.needs ?? "The tag"} |`),
    "",
    "Change a schedule on the skill's page in **Agent**, or ask your agent to run one now: \"Run my weekly check-up\".",
    "",
    "## What else could a skill do?",
    "",
    "A skill can do more than these. Write one in **Agent** with **+ Add your own** > **Write one here**: a name, when to use it and the instructions. Ideas that use data you already have:",
    "",
    "| Skill | What it would do |",
    "| --- | --- |",
    "| Pricing page watch | Every Monday, compare visits to /pricing with trial starts, by channel, and flag a drop. |",
    "| AI traffic report | Weekly visits from ChatGPT, Perplexity and Claude, and the pages they land on. |",
    "| Campaign check | After a launch, compare the campaign's visitors and conversions with the week before. |",
    "| Slow pages | Pages whose mobile LCP got worse this week, with the numbers. |",
    "| Lead quality | Leads by source in Odoo against sign-ups by channel on the site. |",
    "",
    "## Next step",
    "",
    "[What's in a skill](/docs/skills/whats-in-a-skill)",
  ].join("\n");
  return page("skills/built-in", "Built-in skills", "The built-in analytics skills every nextanalytica project starts with: what each one does, the schedule it gets when added and what it needs.", body, "Built-in analytics skills and their schedules");
}

export function guidePages(): DocPage[] {
  return BUILTIN_SKILLS.map(s => page(guideSlug(s), s.name, `${s.description} What it looks at, the instruction it follows, when it runs and how to add it.`, [
    "## What does it look at?",
    "",
    s.needs ? `It needs ${s.needs} connected in **Connections**, next to the tag.` : "It reads what the tag collects; no source is needed.",
    "",
    ...(s.check_rule ? ["Our rules watch for this too, on our side and without a model, once a day after the day before closes. When the rule fires, everyone who added the skill gets a signal, and your agent sees it with `list_insights`.", ""] : []),
    "## What does the skill say?",
    "",
    "Here it is, word for word: the whole instruction your agent follows when it runs.",
    "",
    "```markdown title=\"SKILL.md\"",
    s.body.trim(),
    "```",
    "",
    "## When does it run?",
    "",
    `${scheduleWords(s.schedule)}${s.schedule ? ", in the project's time zone, once you add it and allow schedules on your Claude Code" : ": ask your agent to run it"}. Change the schedule on the skill's page in **Agent**, once the skill is on.`,
    "",
    "## What do I get?",
    "",
    s.slug === "dashboard"
      ? "A dashboard page your agent builds from `get_dashboard`, with three lines under it: what changed most, what looks wrong and the one thing to fix first."
      : "When it finds something, you get a finding with the numbers that prove it, in your agent and by email. When nothing's worth your attention, it writes nothing. A quiet week is a good week.",
    "",
    "## Add it",
    "",
    `1. **Required:** the tag on your site.${s.needs ? ` **Required:** ${s.needs} in **Connections**.` : ""}`,
    `2. **Required:** open **Agent**, click the **See all** link under **What your agent does for you** and switch on **${s.name}**.`,
    "3. **Recommended:** allow schedules on your Claude Code, so it runs on its own. See [Run skills on a schedule](/docs/skills/setup).",
    "",
    `Or ask your agent: "Run ${s.name.toLowerCase()} for shop.example now."`,
  ].join("\n"), `${s.name}: a scheduled analytics check | nextanalytica`.length <= 60 ? `${s.name}: a scheduled analytics check | nextanalytica` : `${s.name}: a scheduled analytics check`));
}
