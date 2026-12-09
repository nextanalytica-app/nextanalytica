/**
 * What we stop (`access/rules`, prototype "What we stop"): the rules that stop an agent, each with its Off / Note it /
 * Stop it menu for owners and admins (its state as text for the rest), the two that always hold, and the agents
 * someone already looked at (today's "Looked at").
 */
import { api, label, type Project } from "../../../lib/api.ts";
import { incidentTitle, ruleLists } from "../../../lib/access-window.ts";
import { incidentCard, STATE_LABEL, STATES, type SecurityRule, type SecurityView } from "../../../lib/security.ts";
import { toast } from "../../../ui/kit.tsx";
import { Intro, Line, Note, Section, Select, WinHead } from "../../../ui/win.tsx";
import { BACK, useAgentCall, type Go } from "./parts.tsx";
import type { RuleState } from "@nextanalytica/core/steering";

export function Rules({ p, sec, error, go }: { p: Project; sec?: SecurityView; error?: string; go: Go }) {
  const set = useAgentCall(p.id, (a: { r: SecurityRule; state: RuleState; plain: string }) =>
    api(`/projects/${p.id}/steering-rules/${a.r.rule}`, { method: "PUT", body: { state: a.state } }),
  (_r, a) => toast(`${a.plain}: ${STATE_LABEL[a.state]}`));
  const lists = sec && ruleLists(sec.rules);
  const looked = sec?.incidents.filter(i => i.closedAt) ?? [];
  return <>
    <WinHead title="What we stop" project={label(p)} back={BACK} />
    <Intro>It works by itself for every agent here. When we stop one, you decide in Access.</Intro>
    {!sec || !lists ? <Note>{error ?? "Loading"}</Note> : <>
      <Section label="We stop an agent that">
        {lists.stop.map(({ r, plain }) => <div className="w-row" key={r.rule}>
          <span className="w-tx w-wrap">{plain}</span>
          {sec.canManage
            ? <Select value={r.state} label={`${plain}: what to do`} disabled={set.isPending && set.variables?.r.rule === r.rule}
                options={STATES.map(s => ({ value: s, label: STATE_LABEL[s] }))} onChange={state => set.mutate({ r, state, plain })} />
            : <span className="w-val">{STATE_LABEL[r.state]}</span>}
        </div>)}
      </Section>
      {sec.canManage && <Note>Note it: kept in the record, the agent goes on. Stop it: the agent is refused and told why.</Note>}
      <Section label="Always">
        {lists.always.map(({ r, plain }) => <Line key={r.rule} title={plain} />)}
      </Section>
      <Note>A new rule only notes what it sees for its first 7 days, then starts stopping.</Note>
      {looked.length > 0 && <Section label="Looked at">
        {looked.map(i => <Line key={i.id} title={incidentTitle(i)} value={incidentCard(i).status === "Revoked" ? "Disconnected" : "Let go on"} onClick={() => go(`access/incident:${i.id}`)} />)}
      </Section>}
    </>}
  </>;
}
