/**
 * The parts the Agent window's pages share: the way back, what's connected for a skill's needs, the skill calls, the
 * schedule row, and whether this build has schedules at all (the Allow schedules page and the runner come from ee/).
 */
import { useState } from "react";
import { cloudGives } from "@nextanalytica/core/cloud";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { nextRun } from "@nextanalytica/core/skills";
import { api, type Project, type RunnerState, type SkillBase, type SkillPage } from "../../../lib/api.ts";
import { BACK, cronError, cronFromPick, DAYS, HOURS, nextOn, PICKS, picksOf, type SchedulePick } from "../../../lib/agent-window.ts";
import { eeAgent } from "../../../lib/ee-agent.ts";
import { useSources } from "../../../lib/queries.ts";
import { CloudNote } from "../../../ui/cloud.tsx";
import { Line, Note, Pill, Select } from "../../../ui/win.tsx";

export type Go = (w?: string) => void;
export { BACK };

/** Whether skills can run on a schedule here: only with the Allow schedules page. */
export const scheduled = !!eeAgent.Schedules;
/** This member's runner, undefined while it loads or where there are no schedules; chosen once, so the hooks' order never changes. */
export const useMyRunner: (projectId: string) => RunnerState | undefined = eeAgent.useRunner ?? (() => undefined);
/** Where a schedule row would be, without schedules: where they are, what they give and the way there. */
export const NoSchedule = () => <><Line title="Schedule" value={IN_CLOUD} /><CloudNote gives={cloudGives("scheduled_skills")} /></>;

/** The tools a skill may need, as source kinds that are connected; undefined until the list loads (or if it can't). */
export function useConnectedKinds(p: Project): string[] | undefined {
  const s = useSources(p.id).data;
  return s?.sources.filter(x => x.connected && x.connected.status !== "error").map(x => x.kind);
}

/** Where to connect what a skill needs: Search Console has its page, an ad account is any of several. */
export const needsTo = (needs: string | null) => needs === "Search Console" ? "connections/tool:gsc" : "connections";

export const turnOn = (p: Project, id: string, on: boolean) => api<SkillPage>(`/projects/${p.id}/skills/${id}/on`, { method: "PUT", body: { on } });
export const COPIED = scheduled ? "Copied. It’s yours now, with your own schedule" : "Copied. It’s yours now";
/** A teammate's skill into yours: a built-in is switched on for you, one they wrote is copied. */
export const copySkill = (p: Project, t: Pick<SkillBase, "id" | "origin">) => t.origin === "builtin"
  ? turnOn(p, t.id, true)
  : api<SkillPage>(`/projects/${p.id}/skills/${t.id}/copy`, { method: "POST", body: {} });

/** A field's count under it, red past the limit. */
export const Count = ({ n, max }: { n: number; max: number }) =>
  <span className={`w-cnt${n > max ? " w-over" : ""}`}>{n.toLocaleString("en")} / {max.toLocaleString("en")}</span>;

/**
 * How a skill runs, one row: when you ask, or on a schedule (the day and the time only when they matter), or a cron of
 * its own (Custom), which opens the cron field under the row. `onChange` gets the cron, or null for When you ask; on
 * a skill's page it saves at once (`save`), and a Custom cron waits for its Save; on Write a skill it is the draft,
 * and a Custom cron is passed as typed ("" when empty) for the form to check.
 * Remount it (`key`) when the saved schedule changes.
 */
export function ScheduleRow({ value, tz, onChange, save, busy, disabled }: {
  value: string | null; tz: string; onChange: (cron: string | null) => void | Promise<unknown>; save?: boolean; busy?: boolean; disabled?: boolean;
}) {
  const start = picksOf(value);
  const [pick, setPick] = useState<SchedulePick>(start.pick);
  const [day, setDay] = useState(start.day), [time, setTime] = useState(start.time);
  const [cron, setCron] = useState(start.pick === "custom" ? value ?? "" : cronFromPick(start.pick, start.day, start.time) ?? "0 9 * * *");
  const apply = (p: SchedulePick, d: number, t: string) => {
    setPick(p); setDay(d); setTime(t);
    if (p === "custom") { if (!save) void onChange(cron.trim()); return; }
    const c = cronFromPick(p, d, t);
    if (c) setCron(c);
    void onChange(c);
  };
  const err = pick === "custom" ? cronError(cron) : "";
  let next = "";
  if (pick === "custom" && !err) try { next = nextOn(nextRun(cron, tz).toISOString(), tz); } catch { next = ""; }
  return <>
    <Line title="Schedule" end={<span className="w-picks">
      <Select label="How it runs" value={pick} options={PICKS} disabled={disabled || busy} onChange={v => apply(v, day, time)} />
      {pick === "weekly" && <Select label="Day" value={String(day)} options={DAYS} disabled={disabled || busy} onChange={v => apply(pick, Number(v), time)} />}
      {["daily", "weekdays", "weekly"].includes(pick) && <Select label="Time" value={time} options={HOURS.map(h => ({ value: h, label: h }))} disabled={disabled || busy} onChange={v => apply(pick, day, v)} />}
    </span>} />
    {pick === "custom" && <div className="w-hero">
      <input className="w-field w-mono w-wide" value={cron} spellCheck={false} autoComplete="off" aria-label="Cron" disabled={disabled}
        onChange={e => { setCron(e.target.value); if (!save) void onChange(e.target.value.trim()); }} />
      <Note>Minute, hour, day of month, month, day of week, in the project’s time zone. For example <code>0 6 * * 1-5</code> is weekdays at 06:00.</Note>
      {err ? <p className="w-err">{err}</p> : next && <Note>Next on {next}.</Note>}
      {save && <div className="w-acts"><Pill main onClick={() => onChange(cron.trim())} busy={busy} disabled={!!err || disabled || cron.trim() === value}>Save</Pill></div>}
    </div>}
  </>;
}
