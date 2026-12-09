/**
 * The worker's own job kinds and schedules, and where ee/'s go among them: each right after the core kind or schedule
 * it names, so a build with ee/ keeps the order it had.
 */
import { describe, expect, it } from "vitest";
import type { Schedule } from "@nextanalytica/db/jobs";
import type { WorkerJob, WorkerScheduledSkills } from "../src/ee.ts";
import { handlers, SCHEDULES, schedulesWith } from "../src/schedule.ts";

const job = (kind: string, after: string): WorkerJob => ({ kind, after, run: async () => kind });
const own = (jobs: WorkerJob[], schedules: (Schedule & { after: string })[] = []): WorkerScheduledSkills => ({ schedules, jobs: () => jobs });
const kinds = (s?: WorkerScheduledSkills) => Object.keys(handlers({ scheduledSkills: s } as never, {} as never, {} as never));

describe("the worker's own jobs, and ee/'s at their places", () => {
  it("without ee/ there is no job that fires or watches a run", () => {
    for (const k of ["fire_due", "watch_runs", "runner_changed"]) expect(kinds(), k).not.toContain(k);
    expect(SCHEDULES.map(s => s.kind)).not.toContain("fire_due");
    expect(SCHEDULES.map(s => s.kind)).not.toContain("watch_runs");
    expect(schedulesWith()).toBe(SCHEDULES);
  });
  it("a job of ee/'s comes right after the kind it names, and runs", async () => {
    const k = kinds(own([job("a_job", "tag_check"), job("b_job", "tag_check"), job("c_job", "usage")]));
    expect(k.slice(k.indexOf("tag_check"), k.indexOf("tag_check") + 3)).toEqual(["tag_check", "a_job", "b_job"]);
    expect(k[k.indexOf("usage") + 1]).toBe("c_job");
    expect(await (handlers({ scheduledSkills: own([job("a_job", "tag_check")]) } as never, {} as never, {} as never) as Record<string, (p: Record<string, unknown>, job: { id: string }) => Promise<unknown>>).a_job({}, { id: "x" })).toBe("a_job");
  });
  it("a schedule of ee/'s comes right after the one it names, without its place", () => {
    const s = schedulesWith([{ name: "x", kind: "x", everyMs: 1, after: "approval_notices" }, { name: "y", kind: "y", everyMs: 2, after: "approval_notices" }]);
    const i = s.findIndex(x => x.name === "approval_notices");
    expect(s.slice(i + 1, i + 4)).toEqual([{ name: "x", kind: "x", everyMs: 1 }, { name: "y", kind: "y", everyMs: 2 }, SCHEDULES[SCHEDULES.findIndex(x => x.name === "approval_notices") + 1]]);
  });
  it("a place that names nothing fails loudly", () => {
    expect(() => kinds(own([job("a_job", "no_such_kind")]))).toThrow('worker: no job kind "no_such_kind" for ee\'s to follow');
    expect(() => kinds(own([job("a_job", "constructor")]))).toThrow('worker: no job kind "constructor" for ee\'s to follow');
    expect(() => schedulesWith([{ name: "x", kind: "x", everyMs: 1, after: "no_such" }])).toThrow('worker: no schedule "no_such" for ee\'s to follow');
  });
  it("a job of ee/'s can't take a kind core defines", () =>
    expect(() => kinds(own([job("usage", "tag_check")]))).toThrow("ee/ job kind usage is core's"));
  it("a job of ee/'s can't take the kind of a job of the sources' either", () => {
    const sources = { adapters: {}, jobs: () => ({ src_job: async () => 1 }) };
    expect(() => handlers({ sources, scheduledSkills: own([job("src_job", "tag_check")]) } as never, {} as never, {} as never)).toThrow("ee/ job kind src_job is given twice");
  });
  it("two jobs of ee/'s can't share a kind", () =>
    expect(() => kinds(own([job("a_job", "tag_check"), job("a_job", "usage")]))).toThrow("ee/ job kind a_job is given twice"));
  it("a schedule of ee/'s can't take the name of a core one", () =>
    expect(() => schedulesWith([{ name: "usage", kind: "x", everyMs: 1, after: "approval_notices" }])).toThrow("ee/ schedule usage is core's"));
});
