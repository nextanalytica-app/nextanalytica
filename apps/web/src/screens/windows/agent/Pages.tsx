/**
 * The Agent window's skill and connection pages: Connect Claude (`agent/connect`), All skills (`agent/skills`), Add
 * your own (`agent/add`, only Write one here until pasting a SKILL.md and GitHub folders have a backend) and Write a
 * skill (`agent/write`).
 */
import { useState } from "react";
import { api, label, type Project, type SkillPage } from "../../../lib/api.ts";
import { SKILL_LIMITS } from "@nextanalytica/core/skills";
import { catalog, needsMet, skillFormErrors, type CatalogItem } from "../../../lib/agent-window.ts";
import { useInstall, useSkillChange, useSkills } from "../../../lib/queries.ts";
import { toast } from "../../../ui/kit.tsx";
import { Intro, Line, Note, Pill, Section, Switch, useUnsaved, WinHead } from "../../../ui/win.tsx";
import { copyText } from "../site/clip.ts";
import { BACK, COPIED, copySkill, Count, NoSchedule, ScheduleRow, scheduled, turnOn, useConnectedKinds, type Go } from "./parts.tsx";

export function ConnectClaude({ p }: { p: Project }) {
  const MCP_URL = useInstall().mcp;
  return <>
    <WinHead title="Connect Claude" project={label(p)} back={BACK} />
    <Intro>Once, in the Claude app on your computer or at claude.ai.</Intro>
    <Section label="Copy this address">
      <div className="w-cmd"><code>{MCP_URL}</code><Pill onClick={() => copyText(MCP_URL)} done="Copied">Copy</Pill></div>
    </Section>
    <Section label="Add it in Claude">
      <ol className="w-steps">
        <li>Open <b>Settings</b>, then <b>Connectors</b>.</li>
        <li>Click <b>Add custom connector</b>.</li>
        <li>Name it <b>nextanalytica</b>, paste the address and click <b>Add</b>.</li>
        <li>Click <b>Connect</b> and sign in here once more.</li>
      </ol>
    </Section>
    <Section label="Then ask it something"><div className="w-found">“How many people visited my site this week?”</div></Section>
    <Note>Use Claude Code, Cursor or another app? <a className="w-inl" href="/docs/model-context-protocol" target="_blank" rel="noreferrer">Guides for each</a>.</Note>
  </>;
}

/** What a catalog row says under the name: what it's for, what it needs, or whose it is. */
const lineOf = (x: CatalogItem, met: boolean) => {
  if (!met) return `Needs ${x.needs}`;
  if (x.kind !== "team") return x.description;
  const d = x.description.trim();
  return `${d}${/[.!?]$/.test(d) || !d ? "" : "."} From ${x.author?.name ?? "a teammate"}`.trim();
};

/** Every skill, each turning on in its row; the name opens it. A teammate's own skill is copied, not switched. */
export function AllSkills({ p, go }: { p: Project; go: Go }) {
  const s = useSkills(p.id), connected = useConnectedKinds(p);
  const turn = useSkillChange(p.id, (a: { id: string; name: string; on: boolean }) => turnOn(p, a.id, a.on), (_r, a) => toast(`${a.name} is ${a.on ? "on" : "off"}`));
  const copy = useSkillChange(p.id, (x: CatalogItem) => copySkill(p, x), r => { toast(COPIED); go(`agent/skill:${r.id}`); });
  const items = catalog(s.data);
  return <>
    <WinHead title="All skills" project={label(p)} back={BACK} />
    {!s.data ? <Note>{s.error ? s.error.message : "Loading"}</Note> : <div className="w-hero">
      {items.map(x => {
        const met = x.on || !connected || needsMet(x.needs, connected);
        return <div className="w-row" key={x.id}>
          <button type="button" className="w-tx w-cat" onClick={() => go(`agent/skill:${x.id}`)}>{x.name}<small>{lineOf(x, met)}</small></button>
          {x.kind === "team"
            ? x.copied ? <span className="w-val">You have it</span>
              : <Pill onClick={() => copy.mutateAsync(x)} busy={copy.isPending && copy.variables?.id === x.id} label={`Copy ${x.name}`}>Copy</Pill>
            : <Switch on={x.on} label={x.name} disabled={!met || turn.isPending} onChange={on => turn.mutate({ id: x.id, name: x.name, on })} />}
        </div>;
      })}
    </div>}
  </>;
}

export function AddOwn({ p, go }: { p: Project; go: Go }) {
  return <>
    <WinHead title="Add your own" project={label(p)} back={BACK} />
    <div className="w-hero"><Line title="Write one here" value="In plain words" onClick={() => go("agent/write")} /></div>
  </>;
}

/** Write a skill: its name in the head, how it runs, when to use it and its steps. It is on for you once saved. */
export function WriteSkill({ p, go }: { p: Project; go: Go }) {
  const [name, setName] = useState(""), [desc, setDesc] = useState(""), [body, setBody] = useState("");
  const [cron, setCron] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const create = useSkillChange(p.id, async () => {
    const r = await api<SkillPage>(`/projects/${p.id}/skills`, { method: "POST", body: { name, description: desc.trim(), instructions: body.trim() } });
    // the skill is saved and on; a schedule that fails leaves it to run when you ask, and the toast says why
    if (cron) await api<SkillPage>(`/projects/${p.id}/skills/${r.id}/schedule`, { method: "PUT", body: { cron } }).catch((e: Error) => toast(e.message));
    return r;
  }, r => { toast(`${r.slug} is added and on`); go(`agent/skill:${r.id}`); });
  // the Custom cron shows its own error under its field; it blocks Save too, so the skill never saves with a schedule that fails
  const err = skillFormErrors({ name, description: desc, body, cron }), errName = err.name, errDesc = err.description, errBody = err.body;
  const save = () => { setTried(true); if (errName || errDesc || errBody || err.cron) return; return create.mutateAsync(undefined); };
  const dirty = !!(name || desc || body || cron !== null);
  useUnsaved(dirty);
  // Discard empties all four fields (the schedule row remounts on `fresh`) and so lets Back and Close leave again
  const [fresh, setFresh] = useState(0);
  const discard = () => { setName(""); setDesc(""); setBody(""); setCron(null); setTried(false); setFresh(n => n + 1); };
  return <>
    <WinHead title="" project={label(p)} back={{ label: "Add your own", to: "agent/add" }}
      editable={{ value: name, onSave: setName, max: SKILL_LIMITS.name, placeholder: "Name it, like “Friday sales note”" }} />
    {tried && errName && <p className="w-err">{errName}</p>}
    <div className="w-hero">{scheduled ? <ScheduleRow key={fresh} value={null} tz={p.tz} onChange={setCron} /> : <NoSchedule />}</div>
    <Section label="When to use it">
      <input className="w-field w-wide" value={desc} onChange={e => setDesc(e.target.value)} aria-label="Description" autoComplete="off"
        placeholder="Like “Use on Fridays, or when someone asks how sales went”" />
      <p className="w-note w-split"><span>Your agent picks the skill by this line.</span><Count n={desc.length} max={300} /></p>
      {tried && errDesc && <p className="w-err">{errDesc}</p>}
    </Section>
    <Section label="Steps">
      <textarea className="w-area" rows={8} value={body} onChange={e => setBody(e.target.value)} aria-label="Instructions"
        placeholder="Look at this week’s sales and where they came from. Compare them with last week, same weekdays. Send me three lines: the total, what changed and why." />
      <p className="w-note w-split"><span /><Count n={body.length} max={20_000} /></p>
      {tried && errBody && <p className="w-err">{errBody}</p>}
      <div className="w-acts"><Pill main onClick={save} busy={create.isPending} disabled={!!err.cron}>Save</Pill>{dirty && <Pill onClick={discard} disabled={create.isPending}>Discard</Pill>}</div>
    </Section>
  </>;
}
