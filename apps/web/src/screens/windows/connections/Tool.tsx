/**
 * A tool's page (`connections/tool:<id>`, prototype `toolPage`): where it stands at the top (Needs sign-in with Sign
 * in again, connected with Disconnect, or Connect), what your agent gets from it (Reads: a source; Can act: a
 * connector, with the switch that blocks it for the team), the skills that use it. A source's sign-in may read
 * several properties: the person picks one here. And Disconnect (`…/disconnect`), which asks first.
 */
import { useState } from "react";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { sourceSetup } from "@nextanalytica/core/setup";
import { label, type Project, type SourceItem, type Sources } from "../../../lib/api.ts";
import { Icon } from "../../../lib/icons.tsx";
import { useChooseSource, useConnectKey, useConnectSource, useDisconnectSource, useRecheckSource, useSkills } from "../../../lib/queries.ts";
import { actsLine, closedNote, closedNoteShown, connectorRow, historyText, memberNotes, readsLine, shortDay, summaryOf, usedBy, type ConnectorsList, type Tool } from "../../../lib/tools.ts";
import { copy, toast } from "../../../ui/kit.tsx";
import { CloudNote } from "../../../ui/cloud.tsx";
import { Confirm, Line, Note, Pill, Section, State, Summary, Switch, WinHead } from "../../../ui/win.tsx";
import { useConnectorChange, type Go } from "./parts.tsx";

const READ = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="2.8" /></svg>;
const ACT = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 3 5 13.5h6L10 21l8-10.5h-6L13 3Z" /></svg>;

/** "A, B and C": no Oxford comma. */
const and = (l: string[]) => l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`;

interface PageProps { p: Project; t: Tool; sources?: Sources; connectors?: ConnectorsList; go: Go }

/** The source and the connector behind a tool, and who may change each. */
function parts(t: Tool, sources?: Sources, connectors?: ConnectorsList) {
  const x = t.source ? sources?.sources.find(s => s.kind === t.source) : undefined;
  const k = t.connector ? connectors?.catalogue.find(c => c.id === t.connector) : undefined;
  const row = t.connector ? connectorRow(connectors, t.connector) : undefined;
  return { x, k, row, sc: x?.connected ?? null, linked: !!row && row.status !== "disconnected", canSrc: !!sources?.canConnect, canConn: !!connectors?.canManage };
}

export function ToolPage({ p, t, sources, connectors, go }: PageProps) {
  const { x, k, row, sc, linked, canSrc, canConn } = parts(t, sources, connectors);
  const connectSrc = useConnectSource(p.id), change = useConnectorChange(p);
  const [changing, setChanging] = useState(false);
  const used = usedBy(t, useSkills(p.id).data?.yours ?? []);
  const tool = `connections/tool:${t.id}`;

  // what each side can do now: the source signs in at the vendor (or takes a key); the connector at the tool, or by its address
  const srcOpen = !!x && x.available && canSrc;
  const connOpen = canConn && (k ? !!k.url : !!row);
  const connectConn = () => change.mutate(k ? { method: "POST", path: "/connectors", body: { catalogId: k.id } } : { method: "POST", path: `/connectors/${row!.id}/reconnect`, body: {} });
  const signInSrc = () => connectSrc.mutate(x!.kind);
  const canDisconnect = (!!sc && canSrc) || (linked && canConn);
  const disconnect = canDisconnect ? <Pill onClick={() => go(`${tool}/disconnect`)}>Disconnect</Pill> : null;
  const setup = srcOpen && p.domain ? sourceSetup(x!.kind, p.domain) : undefined;
  const setupLine = setup && <Line title={<>{setup.line}<small>Copy a message for your agent: it sets this up with you</small></>}
    onClick={() => copy(setup.prompt, "Copied. Paste it into your agent.")} />;

  let top;
  if (t.status === "needs-sign-in") {
    const srcBad = sc?.status === "error";
    // a refused key is typed again below; a vendor's or a tool's sign-in is one button
    const again = srcBad ? (srcOpen && x!.signIn !== "key" ? { run: signInSrc, busy: connectSrc.isPending } : null) : connOpen ? { run: connectConn, busy: change.isPending } : null;
    const waits = used.length ? `, and ${and(used.map(s => s.name))} ${used.length === 1 ? "waits" : "wait"}.` : ".";
    const sub = srcBad
      ? `${t.name} asked to sign in again.${sc!.lastSync ? ` Your agent sees its data up to ${shortDay(sc!.lastSync)}${waits}` : ""}`
      : `${t.name} asked to sign in again. Until then your agent can’t act in it.`;
    top = <>
      <State alarm title="Needs sign-in" sub={sub}>
        {again && <Pill main busy={again.busy} onClick={again.run}>Sign in again</Pill>}
        {disconnect}
      </State>
      {(srcBad ? sc!.error : row?.error) && <Note>{srcBad ? sc!.error : row!.error}</Note>}
      {srcBad && srcOpen && x!.signIn === "key" && <Section label="Connect again"><KeyForm p={p} x={x!} /></Section>}
    </>;
  } else if (t.status !== "off") {
    top = <Summary {...summaryOf(t, sc, row)} right={disconnect} />;
  } else {
    // the cloud's tool in a build without it (a source, or a connector this build has no row for): its line and the way there
    const cloud = t.cloud ? { cloud: true } : x;
    // nothing connected yet: the one black button; a source first, since reading is what most tools are for here
    const button = srcOpen && x!.signIn === "key" ? null
      : srcOpen ? <Pill main busy={connectSrc.isPending} onClick={signInSrc}>Connect {t.name}</Pill>
      : connOpen ? <Pill main busy={change.isPending} onClick={connectConn}>Connect {t.name}</Pill> : null;
    top = <>
      {srcOpen && x!.signIn === "key" ? <Section label={x!.keyFields.length ? "Connect" : "API key"}><KeyForm p={p} x={x!} /></Section>
        : button && <div className="w-hero"><div className="w-acts">{button}</div></div>}
      {(srcOpen || button) && <Note>After you sign in, everyone on the project can use it.</Note>}
      {!canSrc && !canConn && (sources || connectors) && memberNotes(cloud, k ? !!k.url : !!row).map(n => n === IN_CLOUD ? <CloudNote key={n} gives={t.cloud} /> : <Note key={n}>{n}</Note>)}
      {(canSrc || canConn) && closedNoteShown(srcOpen, !!button, cloud) && (t.cloud ? <CloudNote gives={t.cloud} /> : <Note>{k && !k.url
        ? <>No hosted server to connect to yet. <button className="w-inl" type="button" onClick={() => go("site/other-tool")}>Connect it by its address</button>.</>
        : closedNote(x)}</Note>)}
      {setupLine && <Section label="Not set up yet?">{setupLine}</Section>}
    </>;
  }

  // the other side of a tool that is both (Stripe): connected on one side, the other has its own Connect
  const srcPill = !sc && srcOpen && x!.signIn !== "key" && t.status !== "off" ? <Pill busy={connectSrc.isPending} onClick={signInSrc}>Connect</Pill> : null;
  const connPill = !linked && connOpen && t.status !== "off" ? <Pill busy={change.isPending} onClick={connectConn}>Connect</Pill> : null;
  const actions = linked ? row!.tools.length : 0;
  // a side not connected yet says so first, so a tool connected on one side doesn't read as connected on both
  const readsText = readsLine(t, !!sc && sc.status !== "choose", sc?.history ? historyText(sc.history) : undefined);
  const actsText = actsLine(t, linked, actions);

  return <>
    <WinHead title={t.name} project={label(p)} back={{ label: "Connections", to: "connections" }} />
    {top}
    {sc && (sc.status === "choose" || changing) && <Choose p={p} t={t} x={x!} can={canSrc} changing={changing} onDone={() => setChanging(false)} />}
    {sc && sc.status === "connected" && !changing && canSrc && sc.candidates.length > 1 && <Section label="Account">
      <Line title="Reads" value={sc.account ?? "Your account"} onClick={() => setChanging(true)} />
    </Section>}
    {(t.reads || t.acts) && <Section label="What your agent gets">
      <div className="w-gets">
        {t.reads && <div className="w-gets-b">
          <span className="w-gets-t"><span className="w-how">{READ}</span>Reads{srcPill && <span className="w-gets-r">{srcPill}</span>}</span>
          <span className="w-gets-x">{readsText}</span>
        </div>}
        {t.acts && <div className="w-gets-b">
          <span className="w-gets-t"><span className="w-how">{ACT}</span>Can act
            {linked ? <span className="w-gets-r"><Switch on={!row!.blocked} label={`Agents may act in ${t.name}`} disabled={!canConn || change.isPending}
              onChange={on => change.mutate({ method: "PUT", path: `/connectors/${row!.id}/block`, body: { blocked: !on } }, { onSuccess: () => toast(on ? `Agents may act in ${t.name}` : `${t.name} is blocked for the team`) })} /></span>
              : connPill && <span className="w-gets-r">{connPill}</span>}</span>
          {actions > 0
            ? <button className="w-gets-x w-gets-go" type="button" onClick={() => go(`${tool}/actions`)}>{actsText}<Icon n="fwd" className="w-chev" /></button>
            : <span className="w-gets-x">{actsText}</span>}
          {t.kind === "own" && t.acts && <span className="w-gets-x w-mono">{t.acts}</span>}
        </div>}
      </div>
    </Section>}
    {used.length > 0 && <p className="w-usedby">Used by {used.map(s => <button key={s.id} className="w-tagk" type="button" onClick={() => go(`agent/skill:${s.id}`)}>{s.name}</button>)}</p>}
  </>;
}

/**
 * Which property the source reads: several match (or none, or the chosen one went), so the person picks, best
 * matches first. When none is this project's site, that comes first: add it in the vendor's app and check again.
 */
function Choose({ p, t, x, can, changing, onDone }: { p: Project; t: Tool; x: SourceItem; can: boolean; changing: boolean; onDone: () => void }) {
  const choose = useChooseSource(p.id), recheck = useRecheckSource(p.id);
  const c = x.connected!;
  // with no address yet, no property can be this project's site: the person just picks one
  const noneForSite = !!p.domain && !c.candidates.some(o => o.match !== "other");
  const setup = can && x.available && p.domain ? sourceSetup(x.kind, p.domain) : undefined;
  const list = c.candidates.map(o => <Line key={o.id}
    title={<>{o.name}{(o.uri && o.uri !== o.name) || o.match !== "other" ? <small>{[o.uri && o.uri !== o.name ? o.uri : "", o.match === "exact" ? `Matches ${p.domain}` : o.match === "sub" ? `A subdomain of ${p.domain}` : ""].filter(Boolean).join(", ")}</small> : null}</>}
    value={c.choice === o.id ? "Reading" : undefined}
    onClick={can && !choose.isPending ? () => choose.mutate({ sourceId: c.sourceId, pick: o.id }, { onSuccess: onDone }) : undefined} />);
  return noneForSite && !changing ? <>
    <Section label={`Add ${p.domain} to ${t.name}`}>
      <Note>{c.candidates.length
        ? `This account can read ${c.candidates.length === 1 ? "another site" : `${c.candidates.length} other sites`}, not ${p.domain}. Add ${p.domain} there, then check again: we start reading it by ourselves.`
        : `This account can’t read any site yet. Add ${p.domain} there, then check again.`}</Note>
      {can && <div className="w-acts"><Pill main busy={recheck.isPending} onClick={() => recheck.mutate(c.sourceId)}>{recheck.isPending ? `Checking ${t.name}` : "Check again"}</Pill></div>}
      {setup && <Line title={<>{setup.line}<small>Copy a message for your agent: it sets this up with you</small></>} onClick={() => copy(setup.prompt, "Copied. Paste it into your agent.")} />}
    </Section>
    {c.candidates.length > 0 && <Section label="Or read another site instead">{list}</Section>}
  </> : <Section label={c.status === "choose" && !changing ? "Choose which one this project reads" : "Change what this project reads"}>
    {/* the sync's own "choose one" note only repeats the label; a lost choice or an empty sign-in says more */}
    {c.status === "choose" && c.error && !c.error.startsWith("Choose which one") && <Note>{c.error}</Note>}
    {!c.candidates.length && <Note>This sign-in can’t read anything here. Disconnect it and connect another account.</Note>}
    {list}
    {changing && <div className="w-acts"><Pill onClick={onDone}>Cancel</Pill></div>}
  </Section>;
}

/** The person's own API key (and, for their own server, its address): checked with the vendor at once, kept sealed, never shown again. */
function KeyForm({ p, x }: { p: Project; x: SourceItem }) {
  const withKey = useConnectKey(p.id);
  const [key, setKey] = useState(""), [extra, setExtra] = useState<Record<string, string>>({});
  const ready = !!key.trim() && x.keyFields.every(f => f.optional || extra[f.id]?.trim());
  const send = () => {
    if (!ready || withKey.isPending) return;
    withKey.mutate({ kind: x.kind, key: key.trim(), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, v.trim()])) }, { onSuccess: () => { setKey(""); setExtra({}); } });
  };
  return <form onSubmit={e => { e.preventDefault(); send(); }}>
    {x.keyFields.map(f => <Line key={f.id} title={`${f.label}${f.optional ? " (optional)" : ""}`} end={<input className="w-field" type={f.id === "url" ? "url" : "text"}
      aria-label={f.label} autoComplete="off" spellCheck={false} placeholder={f.placeholder} value={extra[f.id] ?? ""} onChange={e => setExtra({ ...extra, [f.id]: e.target.value })} />} />)}
    <div className="w-bar">
      <input className="w-field" type="password" autoComplete="off" spellCheck={false} placeholder={`Paste your ${x.name} ${x.keyLabel ?? "API key"}`} aria-label={`${x.name} ${x.keyLabel ?? "API key"}`}
        value={key} onChange={e => setKey(e.target.value)} />
      <Pill main busy={withKey.isPending} disabled={!ready} onClick={send}>{withKey.isPending ? "Checking…" : "Connect"}</Pill>
    </div>
    {x.keyHelp && <Note>{x.keyHelp}</Note>}
  </form>;
}

/** Disconnect asks first: the source's copy is deleted, and no one's agent can act in it any more. */
export function Disconnect({ p, t, sources, connectors, go }: PageProps) {
  const { sc, row, linked, canSrc, canConn } = parts(t, sources, connectors);
  const disconnectSrc = useDisconnectSource(p.id), change = useConnectorChange(p);
  const tool = `connections/tool:${t.id}`;
  const src = !!sc && canSrc, conn = linked && canConn;
  const run = async () => {
    try {
      if (src) await disconnectSrc.mutateAsync(sc!.sourceId);
      if (conn) await change.mutateAsync({ method: "DELETE", path: `/connectors/${row!.id}` });
      if (conn && !src) toast(`${t.name} disconnected`); // the source's own toast says it otherwise
      go(tool);
    } catch { /* the hook says what went wrong */ }
  };
  return <>
    <WinHead title={`Disconnect ${t.name}`} project={label(p)} back={{ label: t.name, to: tool }} />
    {src || conn ? <Confirm verb={`Disconnect ${t.name}`} busy={disconnectSrc.isPending || change.isPending} onConfirm={() => void run()} onCancel={() => go(tool)}
      lead={[src ? "Your agent stops reading it, and what we copied from it is deleted." : "", conn ? `No one on ${label(p)} can act in it with their agent any more.` : ""].filter(Boolean).join(" ")} />
      : <Note>{sources && connectors ? "Nothing here to disconnect." : "Loading"}</Note>}
  </>;
}
