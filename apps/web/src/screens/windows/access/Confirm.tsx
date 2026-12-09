/**
 * What can't be undone in Access, each asked on its own page (`access/confirm:<action>:<id>`, prototype
 * `confirmPage`): Make owner (typed, as today), Remove, Cancel invite and Leave for people; Disconnect it, your own
 * agent's Let it continue and Freeze this agent for agents. Cancel goes back where it came from.
 */
import { useNavigate } from "@tanstack/react-router";
import { api, label, type Project } from "../../../lib/api.ts";
import { agentConfirm, owner, peopleConfirm, type ConfirmCopy, type PeopleAction } from "../../../lib/access-window.ts";
import { usePeople, usePeopleChange } from "../../../lib/queries.ts";
import { actionBody, type SecurityIncident, type SecurityView } from "../../../lib/security.ts";
import { toast } from "../../../ui/kit.tsx";
import { Confirm, Note, WinHead } from "../../../ui/win.tsx";
import { useRelease } from "./Incident.tsx";
import { BACK, useAgentCall, type Go } from "./parts.tsx";

const PEOPLE: readonly string[] = ["owner", "remove", "cancel-invite", "leave"];

export function ConfirmPage({ p, action, id, sec, error, go }: { p: Project; action: string; id: string; sec?: SecurityView; error?: string; go: Go }) {
  return PEOPLE.includes(action)
    ? <PersonConfirm p={p} action={action as PeopleAction} id={id} go={go} />
    : <AgentConfirm p={p} action={action} id={id} sec={sec} error={error} go={go} />;
}

function Page({ p, c, back, ...rest }: { p: Project; c: ConfirmCopy | null; back: { label: string; to: string }; missing: string; busy: boolean; typed?: string; onConfirm: () => void; go: Go }) {
  // a typed name passes with capitals or spaces around it, as today's Make owner did
  return <>
    <WinHead title={c?.title ?? "Access"} project={label(p)} back={back} />
    {c ? <Confirm lead={c.lead} verb={c.verb} typed={rest.typed} loose busy={rest.busy} onConfirm={rest.onConfirm} onCancel={() => rest.go(back.to)} />
      : <Note>{rest.missing}</Note>}
  </>;
}

function PersonConfirm({ p, action, id, go }: { p: Project; action: PeopleAction; id: string; go: Go }) {
  const people = usePeople(p.id), nav = useNavigate(), base = `/projects/${p.id}`, project = label(p);
  const m = people.data?.people.find(x => x.memberId === id);
  const inv = people.data?.invites.find(x => x.id === id);
  const name = action === "leave" ? "You" : action === "cancel-invite" ? inv?.email : m && (m.name || m.email.split("@")[0] || m.email);
  const call = usePeopleChange(p.id, () => {
    if (action === "owner") return api(`${base}/owner`, { method: "POST", body: { memberId: id, confirm: project.toLowerCase() } });
    if (action === "cancel-invite") return api(`${base}/invites/${id}`, { method: "DELETE" });
    return api(`${base}/people/${id}`, { method: "DELETE" });
  }, () => {
    if (action === "leave") { toast(`You left ${project}`); void nav({ to: "/" }); return; }
    toast(action === "owner" ? `${name} now owns ${project}` : action === "remove" ? `${name} removed` : `Invite to ${name} cancelled`);
    go("access");
  });
  // only the right one: an invite for Cancel invite, yourself for Leave, someone else for the rest
  const found = action === "cancel-invite" ? !!inv : action === "leave" ? !!m?.me : !!m && !m.me;
  return <Page p={p} c={found && name ? peopleConfirm(action, name, project) : null} back={BACK} go={go}
    missing={people.data ? "They aren’t on this project anymore." : people.error ? people.error.message : "Loading"}
    typed={action === "owner" ? project : undefined} busy={call.isPending} onConfirm={() => call.mutate(undefined)} />;
}

function AgentConfirm({ p, action, id, sec, error, go }: { p: Project; action: string; id: string; sec?: SecurityView; error?: string; go: Go }) {
  const release = useRelease(p, go);
  const revoke = useAgentCall(p.id, (i: SecurityIncident) => api(`/incidents/${i.id}/revoke`, { method: "POST", body: actionBody(i, "revoke") }),
    (_r, i) => { toast(`${owner(i.member)}’s agent is disconnected. They connect again to go on.`); go("access"); });
  const freeze = useAgentCall(p.id, (who: string) => api<{ incidentId: string }>(`/approvals/${id}/freeze`, { method: "POST", body: {} }).then(r => ({ ...r, who })),
    r => { toast(`${r.who}’s agent is frozen until someone looks`); go(`access/incident:${r.incidentId}`); });
  const missing = sec ? "This is answered already." : error ?? "Loading";

  if (action === "freeze") {
    const a = sec?.approvals.find(x => x.id === id);
    return <Page p={p} c={a?.canAnswer ? agentConfirm("freeze", a) : null} back={{ label: "Request", to: `access/request:${id}` }} go={go}
      missing={missing} busy={freeze.isPending} onConfirm={() => a && freeze.mutate(owner(a.member))} />;
  }
  const i = sec?.incidents.find(x => x.id === id);
  const back = { label: i ? `${i.own ? "Your" : `${owner(i.member)}’s`} agent` : "Agent", to: `access/incident:${id}` };
  if (action === "revoke") return <Page p={p} c={i?.canRevoke ? agentConfirm("revoke", i) : null} back={back} go={go}
    missing={missing} busy={revoke.isPending} onConfirm={() => i && revoke.mutate(i)} />;
  if (action === "release" || action === "release15") return <Page p={p} c={i?.canRelease && i.own ? agentConfirm(action, i) : null} back={back} go={go}
    missing={missing} busy={release.isPending} onConfirm={() => i && release.mutate({ i, action })} />;
  return <Page p={p} c={null} back={BACK} go={go} missing="There’s nothing to confirm here." busy={false} onConfirm={() => {}} />;
}
