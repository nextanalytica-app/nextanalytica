/**
 * A stopped agent (`access/incident:<id>`, prototype "Olena’s agent"): when we stopped it and what it did, Let it
 * continue (release) and Disconnect it (revoke, behind a confirm page), Let it go on for 15 minutes, then its last
 * calls in plain words. Your own agent's release asks first, on a confirm page. A closed one says how it ended.
 */
import { api, label, type Project } from "../../../lib/api.ts";
import { callRows, incidentLead, ownNote, owner, when } from "../../../lib/access-window.ts";
import { actionBody, incidentCard, type SecurityIncident, type SecurityView } from "../../../lib/security.ts";
import { toast } from "../../../ui/kit.tsx";
import { Line, Note, Pill, Section, WinHead } from "../../../ui/win.tsx";
import { BACK, useAgentCall, type Go } from "./parts.tsx";

/** Lets an agent go on, for good or for 15 minutes; your own goes through its confirm page first. */
export function useRelease(p: Project, go: Go) {
  return useAgentCall(p.id, (a: { i: SecurityIncident; action: "release" | "release15" }) =>
    api(`/incidents/${a.i.id}/release`, { method: "POST", body: actionBody(a.i, a.action) }),
  (_r, a) => { toast(a.action === "release15" ? `${owner(a.i.member)}’s agent goes on for 15 minutes` : `${owner(a.i.member)}’s agent goes on`); go("access"); });
}

export function IncidentPage({ p, id, sec, error, go }: { p: Project; id: string; sec?: SecurityView; error?: string; go: Go }) {
  const i = sec?.incidents.find(x => x.id === id);
  const release = useRelease(p, go);
  if (!i) return <>
    <WinHead title="Agent" project={label(p)} back={BACK} />
    <Note>{sec ? "This agent isn’t here anymore." : error ?? "Loading"}</Note>
  </>;
  const c = incidentCard(i);
  const letGo = (action: "release" | "release15") => i.own ? go(`access/confirm:${action}:${i.id}`) : release.mutate({ i, action });
  const busy = (action: "release" | "release15") => release.isPending && release.variables?.action === action;
  return <>
    <WinHead title={`${i.own ? "Your" : `${owner(i.member)}’s`} agent`} project={label(p)} back={BACK} />
    <p className="w-lead">{incidentLead(i, new Date())}</p>
    {c.actions.length > 0 && <div className="w-hero"><div className="w-acts">
      {i.canRelease && <Pill onClick={() => letGo("release")} busy={busy("release")} disabled={release.isPending}>Let it continue</Pill>}
      {i.canRevoke && <Pill onClick={() => go(`access/confirm:revoke:${i.id}`)} disabled={release.isPending}>Disconnect it</Pill>}
    </div></div>}
    {i.canRelease && <Note>Not sure? <button className="w-inl" type="button" disabled={release.isPending} onClick={() => letGo("release15")}>Let it go on for 15 minutes</button></Note>}
    {ownNote(i) && <Note>{ownNote(i)}</Note>}
    {!i.closedAt && !i.own && !c.actions.length && <Note>An owner or admin of the project lets it continue or disconnects it.</Note>}
    <Section label="Its last calls">
      {callRows(i.snapshot, label(p)).map((r, n) =>
        <Line key={n} title={<span className="w-tline"><span className="w-when">{r.time}</span><span className="w-cut">{r.what}</span>{r.where && <span className="w-aside">in {r.where}</span>}</span>} value={r.result} tone={r.tone} />)}
    </Section>
    <Section label="Details" compact>
      <Line title="Agent" value={[i.member.email, [i.client, i.version].filter(Boolean).join(" ")].filter(Boolean).join(", in ")} />
      <Line title="Stopped" value={when(i.openedAt, new Date())} />
    </Section>
    <Note><button className="w-inl" type="button" onClick={() => go("access/rules")}>What we stop, and why</button></Note>
  </>;
}
