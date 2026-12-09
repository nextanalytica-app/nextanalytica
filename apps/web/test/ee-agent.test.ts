/**
 * The Agent window's door to ee/ (lib/ee-agent.ts), read as source text: the window asks the runner only through it,
 * where a schedule was the build without ee/ says the cloud's sentence, and only the Agent window's files read it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const all = (readdirSync(fileURLToPath(new URL("../src/", import.meta.url)), { recursive: true }) as string[])
  .filter(f => /\.(ts|tsx)$/.test(f)).map(f => f.split("\\").join("/"));
const READERS = /^screens\/windows\/Agent\.tsx$|^screens\/windows\/agent\//;

describe("the Agent window's door", () => {
  it("the Agent window asks the runner only through the door", () => {
    for (const f of ["screens/windows/Agent.tsx", "screens/windows/agent/Skill.tsx", "screens/windows/agent/Pages.tsx", "screens/windows/agent/parts.tsx", "lib/queries.ts", "screens/Setup.tsx"])
      expect(src(f), f).not.toMatch(/\/runner\b|(?<!eeAgent\.)useRunner\b|agent\/Schedules/);
  });
  it("where a schedule was, the window without ee/ says the cloud's sentence", () => {
    expect(src("screens/windows/agent/parts.tsx")).toContain('<Line title="Schedule" value={IN_CLOUD} /><CloudNote gives={cloudGives("scheduled_skills")} />');
    expect(src("screens/windows/Agent.tsx")).toContain('<WinHead title="Schedules" project={label(p)} back={BACK} /><CloudNote gives={cloudGives("scheduled_skills")} />');
    expect(src("screens/windows/agent/Skill.tsx")).toMatch(/scheduled \? <ScheduleRow[\s\S]*: <NoSchedule \/>/);
    expect(src("screens/windows/agent/Pages.tsx")).toMatch(/scheduled \? <ScheduleRow[\s\S]*: <NoSchedule \/>/);
    expect(src("screens/windows/Agent.tsx")).toMatch(/w === "agent\/schedules" \? \(Schedules \? <Schedules p=\{p\} go=\{go\} \/> : /);
  });
  it("only the Agent window's files read the door", () => {
    const readers = all.filter(f => /from\s*["'][^"']*\/ee-agent(?:\.ts)?["']/.test(src(f)));
    expect(readers.length).toBeGreaterThan(0);
    expect(readers.filter(f => !READERS.test(f))).toEqual([]);
  });
  it("Setup is in the entry chunk: it gets `scheduled` as a prop and reads neither the door nor the agent's parts", () => {
    expect(src("screens/Setup.tsx")).not.toMatch(/ee-agent|agent\/parts/);
  });
  it("Setup promises skills on a schedule only where `scheduled` says there are", () => {
    expect(src("screens/Setup.tsx")).toContain('scheduled ? "Skills on a schedule tell you in chat what they find" : "Skills tell you in chat what they find"');
  });
});
