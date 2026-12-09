import { describe, expect, it } from "vitest";
import { dashPrompt } from "../src/ideas.ts";
import { BUILTIN_SKILLS, builtinSkill, composeSkillMd, describeCron, nextRun, parseCron, parseSkillMd, skillName, slugOf } from "../src/skills.ts";

describe("built-in skills", () => {
  it("each one is a valid SKILL.md with a unique slug, and its schedule parses", () => {
    expect(new Set(BUILTIN_SKILLS.map(s => s.slug)).size).toBe(BUILTIN_SKILLS.length);
    for (const s of BUILTIN_SKILLS) {
      expect(parseSkillMd(composeSkillMd({ name: s.slug, description: s.description, body: s.body }))).toMatchObject({ name: s.slug, description: s.description });
      if (s.schedule) expect(() => parseCron(s.schedule!)).not.toThrow();
    }
    expect(BUILTIN_SKILLS.map(s => s.slug)).toEqual(["weekly-check-up", "wasted-ad-spend", "landing-page-fixes", "form-drop-off", "traffic-drop-detective", "search-titles", "dashboard"]);
  });

  it("the dashboard is checked before it's shown, never left as dashes, and both copies of it agree", () => {
    for (const text of [builtinSkill("dashboard")!.body, dashPrompt("example.com")]) {
      expect(text).toContain("Before you show me the page, look at it as I will see it");
      expect(text).toContain("never tell me a number the page doesn't show");
      expect(text).toContain("Never leave a block blank or with a dash alone");
      expect(text).toContain("it reads that JSON object as it is");
    }
  });

  it("wasted-ad-spend reads ads by ROAS, says orders and days, and says too early", () => {
    const s = builtinSkill("wasted-ad-spend")!;
    for (const w of ["ad_set", "ad", "orders", "too early", "days_with_spend", "utm_content"]) expect(s.body).toContain(w);
    // ROAS by ad is refused without attribution: the query it names carries it
    expect(s.body).toMatch(/attribution: \{ model: "last_click", window_days: 28 \}/);
    expect(s.version).toBeGreaterThan(1);
  });

  it("they report what they find; none of them writes tasks (A44)", () => {
    for (const s of BUILTIN_SKILLS) expect(s.body.toLowerCase()).not.toMatch(/\btasks?\b/);
  });
});

describe("SKILL.md", () => {
  it("reads the name, when to use it and the instructions", () => {
    const md = "---\nname: utm-cleanup\ndescription: \"Finds campaign links with broken UTM tags.\"\n---\nLook at paid visits.\nList bad links.\n";
    expect(parseSkillMd(md)).toEqual({ name: "utm-cleanup", description: "Finds campaign links with broken UTM tags.", body: "Look at paid visits.\nList bad links." });
  });

  it("says what is missing", () => {
    expect(() => parseSkillMd("Look at paid visits.")).toThrow(/starts with a --- block/);
    expect(() => parseSkillMd("---\nname: UTM Cleanup\ndescription: x\n---\nbody")).toThrow(/letters, numbers and dashes/);
    expect(() => parseSkillMd("---\nname: utm\n---\nbody")).toThrow(/when to use it/);
    expect(() => parseSkillMd("---\nname: utm\ndescription: x\n---\n")).toThrow(/Write the instructions/);
    expect(() => parseSkillMd(`---\nname: utm\ndescription: x\n---\n${"a".repeat(20_001)}`)).toThrow(/under 20,000/);
  });

  it("turns a typed name into a slug; a built-in keeps its own name", () => {
    expect(slugOf("  UTM cleanup!  ")).toBe("utm-cleanup");
    expect(skillName("utm-cleanup")).toBe("utm-cleanup");
    expect(skillName("weekly-check-up")).toBe("Weekly check-up");
  });
});

describe("schedules", () => {
  it("at most once an hour, with * for day of month and month", () => {
    expect(() => parseCron("*/5 * * * *")).toThrow(/at most once an hour/);
    expect(() => parseCron("0,30 * * * *")).toThrow(/at most once an hour/);
    expect(() => parseCron("0 6 1 * *")).toThrow(/Use \* for the day of month/);
    expect(() => parseCron("0 6 * *")).toThrow(/5 fields/);
    expect(() => parseCron("0 24 * * *")).toThrow(/hour should be/);
    expect(() => parseCron("0 6 * * 8")).toThrow(/day of week should be/);
    expect(() => parseCron("0 */2 * * 1-5")).not.toThrow();
  });

  it("reads back in words", () => {
    expect(describeCron("0 6 * * *")).toBe("Daily, 06:00");
    expect(describeCron("0 7 * * 1-5")).toBe("Weekdays, 07:00");
    expect(describeCron("0 9 * * 1")).toBe("Mondays, 09:00");
    expect(describeCron("0 9 * * 7")).toBe("Sundays, 09:00");
    expect(describeCron("0 * * * *")).toBe("Hourly");
    expect(describeCron("15 9,17 * * *")).toBe("Custom (15 9,17 * * *)");
  });

  it("finds the next run in the project's time zone", () => {
    // Monday 16 Nov 2026, 14:20 in Kyiv (UTC+2)
    const now = new Date("2026-11-16T12:20:00Z");
    expect(nextRun("0 6 * * *", "Europe/Kyiv", now).toISOString()).toBe("2026-11-17T04:00:00.000Z");
    expect(nextRun("0 9 * * 1", "Europe/Kyiv", now).toISOString()).toBe("2026-11-23T07:00:00.000Z");
    expect(nextRun("0 * * * *", "Europe/Kyiv", now).toISOString()).toBe("2026-11-16T13:00:00.000Z");
    expect(nextRun("0 7 * * 1-5", "America/New_York", new Date("2026-11-20T15:00:00Z")).toISOString()).toBe("2026-11-23T12:00:00.000Z"); // Friday → Monday
    expect(nextRun("0 6 * * *", "Asia/Kolkata", now).toISOString()).toBe("2026-11-17T00:30:00.000Z"); // a half-hour zone
  });

  it("keeps the local hour across a clock change", () => {
    // Europe moves its clocks back on 25 Oct 2026: 06:00 in Berlin is 04:00 UTC before, 05:00 UTC after
    expect(nextRun("0 6 * * *", "Europe/Berlin", new Date("2026-10-24T12:00:00Z")).toISOString()).toBe("2026-10-25T05:00:00.000Z");
    expect(nextRun("0 6 * * *", "Europe/Berlin", new Date("2026-10-23T12:00:00Z")).toISOString()).toBe("2026-10-24T04:00:00.000Z");
  });
});
