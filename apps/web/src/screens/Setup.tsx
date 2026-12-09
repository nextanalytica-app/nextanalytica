/**
 * The setup checklist on a project's page (E7.8, prototype `stepsRail`): onboard your agent, add the tag, choose what
 * to monitor, ask your agent, and connecting sources (optional). Each card is done from real state: the agent's sign-in,
 * the tag seen on the site, a source connected, a skill of yours on, the agent's first read of this project in
 * `mcp_call_log`. The row goes away once all but the optional one are done.
 */
import { label, type Project, type Skills, type Sources } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { MONO_MARKS } from "../lib/marks.ts";
import { sourcesCard } from "../lib/tools.ts";
import { onboardMessage } from "../lib/onboard.ts";
import { copy, copyLater } from "../ui/kit.tsx";

export const question = (domain: string) => `How did ${domain} do this week?`;

/** The four cards' pictures; the landing shows them for "your site" with the built-in skills. */
export const STEP_VIZ = {
  ai: (domain: string, cta = "Install with AI") => <div className="sv-onb"><span className="sv-cta"><span className="cta-marks">{MONO_MARKS.map((m, i) => <i key={i} dangerouslySetInnerHTML={{ __html: m }} />)}</span>{cta}</span>
    <div className="sv-term"><b>Connect yourself to nextanalytica, the analytics for {domain}.</b><span>Added the connector. Signed in. Reading {domain}…</span></div></div>,
  tag: (domain: string) => <div className="sv-browser"><div className="sv-bar"><i /><i /><i /><span>{domain}</span></div>
    <div className="sv-code"><b /><b style={{ width: "70%" }} /><em>&lt;script src="t.js"&gt;</em><b style={{ width: "56%" }} /><b style={{ width: "80%" }} /></div></div>,
  // the vendors' marks, as on the prototype's card
  src: (sites = ["ads.google.com", "meta.com", "stripe.com", "linkedin.com"]) => <div className="sv-logos">{sites.map(d => <i key={d}><img src={`https://www.google.com/s2/favicons?domain=${d}&sz=128`} alt="" /></i>)}</div>,
  sk: (shown: { name: string; when: string }[]) => <div className="sv-stack">{shown.map((x, i) => <span key={x.name} style={{ ["--i" as string]: i }}><b>{x.name}</b><em>{x.when}</em></span>)}</div>,
  ask: () => <div className="sv-chat"><span className="q">How did the site do this week?</span><span className="ai">Visits up 8%. Phone visitors leave /pricing, the headline is too long. Here’s a shorter one.</span></div>,
};

/** `scheduled`: whether skills can run on a schedule here (the Agent window's parts.tsx); without, a built-in's schedule isn't shown. */
export function Setup({ p, openTracking, skills, openSkills, sources, openSources, scheduled }: { p: Project; openTracking: () => void; skills?: Skills; openSkills: () => void; sources?: Sources; openSources: () => void; scheduled: boolean }) {
  const card = sourcesCard(sources);
  const srcOn = sources?.sources.filter(x => x.connected).length ?? 0;
  const on = skills?.yours.filter(x => x.on) ?? [];
  const timed = on.filter(x => x.schedule).length;
  const shown = (on.length ? on : [...(skills?.more ?? [])]).slice(0, 3);
  const steps = [
    {
      key: "s-ai", name: "Install with AI", todo: "Copy one message into Claude, Cursor or Codex", did: "Your agent is connected", done: p.setup.agentConnected, copy: true,
      go: () => copyLater(onboardMessage(label(p), p.setup.agentConnected), "Copied. Paste it into your agent."),
      viz: STEP_VIZ.ai(label(p)),
    },
    {
      key: "s-tag", name: "Add the tag", todo: "Your agent can add it for you", did: `Live on ${label(p)}`, done: p.live, copy: false,
      go: openTracking,
      viz: STEP_VIZ.tag(label(p)),
    },
    {
      key: "s-src", name: "Connect sources", todo: card.todo, did: `${srcOn} connected`, done: srcOn > 0, copy: false, opt: true,
      go: openSources,
      viz: STEP_VIZ.src(card.sites),
    },
    {
      key: "s-sk", name: "Choose what to monitor", todo: scheduled ? "Skills on a schedule tell you in chat what they find" : "Skills tell you in chat what they find",
      did: `${on.length} ${on.length === 1 ? "skill" : "skills"}${timed ? `, ${timed} on a schedule` : ""}`, done: on.length > 0, copy: false,
      go: openSkills,
      viz: STEP_VIZ.sk(shown.map(x => ({ name: x.name, when: "schedule" in x ? (x as { schedule: { words: string } | null }).schedule?.words ?? "When you ask" : (scheduled ? x.default_schedule : null) ?? "When you ask" }))),
    },
    {
      key: "s-ask", name: "Ask your agent", todo: "It reads the numbers and tells you what to fix", did: "Your agent answered its first question", done: p.setup.agentRead, copy: true,
      go: () => copy(question(label(p)), "Question copied. Paste it into your agent."),
      viz: STEP_VIZ.ask(),
    },
  ];
  const done = steps.filter(s => s.done).length;
  if (steps.every(s => s.done || ("opt" in s && s.opt))) return null; // sources are optional: the row goes without them
  const next = steps.findIndex(s => !s.done && !("opt" in s && s.opt));
  return (
    <section className="wide">
      <h2 className="label">Setup checklist<span className="lcount">{done} of {steps.length} done</span></h2>
      <div className="rail steps">{steps.map((s, i) => (
        <button key={s.key} type="button" className={`wcard step ${s.key}${s.done ? " done" : ""}`} onClick={s.go}>
          <div className="viz">{s.viz}</div>
          <span className="sarr" title={s.copy ? "Copy" : "Open"}><Icon n={s.copy ? "copy" : "arrow"} /></span>
          <span className="wfoot"><span className="wt">{s.name}</span><span className="ws">{s.done ? s.did : i === next ? `Next. ${s.todo}` : s.todo}</span></span>
        </button>
      ))}</div>
    </section>
  );
}
