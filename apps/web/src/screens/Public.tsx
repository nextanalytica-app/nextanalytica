/**
 * The public pages (BACKLOG E14.3; prototype `landing`, `changesPage`, `legalPage`): the landing for people who
 * aren't signed in, and Changes, Security, Privacy and Terms for everyone.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, createContext, useContext } from "react";
import { useNavigate } from "@tanstack/react-router";
import { BRANDS } from "../lib/brands.ts";
import { AGENT_LOGOS, MONO_MARKS } from "../lib/marks.ts";
import { siAndroid, siApple, siLinux, siClaude, siFacebook, siFirefoxbrowser, siGithub, siGoogle, siGoogleads, siGooglechrome, siMeta, siPerplexity, siReddit, siSafari, siX, siYcombinator } from "simple-icons";
import { Icon, type IconName } from "../lib/icons.tsx";
import { startDepth } from "../lib/depth.js";
import { CHANGES, LEGAL, LEGAL_PAGES, LEGAL_UPDATED } from "../lib/legal.ts";
import { genericOnboard, HERO, REPO_URL, sitePages } from "../lib/site.ts";
import { copy, Menu, toast } from "../ui/kit.tsx";
import { useConfig } from "../lib/queries.ts";

export const PUBLIC_PAGES = ["changes", "security", "privacy", "terms", "subprocessors", "tools/ai-visibility-check"] as const;
export type PublicPage = typeof PUBLIC_PAGES[number];

/** The skills the window shows on a schedule: the first three built in, with their own times. */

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
function Stream({ text, wait, onDone }: { text: string; wait: number; onDone?: () => void }) {
  const words = text.split(" ");
  const [n, setN] = useState(() => still() ? words.length : 0);
  useEffect(() => {
    if (n >= words.length) return onDone?.();   // the last word is out: what comes of the answer may show now
    const t = setTimeout(() => setN(k => Math.min(words.length, k + 3)), n ? 50 : wait);
    return () => clearTimeout(t);
  }, [n, wait, words.length]);
  return <>{words.slice(0, n).join(" ")}<span className="aw-tocome" aria-hidden={n < words.length}>{n ? " " : ""}{words.slice(n).join(" ")}</span></>;
}

/** The week before, for the dashed line the chart compares against. Made up too. */
const DEMO_BEFORE = [139, 160, 155, 183, 176, 193, 183];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const num = (n: number) => n.toLocaleString("en-US"), usd = (n: number) => `$${num(n)}`;

/** A soft curve through the points: it leaves and reaches each one level, so it never runs past a day's own number. */
const line = (p: [number, number][]) => p.map(([x, y], i) => {
  if (!i) return `M${x.toFixed(1)},${y.toFixed(1)}`;
  const [px, py] = p[i - 1]!, mx = ((px + x) / 2).toFixed(1);
  return `C${mx},${py.toFixed(1)} ${mx},${y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
}).join(" ");

type Kind = "line" | "bar" | "table";
const KINDS: Record<Kind, string> = { line: "Line", bar: "Bar", table: "Table" };
/**
 * One made-up answer, in the shape the chart view gets: names and their numbers, the period before when there is one,
 * and the ways it can be drawn (the first is how it opens). `steps` is a funnel; `rows` a table with its own columns.
 */
type Answer = {
  name: string; period: string; pick: string; now?: string; labels: string[]; values: number[]; prev?: number[]; ticks?: string[];
  kinds: Kind[]; fmt?: (n: number) => string; top?: number; steps?: boolean; cols?: string[]; rows?: string[][]; bad?: number;
  /** A second number for the same days, drawn as columns under the line on its own scale: what the visits brought. */
  under?: { name: string; values: number[]; fmt: (n: number) => string };
  /** Something that happened on one of the days, marked on the chart: a release, or a site that started sending people. */
  event?: { at: number; name: string };
};

/** Numbers over days: a line with a point for each day or a bar for each, over the period before, and what a day holds under the pointer. `flat` is the chart before there is anything to draw. */
function Plot({ a, compare, bars, flat }: { a: Answer; compare: boolean; bars?: boolean; flat?: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 700, H = 130, n = a.values.length, f = a.fmt ?? num, was = compare && (bars || !a.under) ? a.prev : undefined;
  const all = [...a.values, ...(was ?? [])], hi = Math.max(...all), lo = bars ? 0 : Math.min(...all);
  const top = hi + (hi - lo) * 0.18, bot = bars ? 0 : lo - (hi - lo) * 0.16;
  const x = (i: number) => bars ? (i + 0.5) * W / n : i * W / (n - 1), y = (v: number) => H - (v - bot) / (top - bot) * H;
  const pts = (d: number[]) => d.map((v, i): [number, number] => [x(i), y(v)]), now = pts(a.values), bw = W / n * (was ? 0.34 : 0.56);
  const u = bars || flat ? undefined : a.under, uw = W / n * 0.38, umax = u ? Math.max(...u.values) : 1;
  return <div className={`aw-chart${flat ? " flat" : ""}`}>
    <div className="aw-plot" onPointerLeave={() => setAt(null)} onPointerMove={e => {
      const r = e.currentTarget.getBoundingClientRect(), k = (e.clientX - r.left) / r.width;
      setAt(Math.max(0, Math.min(n - 1, bars ? Math.floor(k * n) : Math.round(k * (n - 1)))));
    }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {[0.25, 0.5, 0.75].map(g => <line key={g} className="g" x1="0" x2={W} y1={H * g} y2={H * g} />)}
        {flat ? <line className="was" x1="0" x2={W} y1={H - 8} y2={H - 8} /> : bars ? <g className="cols">
          {was?.map((v, i) => <rect key={i} className="was" style={nth(i)} x={x(i) - bw} y={y(v)} width={bw} height={H - y(v)} />)}
          {a.values.map((v, i) => <rect key={i} className={at === i ? "on" : ""} style={nth(i)} x={was ? x(i) : x(i) - bw / 2} y={y(v)} width={bw} height={H - y(v)} />)}
        </g> : <g className="drawn">
          <defs><linearGradient id="aw-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2458f0" stopOpacity=".2" /><stop offset="1" stopColor="#2458f0" stopOpacity="0" /></linearGradient></defs>
          {!u && <path className="area" d={`${line(now)} L${W},${H} L0,${H} Z`} />}
          {u?.values.map((v, i) => <rect key={i} className={`under${at === i ? " on" : ""}`} style={nth(i)} rx="3" x={Math.max(0, Math.min(W - uw, x(i) - uw / 2))} y={H - v / umax * H * 0.6} width={uw} height={v / umax * H * 0.6} />)}
          {was && <path className="was" d={line(pts(was))} />}
          <path className="now" d={line(now)} />
        </g>}
      </svg>
      {!flat && a.event && <i className="mw-ev" style={{ left: `${x(a.event.at) / W * 100}%` }}><b>{a.event.name}</b></i>}
      {!flat && !bars && now.map(([px, py], i) => (n <= 14 || at === i) && <i key={i} className={`mw-pt${at === i ? " on" : ""}`} style={{ left: `${px / W * 100}%`, top: `${py / H * 100}%` }} />)}
      {!flat && at !== null && <>
        {!bars && <i className="mw-at" style={{ left: `${x(at) / W * 100}%` }} />}
        <div className={`mw-tip${at > (n - 1) / 2 ? " l" : ""}`} style={{ left: `${x(at) / W * 100}%` }}>
          <b>{a.labels[at]}</b>
          <span><i />{a.now ?? a.name}<u>{f(a.values[at]!)}</u></span>
          {u && <span><i className="under" />{u.name}<u>{u.fmt(u.values[at]!)}</u></span>}
          {was && <span><i className="was" />Previous period<u>{f(was[at]!)}</u></span>}
          {was && <span className={change(a.values[at]!, was[at]!, f).up ? "up" : "down"}>Change<u>{change(a.values[at]!, was[at]!, f).by} ({change(a.values[at]!, was[at]!, f).pct})</u></span>}
        </div></>}
    </div>
    <div className={`aw-axis${bars ? " mid" : ""}`}>{(a.ticks ?? a.labels).map(d => <span key={d}>{d}</span>)}</div>
  </div>;
}

/** Where a mark stands in its row, for the order the marks come in. */
const nth = (k: number) => ({ "--k": k }) as CSSProperties;
/** A number against the one before it: the difference as the answer counts it, and as a share. */
const change = (now: number, was: number, f: (n: number) => string) => {
  const d = now - was, sign = d > 0 ? "+" : d < 0 ? "-" : "";
  return { up: d >= 0, by: `${sign}${f(Math.abs(d))}`, pct: was ? `${sign}${Math.abs(Math.round(d / was * 100))}%` : "–" };
};
const share = (n: number, of: number) => `${Math.round(n / of * 100)}%`;
/** The answer drawn one of its ways: over days, as a bar for each name, as a funnel's columns, or as a table. */
function Drawn({ a, kind, compare }: { a: Answer; kind: Kind; compare: boolean }) {
  const f = a.fmt ?? num, first = a.values[0]!, was = compare ? a.prev : undefined;
  if (kind === "table") {
    const head = a.rows ? a.cols! : a.steps ? ["Step", "People", "Of first", "From previous"] : ["", a.now ?? a.name, ...(was ? ["Previous period", "Change"] : [])];
    const rows = a.rows ?? a.labels.map((l, i) => a.steps ? [l, num(a.values[i]!), share(a.values[i]!, first), i ? share(a.values[i]!, a.values[i - 1]!) : "–"] : [l, f(a.values[i]!), ...(was ? [f(was[i]!), `${change(a.values[i]!, was[i]!, f).by} (${change(a.values[i]!, was[i]!, f).pct})`] : [])]);
    return <div className="mw-scroll"><table className="mw-table">
      <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r[0]} className={a.rows && a.bad === i ? "bad" : ""} style={nth(i)}>{r.map((c, j) => <td key={j} className={!a.rows && !a.steps && was && j === 3 ? (c.startsWith("-") ? "down" : "up") : undefined}>{a.rows && !j ? <span className="mw-src"><Mark kind={EMOJI[c] ? "🔗" : undefined} label={c} />{c}</span> : c}</td>)}</tr>)}</tbody>
    </table></div>;
  }
  if (a.steps) return <>
    <div className="mw-fun" style={{ gridTemplateColumns: `repeat(${a.values.length},minmax(0,1fr))` }}>{a.values.map((v, i) => <div key={a.labels[i]} style={nth(i)} title={i ? `From the previous step: ${share(v, a.values[i - 1]!)}` : undefined}>
      <span><i style={{ height: share(v, first) }} /></span><em>{a.labels[i]}</em><b>{num(v)}</b><u>{share(v, first)}</u></div>)}</div>
    <p className="mw-note">Overall conversion {share(a.values.at(-1)!, first)}, {num(a.values.at(-1)!)} of {num(first)}</p></>;
  if (a.kinds.includes("line")) return <>
    <p className={`mw-key${kind === "bar" ? " bar" : ""}`}>{a.under && kind !== "bar" ? <><span>{a.name[0]!.toUpperCase() + a.name.slice(1)}</span><span className="under">{a.under.name}</span></> : <><span>{a.now}</span>{was && <span>Previous period</span>}</>}</p>
    <Plot a={a} compare={compare} bars={kind === "bar"} /></>;
  return <Bars a={a} was={was} />;
}

const EXPAND = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>;
/**
 * One answer as the chart view shows it in the agent, and working the same way: its name and period, the menu of ways
 * to draw it, Options (the period, and the comparison when there is one), the drawing, and under it the button that
 * gives it the whole pane, beside our name. `of` holds the answer for each period it offers. The window's panes are
 * made of these, so the example looks and answers like what a person gets.
 */
function View({ of, flat, note, half, tabs, tab, onTab }: { of: Answer[]; flat?: boolean; note?: string; half?: boolean; tabs?: Metric[]; tab?: number; onTab?: (i: number) => void }) {
  const [p, setP] = useState(0), a = of[p] ?? of[0]!;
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
  return <div className={`mw${half ? " half" : ""}${full ? " full" : ""}${live ? " live" : ""}`}>
    {tabs && <div className="mw-nums" role="tablist" aria-label="What the chart shows">{tabs.map((m, i) => <button key={m.label} type="button" role="tab" aria-selected={i === tab} onClick={() => { setLive(true); onTab?.(i); }}>
      <span>{m.label}</span><b>{m.value}</b><u className={m.good ? "up" : "down"}>{m.pct}</u></button>)}</div>}
    <div className="mw-h"><b>{a.name}</b><span>{a.period}</span><span className="mw-c" ref={ctl}>
      <span className="mw-pw"><button type="button" disabled={flat} aria-expanded={open === "kind"} aria-label={`Chart type: ${KINDS[kind]}`} onClick={() => flip("kind")}>{KINDS[kind]}<i aria-hidden="true">▾</i></button>
        {open === "kind" && <span className="mw-pop menu" role="group" aria-label="Chart type">{a.kinds.map(k => <button key={k} type="button" aria-pressed={k === kind} onClick={() => { setKind(k); setOpen(null); }}>{KINDS[k]}</button>)}</span>}</span>
      <span className="mw-pw"><button type="button" disabled={flat} aria-haspopup="dialog" aria-expanded={open === "options"} onClick={() => flip("options")}>Options</button>
        {open === "options" && <span className="mw-pop panel" role="dialog" aria-label="Options">
          <label><span>Period</span><select value={of[p] ? p : 0} onChange={e => setP(+e.target.value)}>{of.map((x, i) => <option key={x.pick} value={i}>{x.pick}</option>)}</select></label>
          {a.prev && <button type="button" aria-pressed={compare} onClick={() => setCompare(c => !c)}>Compare</button>}
        </span>}</span>
    </span></div>
    {flat ? <Plot a={a} compare={false} flat /> : <Drawn key={`${a.name} ${kind} ${p} ${compare}`} a={a} kind={kind} compare={compare} />}
    {note && <p className="mw-note">{note}</p>}
    <div className="mw-f"><button type="button" aria-pressed={full} aria-label={full ? "Back to the answer" : "Show larger"} onClick={() => { setLive(true); setFull(v => !v); }}>{EXPAND}</button><span>nextanalytica</span></div>
  </div>;
}

/** The example answers. All made up, and the window says so. */
const WEEK = "Nov 30 – Dec 6, 2026", AS_ASKED = "As asked";
const day = (i: number, o: Intl.DateTimeFormatOptions) => new Date(Date.UTC(2026, 10, 7 + i)).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
const MONTH = Array.from({ length: 30 }, (_, i) => i > 22 ? DEMO_DAYS[i - 23]! : Math.round(112 + i * 1.7 + [0, 15, 10, 27, 19, 31, 17][(i + 5) % 7]!));
/** What each of the week's days brought in: the $2,660 the sources add up to. */
const REVENUE_DAYS = [310, 350, 340, 420, 390, 450, 400];
const VISITS: Answer[] = [
  { name: "visits", period: WEEK, pick: "Last 7 days", now: "This week", labels: DAY_NAMES.map((d, i) => `${d}, ${day(23 + i, { month: "short", day: "numeric" })}`), ticks: DAY_NAMES, values: DEMO_DAYS, prev: DEMO_BEFORE, kinds: ["line", "bar", "table"], under: { name: "Revenue", values: REVENUE_DAYS, fmt: usd }, event: { at: 5, name: "Reddit" } },
  { name: "visits", period: "Nov 7 – Dec 6, 2026", pick: "Last 30 days", now: "Last 30 days", labels: MONTH.map((_, i) => day(i, { weekday: "short", month: "short", day: "numeric" })), ticks: [0, 7, 15, 22, 29].map(i => day(i, { month: "short", day: "numeric" })), values: MONTH, prev: MONTH.map((v, i) => Math.round(v * 0.9 - i % 3 * 4)), kinds: ["line", "bar", "table"] },
];
const REACHED: Answer[] = [{ name: "reached the plans on /pricing", period: WEEK, pick: AS_ASKED, labels: ["Phone", "Desktop"], values: [29, 84], top: 100, fmt: n => `${n}%`, kinds: ["bar", "table"] }];
const SOURCES = ["Google Ads", "Google search", "AI assistants", "Meta Ads"];
const MONEY: Answer[] = [{
  name: "revenue by source", period: WEEK, pick: AS_ASKED, labels: SOURCES, values: [1240, 910, 420, 90], fmt: usd, kinds: ["table", "bar"],
  // Return is the product's "roas" metric, revenue divided by ad spend: 1,240 / 380 and 90 / 260
  cols: ["Source", "Visits", "Spend", "Revenue", "Return"], rows: [["Google Ads", "412", "$380", "$1,240", "3.3x"], ["Google search", "356", "–", "$910", "–"], ["AI assistants", "46", "–", "$420", "–"], ["Meta Ads", "198", "$260", "$90", "0.35x"]], bad: 3,
}];
/** The Meta Ads row of the table above, split by ad: the ads are made up, and their spend and revenue add up to that row's $260 and $90. */
const BY_AD: Answer[] = [{
  name: "Meta Ads, return by ad", period: WEEK, pick: AS_ASKED, labels: ["freetrial_video_9x16_v2", "founder_ugc_1x1_v1", "dashboard_static_4x5_v3"], values: [0, 60, 30], fmt: usd, kinds: ["table", "bar"],
  cols: ["Ad", "Spend", "Revenue", "Return"], rows: [["freetrial_video_9x16_v2", "$150", "$0", "0x"], ["founder_ugc_1x1_v1", "$70", "$60", "0.86x"], ["dashboard_static_4x5_v3", "$40", "$30", "0.75x"]], bad: 0,
}];
/** Made-up posts that name the product, with what each one sent: the people and places are invented. */
// the mentions check is ahead of the product: it is in BACKLOG.md ("Next packages", 7) and must ship before this page does
const POSTS: { on: typeof siX; tint: string; face: string; who: string; by: string; title?: string; text: string; nums: [keyof typeof POST_ICONS, number][]; got: string; todo?: string }[] = [
  { on: siReddit, tint: "#ff4500", face: "linear-gradient(135deg,#ff7a45,#d93a00)", who: "r/webdev", by: "u/quiet_kernel, 2d ago", title: "Switched analytics so my agent can read it: notes after a month",
    text: "We moved to nextanalytica mostly so Claude Code could pull the numbers itself. Setup was one message, and the weekly check caught a broken form before we did.", nums: [["up", 128], ["reply", 23]], got: "41 visits, 4 sign-ups" },
  { on: siX, tint: "#0b0b0b", face: "linear-gradient(135deg,#7c5cff,#2458f0)", who: "Lena", by: "@lena_ships, 2d ago",
    text: "ok nextanalytica just told me which ad was burning money before I even asked. paused it over coffee", nums: [["reply", 6], ["repost", 14], ["like", 54]], got: "12 visits" },
  { on: siReddit, tint: "#ff4500", face: "linear-gradient(135deg,#2bb673,#0d7a50)", who: "r/SaaS", by: "u/hollow_pine, 3d ago", title: "Anyone running nextanalytica on a Shopify store?",
    text: "Thinking of moving off what we have. Does it see orders, or only visits?", nums: [["up", 17], ["reply", 0]], got: "9 visits", todo: "No answer yet" },
];
const POST_ICONS = { up: "M12 4l7 8h-4.5v8h-5v-8H5z", reply: "M4 5h16v11h-9l-5 4v-4H4z", repost: "M7 7h10v8m0 0l-3-3m3 3l3-3M17 17H7V9m0 0l3 3M7 9l-3 3", like: "M12 20s-7-4.4-7-9.5A4 4 0 0 1 12 8a4 4 0 0 1 7 2.5C19 15.6 12 20 12 20z" };
/** The run in four numbers; the visits and sign-ups are the posts' own, added up. */
const MENTION_TOTALS: [string, string][] = [["New posts", "3"], ["Visits they sent", "62"], ["Sign-ups", "4"], ["Unanswered", "1"]];
/** A post's words with the product's name marked wherever it stands. */
const named = (t: string) => t.split("nextanalytica").flatMap((x, i) => i ? [<mark key={i}>nextanalytica</mark>, x] : [x]);
/** The posts the mentions check found this week, newest first: who said it and where, the words with the name marked, how the post did there and what it sent here. */
/**
 * What the scheduled skills posted this week, each cut to a title, one line of why and the skill it came from. Weekly check-up and Wasted ad spend are built in; Brand mentions is the one still ahead.
 */
const FINDINGS: { title: string; why: string; by: string; good?: boolean }[] = [
  { title: "3 new posts name you", why: "The r/webdev thread sent 41 visits and 4 sign-ups.", by: "Brand mentions", good: true },
  { title: "One ad spent $150 and sold nothing", why: "It promises a free trial that /pricing never mentions.", by: "Wasted ad spend" },
  { title: "Phones lose people on /pricing", why: "71% leave before they see the plans.", by: "Weekly check-up" },
];
function Findings() {
  return <div className="mw live mw-fd">
    <div className="mw-h"><b>findings</b><span>{WEEK}</span></div>
    <ul className="mw-finds">{FINDINGS.map(f => <li key={f.title} className={f.good ? "good" : ""}>
      <h4>{f.title}</h4>
      <p>{f.why}</p>
      <p className="from">{f.by}</p>
    </li>)}</ul>
  </div>;
}

function Mentions() {
  return <div className="mw live">
    <div className="mw-h"><b>mentions</b><span>{WEEK}</span></div>
    <p className="mw-tot">{MENTION_TOTALS.map(([t, n]) => <span key={t}>{t}<b>{n}</b></span>)}</p>
    <ul className="mw-posts">{POSTS.map(p => <li key={p.by}>
      <p className="by"><i style={{ background: p.face }}>{p.who.replace(/^r\//, "")[0]!.toUpperCase()}</i><b>{p.who}</b><span>{p.by}</span>
        <em style={{ background: p.tint }} title={p.on.title}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={p.on.path} /></svg></em></p>
      {p.title && <p className="head">{named(p.title)}</p>}
      <p className="said">{named(p.text)}</p>
      <p className="did">{p.nums.map(([k, n]) => <span key={k}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={POST_ICONS[k]} /></svg>{n}</span>)}
        {p.todo && <u className="todo">{p.todo}</u>}<u>{p.got}</u></p>
    </li>)}</ul>
    <div className="mw-f"><span>3 posts on Reddit and X</span><span>nextanalytica</span></div>
  </div>;
}

// the rest of the dashboard for the same week
// the 46 visits the channels count, day by day, and the sign-ups the same way: these two are drawn over days
const BY_DAY = { period: WEEK, pick: AS_ASKED, labels: VISITS[0]!.labels, ticks: DAY_NAMES };
const ASSISTANTS: Answer[] = [{ ...BY_DAY, name: "visits from AI assistants", now: "This week", values: [4, 5, 6, 7, 7, 9, 8], prev: [3, 4, 4, 5, 6, 6, 6], kinds: ["line", "bar", "table"] }];
const CONVERSIONS: Answer[] = [{ ...BY_DAY, name: "sign-ups", now: "This week", values: [2, 3, 2, 4, 2, 3, 3], prev: [2, 2, 3, 3, 2, 2, 2], kinds: ["bar", "line", "table"] }];
const SEARCHES: Answer[] = [{
  name: "searches", period: WEEK, pick: AS_ASKED, labels: [], values: [], kinds: ["table"],
  cols: ["Search", "Clicks", "Shown"], rows: [["web analytics for agents", "64", "910"], ["mcp analytics", "41", "520"], ["cookieless analytics", "38", "1,340"], ["analytics for claude code", "22", "190"]],
}];

/** One of the week's totals, with its change against the week before (`good`: the change is the way one wants it) and its days. */
type Metric = { label: string; value: string; pct: string; good: boolean; of: Answer[] };
const byDay = (name: string, values: number[], prev: number[], fmt?: (n: number) => string): Answer[] => [{ ...BY_DAY, name, now: "This week", values, prev, fmt, kinds: ["line", "bar", "table"] }];
const METRICS: (Omit<Metric, "value"> & { n: number; rate?: boolean })[] = [
  { label: "Visits", n: DEMO_DAYS.reduce((a, b) => a + b, 0), pct: "8% ↑", good: true, of: VISITS },
  { label: "Visitors", n: 1031, pct: "6% ↑", good: true, of: byDay("visitors", [119, 137, 133, 163, 152, 172, 155], [114, 131, 127, 150, 144, 158, 149]) },
  // the same $2,660 the sources add up to in "revenue by source"
  { label: "Revenue", n: 2660, pct: "12% ↑", good: true, of: byDay("revenue", REVENUE_DAYS, [280, 315, 300, 370, 350, 395, 365], usd) },
  { label: "Bounce rate", n: 41, pct: "3 pts ↓", good: true, rate: true, of: byDay("bounce rate", [43, 42, 41, 40, 41, 39, 41], [45, 44, 44, 43, 44, 43, 45], n => `${n}%`) },
];
/** The dashboard's first card: the week's totals, and under them the chart of the one that is picked. */
function Overview() {
  const { f } = useContext(FilterCtx), [m, setM] = useState(0);
  const all: Metric[] = METRICS.map(x => {
    const rate = !!x.rate, fmt = x.of[0]!.fmt ?? num;
    return { ...x, value: fmt(rate ? x.n : cut(x.n, f)), of: rate || !f ? x.of : x.of.map(a => ({ ...a, values: a.values.map(n => cut(n, f)), prev: a.prev?.map(n => cut(n, f)), under: a.under && { ...a.under, values: a.under.values.map(n => cut(n, f)) } })) };
  });
  return <View of={all[m]!.of} tabs={all} tab={m} onTab={setM} />;
}

/** A card with tabs, as the dashboard's are: each tab a list of names with this week's number and the week before's. */
/** `mark`: "mono" for a letter, or the emoji a row gets when its name has none of its own. */
type Tab = { tab: string; by: string; mark?: string; rows: [string, number, number][] };
/**
 * The small mark before a row's name. A tab says which kind its rows carry: an emoji (a country's flag, a sign for a
 * channel, a device or a system), or the name's first letter on its own tint for a site or a browser, until
 * their own marks are added. A name the list doesn't know still gets a mark: the tab's own emoji, or its letter.
 */
const EMOJI: Record<string, string> = {
  "United States": "🇺🇸", Germany: "🇩🇪", "United Kingdom": "🇬🇧", Ukraine: "🇺🇦", France: "🇫🇷", Canada: "🇨🇦", Poland: "🇵🇱", Spain: "🇪🇸", Netherlands: "🇳🇱",
  "Paid search": "💸", "Organic search": "🔎", "Paid social": "📣", Direct: "➡️", Referral: "🔗", "AI assistants": "✨",
  Phone: "📱", Desktop: "💻", Tablet: "📱",
};
/** A company's own mark, where the open icon set has one: for the sites people come from, the browsers and the AI bots. */
const brand = (i: { path: string; hex: string }) => [i.path, `#${i.hex}`] as const;
const LOGOS: Record<string, readonly [string, string] | "gpt"> = {
  "google.com": brand(siGoogle), "facebook.com": brand(siFacebook), "github.com": brand(siGithub), "news.ycombinator.com": brand(siYcombinator),
  "chatgpt.com": "gpt", "perplexity.ai": brand(siPerplexity),
  "reddit.com": brand(siReddit), "x.com": brand(siX),
  "Google Ads": brand(siGoogleads), "Google search": brand(siGoogle), "Meta Ads": brand(siMeta),
  Chrome: brand(siGooglechrome), Safari: brand(siSafari), Firefox: brand(siFirefoxbrowser),
  iOS: brand(siApple), macOS: brand(siApple), Android: brand(siAndroid), Linux: [siLinux.path, "#111"],
  // the set has no mark for Windows: four panes, drawn here
  Windows: ["M3 3h8.5v8.5H3zM12.5 3H21v8.5h-8.5zM3 12.5h8.5V21H3zM12.5 12.5H21V21h-8.5z", "#0078d4"],
  "ChatGPT-User": "gpt", "OAI-SearchBot": "gpt", GPTBot: "gpt",
  "Perplexity-User": brand(siPerplexity), PerplexityBot: brand(siPerplexity),
  "Claude-User": brand(siClaude), "Claude-SearchBot": brand(siClaude), ClaudeBot: brand(siClaude),
};
function Mark({ kind, label }: { kind: Tab["mark"]; label: string }) {
  const logo = LOGOS[label];
  if (logo) return <svg className="mk" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: logo === "gpt" ? "#111" : logo[1] }}><path d={logo === "gpt" ? /d="([^"]+)"/.exec(GPT_MARK)![1] : logo[0]} /></svg>;
  if (!kind) return null;
  if (kind !== "mono") return <span className={`mk emoji${label === "Tablet" ? " wide" : ""}`} aria-hidden="true">{EMOJI[label] ?? kind}</span>;
  const hue = [...label].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  return <span className="mk mono" aria-hidden="true" style={{ background: `hsl(${hue} 55% 92%)`, color: `hsl(${hue} 55% 32%)` }}>{label[0]!.toUpperCase()}</span>;
}
/** One filter over the whole dashboard: a row someone picked in a card, and the share of the week it holds. */
type Filter = { by: string; label: string; k: number; mark?: Tab["mark"] };
const FilterCtx = createContext<{ f: Filter | null; set: (f: Filter | null) => void }>({ f: null, set: () => {} });
const cut = (n: number, f: Filter | null) => f ? Math.round(n * f.k) : n;
/** A chart by day, cut down to the filter's share. */
function Cut({ of }: { of: Answer[] }) {
  const { f } = useContext(FilterCtx);
  return <View of={f ? of.map(a => a.fmt ? a : { ...a, values: a.values.map(n => cut(n, f)), prev: a.prev?.map(n => cut(n, f)) }) : of} />;
}
/** A row someone can filter by, wherever its name stands: the tab that lists it, and its share of that tab. */
function filterFor(label: string): Filter | undefined {
  for (const t of [...SOURCE_TABS, ...PAGE_TABS, ...PLACE_TABS, ...TECH_TABS]) {
    const row = t.rows.find(r => r[0] === label);
    if (row) return { by: t.by, label, k: row[1] / t.rows.reduce((n, r) => n + r[1], 0), mark: t.mark };
  }
}
const FUNNEL = "M2.5 3.5h11L9.5 8.6v3.6l-3 1.3V8.6z", CROSS = "M4.5 4.5l7 7M11.5 4.5l-7 7";
/** Bars by name. A bar whose name the dashboard lists elsewhere (a device, a channel) filters by it, as a list's row does. */
function Bars({ a, was }: { a: Answer; was?: number[] }) {
  const { f: cur, set } = useContext(FilterCtx), f = a.fmt ?? num, max = Math.max(...a.values, ...(was ?? []), 1);
  return <div className="mw-bars">{a.labels.map((l, i) => {
    const to = filterFor(l), on = !!to && cur?.by === to.by && cur.label === l, c = was && change(a.values[i]!, was[i]!, f);
    return <div key={l} className={`row${on ? " on" : to && cur?.by === to.by ? " off" : ""}`}>
      <em style={nth(i)}><Mark kind={EMOJI[l]} label={l} />{l}</em><span style={nth(i)}><i style={{ width: `${a.values[i]! / max * 100}%` }} /></span>
      <u style={nth(i)}>{f(a.values[i]!)}{c && <small className={c.up ? "up" : "down"}>{c.pct}</small>}
        {to && <button type="button" aria-pressed={on} aria-label={on ? "Clear the filter" : `Filter by ${l}`} onClick={() => set(on ? null : to)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d={on ? CROSS : FUNNEL} /></svg></button>}</u>
    </div>;
  })}</div>;
}
/** The dashboard: its cards share one filter, which a click on any row of a list sets and the chip on top clears. */
function Board({ children }: { children: ReactNode }) {
  const [f, set] = useState<Filter | null>(null);
  return <FilterCtx.Provider value={{ f, set }}>
    {f && <div className="mw-chip"><span>{f.by} is</span><Mark kind={f.mark} label={f.label} /><b>{f.label}</b><button type="button" aria-label="Clear the filter" onClick={() => set(null)}>×</button></div>}
    {children}
  </FilterCtx.Provider>;
}
const SOURCE_TABS: Tab[] = [
  { tab: "Channels", by: "Channel", mark: "🔗", rows: [["Paid search", 412, 380], ["Organic search", 356, 322], ["Paid social", 198, 208], ["Direct", 187, 170], ["Referral", 85, 75], ["AI assistants", 46, 34]] },
  { tab: "Referrers", by: "Referrer", mark: "mono", rows: [["google.com", 742, 681], ["facebook.com", 171, 183], ["reddit.com", 64, 19], ["github.com", 41, 36], ["x.com", 12, 5], ["news.ycombinator.com", 31, 24], ["chatgpt.com", 27, 19], ["perplexity.ai", 9, 8]] },
  { tab: "Campaigns", by: "Campaign", rows: [["brand_search", 231, 214], ["pricing_retarget", 198, 208], ["competitor_terms", 181, 166], ["launch_post", 44, 31]] },
];
const PAGE_TABS: Tab[] = [
  { tab: "Pages", by: "Page", rows: [["/", 742, 690], ["/pricing", 418, 372], ["/docs", 265, 251], ["/blog/launch", 131, 118], ["/signup", 96, 84]] },
  { tab: "Entry pages", by: "Entry page", rows: [["/", 688, 641], ["/pricing", 212, 187], ["/docs", 171, 166], ["/blog/launch", 119, 108], ["/signup", 94, 87]] },
];
const PLACE_TABS: Tab[] = [
  { tab: "Countries", by: "Country", mark: "🌍", rows: [["United States", 498, 455], ["Germany", 211, 204], ["United Kingdom", 164, 149], ["Ukraine", 122, 110], ["Other", 289, 271]] },
];
const TECH_TABS: Tab[] = [
  { tab: "Devices", by: "Device", mark: "💻", rows: [["Phone", 706, 634], ["Desktop", 541, 519], ["Tablet", 37, 36]] },
  { tab: "OS", by: "OS", mark: "💻", rows: [["iOS", 468, 421], ["macOS", 312, 297], ["Android", 251, 219], ["Windows", 214, 216], ["Linux", 39, 36]] },
  { tab: "Browsers", by: "Browser", mark: "mono", rows: [["Chrome", 702, 655], ["Safari", 431, 392], ["Firefox", 84, 79], ["Edge", 67, 63]] },
];
/** AI crawlers by what they came for, as the report's AI traffic part groups them: each bot's hits by day and in all. */
type Bots = { tab: string; bots: [string, number[]][] };
const CRAWLERS: Bots[] = [
  { tab: "Asked by a person", bots: [["ChatGPT-User", [6, 8, 9, 12, 11, 13, 14]], ["Perplexity-User", [2, 3, 4, 4, 5, 5, 4]], ["Claude-User", [1, 2, 2, 3, 3, 4, 5]]] },
  { tab: "Search index", bots: [["OAI-SearchBot", [12, 13, 15, 14, 17, 16, 16]], ["PerplexityBot", [8, 9, 9, 11, 9, 10, 9]], ["Claude-SearchBot", [3, 4, 4, 5, 5, 7, 6]]] },
  { tab: "Training", bots: [["GPTBot", [9, 12, 22, 13, 9, 8, 9]], ["ClaudeBot", [6, 7, 8, 12, 11, 7, 7]], ["CCBot", [0, 1, 3, 1, 0, 2, 2]]] },
];
/** People who signed up this week, as find_people lists them and get_person opens one: an id, never a name, and their events. */
type Person = { id: string; from: string; place: string; device: string; took: string; when: string; path: [string, string][] };
const PEOPLE: Person[] = [
  { id: "user_4f2a", from: "Paid search", place: "United States", device: "Desktop", took: "2 visits, 1 day", when: "Dec 5", path: [["Dec 4, 9:12 PM", "Came from google.com to /"], ["9:13 PM", "Viewed /pricing"], ["Dec 5, 10:40 AM", "Came back, direct, to /pricing"], ["10:42 AM", "Viewed /signup"], ["10:44 AM", "Sign-up"]] },
  { id: "user_91c7", from: "AI assistants", place: "Germany", device: "Desktop", took: "1 visit, 6 minutes", when: "Dec 4", path: [["Dec 4, 2:03 PM", "Came from chatgpt.com to /docs"], ["2:05 PM", "Viewed /pricing"], ["2:08 PM", "Viewed /signup"], ["2:09 PM", "Sign-up"]] },
  { id: "user_b03e", from: "Organic search", place: "Ukraine", device: "Phone", took: "3 visits, 4 days", when: "Dec 3", path: [["Nov 30, 8:21 AM", "Came from google.com to /blog/launch"], ["Dec 1, 7:55 PM", "Came back, direct, to /"], ["7:56 PM", "Viewed /pricing"], ["Dec 3, 8:02 AM", "Came back, direct, to /signup"], ["8:04 AM", "Sign-up"]] },
  { id: "user_27d9", from: "Referral", place: "United Kingdom", device: "Desktop", took: "1 visit, 3 minutes", when: "Dec 2", path: [["Dec 2, 11:30 AM", "Came from github.com to /"], ["11:31 AM", "Viewed /docs"], ["11:33 AM", "Viewed /signup"], ["11:33 AM", "Sign-up"]] },
];
function People() {
  const [open, setOpen] = useState(0);
  return <div className="mw mw-people">
    <div className="mw-h"><b>people who signed up</b><span>{WEEK}</span><em>4 of 19</em></div>
    <ul>{PEOPLE.map((x, i) => <li key={x.id} style={nth(i)} className={open === i ? "on" : undefined}>
      <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
        <code>{x.id}</code><span>{x.place}, {x.device}</span><span>{x.from}</span><span>{x.took}</span><time>{x.when}</time></button>
      {open === i && <ol>{x.path.map(([t, what], j) => <li key={j} style={nth(j)} className={what === "Sign-up" ? "goal" : undefined}><time>{t}</time><span>{what}</span></li>)}</ol>}
    </li>)}</ul>
    <div className="mw-f"><span>Only people who agreed to cookies or whom your site identified</span><span>nextanalytica</span></div>
  </div>;
}
const BOT_INK = ["#2458f0", "#0f9d6b", "#c2571a"];
function Crawlers() {
  const [t, setT] = useState(0), bots = CRAWLERS[t]!.bots;
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const top = Math.max(...bots.flatMap(b => b[1])) * 1.1, most = Math.max(...bots.map(b => sum(b[1])));
  const pts = (v: number[]): [number, number][] => v.map((n, i) => [i / (v.length - 1) * 600, 126 - n / top * 120]);
  return <div className="mw mw-tabbed mw-bots">
    <div className="mw-h"><b>AI crawlers</b><span className="mw-tabs" role="tablist">{CRAWLERS.map((x, i) => <button key={x.tab} type="button" role="tab" aria-selected={i === t} onClick={() => setT(i)}>{x.tab}<i>{num(x.bots.reduce((a, b) => a + sum(b[1]), 0))}</i></button>)}</span><em>Hits</em></div>
    <div className="mw-split" key={t}>
      <div><svg viewBox="0 0 600 130" preserveAspectRatio="none" aria-hidden="true">
        {[32, 65, 98].map(y => <line key={y} x1="0" x2="600" y1={y} y2={y} />)}
        {bots.map(([name, v], i) => <Fragment key={name}><path className="fill" d={`${line(pts(v))} L600,130 L0,130 Z`} style={{ fill: BOT_INK[i], ...nth(i) }} /><path d={line(pts(v))} style={{ stroke: BOT_INK[i], ...nth(i) }} /></Fragment>)}
      </svg><p>{DAY_NAMES.map(d => <span key={d}>{d}</span>)}</p></div>
      <ul className="mw-rows">{bots.map(([name, v], i) => <li key={name} style={nth(i)}><i style={{ width: `calc((100% - 48px) * ${(sum(v) / most).toFixed(3)})`, background: `${BOT_INK[i]}22` }} /><em style={{ background: BOT_INK[i] }} /><Mark kind="mono" label={name} /><span>{name}</span><b>{num(sum(v))}</b></li>)}</ul>
    </div>
    <div className="mw-f"><span>{WEEK}</span><span>nextanalytica</span></div>
  </div>;
}
function Tabbed({ sets, unit }: { sets: Tab[]; unit: string }) {
  const { f, set } = useContext(FilterCtx);
  const [t, setT] = useState(0), tab = sets[t]!, own = f?.by === tab.by, sum = tab.rows.reduce((a, r) => a + r[1], 0);
  const rows = tab.rows.map(([l, v, was]) => [l, own ? v : cut(v, f), own ? was : cut(was, f), v] as const), max = Math.max(...rows.map(r => r[1]), 1);
  return <div className="mw half mw-tabbed">
    <div className="mw-h"><span className="mw-tabs" role="tablist">{sets.map((x, i) => <button key={x.tab} type="button" role="tab" aria-selected={i === t} onClick={() => setT(i)}>{x.tab}</button>)}</span></div>
    <ul className="mw-rows" key={`${t} ${own ? "" : f?.label}`}>{rows.map(([l, v, was, all], i) => {
      const c = change(v, was, num), on = own && f!.label === l;
      return <li key={l} style={nth(i)} className={on ? "on" : own ? "off" : undefined}><i style={{ width: `calc((100% - 92px) * ${(v / max).toFixed(3)})` }} /><Mark kind={tab.mark} label={l} /><span>{l}</span><small className={c.up ? "up" : "down"}>{c.pct}</small><b>{num(v)}</b>
        <button type="button" aria-pressed={on} aria-label={on ? "Clear the filter" : `Filter by ${l}`} onClick={() => set(on ? null : { by: tab.by, label: l, k: all / sum, mark: tab.mark })}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d={on ? CROSS : FUNNEL} /></svg></button></li>;
    })}</ul>
    <div className="mw-f"><span>{unit}, {WEEK.split(",")[0]}</span><span>nextanalytica</span></div>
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
const VIEWS: { name: string; line: string; q?: string; tools: string; /** Each call the agent made and what came back, for the skins that list calls. */ steps?: [string, string][]; a: string; fix?: [string, string]; act?: string[]; pane: () => ReactNode }[] = [
  {
    name: "Ask, then change it", line: "Your agent reads the numbers, finds what slipped and changes the site in the same chat.",
    q: "How did the site do this week, and what should I fix first?", tools: "Read nextanalytica: get_context, query, find_changes",
    steps: [["get_context", "goal: sign-ups"], ["query", "1,284 visits, up 8% on the week before"], ["find_changes", "phones: 71% leave /pricing"]],
    a: "Visits are up 8%, mostly from AI assistants. One leak: on phones, 71% leave /pricing before they see the plans. Likely cause: the headline fills the first screen. A shorter one to test:",
    fix: ["Flexible plans for teams of every size and stage", "Pick your plan"], act: ["Open pull request", "Show the page"],
    // the week, the finding as a bar for each device (how many reach the plans on the page), and under them the rest
    // of what the dashboard holds, for whoever scrolls on: wide cards and pairs in turn, a line, a table, bars, columns
    pane: () => <Board><Findings /><Overview /><View of={REACHED} /><Tabbed sets={SOURCE_TABS} unit="Visits" /><Tabbed sets={PAGE_TABS} unit="Page views" /><Cut of={ASSISTANTS} /><Tabbed sets={PLACE_TABS} unit="Visits" /><Tabbed sets={TECH_TABS} unit="Visits" /><Cut of={CONVERSIONS} /><People /><Crawlers /></Board>,
  },
  {
    name: "Monitor PR and mentions", line: "A daily check watches Reddit and X for posts that name you, and tells you in chat which ones moved your visits and sign-ups.",
    // no question here: a scheduled check writes first
    tools: "Ran Brand mentions, Sunday 09:00",
    a: "3 new posts name nextanalytica: 2 on Reddit, 1 on X. The r/webdev thread sent 41 visits to /pricing and 4 signed up. One question on r/SaaS has no answer yet.",
    // what the run found: the posts, and what each one sent. Which checks run is set on the site, not shown in the agent
    pane: () => <Mentions />,
  },
  {
    name: "See the ROI of every ad", line: "Revenue and return on ad spend, by source and by ad. When a source doesn't pay, your agent finds why and fixes the page.",
    q: "Which ad is losing money, and why?", tools: "Read nextanalytica: query, Google Ads, Meta Ads, Stripe",
    steps: [["query", "return by source: Meta Ads 0.35x"], ["query", "return by ad: freetrial_video_9x16_v2, $0 on $150"], ["query", "its visitors leave /pricing in seconds"]],
    // the agent changes the site, never the ad account: the product only reads ad reports (contents/docs/learn/ad-roas.mdx)
    a: "Meta Ads: $90 back on $260, a 0.35x return. One ad, freetrial_video_9x16_v2, spent $150 and sold nothing. It promises a free trial, and /pricing never mentions one. I added it under the headline.",
    fix: ["Compare plans and features", "Try any plan free for 14 days"], act: ["Open pull request", "Show the page"],
    pane: () => <><View of={MONEY} /><View of={BY_AD} /><View of={SEARCHES} /></>,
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
// what a chat app puts under an answer: copy, good, bad, try again
const stroke = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const MSG_MARKS = [
  `<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>`,
  `<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>`,
  `<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>`,
  `<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>`,
].map(stroke).join("");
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

/**
 * The one page the dashboard skill has the agent make, named as that agent shows it: a chat app opens it beside the
 * chat under its title, a coding agent writes a single HTML file in the project and it opens from there.
 */
const paneBar = (chat: boolean) => <p className="aw-pane" aria-hidden="true">
  {!chat && <><svg viewBox="0 0 16 16"><path d="M13 8H3m4-4L3 8l4 4" /></svg><svg viewBox="0 0 16 16"><path d="M3 8h10M9 4l4 4-4 4" /></svg><svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 3v3h-3" /></svg></>}
  <b><svg viewBox="0 0 16 16"><path d="M2 11.5l3.5-4 3 2.5L14 4.5M10.5 4.5H14V8" /></svg>{chat ? "nextanalytica dashboard" : "~/projects/my-website/dashboard.html"}</b>
</p>;

function AgentWindow({ view, fresh, solo, site }: { view: number; fresh?: boolean; solo?: boolean; site: string }) {
  const v = VIEWS[view]!;
  // while the demo sets the site up the agent's window is all there is; the report's half opens beside it when there is a report
  const [split, setSplit] = useState(false), alone = useRef(!!solo);
  useLayoutEffect(() => { setSplit(alone.current && !solo); alone.current = !!solo; }, [solo]);
  const box = <span className="aw-in"><span className="aw-ph">{fresh ? "Ask your agent" : "Ask about your site"}</span><span className="aw-paste">{onboardFor(site).slice(0, 96)}</span><Icon n="arrow" /></span>;
  // the same answer in the agent the person already uses: a chat app, an editor's side panel or a terminal
  const [ui, setUi] = useState(TOUR_UI[view % TOUR_UI.length]!), picked = useRef(false);
  // each step of the tour shows the next agent, until the person picks one themself
  useEffect(() => { if (!picked.current) setUi(TOUR_UI[view % TOUR_UI.length]!); }, [view]);
  // the tools one by one, for the agents that print each call on its own line: only when every name is a tool's own
  const calls: [string, string?][] | undefined = v.steps ?? /^Read nextanalytica: ([a-z_, ]+)$/.exec(v.tools)?.[1]!.split(", ").map(c => [c]);
  // a question first stands typed in the input, then is sent: the chat fills from there. Not on the first paint, which shows the answer
  const turn = `${view} ${ui}`, [shown, setShown] = useState(turn), asked = site ? v.q?.replace("my website", site).replace("the site", site) : v.q;
  useEffect(() => { const t = window.setTimeout(() => setShown(turn), 750); return () => clearTimeout(t); }, [turn]);
  const typing = !!v.q && !solo && !fresh && shown !== turn;
  // the page beside the chat is the answer's result: it fills once the answer is written, not before. The setup's page shows the work as it goes
  const [answered, setAnswered] = useState(""), filled = view === SETUP || answered === turn;
  return <figure className={`aw ${UIS[ui]![1]}`} aria-label={`An example: ${v.name}`}>
    <div className="aw-bar"><i /><i /><i /><span className="aw-uis" role="group" aria-label="Your agent">{UIS.map(([name, , mark, ground, ink], i) =>
      <button type="button" key={name} aria-pressed={i === ui} aria-label={name} onClick={() => { picked.current = true; setUi(i); }}><span style={{ background: ground, color: ink }} dangerouslySetInnerHTML={{ __html: mark }} /><em>{name}</em></button>)}</span><span className="aw-name" aria-hidden="true"><span style={{ background: UIS[ui]![3], color: UIS[ui]![4] }} dangerouslySetInnerHTML={{ __html: UIS[ui]![2] }} />{UIS[ui]![0]}</span>{site && <b>{site}</b>}<em>Example data</em></div>
    {/* where everyone starts: a new chat in their own agent, and nothing known about the site yet */}
    {fresh ? <div className="aw-body fresh solo" key="fresh">
      <div className="aw-chat"><p className="aw-new">New chat</p>{box}</div>
    </div> : <div className={`aw-body${solo ? " solo" : split ? " split" : ""}`} key={`${view} ${ui}`}>
      <div className="aw-chat">
        {typing ? <span className="aw-in typing"><span className="aw-paste">{asked}</span><Icon n="arrow" /></span> : <>
        {v.q && <p className="aw-q">{asked}</p>}
        {calls && <p className="aw-calls">{calls.map(([c, found], i) => <span key={i}><i>nextanalytica</i><b>{c}</b>{found && <u>{found}</u>}</span>)}</p>}
        <p className="aw-tools"><Icon n="check" />{v.tools}</p>
        <p className="aw-a"><Stream text={v.a} wait={solo ? 500 : v.q ? 800 : 700} onDone={() => setAnswered(turn)} /></p>
        {solo && <p className="aw-diff" data-file="app/layout.tsx"><i>+ import {"{ Analytics }"} from '@nextanalytica/tag/next'</i><i>+ {"<Analytics />"}</i></p>}
        {v.fix && <p className="aw-diff" data-file="app/pricing/page.tsx"><s>- {v.fix[0]}</s><i>+ {v.fix[1]}</i></p>}
        {v.act && <p className="aw-act">{v.act.map(t => <span key={t}>{t}</span>)}</p>}
        <p className="aw-msg" aria-hidden="true" dangerouslySetInnerHTML={{ __html: MSG_MARKS }} />
        {box}</>}
      </div>
      {!solo && <div className="aw-rep">{filled && v.pane()}{paneBar(UIS[ui]![1].startsWith("chat"))}</div>}
    </div>}
  </figure>;
}

/** What the product does, each line checked against the docs: a plain grid of a mark, a name and a line, with no cards. */
const FEATURES: [IconName, string, string][] = [
  ["tag", "One tag, every visit", "Who came, where from and who converted, on a website or in a React Native app."],
  ["sparkle", "See who ChatGPT sends you", "Visits from ChatGPT, Claude, Perplexity and others get a channel of their own, and you see which crawlers read your pages."],
  ["db", "Every dollar, back to its source", "Connect Stripe or Shopify in the cloud, or record an order yourself. Add Google Ads or Meta and see the return on each campaign and ad."],
  ["clockdash", "Problems caught before you ask", "A weekly check-up, landing page fixes, form drop-off. Skills run on a schedule and bring what they find to your chat."],
  ["search", "The searches that bring them", "Connect Google Search Console or Bing Webmaster Tools and see what people search for, beside the visits."],
  ["shield", "Nothing stored without a yes", "Until a visitor agrees, the tag keeps nothing on the device and identifies nobody."],
];

/** Who asks, and what for: each line is something the product answers today (the week's report, check_release, return by ad, order sources, searches and the AI channel). */
const WHO: [string, string][] = [
  ["Founders", "Ask how the week went and get the one thing to fix, without opening a dashboard."],
  ["Developers", "After a deploy, ask whether the release broke anything, and let your agent open the pull request."],
  ["Marketers", "See the return on every campaign and ad, and the page that loses the visitors you paid for."],
  ["Store owners", "Connect Shopify or Stripe and see which source each order came from."],
  ["Content and SEO", "See which searches and AI assistants send you visitors."],
];

function Who() {
  return <section className="feat for">
    <h2>Who it's for</h2>
    <dl>{WHO.map(([who, what]) => <div key={who}><dt>{who}</dt><dd>{what}</dd></div>)}</dl>
  </section>;
}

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
const BILL = ["1M events", "100 orders and payments", "1 ad account", "Data kept for 11 months", "Linear, Supabase, Sentry, Notion", "Seats and roles", "Backups and upgrades", "Support from the team"];
/** What a card changes, each row beside the free row it continues: a meter past its free part is paid. */
const CARD: [ReactNode, string][] = [["Events past 1M", "pay as you go"], [<>Orders<i> and payments</i> past 100</>, "pay as you go"], ["Ad accounts past 1", "included"], ["Data kept for 3 years", "included"]];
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
          <p className="rc-sub">Only if you outgrow it.</p>
          <dl className="run-bill">{CARD.map(([t, v], i) => <div key={i} className="paid"><dt>{t}</dt><dd>{v}</dd></div>)}<div className="sum"><dt>Total</dt><dd>$69<small> a month</small></dd></div></dl>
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
        {TOUR.map((t, i) => <div className="tour-slide" key={t.name}><AgentWindow view={!i && demo === "setup" ? SETUP : i} fresh={!i && demo === "fresh"} solo={!i && demo !== null} site={site} /><h3>{t.name}</h3><p>{t.line}</p></div>)}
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
      <AgentWindow view={mine || demo === "setup" ? SETUP : view} fresh={!mine && demo === "fresh"} solo={!mine && demo !== null} site={site} />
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
 * then the window shows the first report and the pointer names three stops in it, then rolls the report down to two more. Twice at most; the first scroll or press ends it, and the window is left on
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
  /** Rolls a pane to a height in small eased steps, on the demo's own clock so a stop ends it. */
  const roll = async (pane: HTMLElement, to: number, ms: number) => {
    const from = pane.scrollTop, n = Math.round(ms / 16);
    for (let i = 1; i <= n && !over; i++) { await wait(16); const t = i / n; pane.scrollTop = from + (to - from) * t * t * (3 - 2 * t); }
  };
  const clear = () => { const { btn, tour } = parts(); tour?.querySelector(".aw-rep")?.scrollTo({ top: 0 }); btn?.classList.remove("demo"); tour?.classList.remove("pasted"); cur.classList.remove("on", "has"); const em = cur.querySelector("em"); if (em) em.textContent = "Setup message"; };
  const end = () => { over = true; timers.forEach(clearTimeout); clear(); stage(null); host.removeEventListener("scroll", onScroll); host.removeEventListener("pointerdown", onPress); };
  // picking another agent is not a reason to stop: the demo goes on in that agent's window, from its own new chat
  const onPress = (e: Event) => { if (!(e.target as Element | null)?.closest?.(".aw-uis")) end(); };
  const onScroll = () => { if (host.scrollTop > 24) end(); };
  host.addEventListener("scroll", onScroll, { passive: true }); host.addEventListener("pointerdown", onPress);
  void (async () => {
    for (let run = 0; run < 2 && !over; run++) {
      stage("fresh");
      await wait(run ? 1200 : 700); if (over) return;
      const { btn, tour } = parts();
      // the chat's input is looked up at each move: picking another agent puts a new window in its place
      const input = () => parts().box;
      if (!btn || !tour || !input()) return end();
      await go(btn, 1, 1, 0, 150, 70); if (over) return;          // start off to the side, unseen
      cur.classList.add("on");
      await go(btn, 0.66, 0.6, 650); if (over) return;
      btn.classList.add("demo"); cur.classList.add("has");         // pressed: the button says Copied, the pointer holds the message
      await wait(550); if (over) return;
      await go(input() ?? tour, 0.3, 0.5, 700); if (over) return;
      btn.classList.remove("demo"); tour.classList.add("pasted"); cur.classList.remove("has"); // dropped into the chat
      await wait(450); if (over) return;
      // and sent: on the arrow, or where a terminal has none, at the end of its line
      const box = input() ?? tour, arrow = box.querySelector("svg");
      if (arrow?.getBoundingClientRect().width) await go(arrow, 0.5, 0.5, 320); else await go(box, 0.92, 0.5, 320);
      if (over) return;
      tour.classList.remove("pasted"); stage("setup");
      await wait(450); if (over) return;
      cur.classList.remove("on");
      await wait(2600); if (over) return;
      stage(null);                                                 // the site is set up: the first report
      // then the pointer shows the way round the report, naming each stop: what to fix, the numbers behind it, the same in another agent
      const label = cur.querySelector("em"), was = label?.textContent ?? "";
      /** Waits until the report has come in beside the chat, which is after the answer; ten seconds at most. */
      const there = async () => { for (let k = 0; k < 50 && !over && !tour.querySelector(".aw-rep .mw"); k++) await wait(200); };
      const stops: [string, string, boolean?][] = [[".aw-chat .aw-diff", "The fix, ready for a pull request"], [".mw-finds li:nth-child(2)", "What the scheduled skills found"], [".mw-nums button:nth-child(3)", "The numbers behind it"], [".aw-uis button:nth-child(2)", "The same answer in Cursor", true]];
      if (!label || matchMedia("(max-width:760px)").matches) await wait(7500);
      else {
        await there(); await wait(1200); if (over) return;
        for (const [sel, says, press] of stops) {
          const el = tour.querySelector<HTMLElement>(sel);
          if (!el?.getBoundingClientRect().width || el.getBoundingClientRect().bottom > innerHeight) continue;
          cur.classList.remove("has"); cur.classList.add("on");
          await go(el, 0.5, 0.6, 800); if (over) return;
          label.textContent = says; cur.classList.add("has");
          if (press) { await wait(500); if (over) return; el.click(); }
          await wait(1700); if (over) return;
        }
        // then down the report: the pointer rolls it to the chart and to the cards under it, and back up at the end
        const rep = () => tour.querySelector<HTMLElement>(".aw-rep");
        await there(); await wait(900); if (over) return;       // the other agent writes its answer first
        for (const [sel, says] of [[".mw.half", "Sources, pages and countries"]] as const) {
          const pane = rep(), el = pane?.querySelector<HTMLElement>(sel);
          if (!pane || !el) continue;
          cur.classList.remove("has"); cur.classList.add("on");
          await go(pane, 0.5, 0.5, 600); if (over) return;
          await roll(pane, el.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 70, 800); if (over) return;
          await go(el, 0.6, 0.4, 500); if (over) return;
          label.textContent = says; cur.classList.add("has");
          await wait(1900); if (over) return;
        }
        cur.classList.remove("on", "has");
        const pane = rep(); if (pane) await roll(pane, 0, 700);
        await wait(800); label.textContent = was; if (over) return;
      }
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
    <Who />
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
