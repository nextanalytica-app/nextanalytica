/**
 * One project: the intro with its state, then Settings. Site, Connections, Agent and Access open as windows over the
 * page (`?w=…`), so Back closes them.
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, label, type Project as P } from "../lib/api.ts";
import { useConnectorsList, useInstall, usePulse, useSecurity, useSkills, useSources } from "../lib/queries.ts";
import { day } from "../lib/zones.ts";
import { showsKeep } from "../lib/windows.ts";
import { connectionsLine, mergeTools } from "../lib/tools.ts";
import { agentLine } from "../lib/agent-window.ts";
import { needsYou } from "../lib/access-window.ts";
import { Icon } from "../lib/icons.tsx";
import { NotVerified, Row, Stage, toast } from "../ui/kit.tsx";
import { leaveBlocked } from "../ui/win.tsx";
import { Lead } from "../ui/Lead.tsx";
import { Site } from "./windows/Site.tsx";
import { Connections } from "./windows/Connections.tsx";
import { Agent } from "./windows/Agent.tsx";
import { scheduled } from "./windows/agent/parts.tsx";
import { Access } from "./windows/Access.tsx";
import { Setup } from "./Setup.tsx";
import { Onboard } from "./Onboard.tsx";
import { Keep } from "./Keep.tsx";
import { Storage } from "./Storage.tsx";

/** The intro's words until the site is live and the agent connected; after that the page shows `LiveIntro`. */
const intro = (p: P) => !p.live
  ? p.setup.agentConnected
    ? "Your agent is connected. Paste the message above and it adds the tag. The first visit makes the site live."
    : "Paste the message above into your agent: it connects and adds the tag. Then it reads the numbers and tells you what to improve."
  : "Your site is sending visits. Use Install with AI above so your agent can read them.";

export function ProjectPage({ p, window: w, openWindow }: { p: P; window?: string; openWindow: (w?: string) => void }) {
  const qc = useQueryClient();
  const { selfHosted } = useInstall();
  const nav = useNavigate();
  const skills = useSkills(p.id).data;
  const connectors = useConnectorsList(p).data;
  const sources = useSources(p.id).data;
  const waits = needsYou(useSecurity(p.id, p.role).data, new Date());
  // back from a tool's or a source's sign-in: say how it went once, then drop `connect` so a reload doesn't say it again.
  // A source comes back to its tool's page (`src:<kind>`, now `connections/tool:<kind>`); a connector to `connectors`, now the list.
  const returned = useRef(false);
  useEffect(() => {
    if (returned.current) return;
    returned.current = true;
    const q = new URLSearchParams(location.search).get("connect");
    if (!q) return;
    const source = w?.startsWith("connections/tool:");
    if (q === "done") toast(source ? "Connected. Your agent reads it from the next sync" : "Connected. Everyone on the project can act through it with their agent");
    if (q === "failed") toast(source ? "It didn’t give access. Try again" : "It didn’t give access. Try connecting again");
    void nav({ to: "/projects/$id", params: { id: p.id }, search: w ? { w } : {}, replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pulse = usePulse(p.id, p.live).data;
  // every day after setup: the project is live (a verified domain, or go_live) and the agent reads it, so the live line and Storage show
  const live = p.live && p.setup.agentConnected;
  const since = p.verifiedAt ? ` since ${day(p.verifiedAt)}` : "";
  // Check again (Site): opens the site in a new tab (its first visit with the tag is the proof the site is theirs), then watches for
  // a minute: the server reads the page once, and the project is asked again every 3 s until the edge reports the tag.
  const [checking, setChecking] = useState(false);
  const isLive = () => !!qc.getQueryData<P>(["project", p.id])?.verifiedAt;
  const readSite = async () => {
    const fresh = await api<P>(`/projects/${p.id}/check`, { method: "POST", body: {} }).catch(() => null);
    if (fresh) qc.setQueryData(["project", p.id], fresh);
  };
  const check = () => {
    if (!p.domain) return; // no address yet: nothing to open
    window.open(`https://${p.domain}`, "_blank", "noopener"); // in the click itself, so no popup blocker stops it
    setChecking(true);
    void (async () => {
      try {
        await readSite();
        for (const end = Date.now() + 60_000; !isLive() && Date.now() < end;) {
          await new Promise(r => setTimeout(r, 3000));
          await qc.refetchQueries({ queryKey: ["project", p.id] });
        }
        if (!isLive()) await readSite();
        if (!isLive()) toast("Not on the site yet. Add the tag, deploy, then check again.");
      } finally { setChecking(false); }
    })();
  };

  return <>
    <section className="intro">
      {live && pulse
        ? <Lead live title="Headless web analytics, built for agents" sub={<><b>{n(pulse.visitorsNow)}</b> {pulse.visitorsNow === 1 ? "visitor" : "visitors"} live now on {label(p)}</>} />
        : <Lead title="Headless web analytics, built for agents" sub={`${label(p)}, ${p.live ? `live${since}` : "not verified, not tracking yet"}`} />}
      {live ? <>
        <p className="body">Your agents read the analytics now. They monitor every visit, every source, and your business context, flag what’s wrong before anyone looks, and tell your team exactly what to fix.</p>
        <p className="body">Privately, on your terms. <button className="lnk" type="button" onClick={() => nav({ to: "/security" })}>How we keep your data safe</button></p>
      </> : <p className="body">{intro(p)}</p>}
    </section>
    {live && pulse && <Storage pulse={pulse} selfHosted={selfHosted} onUpgrade={() => openWindow("keep")} />}
    <Setup p={p} openTracking={() => openWindow("site")} skills={skills} openSkills={() => openWindow("agent")} sources={sources} openSources={() => openWindow("connections")} scheduled={scheduled} />
    <section>
      <h2 className="label">Settings</h2>
      <Row icon="code" title="Site" sub={p.live ? `Live${since}` : "Nothing is tracked until it’s on the site"}
        badge={p.live ? null : <NotVerified />} right={<Icon n="arrow" />} onClick={() => openWindow("site")} />
      <Row icon="unplug" title="Connections" sub={sources || connectors ? connectionsLine(mergeTools(sources, connectors)) : ""} right={<Icon n="arrow" />} onClick={() => openWindow("connections")} />
      <Row icon="bolt" title="Agent" sub={agentLine(p.setup.agentConnected, skills)} right={<Icon n="arrow" />} onClick={() => openWindow("agent")} />
      <Row icon="shield" title="Access" sub="Who gets in, and what waits for a yes" right={<Icon n="arrow" />} onClick={() => openWindow("access")}
        badge={waits ? <i className="w-attn" title="Something waits for your yes"><span className="vh">Needs you</span></i> : null} />
    </section>
    {(w === "site" || w?.startsWith("site/")) && <Stage cap="Site" onClose={() => openWindow()}>
      <Site p={p} w={w} go={openWindow} visitsToday={pulse?.visitsToday} onCheck={check} checking={checking} />
    </Stage>}
    {(w === "connections" || w?.startsWith("connections/")) && <Stage cap="Connections" onClose={() => openWindow()}>
      <Connections p={p} w={w} go={openWindow} />
    </Stage>}
    {(w === "agent" || w?.startsWith("agent/")) && <Stage cap="Agent" onClose={() => { if (!leaveBlocked()) openWindow(); }}>
      <Agent p={p} w={w} go={openWindow} />
    </Stage>}
    {(w === "access" || w?.startsWith("access/")) && <Stage cap="Access" onClose={() => openWindow()}>
      <Access p={p} w={w} go={openWindow} />
    </Stage>}
    {w === "start" && <Onboard p={p} sources={sources} onCheck={check} checking={checking} go={openWindow} />}
    {showsKeep(w, selfHosted) && <Stage cap="Storage" short onClose={() => openWindow()}><Keep p={p} /></Stage>}
  </>;
}

const n = (x: number) => x.toLocaleString("en");
