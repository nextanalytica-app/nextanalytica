/**
 * The Agent window (`?w=agent…`, prototype `W2.Agent`): whether your agent is connected and one button to connect it,
 * the goal, what your agent does for you (each skill that's on, one line: its name and when), two worth turning on,
 * then what it knows as quiet rows, and your weekly email's switch. Its pages: Connect Claude, About the business, How
 * it answers you, Memory, All skills, Add your own, Write a skill and a skill's page (agent/*.tsx), and Allow
 * schedules, a page that comes from ee/ and is absent without it. Replaces the Skills, Runner and Project knowledge
 * windows.
 */
import { cloudGives } from "@nextanalytica/core/cloud";
import { label, type Project, type SkillBase } from "../../lib/api.ts";
import { catalog, jobs, knowsValues, suggestions, weeklyEmailWords } from "../../lib/agent-window.ts";
import { eeAgent } from "../../lib/ee-agent.ts";
import { useKnowledge, useSkillChange, useSkills, useWeeklyEmail, useWeeklyEmailChange } from "../../lib/queries.ts";
import { toast } from "../../ui/kit.tsx";
import { CloudNote } from "../../ui/cloud.tsx";
import { Card, Line, Note, Pill, Section, State, Win, WinHead } from "../../ui/win.tsx";
import { About, Answers, Memory } from "./agent/Knows.tsx";
import { AddOwn, AllSkills, ConnectClaude, WriteSkill } from "./agent/Pages.tsx";
import { SkillRoute } from "./agent/Skill.tsx";
import { BACK, turnOn, useConnectedKinds, useMyRunner, type Go } from "./agent/parts.tsx";

const { Schedules } = eeAgent;

export function Agent({ p, w, go }: { p: Project; w: string; go: Go }) {
  const page = w === "agent/connect" ? <ConnectClaude p={p} />
    : w === "agent/about" ? <About p={p} go={go} />
    : w === "agent/answers" ? <Answers p={p} />
    : w === "agent/memory" ? <Memory p={p} />
    : w === "agent/skills" ? <AllSkills p={p} go={go} />
    : w === "agent/add" ? <AddOwn p={p} go={go} />
    : w === "agent/write" ? <WriteSkill p={p} go={go} />
    : w === "agent/schedules" ? (Schedules ? <Schedules p={p} go={go} /> : <NoSchedules p={p} />)
    : w.startsWith("agent/skill:") ? <SkillRoute key={w} p={p} id={w.slice(12)} go={go} />
    : <Main p={p} go={go} />;
  return <Win>{page}</Win>;
}

function Main({ p, go }: { p: Project; go: Go }) {
  const s = useSkills(p.id), runner = useMyRunner(p.id), k = useKnowledge(p.id).data, connected = useConnectedKinds(p);
  const on = useSkillChange(p.id, (x: SkillBase) => turnOn(p, x.id, true), (_r, x) => toast(`${x.name} is on`));
  const list = jobs(s.data, runner);
  const all = catalog(s.data);
  const worth = suggestions(s.data, connected ?? []).map(id => all.find(x => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
  const kv = k && knowsValues(k);
  const linked = p.setup.agentConnected;

  return <>
    <WinHead title="Agent" project={label(p)} />
    {linked ? <State plain title="Your agent is connected" />
      : <State wait title="Not connected to your agent yet" sub="Connect Claude once. Then ask it anything about your site, in your own words.">
        <Pill main onClick={() => go("agent/connect")}>Connect Claude</Pill>
      </State>}

    {k && (k.goal
      ? <Card title={`Goal: ${k.goal.body}`} line="Your agent measures everything against it."><Pill onClick={() => go("agent/about")}>Change</Pill></Card>
      : <Card title="What is this site for?" line="One goal, like “More demo requests”. Your agent measures everything against it.">
        <Pill main={linked} onClick={() => go("agent/about")}>Set a goal</Pill>
      </Card>)}

    <Section label="What your agent does for you" action={{ text: "+ Add your own", onClick: () => go("agent/add") }}>
      {!s.data ? <Note>{s.error ? s.error.message : "Loading"}</Note>
        : list.length ? <div className="w-jobs">{list.map(j =>
          <button key={j.id} type="button" className="w-job" onClick={() => go(`agent/skill:${j.id}`)}>
            <span className="w-job-h"><span>{j.name}</span><span className={`w-job-m${j.tone ? " w-stop" : ""}`}>{j.when}</span></span>
          </button>)}</div>
        : <p className="w-empty">Nothing yet. Turn one on below.</p>}
      {worth.length > 0 && <section className="w-sec w-subsec">
        <h2 className="w-lbl"><span>Worth turning on</span></h2>
        {worth.map(x => <div className="w-row" key={x.id}>
          <button type="button" className="w-tx w-cat" onClick={() => go(`agent/skill:${x.id}`)}>{x.name}</button>
          <Pill onClick={() => on.mutateAsync(x)} busy={on.isPending && on.variables?.id === x.id} label={`Turn on ${x.name}`}>Turn on</Pill>
        </div>)}
      </section>}
      {all.length > 0 && <Note><button className="w-inl" type="button" onClick={() => go("agent/skills")}>See all {all.length} skills</button></Note>}
    </Section>

    <Section label="What it knows" compact>
      <Line title="About the business" value={kv?.about} onClick={() => go("agent/about")} />
      <Line title="How it answers you" value={kv?.answers} onClick={() => go("agent/answers")} />
      <Line title="Memory" value={kv?.memory} onClick={() => go("agent/memory")} />
    </Section>

    <WeeklyEmail p={p} />
  </>;
}

/** The Allow schedules page's address without schedules: where they are. */
function NoSchedules({ p }: { p: Project }) {
  return <><WinHead title="Schedules" project={label(p)} back={BACK} /><CloudNote gives={cloudGives("scheduled_skills")} /></>;
}

/** The weekly email: last week's numbers by email each Monday, for whoever on the team doesn't ask an agent. Yours only. */
function WeeklyEmail({ p }: { p: Project }) {
  const s = useWeeklyEmail(p.id).data;
  const change = useWeeklyEmailChange(p.id, x => toast(x.on ? "The weekly email is on" : "The weekly email is off"));
  if (!s) return null;
  const w = weeklyEmailWords(s);
  return <Section label="Weekly email" compact>
    <Line title="Last week's numbers, to you" value={w.value}
      end={<Pill onClick={() => change.mutateAsync({ on: !s.on })} busy={change.isPending && change.variables?.on !== undefined}>{w.toggle}</Pill>} />
    {w.other && <Line title="Language" end={<Pill onClick={() => change.mutateAsync({ lang: w.other!.lang })} busy={change.isPending && !!change.variables?.lang}>{w.other.label}</Pill>} />}
  </Section>;
}
