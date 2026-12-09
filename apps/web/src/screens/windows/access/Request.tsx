/**
 * A request (`access/request:<id>`, prototype "Refund request"): who wants what and why it asks, Allow (15 minutes
 * for that rule) and Refuse (no at once, the agent goes on), what the answer does, its details. Freeze this agent stays
 * as a quiet red word under them, behind a confirm page. And All requests (`access/requests`).
 */
import { api, label, type Project } from "../../../lib/api.ts";
import { asks, by, hm, owner, requestLead, requestTitle, when } from "../../../lib/access-window.ts";
import { useRefuse } from "../../../lib/queries.ts";
import type { SecurityView } from "../../../lib/security.ts";
import { toast } from "../../../ui/kit.tsx";
import { Danger, Line, Note, Pill, Section, WinHead } from "../../../ui/win.tsx";
import { AskRow, BACK, useAgentCall, type Go } from "./parts.tsx";

export function RequestPage({ p, id, sec, error, go }: { p: Project; id: string; sec?: SecurityView; error?: string; go: Go }) {
  const a = sec?.approvals.find(x => x.id === id);
  const who = a ? owner(a.member) : "";
  const allow = useAgentCall(p.id, (_who: string) => api<{ until: string }>(`/approvals/${id}/allow`, { method: "POST", body: {} }),
    (r, name) => { toast(`${name}’s agent may go on until ${hm(r.until)}`); go("access"); });
  const refuse = useRefuse(p.id, () => { toast(`Refused. ${who}’s agent is told no`); go("access"); });
  if (!a) return <>
    <WinHead title="Request" project={label(p)} back={BACK} />
    <Note>{sec ? "This request is answered, or it lapsed." : error ?? "Loading"}</Note>
  </>;
  const now = new Date();
  return <>
    <WinHead title={requestTitle(a)} project={label(p)} back={BACK} />
    <p className="w-lead">{requestLead(a)}</p>
    {a.canAnswer ? <>
      <div className="w-hero"><div className="w-acts">
        <Pill onClick={() => allow.mutate(who)} busy={allow.isPending} disabled={refuse.isPending}>Allow</Pill>
        <Pill onClick={() => refuse.mutate(a.id)} busy={refuse.isPending} disabled={allow.isPending}>Refuse</Pill>
      </div></div>
      <Note>Allowing it also lets this agent do the same for 15 minutes. If nobody answers by {by(a.expiresAt, now)}, it doesn’t happen.</Note>
      <Danger text="Freeze this agent" line="It stops on every project until someone looks." onClick={() => go(`access/confirm:freeze:${a.id}`)} />
    </> : <Note>An owner or admin of the project answers it. If nobody answers by {by(a.expiresAt, now)}, it doesn’t happen.</Note>}
    <Section label="Details" compact>
      <Line title="Agent" value={`${who}’s${a.client ? `, in ${a.client}` : ""}`} />
      <Line title="Asked" value={when(a.askedAt, now)} />
      <Line title="Answer by" value={by(a.expiresAt, now)} />
    </Section>
    <Note><button className="w-inl" type="button" onClick={() => go("access/rules")}>Why agents ask first</button></Note>
  </>;
}

/** Every request and stopped agent, when there are more than three. */
export function AllRequests({ p, sec, error, go }: { p: Project; sec?: SecurityView; error?: string; go: Go }) {
  const list = asks(sec, new Date(), Infinity);
  return <>
    <WinHead title="All requests" project={label(p)} back={BACK} />
    {!sec ? <Note>{error ?? "Loading"}</Note>
      : list.length ? <div className="w-hero">{list.map(a => <AskRow key={a.id} a={a} go={go} />)}</div>
      : <p className="w-empty">Nothing waits for a yes.</p>}
  </>;
}
