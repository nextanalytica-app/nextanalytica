/**
 * What it knows: About the business (`agent/about`: the goal, which any member sets, and the team's instructions,
 * which owners and admins write), How it answers you (`agent/answers`: your own instructions) and Memory
 * (`agent/memory`: anyone adds, owners and admins forget). Your agent reads all of it with every question.
 */
import { useState } from "react";
import { api, label, type Knowledge, type Project } from "../../../lib/api.ts";
import { useKnowledge, useKnowledgeChange, useSetGoal } from "../../../lib/queries.ts";
import { day } from "../../../lib/zones.ts";
import { toast } from "../../../ui/kit.tsx";
import { IconBtn, Intro, Note, Pill, Section, useUnsaved, WinHead } from "../../../ui/win.tsx";
import { BACK, Count, type Go } from "./parts.tsx";

const SAVED = "Saved. Your agent uses it from the next question";

/** The knowledge, or the page's head with Loading (or what went wrong). */
function useK(p: Project, title: string) {
  const q = useKnowledge(p.id);
  const wait = !q.data ? <><WinHead title={title} project={label(p)} back={BACK} /><Note>{q.error ? q.error.message : "Loading"}</Note></> : null;
  return { k: q.data, wait };
}

export function About({ p, go }: { p: Project; go: Go }) {
  const { k, wait } = useK(p, "About the business");
  return wait ?? <AboutForm p={p} k={k!} go={go} />;
}

function AboutForm({ p, k, go }: { p: Project; k: Knowledge; go: Go }) {
  const [goal, setGoal] = useState(k.goal?.body ?? ""), [biz, setBiz] = useState(k.instructions.body);
  const saveGoal = useSetGoal(p.id);
  const saveBiz = useKnowledgeChange(p.id, (body: string) => api<Knowledge>(`/projects/${p.id}/instructions`, { method: "PUT", body: { body } }));
  const goalChanged = goal.trim() !== (k.goal?.body ?? ""), bizChanged = k.instructions.editable && biz !== k.instructions.body;
  useUnsaved(goalChanged || bizChanged);
  const save = async () => {
    const g = goal.trim();
    if (g.length > k.limits.goal) return toast(`Keep the goal under ${k.limits.goal} characters.`);
    // the goal keeps its date (`by`), which the agent may have set
    if (goalChanged) await saveGoal.mutateAsync({ body: g, by: k.goal?.by ?? null });
    if (bizChanged) await saveBiz.mutateAsync(biz);
    toast(goalChanged && g ? "Goal saved" : SAVED);
    go("agent");
  };
  return <>
    <WinHead title="About the business" project={label(p)} back={BACK} />
    <Section label="Goal">
      <input className="w-field w-wide" value={goal} onChange={e => setGoal(e.target.value)} placeholder="Like “More demo requests”" aria-label="Goal"
        autoComplete="off" />
      <p className="w-note w-split"><span>Your agent measures everything against it.</span><Count n={goal.length} max={k.limits.goal} /></p>
    </Section>
    <Section label="The business">
      {k.instructions.editable ? <>
        <p className="w-note w-above">What do you sell, and to whom? What counts as a success?</p>
        <textarea className="w-area" rows={6} value={biz} onChange={e => setBiz(e.target.value)} aria-label="The business"
          placeholder="We sell B2B software to small agencies. A success is a demo request. Spring is our busy season." />
        <p className="w-note w-split"><span>Everyone on the project sees it.</span><Count n={biz.length} max={k.limits.instructions} /></p>
      </> : <>
        <p className="w-ro">{k.instructions.body || "Not written yet."}</p>
        <Note>Owners and admins write this.</Note>
      </>}
    </Section>
    <div className="w-acts"><Pill main onClick={save} busy={saveGoal.isPending || saveBiz.isPending}>Save</Pill></div>
  </>;
}

export function Answers({ p }: { p: Project }) {
  const { k, wait } = useK(p, "How it answers you");
  return wait ?? <AnswersForm p={p} k={k!} />;
}

function AnswersForm({ p, k }: { p: Project; k: Knowledge }) {
  const [text, setText] = useState(k.mine.body);
  useUnsaved(text !== k.mine.body);
  const save = useKnowledgeChange(p.id, (body: string) => api<Knowledge>(`/projects/${p.id}/instructions/mine`, { method: "PUT", body: { body } }), () => toast(SAVED));
  return <>
    <WinHead title="How it answers you" project={label(p)} back={BACK} />
    <Intro>Only you see this.</Intro>
    <div className="w-hero">
      <textarea className="w-area" rows={6} value={text} onChange={e => setText(e.target.value)} aria-label="How it answers you"
        placeholder="Answer in Ukrainian. Keep it to five lines. Lead with what changed." />
      <p className="w-note w-split"><span /><Count n={text.length} max={k.limits.mine} /></p>
    </div>
    <div className="w-acts"><Pill main onClick={() => save.mutateAsync(text)} busy={save.isPending}>Save</Pill></div>
  </>;
}

const GROUPS: [Knowledge["memory"][number]["grp"], string][] = [["business", "About the business"], ["decisions", "Decisions"], ["results", "What worked"]];
/** A note's start, so each Forget button says which note it forgets. */
const clip = (s: string) => (s.length > 40 ? `${s.slice(0, 40).trimEnd()}…` : s);

export function Memory({ p }: { p: Project }) {
  const q = useKnowledge(p.id), k = q.data;
  const [note, setNote] = useState("");
  const add = useKnowledgeChange(p.id, (body: string) => api<Knowledge>(`/projects/${p.id}/memory`, { method: "POST", body: { body } }), () => { setNote(""); toast("Your agent will remember it"); });
  const forget = useKnowledgeChange(p.id, (id: string) => api<Knowledge>(`/projects/${p.id}/memory/${id}`, { method: "DELETE" }), () => toast("Forgotten"));
  const groups = k ? GROUPS.map(([g, name]) => [name, k.memory.filter(m => m.grp === g)] as const).filter(([, list]) => list.length) : [];
  return <>
    <WinHead title="Memory" project={label(p)} back={BACK} />
    <Intro>Your agent writes here what it learns. Everyone sees it.</Intro>
    {!k ? <Note>{q.error ? q.error.message : "Loading"}</Note> : <>
      <form className="w-hero" onSubmit={e => { e.preventDefault(); if (note.trim()) add.mutate(note.trim()); }}>
        <div className="w-bar w-flush">
          <input className="w-field" value={note} onChange={e => setNote(e.target.value)} placeholder="Something to remember, like “We close on Fridays”"
            aria-label="Something to remember" maxLength={k.limits.memory} autoComplete="off" />
          <Pill main onClick={() => { if (note.trim()) return add.mutateAsync(note.trim()); }} busy={add.isPending} disabled={!note.trim()}>Save</Pill>
        </div>
      </form>
      {groups.length ? groups.map(([name, list]) => <Section key={name} label={name}>
        {list.map(m => <div className="w-row" key={m.id}>
          <span className="w-tx w-wrap">{m.body}<small>{m.from}, {day(m.at)}</small></span>
          {k.canForget && <IconBtn icon="x" label={`Forget ${clip(m.body)}`} disabled={forget.isPending} onClick={() => forget.mutate(m.id)} />}
        </div>)}
      </Section>) : <Section label="Saved"><p className="w-empty">Nothing yet.</p></Section>}
    </>}
  </>;
}
