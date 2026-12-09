/**
 * A skill's page (`agent/skill:<id>`, prototype `skill(k)`): one page, no tabs. Its name in the head (yours to rename
 * when you wrote it), Turned on with what it does now, the Schedule only when it's on, where it comes from, and its
 * text under Edit with a save bar. A teammate's own skill is read-only with Copy to my skills (prototype `skill(k)` for
 * a team skill, today's TeamStage). No run history yet: that comes with the runs' backend.
 */
import { useState } from "react";
import { api, label, type Project, type SkillPage as SkillPageT, type Skills, type TeamSkill } from "../../../lib/api.ts";
import { SKILL_LIMITS } from "@nextanalytica/core/skills";
import { needsMet, skillFormErrors, skillSummary } from "../../../lib/agent-window.ts";
import { Icon } from "../../../lib/icons.tsx";
import { useSkill, useSkillChange, useSkills } from "../../../lib/queries.ts";
import { toast } from "../../../ui/kit.tsx";
import { Fold, leaveBlocked, Line, Note, Pill, SaveBar, Section, State, Summary, Switch, useUnsaved, WinHead } from "../../../ui/win.tsx";
import { BACK, COPIED, copySkill, Count, needsTo, NoSchedule, ScheduleRow, scheduled, turnOn, useConnectedKinds, useMyRunner, type Go } from "./parts.tsx";

const LIMITS = SKILL_LIMITS;

export function SkillRoute({ p, id, go }: { p: Project; id: string; go: Go }) {
  const s = useSkills(p.id);
  if (!s.data) return <><WinHead title="Skill" project={label(p)} back={BACK} /><Note>{s.error ? s.error.message : "Loading"}</Note></>;
  const t = s.data.team.find(x => x.id === id && x.origin !== "builtin");
  return t ? <TeamPage p={p} t={t} skills={s.data} go={go} /> : <SkillPage p={p} id={id} skills={s.data} go={go} />;
}

function SkillPage({ p, id, skills, go }: { p: Project; id: string; skills: Skills; go: Go }) {
  const q = useSkill(p.id, id), x = q.data;
  const runner = useMyRunner(p.id), connected = useConnectedKinds(p);
  const meta = [...skills.yours, ...skills.more, ...skills.team].find(s => s.id === id);
  // a refused schedule or name puts the saved one back on screen: the row and the head start again from it
  const [schedTry, setSchedTry] = useState(0), [nameTry, setNameTry] = useState(0);
  // links that leave the page wait while the text has unsaved changes, as Back and Close do
  const leave = (to: string) => { if (!leaveBlocked()) go(to); };
  const name = meta?.name ?? x?.slug ?? "Skill";
  const turn = useSkillChange(p.id, (on: boolean) => turnOn(p, id, on), (_r, on) => toast(`${name} is ${on ? "on" : "off"}`));
  const sched = useSkillChange(p.id, (cron: string | null) => api<SkillPageT>(`/projects/${p.id}/skills/${id}/schedule`, { method: "PUT", body: { cron } }),
    (_r, cron) => toast(cron ? "Saved" : `${name} now runs only when you ask`));
  const edit = useSkillChange(p.id, (f: { name: string; description: string; instructions: string }) => api<SkillPageT>(`/projects/${p.id}/skills/${id}`, { method: "PATCH", body: f }),
    () => toast("Saved. Your agent uses it from the next question"));
  if (!x) return <><WinHead title={name} project={label(p)} back={BACK} /><Note>{q.error ? q.error.message : "Loading"}</Note></>;

  const description = meta?.description ?? "";
  // what it needs blocks turning it on, not a skill already on; unknown until the sources load
  const blocked = !x.on && !!connected && !needsMet(x.needs, connected);
  const runs = !runner || !!runner.runsOn;
  const sum = skillSummary(x, p.tz, runs);
  const copiedFrom = x.copied_from ? skills.team.find(t => t.id === x.copied_from)?.author?.name ?? "a teammate" : null;

  return <>
    <WinHead key={nameTry} title={name} project={label(p)} back={BACK}
      editable={x.editable ? { value: name, max: SKILL_LIMITS.name,
        onSave: v => edit.mutate({ name: v, description, instructions: x.body }, { onError: () => setNameTry(n => n + 1) }) } : undefined} />
    {blocked && <div className="w-hero"><State alarm title={`Needs ${x.needs}`} sub="Connect it first. Then you can turn this skill on.">
      <Pill onClick={() => leave(needsTo(x.needs))}>Connect</Pill>
    </State></div>}
    <Summary title={sum.title} tone={sum.tone}
      sub={sum.tone ? <>{runner?.me.allowed ? "Waiting for your Claude Code to be set up. " : "Waiting for you to allow schedules in Claude Code. "}
        <button className="w-inl" type="button" onClick={() => leave("agent/schedules")}>{runner?.me.allowed ? "Set it up" : "Allow schedules"}</button></> : sum.sub || undefined}
      right={<Switch on={x.on} label="Turned on" disabled={blocked || turn.isPending} onChange={v => turn.mutate(v)} />} />
    {x.on && <>
      <div className="w-hero">
        {scheduled ? <ScheduleRow key={`${x.schedule?.cron ?? "ask"}-${schedTry}`} value={x.schedule?.cron ?? null} tz={x.schedule?.tz ?? p.tz} save busy={sched.isPending}
          onChange={cron => sched.mutate(cron, { onError: () => setSchedTry(n => n + 1) })} /> : <NoSchedule />}
      </div>
      {x.schedule && runs && <Note>It runs by itself in your Claude Code. Your agent also uses it when you ask. <button className="w-inl" type="button" onClick={() => leave("agent/schedules")}>Schedules</button></Note>}
    </>}
    <Section label="Source" compact>
      {x.origin === "member" && copiedFrom ? <Line title="Copied from" value={copiedFrom} />
        : x.origin === "member" ? <Line title="Written by" value={x.author?.name && !x.editable ? x.author.name : "You"} />
        : <Line title="Made by" value="nextanalytica" />}
    </Section>
    {x.editable ? <EditFold key={`${description}\n${x.body}`} description={description} body={x.body} busy={edit.isPending}
      onSave={(d, b) => edit.mutateAsync({ name: x.slug, description: d, instructions: b })} />
      : <Fold title={<><span className="w-fi"><Icon n="doc" /></span>See how it works</>}>
        <Section label="When to use it"><p className="w-ro">{description}</p></Section>
        <Section label="Steps"><pre className="w-ro">{x.body}</pre></Section>
      </Fold>}
  </>;
}

/** Your own skill's text: when to use it and its steps; a change shows the save bar until it is saved or discarded. */
function EditFold({ description, body, busy, onSave }: { description: string; body: string; busy: boolean; onSave: (d: string, b: string) => Promise<unknown> }) {
  const [d, setD] = useState(description), [b, setB] = useState(body);
  const dirty = d !== description || b !== body;
  useUnsaved(dirty);
  const e = skillFormErrors({ name: "-", description: d, body: b, cron: null }), bad = e.description, badB = e.body;
  return <>
    <Fold title={<><span className="w-fi"><Icon n="doc" /></span>Edit what it does and when</>}>
      <Section label="When to use it">
        <input className="w-field w-wide" value={d} onChange={e => setD(e.target.value)} aria-label="Description" autoComplete="off" />
        <p className="w-note w-split"><span>Your agent picks the skill by this line.</span><Count n={d.length} max={LIMITS.description} /></p>
        {dirty && bad && <p className="w-err">{bad}</p>}
      </Section>
      <Section label="Steps">
        <textarea className="w-area" rows={10} value={b} onChange={e => setB(e.target.value)} aria-label="Instructions" />
        <p className="w-note w-split"><span /><Count n={b.length} max={LIMITS.body} /></p>
        {dirty && badB && <p className="w-err">{badB}</p>}
      </Section>
    </Fold>
    {dirty && <SaveBar busy={busy} onDiscard={() => { setD(description); setB(body); }}
      onSave={() => bad || badB ? toast(bad || badB) : onSave(d.trim(), b.trim())} />}
  </>;
}

/** A teammate's own skill: what it does, who uses it, and Copy to my skills (or Open your copy). */
function TeamPage({ p, t, skills, go }: { p: Project; t: TeamSkill; skills: Skills; go: Go }) {
  const q = useSkill(p.id, t.id);
  const copy = useSkillChange(p.id, () => copySkill(p, t), r => { toast(COPIED); go(`agent/skill:${r.id}`); });
  const mine = skills.yours.find(y => y.copied_from === t.id);
  return <>
    <WinHead title={t.name} project={label(p)} back={BACK} />
    <p className="w-intro">{t.author?.name ?? "A teammate"}’s skill.</p>
    <div className="w-hero"><div className="w-acts">
      {t.copied && mine ? <Pill onClick={() => go(`agent/skill:${mine.id}`)}>Open your copy</Pill>
        : <Pill main onClick={() => copy.mutateAsync(undefined)} busy={copy.isPending}>Copy to my skills</Pill>}
    </div></div>
    <Section label="When to use it"><p className="w-ro">{t.description}</p></Section>
    <Section label="Steps">{q.data ? <pre className="w-ro">{q.data.body}</pre> : <Note>{q.error ? q.error.message : "Loading"}</Note>}</Section>
    {t.used_by.length > 0 && <Section label="Who uses it" compact>{t.used_by.map(u => <Line key={u.id} title={u.name} value={u.schedule} />)}</Section>}
  </>;
}
