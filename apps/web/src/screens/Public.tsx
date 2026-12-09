/**
 * The public pages (BACKLOG E14.3; prototype `landing`, `changesPage`, `legalPage`): the landing for people who
 * aren't signed in, and Changes, Security, Privacy and Terms for everyone.
 */
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BRANDS } from "../lib/brands.ts";
import { AGENT_LOGOS, MONO_MARKS } from "../lib/marks.ts";
import { Icon, type IconName } from "../lib/icons.tsx";
import { startDepth } from "../lib/depth.js";
import { CHANGES, LEGAL, LEGAL_PAGES, LEGAL_UPDATED } from "../lib/legal.ts";
import { genericOnboard, HERO, REPO_URL, sitePages } from "../lib/site.ts";
import { copy, Menu, toast } from "../ui/kit.tsx";
import { useConfig } from "../lib/queries.ts";
import { BUILTIN_SKILLS, describeCron } from "@nextanalytica/core/skills";

export const PUBLIC_PAGES = ["changes", "security", "privacy", "terms", "subprocessors", "tools/ai-visibility-check"] as const;
export type PublicPage = typeof PUBLIC_PAGES[number];

/** The skills the window shows on a schedule: the first three built in, with their own times. */
const DEMO_SKILLS = BUILTIN_SKILLS.slice(0, 3).map(b => ({ name: b.name, when: b.schedule ? describeCron(b.schedule) : "When you ask" }));

/**
 * A public page's tab title, as its prerendered HTML has it; the app's own screens go back to the plain name. A page
 * opened from the footer or See also starts at its top: the scrolling card stays the same between pages.
 */
function usePageTitle(path: string) {
  useEffect(() => {
    document.querySelector(".card")?.scrollTo(0, 0);
    const title = sitePages().find(p => p.path === path)?.title;
    if (title) document.title = title;
    return () => { document.title = "nextanalytica"; };
  }, [path]);
}

/**
 * The setup message's button: a black pill with the agents' marks, named for what a tap does. Both labels sit in one
 * cell, so the pill keeps its width when it changes.
 */
/** A domain from what the person typed ("https://Example.com/pricing" is "example.com"), or "" when it isn't one. */
export const cleanDomain = (v: string) => {
  const d = v.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
  return d.length < 80 && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : "";
};
/** The setup message, naming the person's site when they gave one. The name stays on this page: it goes nowhere but the clipboard. */
const onboardFor = (site: string) => site ? genericOnboard.replace("for my website.", `for ${site}.`) : genericOnboard;

/** The one action: an optional field for the site's address, and the button that copies the message written for it. */
/** What the tag counts, as the headline's first word: it starts as the page's own title says and then takes turns. */
const SWAP = ["Web", "App"];
function Swap() {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (still()) return;
    const t = setInterval(() => setI(n => (n + 1) % SWAP.length), 2800);
    return () => clearInterval(t);
  }, []);
  // plain type like the rest of the headline; the word comes up when it changes
  return <span className="hero-swap" aria-hidden="true"><span key={i}>{SWAP[i]}</span></span>;
}

function InstallBlock({ done, open, site, name, setSite, copyMessage, bare }: { done: boolean; open: boolean; site: string; name: string; setSite: (v: string) => void; copyMessage: () => void; bare?: boolean }) {
  return <form className="cta-row" onSubmit={e => {
    e.preventDefault();
    // with a site: on to Sign in, which makes the account, and the site is waiting in Add a project after it
    if (name) return location.assign(`/signin?add=${encodeURIComponent(name)}`);
    if (site.trim()) return toast("Type the site’s address, like yoursite.com");
    copyMessage();
  }}>
    {!bare && <label className="cta-site">
      <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><circle cx="10" cy="10" r="7.25" /><path d="M2.75 10h14.5M10 2.75c2.2 2.3 2.2 12.2 0 14.5M10 2.75c-2.2 2.3-2.2 12.2 0 14.5" /></svg>
      <span className="vh">Your site, to name it in the message</span>
      <input type="text" inputMode="url" autoComplete="url" autoCapitalize="off" spellCheck={false} placeholder="yoursite.com (optional)" value={site} onChange={e => setSite(e.target.value)} />
    </label>}
    <button className={`cta${done ? " done" : ""}`} type="submit">
      <span className="cta-st" aria-hidden={done}>{!site.trim() && <span className="cta-marks">{MONO_MARKS.map((m, i) => <i key={i} dangerouslySetInnerHTML={{ __html: m }} />)}</span>}{name ? <span>Add to <b>{name}</b></span> : site.trim() ? "Add to my site" : "Copy setup message"}</span>
      <span className="cta-st" aria-hidden={!done}><Icon n="check" />Copied</span>
    </button>
  </form>;
}

/** The example week the window shows: visits by day. Made up, and labelled so. */
const DEMO_DAYS = [148, 171, 166, 203, 189, 214, 193];

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Text that arrives a few words at a time, as an agent writes it. The words still to come hold their place, so nothing under it moves. */
function Stream({ text, wait }: { text: string; wait: number }) {
  const words = text.split(" ");
  const [n, setN] = useState(() => still() ? words.length : 0);
  useEffect(() => {
    if (n >= words.length) return;
    const t = setTimeout(() => setN(k => Math.min(words.length, k + 2)), n ? 55 : wait);
    return () => clearTimeout(t);
  }, [n, wait, words.length]);
  return <>{words.slice(0, n).join(" ")}<span className="aw-tocome" aria-hidden={n < words.length}>{n ? " " : ""}{words.slice(n).join(" ")}</span></>;
}

/** The week before, for the dashed line the chart compares against. Made up too. */
const DEMO_BEFORE = [139, 160, 155, 183, 176, 193, 183];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const num = (n: number) => n.toLocaleString("en-US"), usd = (n: number) => `$${num(n)}`;

/** A straight line through the points, as the chart view draws it. */
const line = (p: [number, number][]) => p.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

type Kind = "line" | "bar" | "table";
const KINDS: Record<Kind, string> = { line: "Line", bar: "Bar", table: "Table" };
/**
 * One made-up answer, in the shape the chart view gets: names and their numbers, the period before when there is one,
 * and the ways it can be drawn (the first is how it opens). `steps` is a funnel; `rows` a table with its own columns.
 */
type Answer = {
  name: string; period: string; pick: string; now?: string; labels: string[]; values: number[]; prev?: number[]; ticks?: string[];
  kinds: Kind[]; fmt?: (n: number) => string; top?: number; steps?: boolean; cols?: string[]; rows?: string[][]; bad?: number;
};

/** Numbers over days: a line with a point for each day or a bar for each, over the period before, and what a day holds under the pointer. `flat` is the chart before there is anything to draw. */
function Plot({ a, compare, bars, flat }: { a: Answer; compare: boolean; bars?: boolean; flat?: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 700, H = 130, n = a.values.length, f = a.fmt ?? num, was = compare ? a.prev : undefined;
  const all = [...a.values, ...(was ?? [])], hi = Math.max(...all), lo = bars ? 0 : Math.min(...all);
  const top = hi + (hi - lo) * 0.18, bot = bars ? 0 : lo - (hi - lo) * 0.16;
  const x = (i: number) => bars ? (i + 0.5) * W / n : i * W / (n - 1), y = (v: number) => H - (v - bot) / (top - bot) * H;
  const pts = (d: number[]) => d.map((v, i): [number, number] => [x(i), y(v)]), now = pts(a.values), bw = W / n * (was ? 0.34 : 0.56);
  return <div className={`aw-chart${flat ? " flat" : ""}`}>
    <div className="aw-plot" onPointerLeave={() => setAt(null)} onPointerMove={e => {
      const r = e.currentTarget.getBoundingClientRect(), k = (e.clientX - r.left) / r.width;
      setAt(Math.max(0, Math.min(n - 1, bars ? Math.floor(k * n) : Math.round(k * (n - 1)))));
    }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {[0.25, 0.5, 0.75].map(g => <line key={g} className="g" x1="0" x2={W} y1={H * g} y2={H * g} />)}
        {flat ? <line className="was" x1="0" x2={W} y1={H - 8} y2={H - 8} /> : bars ? <g className="cols">
          {was?.map((v, i) => <rect key={i} className="was" x={x(i) - bw} y={y(v)} width={bw} height={H - y(v)} />)}
          {a.values.map((v, i) => <rect key={i} className={at === i ? "on" : ""} x={was ? x(i) : x(i) - bw / 2} y={y(v)} width={bw} height={H - y(v)} />)}
        </g> : <g className="drawn">
          {was && <path className="was" d={line(pts(was))} />}
          <path className="now" d={line(now)} />
        </g>}
      </svg>
      {!flat && !bars && now.map(([px, py], i) => (n <= 14 || at === i) && <i key={i} className={`mw-pt${at === i ? " on" : ""}`} style={{ left: `${px / W * 100}%`, top: `${py / H * 100}%` }} />)}
      {!flat && at !== null && <>
        {!bars && <i className="mw-at" style={{ left: `${x(at) / W * 100}%` }} />}
        <div className={`mw-tip${at > (n - 1) / 2 ? " l" : ""}`} style={{ left: `${x(at) / W * 100}%` }}>
          <b>{a.labels[at]}</b>
          <span><i />{a.now ?? a.name}<u>{f(a.values[at]!)}</u></span>
          {was && <span><i className="was" />Previous period<u>{f(was[at]!)}</u></span>}
        </div></>}
    </div>
    <div className={`aw-axis${bars ? " mid" : ""}`}>{(a.ticks ?? a.labels).map(d => <span key={d}>{d}</span>)}</div>
  </div>;
}

const share = (n: number, of: number) => `${Math.round(n / of * 100)}%`;
/** The answer drawn one of its ways: over days, as a bar for each name, as a funnel's columns, or as a table. */
function Drawn({ a, kind, compare }: { a: Answer; kind: Kind; compare: boolean }) {
  const f = a.fmt ?? num, first = a.values[0]!, was = compare ? a.prev : undefined;
  if (kind === "table") {
    const head = a.rows ? a.cols! : a.steps ? ["Step", "People", "Of first", "From previous"] : ["", a.now ?? a.name, ...(was ? ["Previous period"] : [])];
    const rows = a.rows ?? a.labels.map((l, i) => a.steps ? [l, num(a.values[i]!), share(a.values[i]!, first), i ? share(a.values[i]!, a.values[i - 1]!) : "–"] : [l, f(a.values[i]!), ...(was ? [f(was[i]!)] : [])]);
    return <div className="mw-scroll"><table className="mw-table">
      <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r[0]} className={a.rows && a.bad === i ? "bad" : ""}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table></div>;
  }
  if (a.steps) return <>
    <div className="mw-fun" style={{ gridTemplateColumns: `repeat(${a.values.length},minmax(0,1fr))` }}>{a.values.map((v, i) => <div key={a.labels[i]} title={i ? `From the previous step: ${share(v, a.values[i - 1]!)}` : undefined}>
      <span><i style={{ height: share(v, first) }} /></span><em>{a.labels[i]}</em><b>{num(v)}</b><u>{share(v, first)}</u></div>)}</div>
    <p className="mw-note">Overall conversion {share(a.values.at(-1)!, first)}, {num(a.values.at(-1)!)} of {num(first)}</p></>;
  if (a.kinds.includes("line")) return <>
    <p className={`mw-key${kind === "bar" ? " bar" : ""}`}><span>{a.now}</span>{was && <span>Previous period</span>}</p>
    <Plot a={a} compare={compare} bars={kind === "bar"} /></>;
  const max = a.top ?? Math.max(...a.values);
  return <div className="mw-bars">{a.labels.map((l, i) => <Fragment key={l}><em>{l}</em><span><i style={{ width: `${a.values[i]! / max * 100}%` }} /></span><u>{f(a.values[i]!)}</u></Fragment>)}</div>;
}

const EXPAND = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>;
/**
 * One answer as the chart view shows it in the agent, and working the same way: its name and period, the menu of ways
 * to draw it, Options (the period, and the comparison when there is one), the drawing, and under it the button that
 * gives it the whole pane, beside our name. `of` holds the answer for each period it offers. The window's panes are
 * made of these, so the example looks and answers like what a person gets.
 */
function View({ of, flat, note }: { of: Answer[]; flat?: boolean; note?: string }) {
  const [p, setP] = useState(0), a = of[p]!;
  const [kind, setKind] = useState<Kind>(a.kinds[0]!), [compare, setCompare] = useState(true);
  const [open, setOpen] = useState<null | "kind" | "options">(null), [full, setFull] = useState(false), [live, setLive] = useState(false);
  const ctl = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!(e.target instanceof Node && ctl.current?.contains(e.target))) setOpen(null); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    document.addEventListener("click", out); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", out); document.removeEventListener("keydown", key); };
  }, [open]);
  const flip = (w: "kind" | "options") => { setLive(true); setOpen(o => o === w ? null : w); };
  return <div className={`mw${full ? " full" : ""}${live ? " live" : ""}`}>
    <div className="mw-h"><b>{a.name}</b><span>{a.period}</span><span className="mw-c" ref={ctl}>
      <span className="mw-pw"><button type="button" disabled={flat} aria-expanded={open === "kind"} aria-label={`Chart type: ${KINDS[kind]}`} onClick={() => flip("kind")}>{KINDS[kind]}<i aria-hidden="true">▾</i></button>
        {open === "kind" && <span className="mw-pop menu" role="group" aria-label="Chart type">{a.kinds.map(k => <button key={k} type="button" aria-pressed={k === kind} onClick={() => { setKind(k); setOpen(null); }}>{KINDS[k]}</button>)}</span>}</span>
      <span className="mw-pw"><button type="button" disabled={flat} aria-haspopup="dialog" aria-expanded={open === "options"} onClick={() => flip("options")}>Options</button>
        {open === "options" && <span className="mw-pop panel" role="dialog" aria-label="Options">
          <label><span>Period</span><select value={p} onChange={e => setP(+e.target.value)}>{of.map((x, i) => <option key={x.pick} value={i}>{x.pick}</option>)}</select></label>
          {a.prev && <button type="button" aria-pressed={compare} onClick={() => setCompare(c => !c)}>Compare</button>}
        </span>}</span>
    </span></div>
    {flat ? <Plot a={a} compare={false} flat /> : <Drawn a={a} kind={kind} compare={compare} />}
    {note && <p className="mw-note">{note}</p>}
    <div className="mw-f"><button type="button" aria-pressed={full} aria-label={full ? "Back to the answer" : "Show larger"} onClick={() => { setLive(true); setFull(v => !v); }}>{EXPAND}</button><span>nextanalytica</span></div>
  </div>;
}

/** The example answers. All made up, and the window says so. */
const WEEK = "Nov 30 – Dec 6, 2026", AS_ASKED = "As asked";
const day = (i: number, o: Intl.DateTimeFormatOptions) => new Date(Date.UTC(2026, 10, 7 + i)).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
const MONTH = Array.from({ length: 30 }, (_, i) => i > 22 ? DEMO_DAYS[i - 23]! : Math.round(112 + i * 1.7 + [0, 15, 10, 27, 19, 31, 17][(i + 5) % 7]!));
const VISITS: Answer[] = [
  { name: "visits", period: WEEK, pick: "Last 7 days", now: "This week", labels: DAY_NAMES.map((d, i) => `${d}, ${day(23 + i, { month: "short", day: "numeric" })}`), ticks: DAY_NAMES, values: DEMO_DAYS, prev: DEMO_BEFORE, kinds: ["line", "bar", "table"] },
  { name: "visits", period: "Nov 7 – Dec 6, 2026", pick: "Last 30 days", now: "Last 30 days", labels: MONTH.map((_, i) => day(i, { weekday: "short", month: "short", day: "numeric" })), ticks: [0, 7, 15, 22, 29].map(i => day(i, { month: "short", day: "numeric" })), values: MONTH, prev: MONTH.map((v, i) => Math.round(v * 0.9 - i % 3 * 4)), kinds: ["line", "bar", "table"] },
];
const REACHED: Answer[] = [{ name: "reached the plans on /pricing", period: WEEK, pick: AS_ASKED, labels: ["Phone", "Desktop"], values: [29, 84], top: 100, fmt: n => `${n}%`, kinds: ["bar", "table"] }];
const SOURCES = ["Google Ads", "Google search", "AI assistants", "Meta Ads"];
const MONEY: Answer[] = [{
  name: "revenue by source", period: WEEK, pick: AS_ASKED, labels: SOURCES, values: [1240, 910, 420, 90], fmt: usd, kinds: ["table", "bar"],
  cols: ["Source", "Visits", "Spend", "Revenue"], rows: [["Google Ads", "412", "$380", "$1,240"], ["Google search", "356", "–", "$910"], ["AI assistants", "46", "–", "$420"], ["Meta Ads", "198", "$260", "$90"]], bad: 3,
}];
const BY_SOURCE: Answer[] = [{ name: "visits by source", period: WEEK, pick: AS_ASKED, labels: SOURCES, values: [412, 356, 46, 198], kinds: ["bar", "table"] }];
const FORM: Answer[] = [{ name: "sign-up form", period: "Dec 3 – Dec 6, 2026", pick: AS_ASKED, labels: ["Opened the form", "Email", "Phone number", "Signed up"], values: [14, 14, 5, 5], steps: true, kinds: ["bar", "table"] }];

/** The skills that run on a schedule, each with a switch that works: what "choose what to monitor" means. */
function Skills() {
  const [off, setOff] = useState<string[]>([]);
  return <div className="mw live">
    <div className="mw-h"><b>skills</b><span>On a schedule</span></div>
    <ul className="mw-sk">{DEMO_SKILLS.map(x => <li key={x.name}>
      <button type="button" role="switch" aria-checked={!off.includes(x.name)} aria-label={x.name} onClick={() => setOff(o => o.includes(x.name) ? o.filter(n => n !== x.name) : [...o, x.name])} />
      <b>{x.name}</b><span>{off.includes(x.name) ? "Off" : x.when}</span></li>)}</ul>
    <div className="mw-f"><span>Last run: Weekly check-up, 1 finding sent to chat</span><span>nextanalytica</span></div>
  </div>;
}

/** The file the agent changed, as an editor shows it: the two lines it added are marked. */
const DEMO_CODE: [boolean, ReactNode][] = [
  [true, <><b className="k">import</b> {"{ Analytics } "}<b className="k">from</b> <b className="s">'@nextanalytica/tag/next'</b></>],
  [false, ""],
  [false, <><b className="k">export default function</b> <b className="f">RootLayout</b>{"({ children }) {"}</>],
  [false, <>{"  "}<b className="k">return</b> (</>],
  [false, <>{"    "}<b className="t">{"<html>"}</b></>],
  [false, <>{"      "}<b className="t">{"<body>"}</b></>],
  [false, "        {children}"],
  [true, <>{"        "}<b className="t">{"<Analytics />"}</b></>],
  [false, <>{"      "}<b className="t">{"</body>"}</b></>],
  [false, <>{"    "}<b className="t">{"</html>"}</b></>],
  [false, "  )"],
  [false, "}"],
];
const DEMO_STEPS = ["Server added", "Signed in", "Tag in code", "First visit"];

/** What the window shows, one view for each line of the tour beside it: its name, its line, the chat and the pane. */
const VIEWS: { name: string; line: string; q?: string; tools: string; a: string; fix?: [string, string]; act?: string[]; pane: () => ReactNode }[] = [
  {
    name: "Ask what changed", line: "Your agent reads the numbers and comes back with a fix to try.",
    q: "How did the site do this week?", tools: "Read nextanalytica: get_context, query, find_changes",
    a: "Visits are up 8%, mostly from AI assistants. One leak: on phones, 71% leave /pricing before they see the plans. Likely cause: the headline fills the first screen. A shorter one to test:",
    fix: ["Flexible plans for teams of every size and stage", "Pick your plan"], act: ["Open pull request", "Show the page"],
    // the week, and the finding as a bar for each device: how many reach the plans on the page
    pane: () => <><View of={VISITS} /><View of={REACHED} /></>,
  },
  {
    name: "It watches while you ship", line: "Checks run on a schedule and tell you in chat what they found.",
    tools: "Ran Weekly check-up, Monday 09:00",
    a: "Sign-ups fell 18% after Thursday’s release. The new form asks for a phone number, and 9 of 14 people stop at that field. Making it optional is a two-line change.",
    // what is on, and what the last run found: where people stop in the form
    pane: () => <><Skills /><View of={FORM} /></>,
  },
  {
    name: "See which visits pay", line: "Revenue and searches, by the source they came from.",
    q: "Which source pays?", tools: "Read nextanalytica: query, Google Ads, Stripe",
    a: "Google Ads returned $1,240 on $380. Meta Ads returned $90 on $260: its visitors leave /pricing within seconds. Pausing that campaign saves $260 a week.",
    pane: () => <><View of={MONEY} /><View of={BY_SOURCE} /></>,
  },
  // not a line of the tour: the window shows it while the first screen plays the setup, or for a site typed above
  {
    name: "Set it up in one message", line: "Your agent connects, signs you in and adds the tag.",
    q: "Set up nextanalytica for my website.", tools: "Added the server, created the project, called get_tag",
    a: "The tag is in app/layout.tsx and the first visit arrived 40 seconds after I ran the site. Want me to commit it?",
    pane: () => <>
      <div className="aw-ed">
        <div className="aw-ed-tab"><span>app/layout.tsx</span><em>+2</em></div>
        <pre>{DEMO_CODE.map(([add, code], i) => <span key={i} className={add ? "ln add" : "ln"}><u>{i + 1}</u>{code}</span>)}</pre>
      </div>
      <ol className="aw-steps">{DEMO_STEPS.map((t, i) => <li key={t} style={{ animationDelay: `${800 + i * 450}ms` }}><i><Icon n="check" /></i>{t}</li>)}</ol>
      {/* what the setup is for: a visit, counted */}
      <p className="aw-visit"><i /><b>/</b><span>from Google, Chrome on a Mac</span><em>40s after the change</em></p></>,
  },
];

/**
 * What the product looks like: there is no dashboard of ours to show, so it is the person's own agent. A chat on the
 * left (the question, the tools it used, the answer), what it laid out on the right.
 */
/** The agents the window can look like: name, the look's classes, its mark, and the tile the mark sits on (ground, ink). */
const GPT_MARK = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>`;
const logo = (d: string) => `<svg viewBox="0 0 24 24" fill="currentColor"><path d="${d}"/></svg>`;
// in the order developers are likeliest to know them, as we judge it: no measurement behind it
const UIS: [string, string, string, string, string][] = [
  ["Claude Code", "dark term cc", logo(AGENT_LOGOS.claude), "#23262d", "#d97757"], ["Cursor", "dark ide", logo(AGENT_LOGOS.cursor), "#111", "#fff"],
  ["Codex", "dark term cx", GPT_MARK, "#111", "#fff"], ["ChatGPT", "chat gpt", GPT_MARK, "#fff", "#111"], ["Claude", "chat", logo(AGENT_LOGOS.claude), "#d97757", "#fff"],
  ["Gemini CLI", "dark term gm", logo(AGENT_LOGOS.gemini), "#1b1f2e", "#8ab4f8"],
  ["Kimi Code", "dark term km", logo(AGENT_LOGOS.kimi), "#101114", "#fff"], ["Muse Code", "dark term ms", logo(AGENT_LOGOS.meta), "#fff", "#0866ff"],
];
/** The look each line of the tour opens in, whatever the tabs' order. */
const TOUR_UI = ["Claude Code", "Cursor", "ChatGPT", "Claude Code"].map(n => UIS.findIndex(u => u[0] === n));

function AgentWindow({ view, fresh, site }: { view: number; fresh?: boolean; site: string }) {
  const v = VIEWS[view]!;
  const box = <span className="aw-in"><span className="aw-ph">{fresh ? "Ask your agent" : "Ask about your site"}</span><span className="aw-paste">{onboardFor(site).slice(0, 96)}</span><Icon n="arrow" /></span>;
  // the same answer in the agent the person already uses: a chat app, an editor's side panel or a terminal
  const [ui, setUi] = useState(TOUR_UI[view % TOUR_UI.length]!), picked = useRef(false);
  // each step of the tour shows the next agent, until the person picks one themself
  useEffect(() => { if (!picked.current) setUi(TOUR_UI[view % TOUR_UI.length]!); }, [view]);
  return <figure className={`aw ${UIS[ui]![1]}`} aria-label={`An example: ${v.name}`}>
    <div className="aw-bar"><i /><i /><i /><span className="aw-uis" role="group" aria-label="Your agent">{UIS.map(([name, , mark, ground, ink], i) =>
      <button type="button" key={name} aria-pressed={i === ui} aria-label={name} onClick={() => { picked.current = true; setUi(i); }}><span style={{ background: ground, color: ink }} dangerouslySetInnerHTML={{ __html: mark }} /><em>{name}</em></button>)}</span><span className="aw-name" aria-hidden="true">{UIS[ui]![0]}</span>{site && <b>{site}</b>}<em>Example data</em></div>
    {/* where everyone starts: a new chat in their own agent, and nothing known about the site yet */}
    {fresh ? <div className="aw-body fresh" key="fresh">
      <div className="aw-chat"><p className="aw-new">New chat</p>{box}</div>
      <div className="aw-rep">
        <View of={VISITS} flat note="No data yet. It starts with one message." />
      </div>
    </div> : <div className="aw-body" key={view}>
      <div className="aw-chat">
        {v.q && <p className="aw-q">{site ? v.q.replace("my website", site).replace("the site", site) : v.q}</p>}
        <p className="aw-tools"><Icon n="check" />{v.tools}</p>
        <p className="aw-a"><Stream text={v.a} wait={v.q ? 1500 : 1100} /></p>
        {v.fix && <p className="aw-diff"><s>- {v.fix[0]}</s><i>+ {v.fix[1]}</i></p>}
        {v.act && <p className="aw-act">{v.act.map(t => <span key={t}>{t}</span>)}</p>}
        {box}
      </div>
      <div className="aw-rep">{v.pane()}</div>
    </div>}
  </figure>;
}

/** What the product does, each line checked against the docs: a plain grid of a mark, a name and a line, with no cards. */
const FEATURES: [IconName, string, string][] = [
  ["tag", "One tag, every visit", "Who came, from where and which of them converted, on a website or in a React Native app."],
  ["sparkle", "See who ChatGPT sends you", "Visits from ChatGPT, Claude, Perplexity and others get their own channel, and you see the crawlers that read your pages."],
  ["db", "Know what each source earns", "Connect Stripe or Shopify in the cloud, or record an order yourself. See which visits led to revenue, and which payments have no known visit."],
  ["clockdash", "Problems found before you ask", "A weekly check-up, landing page fixes, form drop-off. Skills run on a schedule and bring what they find to your chat."],
  ["search", "Searches next to visits", "Connect Google Search Console or Bing Webmaster Tools and see what people search for, beside the visits."],
  ["shield", "Nothing stored without a yes", "Until a visitor agrees, the tag keeps nothing on the device and identifies nobody."],
];

function Features() {
  return <section className="feat">
    <h2>Everything your agent can read</h2>
    <ul>{FEATURES.map(([n, t, d]) => <li key={t}><Icon n={n} /><h3>{t}</h3><p>{d}</p></li>)}</ul>
  </section>;
}

/** Where the tag goes, as the installation page lists it, in two groups. */
/**
 * Where the tag installs, by kind, each name with its page in the docs. Mobile is React Native and Expo only, and the
 * server group is what sends from a server today (the AI crawler sender, and a CDP's forwarded calls): there are no
 * language SDKs to list. Wix and Squarespace are on Installation.
 */
const P = "platforms/", B = "tracking/ai-app-builders/";
const STACK: [string, [string, string][]][] = [
  ["Web frameworks", [["Next.js", P + "nextjs"], ["React", P + "react"], ["Vue", P + "vue"], ["Nuxt", P + "nuxt"], ["Svelte", P + "svelte"], ["Astro", P + "astro"],
    ["Remix", P + "remix"], ["React Router", P + "react-router"], ["Angular", P + "angular"], ["Gatsby", P + "gatsby"], ["TanStack Start", P + "tanstack"], ["Docusaurus", P + "docusaurus"]]],
  ["Site builders and stores", [["WordPress", "tracking/wordpress"], ["WooCommerce", "tracking/wordpress"], ["Shopify", P + "shopify"], ["Webflow", P + "webflow"], ["Framer", P + "framer"], ["Wix", "tracking/installation"],
    ["Squarespace", "tracking/installation"], ["Google Tag Manager", P + "gtm"], ["Bubble", P + "bubble"]]],
  ["AI app builders", [["Lovable", B + "lovable"], ["Bolt", B + "bolt"], ["v0", B + "v0"], ["Replit", B + "replit"]]],
  ["Mobile", [["React Native", "tracking/react-native"], ["Expo", "tracking/react-native"]]],
  ["Server", [["Cloudflare Workers", "tracking/ai-crawlers"], ["Segment", "tracking/segment-and-rudderstack"], ["RudderStack", "tracking/segment-and-rudderstack"]]],
];
/** The wizard (packages/wizard). The card's words describe the one-command install it is being taught: sign-in, tag, agent. Don't ship them before it does that. */
const WIZARD = "npx -y @nextanalytica/wizard@latest";

function Stack({ children }: { children: ReactNode }) {
  const site = useConfig().data?.site ?? "";
  return <section className="stack">
    <h2>Install on the stack you already use</h2>
    {STACK.map(([kind, names]) => <div className="stack-g" key={kind}>
      <h3>{kind}</h3>
      <ul>{names.map(([n, to]) => { const m = BRANDS[n] ?? BRANDS[n.replace(" Native", "")]; return <li key={n}><a href={`${site}/docs/${to}`}>
        {m ? <svg viewBox="0 0 24 24" fill={m[0]} aria-hidden="true"><path d={m[1]} /></svg> : <i aria-hidden="true">{n[0]}</i>}{n}</a></li>; })}</ul>
    </div>)}
    {/* two ways in: the agent's own line (or the setup message), or an account and the guide for the stack */}
    <div className="start">
      <div><h3>Install with AI</h3><p>Run this command in your app's folder. It signs you in, adds the tag and connects your agent.</p>
        <div className="start-cmd"><code>{WIZARD}</code>
          <button type="button" title="Copy" aria-label="Copy the command" onClick={() => void copy(WIZARD, "Copied.")}><Icon n="copy" /></button></div>
        <div className="start-note">Supports Next.js, React, Vue and 5 more. Other stack? {children}</div></div>
      <div><h3>Install without AI</h3><p>Create an account and follow the install guide for your stack.</p>
        <div className="cta-row"><a className="cta" href="/signin">Get started</a></div></div>
    </div>
  </section>;
}

/**
 * Two ways to run it, side by side. The cloud's free part is the plans page's (/docs/getting-started/plans). The
 * self-host commands are the install script's (scripts/selfhost.sh); they clone the repository, so that card must not
 * ship before the repository is public.
 */
const BILL = ["1M events", "100 orders and payments", "1 ad account", "Linear, Supabase, Sentry, Notion", "Seats and roles", "Backups and upgrades", "Support from the team"];
/** What a card changes, each row beside the free row it continues: a meter past its free part is paid. */
const CARD = [["Events past 1M", "you pay"], ["Orders and payments past 100", "you pay"], ["Ad accounts past 1", "you pay"]];
const HOST = [`git clone ${REPO_URL}`, "cd nextanalytica", "scripts/selfhost.sh install"];

function Run() {
  const site = useConfig().data?.site ?? "";
  return <section className="run">
    <div className="run-two">
      <h2>Run it yourself</h2>
      <div className="run-term">
        <div className="run-bar"><i /><i /><i /><span>self-host, zsh</span>
          <button type="button" title="Copy" aria-label="Copy the commands" onClick={() => void copy(HOST.join("\n"), "Copied.")}><Icon n="copy" /></button></div>
        <pre><div>
          <div className="big"># Self-host</div>
          <div className="c"># Free and open: the MIT-licensed core.</div>
          <div className="c"># Needs Docker and a domain. It builds, starts and signs you in.</div>
        </div><div>
          {HOST.map(c => { const [cmd, ...rest] = c.split(" "); return <div key={c}><b>%</b> <em>{cmd}</em> {rest.join(" ")}</div>; })}
        </div><div>
          <div className="x"># No support. Backups and upgrades are yours.</div>
          <div className="x"># No ad sources: Google Ads, Meta Ads, ChatGPT Ads.</div>
          <div className="x"># No revenue sources: Stripe, Shopify, Odoo.</div>
        </div></pre>
        <a className="run-status" href={REPO_URL} target="_blank" rel="noreferrer"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d={AGENT_LOGOS.github} /></svg><span>nextanalytica-app/nextanalytica</span><em>Star on GitHub</em></a>
      </div>
      <h2 className="run-or">Or let us run it, <span>free until you outgrow it</span></h2>
      {/* the cloud in two steps, as the plans page has them: free first, shown as a bill already paid, then the same bill with a card */}
      <div className="run-cloud">
        <div className="rc-plan">
          <h4>Free every month</h4>
          <p className="rc-sub">No card. It renews every month.</p>
          <dl className="run-bill">{BILL.map(t => <div key={t}><dt>{t}</dt><dd>$0</dd></div>)}<div className="sum"><dt>Total</dt><dd>$0</dd></div></dl>
          <a className="rc-go" href="/signin">Get started - free</a>
        </div>
        <div className="rc-plan paid">
          <h4>With a card</h4>
          <p className="rc-sub">Only if you outgrow it. You set the limit.</p>
          <dl className="run-bill">{CARD.map(([t, v]) => <div key={t} className={v.endsWith("$0") ? "" : "paid"}><dt>{t}</dt><dd>{v}</dd></div>)}<div className="sum"><dt>Total</dt><dd>Your limit</dd></div></dl>
          <a className="rc-go alt" href={`${site}/docs/getting-started/plans`}>How plans work</a>
        </div>
      </div>
    </div>
  </section>;
}

/** The tour walks the first three; the last is the setup the first screen plays. */
const TOUR = VIEWS.slice(0, 3), SETUP = VIEWS.length - 1;

/**
 * The tour's timing, in screen heights of scroll: how long the window rests under the bar before it moves aside, and how
 * long each line holds. Measured on a product page that tells its window the same way: the page scrolls at its own
 * speed with no smoothing, the window stops under the bar and stays for about a third of a screen, moves aside in well
 * under a second, and each view then holds for most of a screen.
 */
const TOUR_HOLD = 0.4, TOUR_STEP = 0.75;
/** The list's column and the gap beside the window, in px; the window is never wider than this. */
const TOUR_LIST = 320, TOUR_GAP = 72, TOUR_MAX = 820;
/** The widest the window grows in the middle of the screen, and the width it is drawn at, in px: it is one drawing, shown at three sizes. */
const TOUR_BIG = 1080, TOUR_DRAWN = 960;

/**
 * The window, then a tour of it as the page scrolls. On a wide screen the window sits small under the button, so the
 * whole first screen fits; scrolled, it stops under the bar, rests, then glides to the right at its full size while
 * three lines come in on the left. Between the two it grows: from the first scroll until it stops under the bar it
 * widens with the page to fill the middle of the screen, and that is how it rests before it moves aside. Scrolling on walks through the lines, and the window shows each. A click on a line
 * scrolls to it. On a narrower screen nothing sticks: the lines sit under the window and a tap picks one.
 */
function Tour({ pointer, site }: { pointer: { current: HTMLElement | null }; site: string }) {
  const box = useRef<HTMLElement>(null);
  const [view, setView] = useState(0);
  const [demo, setDemo] = useState<DemoStage>(() => canDemo() ? "fresh" : null);
  useEffect(() => playCopyDemo(pointer.current, setDemo), [pointer]);
  // a site typed above is set up in the window at once, until the tour takes the window over
  const [mine, setMine] = useState(false);
  useEffect(() => setMine(!!site), [site]);
  const sticks = () => getComputedStyle(box.current!.firstElementChild!).position === "sticky";
  /** How far the page has scrolled past the point where the window stops, in px (below zero before it), and the two lengths. */
  const measure = () => {
    const el = box.current!, stage = el.firstElementChild as HTMLElement, host = el.closest(".card")!;
    const stop = host.getBoundingClientRect().top + parseFloat(getComputedStyle(host).paddingTop) + parseFloat(getComputedStyle(stage).top);
    return { past: stop - el.getBoundingClientRect().top, hold: innerHeight * TOUR_HOLD, step: innerHeight * TOUR_STEP };
  };
  useEffect(() => {
    const el = box.current, host = el?.closest(".card");
    if (!el || !host) return;
    const stage = el.firstElementChild as HTMLElement;
    // three sizes of the one drawing: beside the list (--sa; --wf is that width in px), small on the first screen (--s0)
    // and large in the middle of the screen (--sb); none taller than the screen has room for
    const size = () => {
      if (!sticks()) { for (const k of ["--wf", "--s0", "--sb", "--sa"]) el.style.removeProperty(k); return; }
      const top = stage.getBoundingClientRect().top + host.scrollTop;                                    // where the stage starts on the first screen
      const room = innerHeight - host.getBoundingClientRect().top - parseFloat(getComputedStyle(host).paddingTop) - 48; // under the bar, once it has stopped
      const wf = Math.min(TOUR_MAX, stage.clientWidth - TOUR_LIST - TOUR_GAP, (room - 28) * 1.6);
      const big = Math.max(wf, Math.min(TOUR_BIG, stage.clientWidth, room * 1.6));
      const small = Math.min(wf, Math.max(420, (innerHeight - top - 52) * 1.6)); // as large as the first screen has room for, whole
      el.style.setProperty("--wf", `${wf}px`);
      for (const [k, w] of [["--s0", small], ["--sb", big], ["--sa", wf]] as const) el.style.setProperty(k, (w / TOUR_DRAWN).toFixed(4));
    };
    let glide = 0;
    const on = () => {
      if (!sticks()) { el.classList.remove("aside"); el.style.removeProperty("--vp"); return; }
      const { past, hold, step } = measure();
      // growing: from the top of the page to the scroll at which the window stops, eased at both ends
      const stop = host.scrollTop - past, g = stop > 0 ? Math.min(1, host.scrollTop / stop) : 1;
      el.style.setProperty("--g", (g * g * (3 - 2 * g)).toFixed(4));
      // aside: a move of its own once the rest is over, not tied to the scroll, so it takes the same time at any speed
      const aside = past > hold;
      if (aside) setMine(false);
      if (aside !== el.classList.contains("aside")) {
        el.classList.add("glide"); clearTimeout(glide); glide = window.setTimeout(() => el.classList.remove("glide"), 900);
        el.classList.toggle("aside", aside);
      }
      const at = Math.max(0, (past - hold) / step), now = Math.min(TOUR.length - 1, Math.floor(at));
      setView(now);
      el.style.setProperty("--vp", Math.min(1, at - now).toFixed(3)); // how far through this line, for the running line over it
    };
    const both = () => { size(); on(); };
    both(); host.addEventListener("scroll", on, { passive: true }); addEventListener("resize", both);
    const seen = new ResizeObserver(size); seen.observe(el.previousElementSibling ?? el); // the first screen grows when the next steps open
    return () => { clearTimeout(glide); host.removeEventListener("scroll", on); removeEventListener("resize", both); seen.disconnect(); };
  }, []);
  const pick = (i: number) => {
    if (!sticks()) return setView(i);
    const { past, hold, step } = measure();
    box.current!.closest(".card")!.scrollBy({ top: hold + (i + 0.3) * step - past, behavior: "smooth" });
  };
  // A title that grows onto a second line would add that line's height in one frame, halfway through: the row's height
  // is eased from where it is to where it will end (measured on a copy that never shows), and the words reflow inside it.
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (!list.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const b of list.current.querySelectorAll<HTMLElement>("li > button")) {
      const li = b.parentElement!, from = b.offsetHeight, copy = li.cloneNode(true) as HTMLElement;
      copy.style.cssText = `position:absolute;visibility:hidden;width:${li.offsetWidth}px`;
      list.current!.append(copy); const to = (copy.firstElementChild as HTMLElement).offsetHeight; copy.remove();
      if (Math.abs(from - to) > 1) b.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: 450, easing: "cubic-bezier(.2,.8,.3,1)" });
    }
  }, [view]);
  // On the phone the tour is a row swiped sideways: each line is a slide, its own window with its name and text under
  // it, and the next one shows at the edge.
  const [phone, setPhone] = useState(() => matchMedia("(max-width:760px)").matches);
  useEffect(() => {
    const m = matchMedia("(max-width:760px)"), f = () => setPhone(m.matches);
    m.addEventListener("change", f); return () => m.removeEventListener("change", f);
  }, []);
  const [slide, setSlide] = useState(0);
  // the slide resting on the page's edge is whole; its neighbors sit a little smaller and paler, and grow as they are swiped in
  const lean = (r: HTMLElement | null) => { if (!r) return; const g = parseFloat(getComputedStyle(r).paddingLeft); for (const el of r.children as HTMLCollectionOf<HTMLElement>) el.style.setProperty("--d", Math.min(1, Math.min(Math.abs(el.offsetLeft - g - r.scrollLeft), Math.abs(el.offsetLeft + el.offsetWidth + g - r.scrollLeft - r.clientWidth)) / (el.offsetWidth + 8)).toFixed(3)); };
  if (phone) return <section className="tour" ref={box}>
    <div className="tour-stage">
      <h2 className="vh">How it works</h2>
      <div className="tour-swipe" ref={lean} onScroll={e => { const r = e.currentTarget, w = (r.firstElementChild as HTMLElement).offsetWidth + 8; setSlide(Math.min(TOUR.length - 1, Math.round(r.scrollLeft / w))); lean(r); }}>
        {TOUR.map((t, i) => <div className="tour-slide" key={t.name}><AgentWindow view={!i && demo === "setup" ? SETUP : i} fresh={!i && demo === "fresh"} site={site} /><h3>{t.name}</h3><p>{t.line}</p></div>)}
      </div>
      <div className="tour-dots" aria-hidden="true">{TOUR.map((t, i) => <i key={t.name} className={i === slide ? "on" : ""} />)}</div>
    </div>
  </section>;
  return <section className="tour" ref={box}>
    <div className="tour-stage">
      <h2 className="vh">How it works</h2>
      <ol className="tour-list" ref={list}>{TOUR.map((t, i) => <li key={t.name} className={i === view ? "on" : ""}>
        <button type="button" aria-expanded={i === view} onClick={() => pick(i)}>{t.name}</button>
        <div className="tour-tx"><div><p>{t.line}</p></div></div>
      </li>)}</ol>
      <AgentWindow view={mine || demo === "setup" ? SETUP : view} fresh={!mine && demo === "fresh"} site={site} />
    </div>
  </section>;
}

/** What the window shows while the demo runs: a new chat, the setup being done, or (null) whatever the page's scroll says. */
type DemoStage = null | "fresh" | "setup";
const canDemo = () => !matchMedia("(prefers-reduced-motion: reduce)").matches && (matchMedia("(min-width:1180px) and (min-height:640px) and (hover:hover)").matches || matchMedia("(max-width:760px) and (min-height:640px)").matches); // the wide page, or the phone, where the first slide plays it

/**
 * Shows what the button is for and what comes of it, on a desktop, while the page rests at the top. The window starts
 * as a new chat with nothing known about the site. A drawn pointer presses the button, the button answers "Copied", the
 * pointer carries the message down to the chat, drops it in the input and sends it; the agent sets the site up, and
 * then the window shows the first report. Twice at most; the first scroll or press ends it, and the window is left on
 * the report. `stage` tells the window what to show. Returns its undo.
 */
function playCopyDemo(cur: HTMLElement | null, stage: (s: DemoStage) => void) {
  const host = cur?.closest(".card");
  if (!cur || !host || !canDemo() || host.scrollTop > 24) return stage(null);
  const timers: number[] = [];
  let over = false;
  const wait = (ms: number) => new Promise<void>(r => timers.push(window.setTimeout(r, ms)));
  const parts = () => ({ btn: host.querySelector(".intro.hero .cta"), tour: host.querySelector(".tour"), box: host.querySelector(".tour .aw-in") });
  const go = (el: Element, fx: number, fy: number, ms: number, dx = 0, dy = 0) => {
    const r = el.getBoundingClientRect();
    cur.style.transitionDuration = `${ms}ms, .3s`;
    cur.style.transform = `translate(${r.left + r.width * fx + dx}px,${r.top + r.height * fy + dy}px)`;
    return wait(ms + 80);
  };
  const clear = () => { const { btn, tour } = parts(); btn?.classList.remove("demo"); tour?.classList.remove("pasted"); cur.classList.remove("on", "has"); };
  const end = () => { over = true; timers.forEach(clearTimeout); clear(); stage(null); host.removeEventListener("scroll", onScroll); host.removeEventListener("pointerdown", end); };
  const onScroll = () => { if (host.scrollTop > 24) end(); };
  host.addEventListener("scroll", onScroll, { passive: true }); host.addEventListener("pointerdown", end);
  void (async () => {
    for (let run = 0; run < 2 && !over; run++) {
      stage("fresh");
      await wait(run ? 1200 : 700); if (over) return;
      const { btn, tour, box } = parts(), send = box?.querySelector("svg");
      if (!btn || !tour || !box || !send) return end();
      await go(btn, 1, 1, 0, 150, 70); if (over) return;          // start off to the side, unseen
      cur.classList.add("on");
      await go(btn, 0.66, 0.6, 900); if (over) return;
      btn.classList.add("demo"); cur.classList.add("has");         // pressed: the button says Copied, the pointer holds the message
      await wait(1000); if (over) return;
      await go(box, 0.3, 0.5, 1000); if (over) return;
      btn.classList.remove("demo"); tour.classList.add("pasted"); cur.classList.remove("has"); // dropped into the chat
      await wait(900); if (over) return;
      await go(send, 0.5, 0.5, 450); if (over) return;             // and sent
      tour.classList.remove("pasted"); stage("setup");
      await wait(700); if (over) return;
      cur.classList.remove("on");
      await wait(3800); if (over) return;
      stage(null);                                                 // the site is set up: the first report
      await wait(7500);
    }
    if (!over) end();
  })();
  return end;
}

export function Landing() {
  usePageTitle("/");
  const depth = useRef<HTMLCanvasElement>(null), cur = useRef<HTMLSpanElement>(null);
  const [done, setDone] = useState(false);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const site = cleanDomain(typed), message = onboardFor(site);
  const copyOnboard = () => { void copy(message, "Copied. Paste it into your agent."); setDone(true); setOpen(true); setTimeout(() => setDone(false), 1800); };
  /** From the tour, far below the button: copy, then bring the next steps into view. */
  useEffect(() => { startDepth(depth.current); }, []);
  // the white sheet's leave: as the dark block rises through the screen the sheet's sides come in and its corners round
  useEffect(() => {
    const stack = document.querySelector<HTMLElement>("section.stack"), host = stack?.closest(".card");
    if (!stack || !host) return;
    const set = () => {
      // done within the first part of a screen after the sheet's end comes into view, not over the whole of it
      const top = stack.getBoundingClientRect().top, p = Math.min(1, Math.max(0, (innerHeight - top) / Math.min(360, innerHeight * 0.45))), e = p * p * (3 - 2 * p);
      const phone = innerWidth <= 760, ins = (phone ? 10 : Math.min(72, innerWidth * 0.05)) * e;
      document.body.style.setProperty("--ins", `${ins.toFixed(1)}px`); stack.style.setProperty("--r", `${((phone ? 32 : 40) * e).toFixed(1)}px`);
      document.body.classList.toggle("dark", stack.getBoundingClientRect().top < 96); // the dark block has reached the bar
    };
    set(); host.addEventListener("scroll", set, { passive: true }); addEventListener("resize", set);
    return () => { host.removeEventListener("scroll", set); removeEventListener("resize", set); document.body.classList.remove("dark"); document.body.style.removeProperty("--ins"); };
  }, []);
  useEffect(() => { document.body.classList.add("landing"); return () => document.body.classList.remove("landing"); }, []);
  return <>
    <div className="field-wrap room" aria-hidden="true"><canvas className="depth" ref={depth} /></div>
    <section className={`intro hero${open ? " opened" : ""}`}>
      <h1 className="hero-h" aria-label={HERO.h}><Swap /><span className="hero-rest" aria-hidden="true">{HERO.h.slice(SWAP[0]!.length).trim().split(" ").map((w, i) => <Fragment key={i}> <span className="hw" style={{ "--w": i + 1 } as CSSProperties}>{w}</span></Fragment>)}</span></h1>
      <p className="body">{HERO.body}</p>
      <InstallBlock done={done} open={open} site={typed} name={site} setSite={setTyped} copyMessage={copyOnboard} />
    </section>
    <Tour pointer={cur} site={site} />
    <Features />
    <Run />
    <Stack><InstallBlock bare done={done} open={open} site={typed} name={site} setSite={setTyped} copyMessage={copyOnboard} /></Stack>
    <span className="demo-cur" ref={cur} aria-hidden="true">
      <svg viewBox="0 0 20 20" width="20" height="20"><path d="M4 2.5l11 7.2-4.7 1 2.9 5.4-2 1.1-2.9-5.5-3.5 3.3z" fill="#111" stroke="#fff" strokeWidth="1.2" strokeLinejoin="round" /></svg>
      <em>Setup message</em>
    </span>
    <Footer />
  </>;
}

/** Three links: the docs, what changed, and the legal pages in one menu that opens upwards. */
export function Footer() {
  const nav = useNavigate();
  const site = useConfig().data?.site ?? "";
  const [open, setOpen] = useState(false);
  return <footer className="foot"><span>© nextanalytica, 2026</span><span className="sp" />
    <a className="lnk" href={`${site}/docs`}>Docs</a>
    <button className="lnk" type="button" onClick={() => nav({ to: "/changes" })}>Changes</button>
    <span className="footmenu">
      <button className="lnk" type="button" aria-haspopup="menu" aria-expanded={open} data-menu-toggle onClick={() => setOpen(!open)}>Legal<Icon n="chev" /></button>
      <Menu open={open} onClose={() => setOpen(false)} className="up">
        {LEGAL_PAGES.map(p => <button key={p} type="button" role="menuitem" onClick={() => { setOpen(false); void nav({ to: `/${p}` }); }}>{LEGAL[p].h}</button>)}
      </Menu>
    </span>
  </footer>;
}

export function ChangesPage() {
  usePageTitle("/changes");
  return <><section className="changes"><h1>Changes</h1>
    {CHANGES.map(([v, d, items]) => <div className="chg" key={v}><code>{v}</code><div><h3>{d}</h3><ul>{items.map(x => <li key={x}>{x}</li>)}</ul></div></div>)}
  </section><Footer /></>;
}

export function LegalPage({ page }: { page: Exclude<PublicPage, "changes" | "tools/ai-visibility-check"> }) {
  usePageTitle(`/${page}`);
  const L = LEGAL[page], nav = useNavigate();
  const others = LEGAL_PAGES.filter(x => x !== page);
  return <><section className="changes legal"><h1>{L.h}</h1>
    <p className="lmeta">Updated {LEGAL_UPDATED}.</p>
    <p className="llede">{L.lede}</p>
    {L.s.map(([h, t], i) => <div className="chg" key={h}><code>{String(i + 1).padStart(2, "0")}</code><div><h3>{h}</h3><p>{t}</p></div></div>)}
    <p className="lother">See also {others.map((x, i) => <span key={x}>{i ? (i === others.length - 1 ? " and " : ", ") : ""}<button className="lnk" type="button" onClick={() => nav({ to: `/${x}` })}>{LEGAL[x].h}</button></span>)}.</p>
  </section><Footer /></>;
}
