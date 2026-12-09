/**
 * The idea cards on a project's page (IDEAS.md, DATA-ARCHITECTURE A38; BACKLOG E12): our catalogue, the conditions
 * that decide which ideas fit a project, and the checks on ideas a member's agent leaves with `suggest_ideas`. The web
 * app draws the cards from this file; IDEAS.md is the same catalogue in words, and the prototype's `ideas.js` the
 * first copy. Keep them in step.
 *
 * An idea is one of four kinds, in the order a project grows: teach it, build from it, watch it, fix through it. It
 * either opens a place here (Project knowledge, a skill, Skills) or copies a message for the person's own agent.
 */

export const IDEA_KINDS = ["teach", "build", "watch", "fix"] as const;
export type IdeaKind = typeof IDEA_KINDS[number];
export const THUMBS = ["bars", "doc", "dip", "rise", "phone", "funnel", "compare", "pr", "task", "ai", "search", "money", "chat", "cal", "people", "mail"] as const;
export type Thumb = typeof THUMBS[number];

export interface Idea {
  id: string; kind: IdeaKind; act: "open" | "copy";
  /** For `open`: knows, skills, or sk:<skill slug>. */
  to?: string;
  /** The title: up to 28 characters, starts with a verb. */
  q: string;
  /** The grey line: what comes out, up to 32 characters. */
  sub: string;
  thumb?: Thumb;
  /** Facts the project must meet, all of them (see `fits`). */
  when?: string;
  /** For `copy`: the message for the person's agent, about this domain. */
  prompt?: (domain: string) => string;
}

export const dashPrompt = (d: string) => `Build me a dashboard for ${d} from nextanalytica.

1. Call get_context for ${d}, then get_dashboard: the last 7 days, compared with the 7 days before.
   Use only what they return. Never invent a number. If a block is empty, write "No data yet" in it.
   If the answer has a status, show its words: 0 and a flat line while it is collecting, no numbers before the tag.
   The answer comes in two pieces: the dashboard as JSON (blocks, report and notes at its top), then a short note
   for you, which isn't data. If your page loads the numbers itself, it reads that JSON object as it is: run the code
   that reads it on the answer you got before you go on.
2. Make one page: an artifact if you can, otherwise a single HTML file. Light, quiet, one accent color.
   Never leave a block blank or with a dash alone: while it loads, say so; when a call fails or needs a connection,
   say what went wrong and what to do.
   The dashboard goes on top:
   - A switch for 7, 30 and 90 days at the top: on a change, call get_dashboard again with that period
     (last_7_days, last_30_days, or {"last_days": 90}).
   - Visitors, Page views, Bounce rate, each with its change. Color a change by what it means, not by its sign:
     more visitors is good (green), more bounces is bad (red). Below, a line by day for the one I pick:
     a click on a card switches the line to that metric (overview.by_day has all three for every day),
     with the same weekday of the period before as a dashed line (its previous). If today isn't over yet
     (the notes say so), mark its point as a day still running, so a short day doesn't read as a drop.
   - Two panels: Pages (tabs Pages, Routes, Hostnames) and Referrers (tabs Referrers, UTM), visits on the right.
   - Three panels: Countries; Devices and Browsers; Operating systems.
   - Events and conversions, with visitors and totals.
   - Speed: Real Experience Score for mobile and desktop (p75), then FCP, LCP, INP, CLS and TTFB,
     and routes grouped Poor (under 50), Needs improvement (50 to 90), Great (over 90).
   - AI traffic: visits from AI assistants (ChatGPT, Perplexity, Claude and others), a total and a line,
     then a table of the pages they land on (path, assistant, visits).
3. Under the dashboard, from its report:
   - The week in review: one sentence on what the week meant (report.retrospective.title when there is one),
     what works (two or three things, each with its number), and next week's goals: one to three steps toward
     the goal, each with the number it should move, the thing to fix first at the top.
   - The goal: report.goal, then the steps that lead to it (visits, the share who reach the form, the share
     who send it), the weakest one marked. With no goal, a field for it and a button that copies the set_goal
     question's message.
   - A minute to reflect: report.questions, each with a field and a button that copies its message ({answer}
     replaced by what I typed) and tells me to paste it into this chat.
   - Set up more: report.next_steps as cards. Every button does something: it opens the step's url in a new tab,
     or copies its message and tells me to paste it into this chat. No button that does nothing.
   - At the bottom, small: where the numbers come from (report.coverage), and that visitors aren't tracked
     with cookies until they agree.
4. It has to read well on a phone too: the cards and panels go one under another on a narrow screen.
5. Before you show me the page, look at it as I will see it, or read its own check if it has one: every number in the
   answer has to be on the page. Where a block shows nothing and the answer has a number, fix it first. If you can't
   see the page, say so, and never tell me a number the page doesn't show.
6. Keep the page so I can ask you to refresh it. On every refresh, write the week in review and the goal's
   steps again from the new numbers: no text may describe numbers the page no longer shows.`;

const ADS = "src:gads|meta|li|tt|msads";
export const IDEAS: Idea[] = [
  // teach: what the agent should know about this business
  { id: 'learn', kind: 'teach', act: 'copy', q: 'Learn my business', sub: 'What we sell and to whom', thumb: 'doc', when: '!knows',
    prompt: d => `Learn ${d} for nextanalytica. Read the site, then save to its About the business in Agent: what we sell, to whom, our main conversion (sign-ups, demos or sales) and the pages that matter. Ask me only what you can't find.` },
  { id: 'goals', kind: 'teach', act: 'open', to: 'knows', q: 'Say what counts as a win', sub: 'Sign-ups, demos, sales' },
  { id: 'context', kind: 'teach', act: 'open', to: 'knows', q: 'Add what you know about us', sub: 'Prices, seasons, past launches', when: 'knows' },
  { id: 'rivals', kind: 'teach', act: 'copy', q: 'Name my competitors', sub: 'Saved for every comparison', thumb: 'compare',
    prompt: d => `Find the three to five closest competitors of ${d}: what they sell, their prices and how they talk about it. Show me the list, and once I agree, save it to the project's knowledge in nextanalytica.` },
  { id: 'buyers', kind: 'teach', act: 'copy', q: 'Describe my customers', sub: 'Who buys, from where, on what', thumb: 'people',
    prompt: d => `From nextanalytica, describe who converts on ${d}: countries, devices, sources and the pages they read first. Ask me what you can't see, then save the description to the project's knowledge.` },
  { id: 'dates', kind: 'teach', act: 'copy', q: 'Mark our launches and sales', sub: 'So spikes and dips make sense', thumb: 'cal',
    prompt: d => `Ask me for the launches, sales, outages and campaigns of ${d} this year, one line each with a date. Save them to the project's memory in nextanalytica, so you explain spikes and dips with them.` },
  { id: 'voice', kind: 'teach', act: 'copy', q: 'Save our tone of voice', sub: 'For every text you write', thumb: 'chat',
    prompt: d => `Read the homepage and three key pages of ${d} and write our tone of voice in five rules. After I agree, save them to the project's instructions in nextanalytica, and follow them in every text you write for us.` },

  // build: something to look at or hand over
  { id: 'dash', kind: 'build', act: 'copy', q: 'Build my dashboard', sub: 'Traffic, speed and AI visits', thumb: 'bars', prompt: d => dashPrompt(d) },
  { id: 'monday', kind: 'build', act: 'copy', q: 'Make my Monday report', sub: 'Five lines and a chart', thumb: 'doc',
    prompt: d => `Make a Monday report for ${d} from nextanalytica: five lines on last week against the week before, and one chart for the change that mattered most. Ready to paste into our team chat.` },
  { id: 'funnel', kind: 'build', act: 'copy', q: 'Draw my funnel', sub: 'From first visit to demo', thumb: 'funnel',
    prompt: d => `Draw the funnel of ${d} from nextanalytica for the last 30 days: visit, key page, sign-up or demo. Show where most people drop and by device. One chart, three lines under it.` },
  { id: 'aivisits', kind: 'build', act: 'copy', q: 'Show my AI visits', sub: 'ChatGPT, Perplexity, Claude', thumb: 'ai',
    prompt: d => `From nextanalytica, show the AI traffic of ${d}: visits from AI assistants (ChatGPT, Perplexity, Claude and others) and the pages they land on, the last 14 days against the 14 before. One page, then the one thing to do about it.` },
  { id: 'adcompare', kind: 'build', act: 'copy', q: 'Compare my ad channels', sub: 'Cost per demo, side by side', thumb: 'compare', when: ADS,
    prompt: d => `Compare the ad channels of ${d} from nextanalytica for the last 30 days: spend, visits, demos and cost per demo, side by side. Mark the cheapest and the most expensive.` },
  { id: 'seo', kind: 'build', act: 'copy', q: 'Find my best search pages', sub: 'Clicks, rank, what to add', thumb: 'search', when: 'src:gsc',
    prompt: d => `From nextanalytica and Search Console, list the ten pages of ${d} with the most search clicks, their rank and the queries. For the three closest to page one, say what to add.` },
  { id: 'revenue', kind: 'build', act: 'copy', q: 'Tie revenue to sources', sub: 'Which channel brings money', thumb: 'money', when: 'src:stripe|shopify',
    prompt: d => `From nextanalytica, tie the revenue of ${d} to where the buyers came from, for the last 30 days. A table by channel and campaign, and which one earns the most per visit.` },
  { id: 'client', kind: 'build', act: 'copy', q: 'Draft the client report', sub: 'The month, ready to send', thumb: 'doc', when: 'keep:60',
    prompt: d => `Draft this month's report for ${d} from nextanalytica, for a client: results against last month, what we did, what we do next. One page, plain words, no jargon.` },
  { id: 'investor', kind: 'build', act: 'copy', q: 'Write my investor update', sub: 'Growth on one page', thumb: 'rise', when: 'keep:60',
    prompt: d => `Write a short investor update for ${d} from nextanalytica: visitors, sign-ups and revenue this month against last, the best and the worst news, and what we do next. Under 200 words.` },
  { id: 'slide', kind: 'build', act: 'copy', q: 'Make a slide for Monday', sub: 'One chart, one message', thumb: 'bars',
    prompt: d => `Make one slide for our Monday meeting from nextanalytica: the single most important change on ${d} last week, as one chart and one sentence.` },

  // watch: a skill that checks for you on a schedule
  { id: 'w-drop', kind: 'watch', act: 'open', to: 'sk:traffic-drop-detective', q: 'Tell me when traffic drops', sub: 'And what is behind it', when: '!skill:traffic-drop-detective' },
  { id: 'w-waste', kind: 'watch', act: 'open', to: 'sk:wasted-ad-spend', q: 'Watch my ad spend', sub: 'Spend with no demos', when: '!skill:wasted-ad-spend' },
  { id: 'w-forms', kind: 'watch', act: 'open', to: 'sk:form-drop-off', q: 'Find where forms lose people', sub: 'The field they give up on', when: '!skill:form-drop-off' },
  { id: 'w-landing', kind: 'watch', act: 'open', to: 'sk:landing-page-fixes', q: 'Fix pages people leave', sub: 'The exact text to change', when: '!skill:landing-page-fixes' },
  { id: 'w-weekly', kind: 'watch', act: 'open', to: 'sk:weekly-check-up', q: 'Get five lines every Monday', sub: 'The week, in your chat', when: '!skill:weekly-check-up' },
  { id: 'w-own', kind: 'watch', act: 'open', to: 'skills', q: 'Make your own check', sub: 'Any question, on a schedule' },

  // fix: a change made through the agent, its code access or a connector
  { id: 'speed', kind: 'fix', act: 'copy', q: 'Fix the slowest page', sub: 'Made faster, as a pull request', thumb: 'pr',
    prompt: d => `Find the slowest page on ${d} in nextanalytica (LCP on phones). Then open the code, fix what slows it down, and open a pull request with the numbers before and after.` },
  { id: 'headline', kind: 'fix', act: 'copy', q: 'Rewrite the pricing headline', sub: 'A shorter one for phones', thumb: 'phone',
    prompt: d => `Look at how phone visitors read /pricing on ${d} in nextanalytica. Suggest three shorter headlines, pick one, and make the change in the code for me to review.` },
  { id: 'linear', kind: 'fix', act: 'copy', q: 'Turn problems into tasks', sub: 'Three issues in Linear', thumb: 'task', when: 'mcp:linear',
    prompt: d => `Find the three problems on ${d} that cost the most sign-ups this month. Create one Linear issue for each through nextanalytica, with the numbers and a suggested fix.` },
  { id: '404', kind: 'fix', act: 'copy', q: 'Fix broken links', sub: 'Pages that end in a 404', thumb: 'pr',
    prompt: d => `From nextanalytica, list the pages of ${d} that visitors reach and that answer 404, with where the link was. Fix the links in the code, or add redirects, in one pull request.` },
  { id: 'titles', kind: 'fix', act: 'copy', q: 'Write better page titles', sub: 'For search and AI answers', thumb: 'search',
    prompt: d => `For the ten most visited pages of ${d} in nextanalytica, write a better title and description each, for search and for AI answers. Show old and new side by side, then change them in the code.` },
  { id: 'cited', kind: 'fix', act: 'copy', q: 'Get quoted by AI assistants', sub: 'Pages ChatGPT can cite', thumb: 'ai',
    prompt: d => `From nextanalytica, find which pages of ${d} AI assistants read and which they skip. For the three that matter most, add a short, plain answer they can quote, and open a pull request.` },
  { id: 'cutads', kind: 'fix', act: 'copy', q: 'Cut wasted ad spend', sub: 'A pause list for your OK', thumb: 'money', when: ADS,
    prompt: d => `From nextanalytica, list the campaigns and keywords of ${d} that spent for 14 days with no demos, and how much. Give me a pause list with the money saved per month. Change nothing until I say yes.` },
  { id: 'form', kind: 'fix', act: 'copy', q: 'Shorten my sign-up form', sub: 'Fewer fields, same leads', thumb: 'pr',
    prompt: d => `From nextanalytica, find the field where people give up on the sign-up form of ${d}. Suggest which fields to drop, then make the change in the code for me to review.` },
  { id: 'sentry', kind: 'fix', act: 'copy', q: 'Fix errors losing sign-ups', sub: 'From Sentry, worst first', thumb: 'pr', when: 'mcp:sentry',
    prompt: d => `Through nextanalytica, match the Sentry errors of ${d} with the visits that ended on them. Fix the one that cost the most sign-ups this week, in a pull request.` },
  { id: 'wix', kind: 'fix', act: 'copy', q: 'Fix the homepage in Wix', sub: 'The change, made for you', thumb: 'phone', when: 'mcp:wix',
    prompt: d => `From nextanalytica, find what makes people leave the homepage of ${d}. Suggest one change, and after I agree, make it in Wix through nextanalytica.` },
  { id: 'hubspot', kind: 'fix', act: 'copy', q: 'Send warm leads to HubSpot', sub: 'People who keep coming back', thumb: 'people', when: 'mcp:hubspot',
    prompt: d => `In nextanalytica, find the people on ${d} who opened the pricing page three or more times this week (find_people). Add a note to each of them in HubSpot through nextanalytica, with what they read.` },
  { id: 'mail', kind: 'fix', act: 'copy', q: 'Write the win-back email', sub: 'For people who almost bought', thumb: 'mail',
    prompt: d => `In nextanalytica, find the people who reached checkout or the demo form on ${d} this month and didn't finish (a funnel, then find_people). Describe them, then write one short email to bring them back, in our tone of voice.` },
];

/** What a project and its person are, for `when`. */
export interface IdeaFacts { knows: boolean; sources: string[]; connectors: string[]; skills: string[]; keepDays: number }

/** Does an idea's `when` hold: knows, !knows, src:a|b, mcp:a|b, skill:x, !skill:x, keep:N. */
export function fits(when: string | undefined | null, f: IdeaFacts): boolean {
  if (!when) return true;
  return when.split(/\s+/).filter(Boolean).every(c => {
    const neg = c.startsWith("!"), [k, v = ""] = (neg ? c.slice(1) : c).split(":");
    const any = (have: string[]) => v.split("|").some(x => have.includes(x));
    const ok = k === "keep" ? f.keepDays >= Number(v) : k === "knows" ? f.knows : k === "src" ? any(f.sources) : k === "mcp" ? any(f.connectors) : k === "skill" ? any(f.skills) : false;
    return neg ? !ok : ok;
  });
}

export const IDEA_LIMITS = { title: 28, sub: 32, prompt: 4_000, perMember: 6 } as const;
const WHEN_ITEM = /^!?(knows|keep:\d{1,4}|(src|mcp):[a-z0-9_-]+(\|[a-z0-9_-]+)*|skill:[a-z0-9-]+)$/;

/** An idea a member's agent leaves (`suggest_ideas`): always a copy card, in our format, or dropped with the reason. */
export function checkAgentIdea(x: { kind?: unknown; q?: unknown; sub?: unknown; thumb?: unknown; prompt?: unknown; when?: unknown }):
  { ok: true; idea: { kind: IdeaKind; q: string; sub: string; thumb: Thumb; prompt: string; when: string | null } } | { ok: false; why: string } {
  const s = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  const kind = s(x.kind) as IdeaKind, q = s(x.q).replace(/[.?]+$/, ""), sub = s(x.sub).replace(/\.+$/, ""), thumb = s(x.thumb) as Thumb;
  const prompt = typeof x.prompt === "string" ? x.prompt.trim() : "", when = s(x.when);
  if (!IDEA_KINDS.includes(kind)) return { ok: false, why: `kind must be one of ${IDEA_KINDS.join(", ")}` };
  if (!q || q.length > IDEA_LIMITS.title) return { ok: false, why: `the title must be 1 to ${IDEA_LIMITS.title} characters` };
  if (!sub || sub.length > IDEA_LIMITS.sub) return { ok: false, why: `the grey line must be 1 to ${IDEA_LIMITS.sub} characters` };
  if (!THUMBS.includes(thumb)) return { ok: false, why: `thumb must be one of ${THUMBS.join(", ")}` };
  if (!prompt || prompt.length > IDEA_LIMITS.prompt) return { ok: false, why: `the prompt must be 1 to ${IDEA_LIMITS.prompt} characters` };
  if (when && !when.split(" ").every(c => WHEN_ITEM.test(c))) return { ok: false, why: "when holds only knows, src:, mcp:, skill: and keep: items" };
  return { ok: true, idea: { kind, q, sub, thumb, prompt, when: when || null } };
}
