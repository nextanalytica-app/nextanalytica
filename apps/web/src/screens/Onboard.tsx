/**
 * The first run, for someone who typed their site on the landing: three steps in one window. Add the site (AddProject
 * shows the first), put the tag on it, then connect a source if they like. The second and third open on the new
 * project's page (`?w=start`), from what the page already knows: the tag line, whether the tag was seen, the sources.
 */
import { useState } from "react";
import { label, type Project, type Sources } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { onboardMessage } from "../lib/onboard.ts";
import { useInstall } from "../lib/queries.ts";
import { PM, sdkInit } from "../lib/tag.ts";
import { Code, copyLater, Modal } from "../ui/kit.tsx";

const STEPS = ["Add site", "Install the tag", "Connect sources (optional)"];

/** Where the person is: the steps behind are ticked, the one they are on is in ink. */
export function Steps({ at }: { at: number }) {
  return <ol className="ob-steps">{STEPS.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "on" : ""} aria-current={i === at ? "step" : undefined}>
    <i>{i < at && <Icon n="check" />}</i>{s}</li>)}</ol>;
}

const WAYS = [["agent", "Your agent"], ["script", "Script"], ["npm", "npm"]] as const;
type Way = typeof WAYS[number][0];

export function Onboard({ p, sources, onCheck, checking, go }: { p: Project; sources?: Sources; onCheck: () => void; checking: boolean; go: (w?: string) => void }) {
  const [at, setAt] = useState(1);
  const [way, setWay] = useState<Way>("agent");
  const { selfHosted, tag } = useInstall();
  const close = () => go();
  if (at === 1) return (
    <Modal onClose={close} label="Install the tag">
      <Steps at={1} />
      <h2>Install the tag</h2><p>One line on {label(p)}. Its first visit proves the site is yours.</p>
      <div className="seg ob-seg" role="tablist">{WAYS.map(([k, name]) => <button key={k} type="button" role="tab" aria-selected={way === k} className={way === k ? "on" : ""} onClick={() => setWay(k)}>{name}</button>)}</div>
      {way === "agent" && <div className="ob-way">
        <p>Paste one message into Claude Code, Cursor or Codex. It adds our server, signs in and puts the tag in your code.</p>
        <button className="btn dark ob-wide" type="button" onClick={() => copyLater(onboardMessage(label(p), p.setup.agentConnected), "Copied. Paste it into your agent.")}>Copy setup message</button>
      </div>}
      {way === "script" && <div className="ob-way"><p>Paste this line in the &lt;head&gt; of every page.</p><Code text={p.tag} /></div>}
      {way === "npm" && <div className="ob-way">
        <p>Install the package.</p><Code text={PM.npm} />
        <p>Start it once, when your site starts.</p><Code text={sdkInit(p.token, selfHosted ? tag : undefined)} />
      </div>}
      <p className={`ob-live${p.live ? " yes" : ""}`} role="status"><i />{p.live ? `Live on ${label(p)}` : `Waiting for the first visit on ${label(p)}`}
        {!p.live && p.domain && <button className="lnk" type="button" disabled={checking} onClick={onCheck}>{checking ? "Checking…" : "Check now"}</button>}</p>
      <div className="row-end"><button type="button" className="btn" onClick={close}>Skip for now</button>
        <button type="button" className="btn dark" onClick={() => setAt(2)}>{p.live ? "Continue" : "I’ve added it"}</button></div>
    </Modal>
  );
  const pick = (sources?.recommended ?? []).map(k => sources!.sources.find(s => s.kind === k)).filter((s): s is NonNullable<typeof s> => !!s && s.available).slice(0, 4);
  return (
    <Modal onClose={close} label="Connect sources">
      <Steps at={2} />
      <h2>Connect sources</h2><p>Your agent then reads ad spend, search and revenue next to the visits. You can do this later in Connections.</p>
      <ul className="ob-src">{pick.map(s => <li key={s.kind}><span><b>{s.name}</b><em>{s.desc}</em></span>
        {s.connected ? <span className="ob-on"><Icon n="check" />Connected</span>
          : sources?.canConnect && <button className="btn" type="button" onClick={() => go(`connections/tool:${s.kind}`)}>Connect</button>}</li>)}</ul>
      <div className="row-end"><button type="button" className="btn" onClick={() => setAt(1)}>Back</button>
        <button type="button" className="btn dark" onClick={close}>Open my project</button></div>
    </Modal>
  );
}
