/**
 * Two quiet pages of Connections. Actions (`connections/tool:<id>/actions`, prototype `actionsPage`): what agents
 * can do in a connected tool, from its own list. Activity (`connections/activity`): the team rule, how many tools
 * the team may act in with Allow all and Block all, then what agents did through them.
 */
import { label, type Project } from "../../../lib/api.ts";
import { actionName, connectorRow, shortDay, type ConnectorsList, type Tool } from "../../../lib/tools.ts";
import { Intro, Line, Note, Pill, Section, WinHead } from "../../../ui/win.tsx";
import { useConnectorChange } from "./parts.tsx";

export function Actions({ p, t, connectors }: { p: Project; t: Tool; connectors?: ConnectorsList }) {
  const row = t.connector ? connectorRow(connectors, t.connector) : undefined;
  const tools = row && row.status !== "disconnected" ? row.tools : [];
  return <>
    <WinHead title="Actions" project={label(p)} back={{ label: t.name, to: `connections/tool:${t.id}` }} />
    <Intro>Everyone on {label(p)} can act through it with their agent.</Intro>
    {tools.length ? <Section label="What your agent can do">
      {tools.map(x => <Line key={x.name} title={<>{actionName(x.name)}{x.description && <small>{x.description.split("\n")[0]!.slice(0, 120)}</small>}</>} />)}
    </Section> : <Note>{connectors ? "Its actions show up here after its first sign-in." : "Loading"}</Note>}
  </>;
}

export function Activity({ p, connectors: v }: { p: Project; connectors?: ConnectorsList }) {
  const change = useConnectorChange(p);
  const rule = (policy: "allow_all" | "block_all") => change.mutate({ method: "PUT", path: "/connector-rules", body: { policy } });
  // the rule counts the whole catalogue: under Allow all a tool is usable unless blocked, under Block all only once allowed
  const total = v?.catalogue.length ?? 0;
  const allowed = v ? v.catalogue.filter(x => { const c = v.connected.find(r => r.kind === x.id); return c ? !c.blocked : v.policy === "allow_all"; }).length : 0;
  const anyBlocked = !!v?.connected.some(c => c.blocked);
  return <>
    <WinHead title="Activity" project={label(p)} back={{ label: "Connections", to: "connections" }} />
    {!v ? <Note>Loading</Note> : <>
      <Section label="Team rule">
        <Line title="Tools the team may act in" value={`${allowed} of ${total}`} />
        {v.canManage && <div className="w-acts">
          {(allowed < total || anyBlocked) && <Pill busy={change.isPending} onClick={() => rule("allow_all")}>Allow all</Pill>}
          {allowed > 0 && <Pill busy={change.isPending} onClick={() => rule("block_all")}>Block all</Pill>}
        </div>}
      </Section>
      <Section label="What agents did">
        {v.activity.length ? v.activity.map((a, i) => <Line key={i} title={<>{a.action}{a.target ? `: ${a.target}` : ""}
          <small>{a.connector}, by {a.who}, {shortDay(a.at)}{a.result !== "ok" ? `, ${a.result}` : ""}</small></>} />)
          : <Note>Nothing yet. What anyone’s agent does in a tool shows up here.</Note>}
      </Section>
    </>}
  </>;
}
