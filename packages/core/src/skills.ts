/**
 * Skills (DATA-ARCHITECTURE §7.15, A28, A32; BACKLOG E9.3): one `SKILL.md` each, a name, when to use it, and the
 * instructions. Our built-in skills, store skills and members' own skills are the same object; a member switches a
 * skill on for themselves and may give it a schedule. Nothing here touches a database.
 *
 * Built-in skills report what they find (an insight for the skill's owner, §7.9); in v1 they write no tasks (A44).
 * A built-in skill may use one of our check rules (§7.14), which run on our side with no model.
 */

export interface BuiltinSkill {
  slug: string;
  /** What the Skills window calls it. */
  name: string;
  description: string;
  /** Bumped when the text changes; every project gets the new text (built-in skills are ours, never edited). */
  version: number;
  /** One of our rules (§7.14), or null when the skill runs its SKILL.md on the runner. */
  check_rule: string | null;
  /** The schedule a member gets when they switch it on; null means "only when you ask". */
  schedule: string | null;
  /** The source it can't work without, said on its page. */
  needs?: string;
  body: string;
}

const B = (s: Omit<BuiltinSkill, "version"> & { version?: number }): BuiltinSkill => ({ version: 1, ...s });

/** The built-in skills, in the order the Skills window lists them (prototype `SKILLS`, `SKILL_MD`, `SCHED_DEFAULT`). */
export const BUILTIN_SKILLS: BuiltinSkill[] = [
  B({ slug: "weekly-check-up", version: 2, name: "Weekly check-up", description: "The week against your goal and next week's goals, in five lines.",
    check_rule: null, schedule: "0 9 * * 1", body:
`Look back at this week against the project's goal (get_context has it; with none, against visits and conversions).
Compare it with last week, same weekdays: call get_dashboard, then find_changes for anything that moved.
Line one, the finding's title: the week in one sentence of what it meant, in the person's words.
Then: what moved toward the goal and which channel or page is behind it; what worked, with its number; and one to three goals for next week, each with the number it should move.
Keep it to five lines. No charts, no jargon.` }),
  B({ slug: "wasted-ad-spend", version: 2, name: "Wasted ad spend", description: "Finds campaigns, ads and keywords that pay for visits that never convert.",
    check_rule: "spend_no_conversions_7d", schedule: "0 6 * * *", needs: "an ad account", body:
`Look at spend by campaign and keyword for the last 7 closed days, in the project's currency.
Flag anything that spent more than 100 with no conversion.
Then go down a level: query roas by ad_set and by ad, with the metrics roas, spend, revenue, orders and days_with_spend and attribution: { model: "last_click", window_days: 28 }.
Compare each ad's roas with its ad account's, and rank the ads by it.
For each ad, state its orders and its days with spend next to the number.
Under a few orders, say "too early" and don't call the ad good or bad.
A row named "<campaign>, ad unknown" or "<campaign>, no ads" is revenue that never reached an ad. Never call an ad bad because
its campaign's revenue landed there: name the missing parameter instead (get_context lists the ads without utm_content=ad_{{ad.id}}).
For each one, say what to pause or cut, where, and the numbers that show it.
Never suggest raising a budget. We never change the ad account: say what to change and let the person do it.` }),
  B({ slug: "landing-page-fixes", name: "Landing page fixes", description: "Spots pages people leave and writes the exact text change.",
    check_rule: "phone_no_scroll", schedule: "0 6 * * *", body:
`Find pages where phone visitors leave without scrolling.
Read the page and find what pushes the content down: a long headline, a big image.
For each page, give the exact text now and the text to use instead.
Change one thing at a time.` }),
  B({ slug: "form-drop-off", name: "Form drop-off", description: "Finds the field where people give up on a form.",
    check_rule: "form_field_drop", schedule: "0 6 * * *", body:
`For each form, compare starts with submits, field by field.
Name the field where most people stop.
Say whether to make it optional or remove it, with the numbers.` }),
  B({ slug: "traffic-drop-detective", name: "Traffic drop detective", description: "When visits fall, finds the channel, page or campaign behind it.",
    check_rule: "traffic_drop_weekday", schedule: null, body:
`Compare the day that dropped with the same weekday before.
Split by channel, then by page, then by campaign, until one explains most of it.
Say what changed there in one paragraph.` }),
  B({ slug: "search-titles", name: "Search titles", description: "Rewrites titles for queries you almost rank for.",
    check_rule: "search_near_page_one", schedule: "0 7 * * 1", needs: "Search Console", body:
`From Search Console, take queries in positions 8 to 15 with many impressions.
Read the page that ranks and its title.
Give the title now and a better one, under 60 characters.` }),
  B({ slug: "dashboard", version: 6, name: "Build my dashboard", description: "Builds the dashboard as one page, with the week in review under it.",
    check_rule: null, schedule: null, body:
`1. Call get_context, then get_dashboard: the last 7 days, compared with the 7 days before.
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
   steps again from the new numbers: no text may describe numbers the page no longer shows.` }),
];

export const builtinSkill = (slug: string) => BUILTIN_SKILLS.find(s => s.slug === slug);

// ---- SKILL.md

export const SKILL_LIMITS = { name: 64, description: 300, body: 20_000 } as const; // a body of about 5,000 tokens

export class SkillError extends Error {}

export const composeSkillMd = (s: { name: string; description: string; body: string }) =>
  `---\nname: ${s.name}\ndescription: ${s.description.replace(/\s+/g, " ").trim()}\n---\n${s.body.trim()}\n`;

/** A name as a skill's slug: "UTM cleanup!" → "utm-cleanup". */
export const slugOf = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, SKILL_LIMITS.name).replace(/-+$/, "");

/** What the Skills window calls a skill: a built-in's own name, or a member's skill by its name as written (utm-cleanup). */
export const skillName = (slug: string) => builtinSkill(slug)?.name ?? slug;

/** Reads and checks a SKILL.md: frontmatter with `name` and `description`, then the instructions. */
export function parseSkillMd(md: string): { name: string; description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(md ?? "").replace(/^﻿/, "").trimStart());
  if (!m) throw new SkillError("A SKILL.md starts with a --- block holding its name and description.");
  const head = Object.fromEntries(m[1]!.split(/\r?\n/).map(l => /^([a-z_-]+):\s*(.*)$/i.exec(l)).filter(Boolean).map(x => [x![1]!.toLowerCase(), x![2]!.trim().replace(/^(["'])(.*)\1$/, "$2")]));
  return checkSkill({ name: head.name ?? "", description: head.description ?? "", body: m[2]! });
}

/** The three fields a person writes, checked; the name must already be a slug. */
export function checkSkill(s: { name: string; description: string; body: string }) {
  const name = String(s.name ?? "").trim(), description = String(s.description ?? "").replace(/\s+/g, " ").trim(), body = String(s.body ?? "").trim();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > SKILL_LIMITS.name) throw new SkillError("Give the skill a name of letters, numbers and dashes, like utm-cleanup.");
  if (!description) throw new SkillError("Say when to use it: one line your agent reads to decide.");
  if (description.length > SKILL_LIMITS.description) throw new SkillError(`Keep "when to use it" under ${SKILL_LIMITS.description} characters.`);
  if (!body) throw new SkillError("Write the instructions: what your agent should do, step by step.");
  if (body.length > SKILL_LIMITS.body) throw new SkillError(`Keep the instructions under ${SKILL_LIMITS.body.toLocaleString("en")} characters.`);
  return { name, description, body };
}

// ---- schedules: a 5-field cron in the project's time zone, at most once an hour

export const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Cron = { minute: number; hours: Set<number>; days: Set<number> };

/** Values of one field: `*`, a number, a range a-b, a step `*\/n` or `a-b/n`, or a list of those. Null if malformed. */
function field(f: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const a = m[1] === "*" ? lo : Number(m[2]), b = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] ? hi : a, step = m[4] ? Number(m[4]) : 1;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}

/** Checks a schedule; returns it parsed, or throws with what to change. */
export function parseCron(cron: string): Cron {
  const p = String(cron ?? "").trim().split(/\s+/);
  if (p.length !== 5) throw new SkillError("A schedule is 5 fields: minute, hour, day of month, month, day of week.");
  const [m, h, dom, mon, dw] = p as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(m) || Number(m) > 59) throw new SkillError("A skill runs at most once an hour: put one minute, like 0, first.");
  if (dom !== "*" || mon !== "*") throw new SkillError("Use * for the day of month and the month.");
  const hours = field(h, 0, 23), days = field(dw.replace(/\b7\b/g, "0"), 0, 6);
  if (!hours) throw new SkillError("The hour should be *, a number from 0 to 23, a range like 9-17, or a list.");
  if (!days) throw new SkillError("The day of week should be *, a number from 0 (Sunday) to 6, a range like 1-5, or a list.");
  return { minute: Number(m), hours, days };
}

const hh = (h: number, m = 0) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

/** A schedule in words, as the Skills list shows it: "Daily, 06:00", "Weekdays, 07:00", "Mondays, 09:00", "Hourly". */
export function describeCron(cron: string): string {
  const c = parseCron(cron);
  const allDays = c.days.size === 7, weekdays = c.days.size === 5 && [1, 2, 3, 4, 5].every(d => c.days.has(d));
  if (c.hours.size === 24 && allDays) return c.minute ? `Hourly, at :${String(c.minute).padStart(2, "0")}` : "Hourly";
  if (c.hours.size !== 1) return `Custom (${cron.trim()})`;
  const t = hh([...c.hours][0]!, c.minute);
  if (allDays) return `Daily, ${t}`;
  if (weekdays) return `Weekdays, ${t}`;
  if (c.days.size === 1) return `${DOW[[...c.days][0]!]}s, ${t}`;
  return `Custom (${cron.trim()})`;
}

/** The local minute, hour and weekday of an instant in a time zone. */
function local(t: Date, tz: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, weekday: "short", hour: "2-digit", minute: "2-digit" })
    .formatToParts(t).map(x => [x.type, x.value]));
  return { minute: Number(parts.minute), hour: Number(parts.hour) % 24, day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!) };
}

/** The next time the schedule fires after `after`, in the time zone `tz`. */
export function nextRun(cron: string, tz: string, after = new Date()): Date {
  const c = parseCron(cron);
  let t = new Date(Math.floor(after.getTime() / 60_000) * 60_000 + 60_000);
  // every zone's offset is a multiple of 15 minutes: find the local minute, then go hour by hour
  for (let i = 0; i < 60 && local(t, tz).minute !== c.minute; i++) t = new Date(t.getTime() + 60_000);
  for (let i = 0; i < 24 * 8 + 2; i++) {
    const l = local(t, tz);
    if (l.minute !== c.minute) { t = new Date(t.getTime() + ((c.minute - l.minute + 60) % 60) * 60_000); continue; } // a clock change moved the minute
    if (c.hours.has(l.hour) && c.days.has(l.day)) return t;
    t = new Date(t.getTime() + 3_600_000);
  }
  throw new SkillError("That schedule never runs.");
}
