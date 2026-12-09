/**
 * Site › For developers › Keys (`site/keys`): the project token, the server events key and the person's own agent
 * keys (they were in Access; they are for all their projects). A key is shown once, when it is made. Its pages:
 * Make a key (`site/keys/new`), the server events key (`site/keys/server`), and the confirms for what can't be undone
 * (`site/confirm:token`, `site/confirm:server-key`, `site/confirm:server-key-delete`). Owners and admins change the
 * project's keys; everyone makes and revokes their own agent keys.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, label, type Project } from "../../../lib/api.ts";
import { newKey } from "../../../lib/onboard.ts";
import { useInstall } from "../../../lib/queries.ts";
import { serverKeyExample } from "../../../lib/tag.ts";
import { toast } from "../../../ui/kit.tsx";
import { CodeBox, Confirm, Danger, IconBtn, Intro, Line, Note, Pill, Section, Select, WinHead } from "../../../ui/win.tsx";
import { copyText } from "./clip.ts";

export interface AgentKey { id: string; name: string; hint: string; scope: "read" | "write"; createdAt: string; expiresAt: string; lastUsedAt: string | null }
/** The same list Access reads, so both stay in step. */
export const useAgentKeys = () => useQuery<AgentKey[]>({ queryKey: ["agent-keys"], queryFn: () => api("/agent-keys") });

const md = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const used = (iso: string | null) => !iso ? "not used yet" : new Date(iso).toDateString() === new Date().toDateString() ? "used today" : `used ${md(iso)}`;
const short = (t: string) => t.length > 14 ? `${t.slice(0, 7)}…${t.slice(-4)}` : t;
const BACK_KEYS = { label: "Keys", to: "site/keys" };
type Go = (w?: string) => void;

export function Keys({ p, can, go }: { p: Project; can: boolean; go: Go }) {
  const qc = useQueryClient();
  const keys = useAgentKeys();
  const revoke = useMutation({
    mutationFn: (k: AgentKey) => api(`/agent-keys/${k.id}`, { method: "DELETE" }),
    onSuccess: (_d, k) => { void qc.invalidateQueries({ queryKey: ["agent-keys"] }); toast(`Key ending in ${k.hint} revoked. An agent that used it will say how to reconnect.`); },
    onError: e => toast(e.message),
  });
  return <>
    <WinHead title="Keys" project={label(p)} back={{ label: "Site", to: "site" }} />
    <Intro>Each key is shown once, when you make it.</Intro>
    <div className="w-hero">
      <Line title="Project token" value={short(p.token)} mono end={<>
        <IconBtn icon="copy" label="Copy project token" onClick={() => void copyText(p.token).then(() => toast("Project token copied"), () => undefined)} />
        {can && <IconBtn icon="refresh" label="Make a new token" onClick={() => go("site/confirm:token")} />}
      </>} />
      {p.serverKeyAt && <Line title="Server events key" value={`Made ${md(p.serverKeyAt)}`} onClick={() => go("site/keys/server")} />}
    </div>
    {(!!keys.data?.length || keys.isError) && <Section label="Your agent keys">
      {keys.data?.map(k => <Line key={k.id}
        title={<>{k.name}<small>Ends in {k.hint}{k.scope === "read" ? ", read only" : ""}, {used(k.lastUsedAt)}, until {md(k.expiresAt)}</small></>}
        end={<Pill busy={revoke.isPending && revoke.variables?.id === k.id} label={`Revoke ${k.name}`} onClick={() => revoke.mutateAsync(k)}>Revoke</Pill>} />)}
      <Note>{keys.isError ? keys.error.message : "They work on all your projects."}</Note>
    </Section>}
    <div className="w-acts"><Pill main onClick={() => go("site/keys/new")}>Make a key</Pill></div>
  </>;
}

type Access = "read" | "write" | "server";

/** Make a key: what it may do and its name; then the key, once. Send server events makes the project's server key. */
export function NewKey({ p, can, go }: { p: Project; can: boolean; go: Go }) {
  const qc = useQueryClient();
  const [access, setAccess] = useState<Access>("read");
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ text: string; server: boolean } | null>(null);
  const make = useMutation({
    mutationFn: async () => {
      if (access === "server") return { text: await serverKey(p, qc), server: true };
      return { text: await newKey(label(p), access, name.trim()), server: false };
    },
    onSuccess: r => { setMade(r); void qc.invalidateQueries({ queryKey: ["agent-keys"] }); },
    onError: e => toast(e.message),
  });
  return <>
    <WinHead title="Make a key" project={label(p)} back={BACK_KEYS} />
    {made ? <Made {...made} onDone={() => go("site/keys")} /> : <>
      <div className="w-hero">
        <Line title="It may" end={<Select label="Access" value={access} onChange={setAccess} options={[
          { value: "read", label: "Read only" }, { value: "write", label: "Read and change" }, ...(can ? [{ value: "server" as const, label: "Send server events" }] : [])]} />} />
        {access !== "server" && <Line title="Name" end={<input className="w-field" placeholder="Like “Weekly export”" aria-label="Key name" autoComplete="off"
          maxLength={60} value={name} onChange={e => setName(e.target.value)} />} />}
      </div>
      {access === "server" && p.serverKeyAt && <Note>The old key stops working at once.</Note>}
      {/* a server key already made: a new one stops it, so that is asked on its own page first */}
      <div className="w-acts"><Pill main busy={make.isPending}
        onClick={() => access === "server" && p.serverKeyAt ? go("site/confirm:server-key") : make.mutateAsync()}>Make key</Pill></div>
    </>}
  </>;
}

/** A new server events key; the project in the cache gets its new date. */
async function serverKey(p: Project, qc: ReturnType<typeof useQueryClient>) {
  const r = await api<{ key: string; project: Project }>(`/projects/${p.id}/server-key`, { method: "POST", body: {} });
  qc.setQueryData(["project", p.id], r.project);
  return r.key;
}

/** The key just made, shown once; for a server key, how to send events with it. */
function Made({ text, server, onDone }: { text: string; server: boolean; onDone: () => void }) {
  const example = serverKeyExample(text, useInstall().tag);
  return <Section label="Your new key">
    <CodeBox code={<em>{text}</em>} foot="You won’t see it again. Keep it out of your code."><Pill onClick={() => copyText(text)} done="Copied">Copy</Pill></CodeBox>
    {server && <>
      <Note>Send events from your servers like this. user_id is your own user id.</Note>
      <CodeBox code={example} foot="From your server"><Pill onClick={() => copyText(example)} done="Copied">Copy</Pill></CodeBox>
      <Note>Or give it to Segment or RudderStack, so the ids they know reach your people: <a className="w-inl" href="/docs/tracking/segment-and-rudderstack" target="_blank" rel="noreferrer">set up your CDP</a>.</Note>
    </>}
    <div className="w-acts"><Pill main onClick={onDone}>Done</Pill></div>
  </Section>;
}

/** The server events key: when it was made, a new one, or none. */
export function ServerKey({ p, can, go }: { p: Project; can: boolean; go: Go }) {
  return <>
    <WinHead title="Server events key" project={label(p)} back={BACK_KEYS} />
    <Intro>Your servers send events with it, like a payment that clears later. Keep it secret.</Intro>
    {p.serverKeyAt ? <Section label="This key"><Line title="Made" value={md(p.serverKeyAt)} /></Section> : <>
      <Note>No server events key yet.</Note>
      {can && <div className="w-acts"><Pill main onClick={() => go("site/keys/new")}>Make a key</Pill></div>}
    </>}
    {can && p.serverKeyAt && <>
      <Danger text="Make a new server events key" line="The old key stops working at once." onClick={() => go("site/confirm:server-key")} />
      <Danger text="Delete the server events key" line="Your servers’ events stop at once." onClick={() => go("site/confirm:server-key-delete")} />
    </>}
  </>;
}

export type KeyConfirmKind = "token" | "server-key" | "server-key-delete";
const BACK_SERVER = { label: "Server events key", to: "site/keys/server" };
const CONFIRM: Record<KeyConfirmKind, { title: string; lead: string; verb: string; back: { label: string; to: string } }> = {
  token: { title: "Make a new project token", lead: "Only if someone copies your tag to their site. Visits stop counting until the new tag is on yours.", verb: "Make a new token", back: BACK_KEYS },
  "server-key": { title: "Make a new server events key", lead: "The old key stops working at once. Put the new one on your servers right after.", verb: "Make a new key", back: BACK_SERVER },
  "server-key-delete": { title: "Delete the server events key", lead: "Your servers’ events stop at once, until you put a new key on them.", verb: "Delete key", back: BACK_SERVER },
};

/** What can't be undone on the project's keys, asked on its own page. A new server key is shown here, once. */
export function KeyConfirm({ p, kind, go }: { p: Project; kind: KeyConfirmKind; go: Go }) {
  const qc = useQueryClient();
  const [made, setMade] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: async (): Promise<string | null> => {
      if (kind === "server-key") return serverKey(p, qc);
      const fresh = kind === "token"
        ? await api<Project>(`/projects/${p.id}/token`, { method: "POST", body: {} })
        : await api<Project>(`/projects/${p.id}/server-key`, { method: "DELETE" });
      qc.setQueryData(["project", p.id], fresh);
      void qc.invalidateQueries({ queryKey: ["me"] });
      return null;
    },
    onSuccess: key => {
      if (key) return setMade(key);
      toast(kind === "token" ? "New token made. Update the tag on your site." : "Server events key deleted");
      go("site/keys");
    },
    onError: e => toast(e.message),
  });
  const c = CONFIRM[kind];
  if (!c) return null; // parseWindow lets only these through
  return <>
    <WinHead title={c.title} project={label(p)} back={c.back} />
    {made ? <Made text={made} server onDone={() => go("site/keys")} />
      : <Confirm lead={c.lead} verb={c.verb} busy={act.isPending} onConfirm={() => act.mutate()} onCancel={() => go(c.back.to)} />}
  </>;
}
