/**
 * The idea stack in the header (IDEAS.md; prototype `qCard`, `actionPill`): one card per kind, in the order a project
 * grows (teach, build, watch, fix). An open card goes to a place here; a copy card copies a message for your agent.
 * Ideas your own agent left come first in their kind. "More ideas" moves every kind to its next idea.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fits, IDEA_KINDS, IDEAS, type Idea, type IdeaKind } from "@nextanalytica/core/ideas";
import { api, label, type Project } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { useConnectorsList, useKnowledge, useSkills, useSources } from "../lib/queries.ts";
import { THUMB_ART } from "../lib/thumbs.ts";
import { copy } from "../ui/kit.tsx";

type Card = Omit<Idea, "prompt"> & { prompt?: (d: string) => string; mine?: boolean };
type AgentIdeas = { agent: { id: string; kind: IdeaKind; q: string; sub: string; thumb: string; when: string | null; prompt: string }[] };
const PLACE: Record<string, ["book" | "bolt", string]> = { knows: ["book", "About the business"], sk: ["bolt", "the skill"], skills: ["bolt", "Agent"] };

export function IdeaStack({ p, openWindow }: { p: Project; openWindow: (w: string) => void }) {
  const k = useKnowledge(p.id).data, sk = useSkills(p.id).data, conn = useConnectorsList(p).data, src = useSources(p.id).data;
  const agent = useQuery<AgentIdeas>({ queryKey: ["ideas", p.id], queryFn: () => api<AgentIdeas>(`/projects/${p.id}/ideas`) }).data;
  const [turn, setTurn] = useState<Record<string, number>>({});
  const [done, setDone] = useState<string | null>(null);
  const [swap, setSwap] = useState(0);
  if (!k || !sk) return null;

  const facts = {
    knows: !!k.instructions.body.trim() || k.memory.length > 0,
    // `src:<kind>` holds for a source connected here: its catalogue kind (gads, meta, gsc, stripe, ...)
    sources: (src?.sources ?? []).filter(x => x.connected && x.connected.status === "connected").map(x => x.kind),
    // `mcp:<kind>` holds for a connector that works for the team now: its catalogue id, as the connector's kind
    connectors: (conn?.connected ?? []).filter(c => c.status === "connected" && !c.blocked).map(c => c.kind),
    skills: sk.yours.filter(x => x.on).map(x => x.slug), keepDays: p.keepDays,
  };
  const all: Card[] = [...(agent?.agent ?? []).map(x => ({ ...x, act: "copy" as const, thumb: x.thumb as Idea["thumb"], when: x.when ?? undefined, prompt: () => x.prompt, mine: true })), ...IDEAS];
  const of = (kind: IdeaKind) => all.filter(x => x.kind === kind && fits(x.when, facts));
  const kinds = IDEA_KINDS.filter(kind => of(kind).length);
  const at = (kind: IdeaKind) => { const l = of(kind); return l[(turn[kind] ?? 0) % l.length]!; };
  /** sk:<slug> is a built-in skill's page; its id comes from this member's Agent window. */
  const skillWin = (slug: string) => { const s = [...sk.yours, ...sk.more, ...sk.team].find(x => x.slug === slug && x.origin === "builtin"); return s ? `agent/skill:${s.id}` : "agent/skills"; };

  const use = (x: Card) => {
    void api(`/projects/${p.id}/ideas/${x.id}/used`, { method: "POST", body: {} }).catch(() => {});
    if (x.act === "open") return openWindow(x.to === "knows" ? "agent/about" : x.to === "skills" ? "agent/skills" : skillWin(x.to!.slice(3)));
    void copy(x.prompt!(label(p)), "Copied. Paste it into your agent.");
    setDone(x.id); setTimeout(() => setDone(d => (d === x.id ? null : d)), 1800);
  };

  // a labelled group; every card is in the tab order, and focus inside fans the stack out like hover does
  return <div className="qstack" role="group" aria-label="Ideas for your agent">
    {kinds.map((kind, i) => {
      const x = at(kind), open = x.act === "open", [pic, where]: ["book" | "bolt", string] = open ? PLACE[x.to!.split(":")[0]!]! : ["book", ""];
      const th = THUMB_ART[x.thumb ?? "doc"] ?? THUMB_ART.doc!, isDone = done === x.id;
      const hint = open ? `Opens ${where}` : x.mine ? "Your agent’s idea. Copy it back" : "Copy for your agent";
      return <div key={`${kind}:${x.id}:${swap}`} className={`qcard ${open ? "is-open" : "is-copy"}${isDone ? " done" : ""}${swap ? " swap" : ""}`} style={{ ["--i" as string]: i }}>
        <button className="qmain" type="button" aria-label={open ? `Open ${where}: ${x.q}` : `Copy “${x.q}” for your agent`} onClick={() => use(x)}>
          {isDone ? <span className="qthumb" style={{ background: th.bg }}><Icon n="check" /></span>
            : open ? <span className="qthumb place"><Icon n={pic} /></span>
            : <span className="qthumb" style={{ background: th.bg }} dangerouslySetInnerHTML={{ __html: th.h }} />}
          <span className="qtx"><span>{x.q}</span>{isDone ? <span>Copied. Paste it into your agent.</span> : <span className="qsub"><em>{x.sub}</em><em>{hint}</em></span>}</span>
          <span className="qcta"><Icon n={open ? "arrow" : "copy"} /></span>
        </button>
      </div>;
    })}
    <button className="qmore" type="button" onClick={() => { setTurn(t => Object.fromEntries(kinds.map(kd => [kd, (t[kd] ?? 0) + 1]))); setSwap(s => s + 1); }}><Icon n="refresh" />More ideas</button>
  </div>;
}
