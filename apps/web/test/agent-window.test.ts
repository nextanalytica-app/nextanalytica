/** The Agent window's words (lib/agent-window.ts): what your agent does for you, the schedule picks, what's worth turning on. */
import { describe, expect, it } from "vitest";
import { hasUnsaved, markUnsaved } from "../src/lib/unsaved.ts";
import type { RunnerState, SkillBase, SkillItem, Skills, TeamSkill, WeeklyEmailState } from "../src/lib/api.ts";
import { agentLine, catalog, skillFormErrors, cronFromPick, jobs, knowsValues, needsMet, nextOn, pickFromCron, picksOf, skillSummary, suggestions, weeklyEmailWords, whenWords, type SchedulePick } from "../src/lib/agent-window.ts";

describe("weeklyEmailWords", () => {
  const s = (o: Partial<WeeklyEmailState> = {}): WeeklyEmailState => ({ on: true, default_on: true, lang: null, project_lang: "uk", tz: "Europe/Kyiv", ...o });
  it("says when it comes and in which language, or that it's off", () => {
    expect(weeklyEmailWords(s())).toEqual({ value: "Mondays, 08:00 (Europe/Kyiv), in Ukrainian", toggle: "Turn off", other: { lang: "en", label: "Send it in English" } });
    expect(weeklyEmailWords(s({ lang: "en" }))).toMatchObject({ value: "Mondays, 08:00 (Europe/Kyiv), in English", other: { lang: "uk", label: "Send it in Ukrainian" } });
    expect(weeklyEmailWords(s({ on: false, default_on: false }))).toEqual({ value: "Off", toggle: "Turn on", other: null });
  });
});

const base = (id: string, name: string, o: Partial<SkillBase> = {}): SkillBase => ({
  id, slug: name.toLowerCase().replace(/ /g, "-"), name, description: `${name}.`, origin: "builtin", author: null,
  default_schedule: null, check_rule: null, needs: null, copied_from: null, ...o,
});
const item = (id: string, name: string, cron: string | null, o: Partial<SkillItem> = {}): SkillItem => ({
  ...base(id, name), on: true, schedule: cron ? { cron, words: "", tz: "Europe/Kyiv", next_run_at: null } : null, ...o,
});
const team = (id: string, name: string, o: Partial<TeamSkill> = {}): TeamSkill => ({ ...base(id, name), used_by: [], copied: false, ...o });
const runner = (runs: boolean): RunnerState => ({
  runsOn: runs ? { me: true, name: null } : null,
  me: { allowed: runs, connected: runs, mode: runs ? "token" : null, working: runs, problem: null, test: null },
  prompt: "", scheduleLine: "", routinesUrl: "",
});
const skills = (s: Partial<Skills>): Skills => ({ yours: [], team: [], more: [], ...s });

describe("whenWords", () => {
  it.each([
    ["0 9 * * 1", "Mondays, 09:00"], ["0 6 * * *", "Daily, 06:00"], ["0 * * * *", "Every hour"], ["0 9 * * 1-5", "Weekdays, 09:00"],
    ["15 * * * *", "Every hour, at :15"], ["0 9-17 * * 1-5", "Custom (0 9-17 * * 1-5)"], [null, "When you ask"],
  ])("%s reads %s", (cron, words) => expect(whenWords(cron)).toBe(words));
  it("a cron that doesn't parse is shown as it is", () => expect(whenWords("nonsense")).toBe("Custom (nonsense)"));
});

describe("jobs", () => {
  it("none on: nothing", () => {
    expect(jobs(skills({ more: [base("a", "Form drop-off")] }), runner(true))).toEqual([]);
    expect(jobs(undefined, undefined)).toEqual([]);
  });
  it("the ones on, scheduled first, then the ones you ask for, in the list's order", () => {
    const s = skills({ yours: [
      item("1", "Build my dashboard", null), item("2", "Weekly check-up", "0 9 * * 1"), item("3", "Off one", "0 6 * * *", { on: false }),
      item("4", "Lead quality", null), item("5", "Landing page fixes", "0 6 * * *"),
    ] });
    expect(jobs(s, runner(true))).toEqual([
      { id: "2", name: "Weekly check-up", when: "Mondays, 09:00" },
      { id: "5", name: "Landing page fixes", when: "Daily, 06:00" },
      { id: "1", name: "Build my dashboard", when: "When you ask" },
      { id: "4", name: "Lead quality", when: "When you ask" },
    ]);
  });
  it("schedules that can't run say Paused, in orange; the ones you ask for don't change", () => {
    const s = skills({ yours: [item("1", "Weekly check-up", "0 9 * * 1"), item("2", "Build my dashboard", null)] });
    expect(jobs(s, runner(false))).toEqual([
      { id: "1", name: "Weekly check-up", when: "Paused", tone: "stop" },
      { id: "2", name: "Build my dashboard", when: "When you ask" },
    ]);
  });
  it("while the runner hasn't loaded, nothing says Paused", () =>
    expect(jobs(skills({ yours: [item("1", "Weekly check-up", "0 9 * * 1")] }), undefined)[0]!.when).toBe("Mondays, 09:00"));
});

describe("pickFromCron and cronFromPick", () => {
  it.each<[SchedulePick, number, string, string | null]>([
    ["ask", 1, "09:00", null], ["hourly", 1, "09:00", "0 * * * *"], ["daily", 1, "06:00", "0 6 * * *"],
    ["weekdays", 1, "09:00", "0 9 * * 1-5"], ["weekly", 1, "09:00", "0 9 * * 1"], ["weekly", 0, "17:00", "0 17 * * 0"],
  ])("%s on day %s at %s is %s, and back", (pick, day, time, cron) => {
    expect(cronFromPick(pick, day, time)).toBe(cron);
    expect(pickFromCron(cron)).toBe(pick);
    if (cron) expect(picksOf(cron)).toEqual({ pick, day: pick === "weekly" ? day : 1, time: pick === "hourly" ? "09:00" : time });
  });
  it("a cron the picks can't say is custom, and stays as it is", () => {
    for (const c of ["0 9-17 * * 1-5", "30 9 * * *", "0 9 * * 1,3", "0 */2 * * *", "15 * * * *"]) expect(pickFromCron(c)).toBe("custom");
    expect(cronFromPick("custom", 1, "09:00", " 0 9-17 * * 1-5 ")).toBe("0 9-17 * * 1-5");
    expect(picksOf("0 9-17 * * 1-5")).toEqual({ pick: "custom", day: 1, time: "09:00" });
  });
  it("defaults: Monday, 09:00", () => {
    expect(cronFromPick("weekly")).toBe("0 9 * * 1");
    expect(picksOf(null)).toEqual({ pick: "ask", day: 1, time: "09:00" });
  });
});

describe("needsMet and suggestions", () => {
  it("needs nothing, an ad account, or Search Console", () => {
    expect(needsMet(null, [])).toBe(true);
    expect(needsMet("an ad account", ["gsc"])).toBe(false);
    expect(needsMet("an ad account", ["meta"])).toBe(true);
    expect(needsMet("Search Console", ["gads"])).toBe(false);
    expect(needsMet("Search Console", ["gsc"])).toBe(true);
  });
  const s = skills({
    yours: [item("w", "Weekly check-up", "0 9 * * 1")],
    more: [base("ad", "Wasted ad spend", { needs: "an ad account" }), base("tr", "Traffic drop detective"), base("st", "Search titles", { needs: "Search Console" }), base("fd", "Form drop-off")],
  });
  it("up to two that are off, the curated ones first, skipping one whose tool isn't connected", () =>
    expect(suggestions(s, [])).toEqual(["fd", "tr"]));
  it("with Search Console connected, Search titles comes second", () => expect(suggestions(s, ["gsc"])).toEqual(["fd", "st"]));
  it("a built-in a teammate has on counts as off for you; a teammate's own skill doesn't", () => {
    const t = skills({ team: [team("fd2", "Form drop-off"), team("own", "Pricing watch", { origin: "member" })] });
    expect(suggestions(t, [])).toEqual(["fd2"]);
  });
  it("all on: none", () => expect(suggestions(skills({ yours: [item("fd", "Form drop-off", null)] }), [])).toEqual([]));
});

describe("catalog", () => {
  it("built-ins in our order whatever list they're in, then yours, then a teammate's own; each once", () => {
    const s = skills({
      yours: [item("lp", "Landing page fixes", null, { slug: "landing-page-fixes" }), item("m", "pricing-watch", null, { origin: "member", slug: "pricing-watch" })],
      team: [team("wc", "Weekly check-up", { slug: "weekly-check-up" }), team("o", "competitor-watch", { origin: "member", slug: "competitor-watch", author: { id: "x", name: "Olena" } })],
      more: [base("fd", "Form drop-off", { slug: "form-drop-off" })],
    });
    expect(catalog(s).map(x => [x.id, x.kind, x.on])).toEqual([
      ["wc", "skill", false], ["lp", "skill", true], ["fd", "skill", false], ["m", "skill", true], ["o", "team", false],
    ]);
  });
});

describe("skillSummary", () => {
  const tz = "Europe/Kyiv";
  it("off", () => expect(skillSummary({ on: false, schedule: null }, tz, true)).toEqual({ title: "Off", sub: "" }));
  it("when you ask", () => expect(skillSummary({ on: true, schedule: null }, tz, true)).toEqual({ title: "Runs when you ask", sub: "" }));
  it("on a schedule, with the next run in the project's time zone", () =>
    expect(skillSummary({ on: true, schedule: { cron: "0 9 * * 1", words: "", tz, next_run_at: "2026-11-30T07:00:00Z" } }, tz, true))
      .toEqual({ title: "Runs on Mondays at 09:00", sub: "Next on Monday, Nov 30, 09:00." }));
  it.each([["0 * * * *", "Runs every hour"], ["0 6 * * *", "Runs every day at 06:00"], ["0 9 * * 1-5", "Runs on weekdays at 09:00"], ["0 9-17 * * *", "Runs on a custom schedule"]])(
    "%s: %s", (cron, title) => expect(skillSummary({ on: true, schedule: { cron, words: "", tz, next_run_at: null } }, tz, true).title).toBe(title));
  it("a schedule that can't run: Paused", () =>
    expect(skillSummary({ on: true, schedule: { cron: "0 9 * * 1", words: "", tz, next_run_at: null } }, tz, false)).toEqual({ title: "Paused", sub: "", tone: "stop" }));
});

describe("nextOn", () => {
  it("weekday, month and day, time, in the zone", () => expect(nextOn("2026-11-28T15:00:00Z", "Europe/Kyiv")).toBe("Saturday, Nov 28, 17:00"));
  it("a zone the browser doesn't know falls back to UTC", () => expect(nextOn("2026-11-28T15:00:00Z", "Mars/Olympus")).toBe("Saturday, Nov 28, 15:00"));
});

describe("knowsValues", () => {
  const k = { goal: null, instructions: { body: "" }, mine: { body: "" }, memory: [] as unknown[] };
  it("nothing written", () => expect(knowsValues(k)).toEqual({ about: "Not written", answers: "Not written", memory: "Nothing yet" }));
  it("the goal first; instructions without a goal; memories counted", () => {
    expect(knowsValues({ ...k, goal: { body: "More demo requests" }, instructions: { body: "We sell" }, mine: { body: "Short" }, memory: [1] }))
      .toEqual({ about: "Goal: More demo requests", answers: "Written", memory: "1 saved" });
    expect(knowsValues({ ...k, instructions: { body: "We sell" }, memory: [1, 2] })).toEqual({ about: "Written", answers: "Not written", memory: "2 saved" });
  });
});

describe("agentLine", () => {
  it("not connected: that first", () => expect(agentLine(false, skills({ yours: [item("1", "A", null)] }))).toBe("Not connected to your agent yet"));
  it("connected: how many skills are on", () => {
    expect(agentLine(true, skills({}))).toBe("Connected, no skills on yet");
    expect(agentLine(true, skills({ yours: [item("1", "A", null), item("2", "B", null, { on: false })] }))).toBe("Connected, 1 skill on");
    expect(agentLine(true, skills({ yours: [item("1", "A", null), item("2", "B", null)] }))).toBe("Connected, 2 skills on");
    expect(agentLine(true, undefined)).toBe("Connected");
  });
});

describe("skillFormErrors", () => {
  const ok = { name: "friday-note", description: "On Fridays.", body: "Look at sales.", cron: null };
  it("a filled form has none", () => expect(skillFormErrors(ok)).toEqual({ name: "", description: "", body: "", cron: "" }));
  it("the name: given, and at most 64 characters (the server cuts the rest)", () => {
    expect(skillFormErrors({ ...ok, name: " " }).name).toBe("Give it a name.");
    expect(skillFormErrors({ ...ok, name: "x".repeat(64) }).name).toBe("");
    expect(skillFormErrors({ ...ok, name: "x".repeat(65) }).name).toBe("Keep the name to 64 characters.");
  });
  it("when to use it and the steps: given, and under their limits", () => {
    expect(skillFormErrors({ ...ok, description: "" }).description).toBe("Say when to use it: one line your agent reads to decide.");
    expect(skillFormErrors({ ...ok, description: "x".repeat(301) }).description).toBe("Keep \u201Cwhen to use it\u201D under 300 characters.");
    expect(skillFormErrors({ ...ok, body: "" }).body).toBe("Write the instructions: what your agent should do, step by step.");
    expect(skillFormErrors({ ...ok, body: "x".repeat(20_001) }).body).toBe("Keep the instructions under 20,000 characters.");
  });
  it("a Custom cron that doesn't parse, or none typed, blocks saving; a pick or When you ask doesn't", () => {
    expect(skillFormErrors({ ...ok, cron: "0 9-17 * * 1-5" }).cron).toBe("");
    expect(skillFormErrors({ ...ok, cron: "0 9 * * 1" }).cron).toBe("");
    expect(skillFormErrors({ ...ok, cron: "every day" }).cron).not.toBe("");
    expect(skillFormErrors({ ...ok, cron: "" }).cron).not.toBe("");
  });
});

describe("unsaved changes", () => {
  it("held while any editor has them, gone when each lets go", () => {
    expect(hasUnsaved()).toBe(false);
    const a = markUnsaved(), b = markUnsaved();
    a();
    expect(hasUnsaved()).toBe(true);
    a(); // letting go twice doesn't count twice
    expect(hasUnsaved()).toBe(true);
    b();
    expect(hasUnsaved()).toBe(false);
  });
});
