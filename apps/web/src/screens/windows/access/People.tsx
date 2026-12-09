/**
 * Who has the project (prototype `W2.Access`): Invite by email for owners and admins, then People with access, each
 * with its role menu inline (`roleOptions`). A role changes at once; Make owner, Remove, Cancel invite and Leave open
 * a confirm page. A member sees the roles as text. The server checks every change again.
 */
import { useState } from "react";
import { api, type Project, type Role } from "../../../lib/api.ts";
import { ROLE_NAME, roleOptions, type Someone } from "../../../lib/access-window.ts";
import { usePeople, usePeopleChange } from "../../../lib/queries.ts";
import { toast } from "../../../ui/kit.tsx";
import { Line, Note, Pill, Section, Select } from "../../../ui/win.tsx";
import type { Go } from "./parts.tsx";

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Invite by email: the address, its role, Invite. `main`: the black button, when nothing else needs you. */
export function Invite({ p, main }: { p: Project; main: boolean }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [bad, setBad] = useState(false); // a refused address stays marked until it's changed (the toast says why)
  const invite = usePeopleChange(p.id, (a: { email: string; role: Role }) => api(`/projects/${p.id}/invites`, { method: "POST", body: a }),
    a => { setEmail(""); toast(`Invite sent to ${a.email}`); });
  const send = () => {
    const e = email.trim();
    if (!EMAIL.test(e)) { setBad(true); toast("Type an email address"); return Promise.reject(new Error("no address")); }
    return invite.mutateAsync({ email: e, role });
  };
  return <Section label="Invite by email">
    <form className="w-bar w-flush w-invite" onSubmit={e => { e.preventDefault(); if (!invite.isPending) send().catch(() => {}); }}>
      <input className="w-field" type="email" placeholder="name@company.com" aria-label="Email to invite" aria-invalid={bad || undefined}
        autoComplete="off" spellCheck={false} value={email} onChange={e => { setBad(false); setEmail(e.target.value); }} />
      <Select value={role} label="Role" onChange={setRole} options={[{ value: "member", label: "Member" }, { value: "admin", label: "Admin" }]} />
      <Pill main={main} busy={invite.isPending} done="Invite sent" onClick={send}>Invite</Pill>
    </form>
    <Note>Admins can also change settings, tools and keys.</Note>
  </Section>;
}

const nameOf = (x: Someone) => "memberId" in x ? (x.me ? "You" : x.name || x.email.split("@")[0] || x.email) : x.email;
const idOf = (x: Someone) => "memberId" in x ? x.memberId : x.id;

export function People({ p, go }: { p: Project; go: Go }) {
  const people = usePeople(p.id);
  const base = `/projects/${p.id}`;
  const setRole = usePeopleChange(p.id, (a: { id: string; name: string; role: Role }) => api(`${base}/people/${a.id}`, { method: "PATCH", body: { role: a.role } }),
    a => toast(`${a.name} is now ${a.role === "admin" ? "an admin" : "a member"}`));
  const resend = usePeopleChange(p.id, (a: { id: string; email: string }) => api(`${base}/invites/${a.id}/resend`, { method: "POST", body: {} }),
    a => toast(`Invite sent again to ${a.email}`));

  const row = (x: Someone) => {
    const name = nameOf(x), id = idOf(x), opts = roleOptions(p.role, x);
    const invite = !("memberId" in x);
    const busy = (setRole.isPending && setRole.variables?.id === id) || (resend.isPending && resend.variables?.id === id);
    const pick = (v: string) => {
      if (opts.find(o => o.value === v)?.confirm) return go(`access/confirm:${v}:${id}`);
      if (v === "resend") return resend.mutate({ id, email: x.email });
      if (v !== x.role) setRole.mutate({ id, name, role: v as Role });
    };
    return <Line key={id} left={<span className="w-ava">{(name[0] ?? "?").toUpperCase()}</span>}
      title={invite ? <span className="w-tline"><span className="w-cut">{name}</span><span className="w-aside">{x.expired ? "Expired" : "Invited"}</span></span> : name}
      value={opts.length ? undefined : ROLE_NAME[x.role]}
      end={opts.length ? <Select value={x.role} options={opts} disabled={busy} onChange={pick}
        label={"memberId" in x && x.me ? "Your role" : `${name}’s role`} /> : undefined} />;
  };

  return <Section label="People with access">
    {people.data ? <>{people.data.people.map(row)}{people.data.invites.map(row)}</>
      : <Note>{people.error ? people.error.message : "Loading"}</Note>}
  </Section>;
}
