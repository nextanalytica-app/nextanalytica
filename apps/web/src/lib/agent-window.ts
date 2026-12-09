/**
 * The Agent window's words (screens/windows/Agent.tsx), kept pure so they are tested without a page: what your agent
 * does for you, a schedule as the window's picks, what's worth turning on, the catalog of all skills, a skill's
 * summary line and the values of What it knows. A schedule is a setting of a skill, never a thing of its own.
 */
import { BUILTIN_SKILLS, describeCron, DOW, parseCron, SKILL_LIMITS } from "@nextanalytica/core/skills";
import { SOURCES } from "@nextanalytica/core/sources";
import type { RunnerState, SkillBase, SkillSchedule, Skills, WeeklyEmailState } from "./api.ts";

/** The way back to the Agent window from its pages; here, not in parts.tsx, so the page in ee/ can use it without reading the door. */
export const BACK = { label: "Agent", to: "agent" };

const LANG_NAMES = { en: "English", uk: "Ukrainian" } as const;
/** The weekly email's row: when it comes and in which language, its switch's word, and the other language to pick. */
export function weeklyEmailWords(s: WeeklyEmailState): { value: string; toggle: string; other: { lang: "en" | "uk"; label: string } | null } {
  if (!s.on) return { value: "Off", toggle: "Turn on", other: null };
  const lang = s.lang ?? s.project_lang, other = lang === "en" ? "uk" : "en";
  return { value: `Mondays, 08:00 (${s.tz}), in ${LANG_NAMES[lang]}`, toggle: "Turn off", other: { lang: other, label: `Send it in ${LANG_NAMES[other]}` } };
}

/** A schedule in words, one line: "Mondays, 09:00", "Daily, 06:00", "Every hour", or When you ask. */
export function whenWords(cron: string | null | undefined): string {
  if (!cron) return "When you ask";
  try { return describeCron(cron).replace(/^Hourly/, "Every hour"); } catch { return `Custom (${cron.trim()})`; }
}

/** Schedules run only where the member's own Claude Code is set up and allowed; unknown while the runner loads. */
const canRun = (runner: RunnerState | undefined) => !runner || !!runner.runsOn;

/** What your agent does for you: the skills that are on, the scheduled ones first; a schedule that can't run says Paused. */
export function jobs(skills: Skills | undefined, runner: RunnerState | undefined): { id: string; name: string; when: string; tone?: "stop" }[] {
  const on = (skills?.yours ?? []).filter(x => x.on);
  const sorted = [...on.filter(x => x.schedule), ...on.filter(x => !x.schedule)];
  return sorted.map(x => x.schedule && !canRun(runner)
    ? { id: x.id, name: x.name, when: "Paused", tone: "stop" as const }
    : { id: x.id, name: x.name, when: whenWords(x.schedule?.cron) });
}

export type SchedulePick = "ask" | "hourly" | "daily" | "weekdays" | "weekly" | "custom";
/** The picks as the Schedule menu lists them; Custom is a cron, kept from the Skills window's Cron tab. */
export const PICKS: { value: SchedulePick; label: string }[] = [
  { value: "ask", label: "When you ask" }, { value: "hourly", label: "Every hour" }, { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays" }, { value: "weekly", label: "Once a week" }, { value: "custom", label: "Custom" },
];
/** The days in the Day menu, Monday first, as cron's day numbers (Sunday is 0). */
export const DAYS = [1, 2, 3, 4, 5, 6, 0].map(d => ({ value: String(d), label: DOW[d]! }));
export const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

// the picks write the minute 0, as the Skills window's tabs did; anything else is a cron of its own
const PICKED = /^0 (\*|\d{1,2}) \* \* (\*|1-5|[0-6])$/;

/** A saved schedule as one of the picks: no schedule is When you ask; a cron the picks can't say is Custom. */
export function pickFromCron(cron: string | null | undefined): SchedulePick {
  if (!cron) return "ask";
  const m = PICKED.exec(cron.trim());
  if (!m) return "custom";
  if (m[1] === "*") return m[2] === "*" ? "hourly" : "custom";
  if (Number(m[1]) > 23) return "custom";
  return m[2] === "*" ? "daily" : m[2] === "1-5" ? "weekdays" : "weekly";
}

/** The picks as a cron (`day` 0 to 6, Sunday 0; `time` "HH:00"), null for When you ask; Custom is the cron typed. */
export function cronFromPick(pick: SchedulePick, day = 1, time = "09:00", custom?: string): string | null {
  const h = Number(time.slice(0, 2));
  switch (pick) {
    case "ask": return null;
    case "hourly": return "0 * * * *";
    case "daily": return `0 ${h} * * *`;
    case "weekdays": return `0 ${h} * * 1-5`;
    case "weekly": return `0 ${h} * * ${day}`;
    case "custom": return (custom ?? "").trim().replace(/\s+/g, " ") || null;
  }
}

/** A saved schedule taken apart for the menus: the pick, the day and the time (Monday, 09:00 when they don't apply). */
export function picksOf(cron: string | null | undefined): { pick: SchedulePick; day: number; time: string } {
  const pick = pickFromCron(cron), m = cron ? PICKED.exec(cron.trim()) : null;
  const time = m && /^\d+$/.test(m[1]!) && pick !== "custom" ? `${m[1]!.padStart(2, "0")}:00` : "09:00";
  return { pick, day: pick === "weekly" ? Number(m![2]) : 1, time };
}

const ADS = SOURCES.filter(s => s.cat === "ads").map(s => s.kind);
/** A skill's need against what's connected: "an ad account" is any ad account; anything else names the tool (Search Console). */
export function needsMet(needs: string | null, connected: string[]): boolean {
  if (!needs) return true;
  const kinds = needs === "an ad account" ? ADS : SOURCES.filter(s => s.name.toLowerCase().includes(needs.toLowerCase())).map(s => s.kind);
  return !kinds.length || kinds.some(k => connected.includes(k));
}

// worth turning on first (prototype SUGGEST), then any other built-in in our order
const SUGGEST = ["form-drop-off", "search-titles", "traffic-drop-detective", "wasted-ad-spend"];
const order = (s: Pick<SkillBase, "slug" | "origin">) => {
  if (s.origin !== "builtin") return 1000;
  const i = BUILTIN_SKILLS.findIndex(b => b.slug === s.slug);
  return i < 0 ? 999 : i;
};

/** Up to two built-ins that are off for you and whose tool is connected; a built-in a teammate has on is off for you. */
export function suggestions(skills: Skills | undefined, connected: string[]): string[] {
  if (!skills) return [];
  const off = [...skills.more, ...skills.team.filter(t => t.origin === "builtin")].filter(s => needsMet(s.needs, connected));
  const rank = (s: SkillBase) => { const i = SUGGEST.indexOf(s.slug); return i < 0 ? SUGGEST.length + order(s) : i; };
  return off.sort((a, b) => rank(a) - rank(b)).slice(0, 2).map(s => s.id);
}

/**
 * All skills, each once: built-ins in our order (whichever list they're in), then your own, then a teammate's own,
 * which you copy rather than switch on (`team`).
 */
export type CatalogItem = SkillBase & { kind: "skill" | "team"; on: boolean; copied?: boolean };
export function catalog(skills: Skills | undefined): CatalogItem[] {
  if (!skills) return [];
  const all: CatalogItem[] = [
    ...skills.yours.map(x => ({ ...x, kind: "skill" as const })),
    ...skills.more.map(x => ({ ...x, kind: "skill" as const, on: false })),
    ...skills.team.map(x => ({ ...x, kind: x.origin === "builtin" ? "skill" as const : "team" as const, on: false })),
  ];
  const rank = (x: CatalogItem) => x.kind === "team" ? 2000 : order(x);
  return all.sort((a, b) => rank(a) - rank(b));
}

/** The words of a schedule after "Runs": "every day at 06:00", "on Mondays at 09:00". */
function runsWords(cron: string): string {
  const p = picksOf(cron);
  if (p.pick === "hourly") return "Runs every hour";
  if (p.pick === "daily") return `Runs every day at ${p.time}`;
  if (p.pick === "weekdays") return `Runs on weekdays at ${p.time}`;
  if (p.pick === "weekly") return `Runs on ${DOW[p.day]}s at ${p.time}`;
  return "Runs on a custom schedule";
}

/** "Monday, Nov 30, 09:00" in the project's time zone. */
export function nextOn(iso: string, tz: string): string {
  const fmt = (zone: string) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso)).map(x => [x.type, x.value]));
    return `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.hour}:${parts.minute}`;
  };
  try { return fmt(tz); } catch { return fmt("UTC"); }
}

/** A skill's page, its big line and its small one: off, when you ask, or when it runs and next; Paused when it can't run. */
export function skillSummary(x: { on: boolean; schedule: SkillSchedule | null }, tz: string, runs: boolean): { title: string; sub: string; tone?: "stop" } {
  if (!x.on) return { title: "Off", sub: "" };
  if (!x.schedule) return { title: "Runs when you ask", sub: "" };
  if (!runs) return { title: "Paused", sub: "", tone: "stop" };
  return { title: runsWords(x.schedule.cron), sub: x.schedule.next_run_at ? `Next on ${nextOn(x.schedule.next_run_at, x.schedule.tz || tz)}.` : "" };
}

/** Checks a cron typed for Custom: the error to show, or "" when it's fine. */
export function cronError(cron: string): string {
  try { parseCron(cron); return ""; } catch (e) { return (e as Error).message; }
}

/** What it knows, the values on its three rows. */
export function knowsValues(k: { goal: { body: string } | null; instructions: { body: string }; mine: { body: string }; memory: unknown[] }) {
  return {
    about: k.goal ? `Goal: ${k.goal.body}` : k.instructions.body.trim() ? "Written" : "Not written",
    answers: k.mine.body.trim() ? "Written" : "Not written",
    memory: k.memory.length ? `${k.memory.length} saved` : "Nothing yet",
  };
}

/** The Settings row's line: whether your agent is connected, then how many skills are on. */
export function agentLine(connected: boolean, skills: Skills | undefined): string {
  if (!connected) return "Not connected to your agent yet";
  if (!skills) return "Connected";
  const on = skills.yours.filter(x => x.on).length;
  return on ? `Connected, ${on} ${on === 1 ? "skill" : "skills"} on` : "Connected, no skills on yet";
}

/** What stops a skill from being saved, field by field ("" when fine); `cron` is the schedule, "" a Custom left empty. */
export function skillFormErrors(f: { name: string; description: string; body: string; cron: string | null }) {
  const name = f.name.trim(), d = f.description.trim(), b = f.body.trim();
  return {
    name: !name ? "Give it a name." : name.length > SKILL_LIMITS.name ? `Keep the name to ${SKILL_LIMITS.name} characters.` : "",
    description: !d ? "Say when to use it: one line your agent reads to decide."
      : d.length > SKILL_LIMITS.description ? `Keep “when to use it” under ${SKILL_LIMITS.description} characters.` : "",
    body: !b ? "Write the instructions: what your agent should do, step by step."
      : b.length > SKILL_LIMITS.body ? `Keep the instructions under ${SKILL_LIMITS.body.toLocaleString("en")} characters.` : "",
    cron: f.cron === null ? "" : cronError(f.cron),
  };
}
