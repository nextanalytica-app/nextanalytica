/**
 * The Connections window (`?w=connections…`, prototype `W2.Connections`): one list of tools. Search over all of
 * them; otherwise what's connected, a few popular ones and All tools by kind. A tool's page
 * (`connections/tool:<id>`, connections/Tool.tsx) shows what your agent reads from it (a source) and what it can do
 * in it (a connector). Its other pages: Actions, Disconnect and Activity (the team rule and what agents did).
 * Replaces the Sources and Connectors windows.
 */
import { useState, type ReactNode } from "react";
import { label, type Project, type Sources } from "../../lib/api.ts";
import { useConnectorsList, useSources } from "../../lib/queries.ts";
import { findTool, mergeTools, POPULAR, searchTools, toolGroups, type ConnectorsList, type Tool } from "../../lib/tools.ts";
import { Line, Note, Section, Win, WinHead } from "../../ui/win.tsx";
import { Activity, Actions } from "./connections/Pages.tsx";
import { ToolRow, type Go } from "./connections/parts.tsx";
import { Disconnect, ToolPage } from "./connections/Tool.tsx";

export function Connections({ p, w, go }: { p: Project; w: string; go: Go }) {
  const s = useSources(p.id), c = useConnectorsList(p);
  const sources = s.data, connectors: ConnectorsList | undefined = c.data;
  const tools = mergeTools(sources, connectors);
  // either list failing hides its tools: say so whenever it happens, not only when nothing loaded
  const errors = [s.error, c.error].filter((e): e is NonNullable<typeof e> => !!e).map(e => e.message);
  const loading = errors.length ? <Note>Some tools didn’t load: {errors.join(" ")}</Note> : !sources && !connectors ? <Note>Loading</Note> : null;
  // anyone who may connect a tool by its address (Site › For developers): the server checks again
  const canAdd = !!connectors?.canManage;

  let page;
  if (w.startsWith("connections/tool:")) {
    const [id = "", sub] = w.slice(17).split("/");
    // an old `conn:<row id>` link names a tool added by its address by the project's row
    const t = findTool(tools, id) ?? findTool(tools, connectors?.connected.find(r => r.id === id)?.kind ?? "");
    const back = { label: "Connections", to: "connections" };
    page = !t ? <><WinHead title="Tool" project={label(p)} back={back} />{loading ?? <Note>{sources && connectors ? "This tool isn’t here." : "Loading"}</Note>}</>
      : <>{sub === "actions" ? <Actions p={p} t={t} connectors={connectors} />
        : sub === "disconnect" ? <Disconnect p={p} t={t} sources={sources} connectors={connectors} go={go} />
        : <ToolPage p={p} t={t} sources={sources} connectors={connectors} go={go} />}{errors.length > 0 && loading}</>;
  } else if (w === "connections/all") {
    page = <>
      <WinHead title="All tools" project={label(p)} back={{ label: "Connections", to: "connections" }} />
      {loading}
      {toolGroups(tools, sources).map(([kind, list]) => <Section key={kind} label={kind}>{list.map(t => <ToolRow key={t.id} t={t} go={go} />)}</Section>)}
      {canAdd && <Section label="Anything else"><Line title="Connect any other tool" value="Any MCP server" onClick={() => go("site/other-tool")} /></Section>}
    </>;
  } else if (w === "connections/activity") {
    page = <Activity p={p} connectors={connectors} />;
  } else {
    page = <Main p={p} tools={tools} sources={sources} connectors={connectors} canAdd={canAdd} go={go} loading={loading} />;
  }
  return <Win>{page}</Win>;
}

function Main({ p, tools, connectors, canAdd, go, loading }: {
  p: Project; tools: Tool[]; sources?: Sources; connectors?: ConnectorsList; canAdd: boolean; go: Go; loading: ReactNode;
}) {
  const [q, setQ] = useState("");
  const found = searchTools(tools, q);
  const connected = tools.filter(t => t.status !== "off");
  const popular = POPULAR.map(id => findTool(tools, id)).filter((t): t is Tool => !!t && t.status === "off");
  return <>
    <WinHead title="Connections" project={label(p)} />
    <div className="w-hero">
      <input className="w-field w-wide" type="search" placeholder={`Search ${tools.length} tools`} aria-label="Search tools" autoComplete="off" spellCheck={false}
        value={q} onChange={e => setQ(e.target.value)} />
    </div>
    {loading}
    {/* while you type, one list of matches from every tool; otherwise what's connected and a few popular ones */}
    {q.trim() ? <div className="w-hero">
      {found.map(t => <ToolRow key={t.id} t={t} go={go} />)}
      {!found.length && <p className="w-empty">No tool by that name.{canAdd && <> <button className="w-inl" type="button" onClick={() => go("site/other-tool")}>Connect any other tool</button></>}</p>}
    </div> : <>
      {connected.length > 0 && <Section label="Connected">{connected.map(t => <ToolRow key={t.id} t={t} inConnected go={go} />)}</Section>}
      {tools.length > 0 && <Section label="Popular">
        {popular.map(t => <ToolRow key={t.id} t={t} go={go} />)}
        <Line title="All tools" value={String(tools.length)} onClick={() => go("connections/all")} />
      </Section>}
      {connectors && <Note><button className="w-inl" type="button" onClick={() => go("connections/activity")}>What agents did in your tools, and which ones the team may use</button></Note>}
    </>}
  </>;
}
