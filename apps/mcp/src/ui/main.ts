/**
 * The chart view's page (spec 2026-11-20 charts, v2 §1 for the card): hears the agent's `query` and its answer from the
 * host, draws it, and asks `query` again through the host when the person switches the type (the type menu), or the
 * period, comparison, breakdown or metric (the Options panel). A `dev_report` or `check_release` answer (v2 §2) is
 * drawn as error cards instead, told apart by its shape; Refresh asks `dev_report` again with the same arguments.
 */
import { drawReport, VERDICTS } from "./cards.ts";
import { draw } from "./draw.ts";
import { describeReport, reportOf } from "./errors.ts";
import { BREAKDOWNS, describeView, modelOf, needsRefetch, periodDays, seriesSpec, TIME_DIMS, topValuesSpec, withChange, type Model, type Spec } from "./model.ts";
import { Host, type HostContext, type ToolResult } from "./protocol.ts";

/** A copy of PERIOD_PRESETS (packages/data/src/spec.ts): the page must not bundle the server's code. */
const PERIODS: [string, string][] = [
  ["today", "Today"], ["yesterday", "Yesterday"], ["last_7_days", "Last 7 days"], ["last_14_days", "Last 14 days"],
  ["last_28_days", "Last 28 days"], ["last_30_days", "Last 30 days"], ["this_week", "This week"], ["last_week", "Last week"],
  ["this_month", "This month"], ["last_month", "Last month"],
];
/** The funnel's own breakdowns (FunnelSpec in packages/data/src/people.ts). */
const FUNNEL_BREAKDOWNS = ["channel", "country", "device", "utm_campaign", "landing_route"];
type Type = "bar" | "line" | "table";
/** The menu or panel open under the header, if any. */
type Open = "type" | "options" | null;
/** What the chart shows: the spec asked, its answer, values left out to fit 50 rows, and whether there are more. */
type Shown = { spec: Spec; text: string; leftOut: number; more: boolean };

const host = new Host(window, window.parent);
const el = (id: string) => document.getElementById(id)!;
const chart = el("chart"), controls = el("controls"), status = el("status"), footer = el("footer");
const rangeF = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

let ctx: HostContext = {};
/** The arguments of the agent's call, as it made it: Refresh asks again with them. */
let args: Record<string, unknown> = {};
let project: string | undefined;
/** The question as the person sees it; what was actually asked (cut to fit) is in `shown`. */
let base: Spec = {};
let shown: Shown | undefined;
let metric: string | undefined;
let type: Type = "line";
let busy = false, error = "";
let open: Open = null;
/** The model drawn last, so opening a menu redraws only the controls. */
let current: Model = { kind: "none", reason: "" };
/** The agent's call was cancelled: there is nothing to draw and nothing to say. */
let cancelled = false;
/** The report's "N more" was opened: it stays open across redraws of the same report. */
let expanded = false;
/** Nothing to draw: the frame asks for almost no height. */
let collapsed = true;

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const kindOf = (s: Spec) => (typeof s.kind === "string" ? s.kind : "trends");
const textOf = (r: ToolResult) => r.content?.find(c => c.type === "text")?.text ?? "";
const timeDim = (s: Spec) => strings(s.dimensions).find(d => TIME_DIMS.includes(d));
const breakdownOf = (s: Spec): string | null => (kindOf(s) === "funnel"
  ? (typeof s.breakdown === "string" ? s.breakdown : null)
  : strings(s.dimensions).find(d => !TIME_DIMS.includes(d)) ?? null);

async function call(s: Spec): Promise<string> {
  const r = await host.callTool("query", { project, spec: s });
  const t = textOf(r);
  if (r.isError) throw new Error(t || "The server refused the question.");
  return t;
}
/** Over time with a breakdown: the top values first, then the series for those that fit in 50 rows. */
async function overTime(s: Spec): Promise<Shown> {
  const b = breakdownOf(s);
  let top: string[] = [], more = false;
  if (b) {
    const a = JSON.parse(await call(topValuesSpec(s, b))) as { rows?: { dims?: Record<string, unknown> }[]; more?: boolean };
    top = (a.rows ?? []).map(r => String(r.dims?.[b] ?? ""));
    more = a.more === true;
  }
  const next = seriesSpec(s, top.length ? b : null, top, periodDays(s.period));
  // seriesSpec keeps only the values whose points fit in 50 rows: the rest are left out, and the chart says how many
  const kept = (next.filters as { dimension?: string; op?: string; value?: unknown[] }[]).find(f => f.dimension === b && f.op === "in")?.value?.length ?? top.length;
  return { spec: next, text: await call(next), leftOut: top.length - kept, more };
}
async function ask(s: Spec): Promise<Shown> {
  // a breakdown over time, or a long period by day, would come back cut at 50 rows: ask in the view's own shape
  const t0 = timeDim(s);
  if (kindOf(s) === "trends" && (t0 === "day" || t0 === "week") && (breakdownOf(s) || periodDays(s.period) > 50)) return overTime(s);
  const t = await call(s);
  return needsRefetch(s, t) ? overTime(s) : { spec: s, text: t, leftOut: 0, more: false };
}
/** A switch: ask, and only then take the new answer; on an error keep the last picture and say why. */
async function busyWhile(work: () => Promise<void>) {
  // the control used is disabled while the view waits, which drops its focus: give it back after, if still ours
  holdFocus = focusInControls();
  busy = true; error = ""; render();
  let ok = false;
  try { await work(); ok = true; }
  catch (e) { error = (e as Error).message || "Something went wrong."; }
  finally { busy = false; render(); holdFocus = false; }
  if (ok) tell();
}
/** After a redraw the person caused: the agent hears what is on screen now (never for the first picture). */
function tell() {
  const text = report ? describeReport(report)
    : current.kind === "none" ? ""
    : describeView(current, { type: current.kind === "retention" && type === "bar" ? "grid" : type, spec: shown?.spec ?? base });
  if (text) void host.updateContext(text);
}
const change = (next: Spec, then?: () => void) => busyWhile(async () => { shown = await ask(next); base = next; then?.(); });
/** dev_report again, with the agent's own arguments. */
const refresh = () => busyWhile(async () => {
  const r = await host.callTool("dev_report", args), t = textOf(r);
  if (r.isError) throw new Error(t || "The server refused the question.");
  if (!reportOf(t, args)) throw new Error("The answer has no report.");
  shown = { spec: base, text: t, leftOut: 0, more: false };
});

function button(label: string, pressed: boolean | undefined, onClick: () => void, disabled = busy): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = label; b.disabled = disabled; b.dataset.k = label;
  if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed));
  b.addEventListener("click", onClick);
  return b;
}
/** The type menu: a "Bar ▾" button, and while open a list of the types this chart can be drawn as. */
function typeMenu(options: [Type, string][], onPick: (t: Type) => void, needsCall: (t: Type) => boolean) {
  const wrap = document.createElement("div"), cur = options.find(([t]) => t === type)?.[1] ?? options[0]![1];
  wrap.className = "pop-wrap";
  const b = button(cur, undefined, () => toggle("type"), false);
  b.dataset.k = "type";
  b.setAttribute("aria-expanded", String(open === "type"));
  b.setAttribute("aria-label", `Chart type: ${cur}`);
  const caret = Object.assign(document.createElement("span"), { className: "caret", textContent: "▾" });
  caret.setAttribute("aria-hidden", "true");
  b.append(caret);
  wrap.append(b);
  if (open === "type") {
    const list = document.createElement("div");
    list.className = "pop menu"; list.setAttribute("role", "group"); list.setAttribute("aria-label", "Chart type");
    for (const [t, label] of options) {
      const item = button(label, type === t, () => { open = null; focusKey = "type"; onPick(t); }, busy || (needsCall(t) && !project));
      list.append(item);
    }
    wrap.append(list);
    closeOnLeave(wrap, "type");
  }
  return wrap;
}
/** The Options button, and while open its panel with the switches that apply. */
function optionsPanel(items: HTMLElement[]) {
  const wrap = document.createElement("div");
  wrap.className = "pop-wrap";
  const b = button("Options", undefined, () => toggle("options"), false);
  b.setAttribute("aria-haspopup", "dialog"); b.setAttribute("aria-expanded", String(open === "options"));
  wrap.append(b);
  if (open === "options") {
    const panel = document.createElement("div");
    panel.className = "pop panel"; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "Options");
    panel.append(...items);
    wrap.append(panel);
    closeOnLeave(wrap, "options");
  }
  return wrap;
}
/**
 * A menu closes when focus leaves it for another element (Tab past its end, or onto the other button). After the move,
 * so the redraw finds focus where it went and puts it back on the same control.
 */
function closeOnLeave(wrap: HTMLElement, which: Exclude<Open, null>) {
  wrap.addEventListener("focusout", e => {
    const to = e.relatedTarget as Node | null;
    if (!to || wrap.contains(to)) return;
    setTimeout(() => {
      if (open !== which || !controls.isConnected) return;
      open = null;
      renderControls(current);
      reportSize();
    });
  });
}
/** Opens or closes a menu: focus goes into it on open, back to its button on close. */
function toggle(which: Exclude<Open, null>) {
  open = open === which ? null : which;
  renderControls(current, open ? FIRST : which === "type" ? "type" : "Options");
  reportSize();
}
function close() {
  if (!open || !controls.isConnected) return;
  const back = open === "type" ? "type" : "Options";
  open = null;
  renderControls(current, back);
  reportSize();
}
// focus left the frame (the person went to the chat): a menu left open would hang over the page
window.addEventListener("blur", () => close());
document.addEventListener("keydown", e => { if (e.key === "Escape" && open) { e.preventDefault(); close(); } });
// a click on a control that a redraw has since replaced is still inside: only a click on something still there is outside
document.addEventListener("click", e => { const t = e.target as Node; if (open && t.isConnected && !controls.contains(t)) close(); });
function select(label: string, options: [string, string][], value: string, onPick: (v: string) => void, disabled = busy || !project) {
  const l = document.createElement("label"), s = document.createElement("select");
  l.className = "ctl";
  l.append(Object.assign(document.createElement("span"), { textContent: label }), s);
  for (const [v, text] of options) s.append(Object.assign(document.createElement("option"), { value: v, textContent: text, selected: v === value }));
  s.disabled = disabled; s.dataset.k = label;
  s.addEventListener("change", () => onPick(s.value));
  return l;
}
function periodSelect() {
  const p = typeof base.period === "string" && PERIODS.some(([v]) => v === base.period) ? base.period as string : "asked";
  const opts = p === "asked" ? [["asked", "As asked"] as [string, string], ...PERIODS] : PERIODS;
  return select("Period", opts, p, v => {
    if (v === "asked") return;
    void change(kindOf(base) === "trends" ? withChange(base, { period: v }) : { ...base, period: v });
  });
}
function breakdownSelect(list: string[]) {
  const cur = breakdownOf(base) ?? "";
  const names = cur && !list.includes(cur) ? [cur, ...list] : list;
  return select("Breakdown", [["", "None"], ...names.map(n => [n, n] as [string, string])], cur, v => {
    if (kindOf(base) === "funnel") {
      const next = { ...base };
      if (v) next.breakdown = v; else delete next.breakdown;
      void change(next);
      return;
    }
    // a dimension outside the short list goes too, so the chart keeps one breakdown
    const dims = strings(base.dimensions).filter(d => TIME_DIMS.includes(d) || BREAKDOWNS.includes(d));
    void change(withChange({ ...base, dimensions: dims }, { breakdown: v || null }));
  });
}

/**
 * The controls (and the footer) are rebuilt on every draw, which drops focus: it goes back to the same control only when
 * it was in them (or they were waiting on a call made from them) and the frame still has focus, never when the person
 * moved on. Opening or closing a menu moves focus on purpose (`want`): into the menu, or back to its button.
 */
const FIRST = "\u0000first";
let focusKey: string | undefined, holdFocus = false;
const zones = [controls, footer];
for (const z of zones) z.addEventListener("focusin", e => { focusKey = (e.target as HTMLElement).dataset.k; });
const focusInControls = () => { const a = document.activeElement; return !!a && zones.some(z => z.contains(a)) && document.hasFocus(); };
function renderControls(m: Model, want?: string) {
  const a = document.activeElement;
  const restore = want !== undefined ? document.hasFocus() : focusInControls() || (holdFocus && document.hasFocus() && (!a || a === document.body));
  focusKey = restore ? want ?? focusKey : undefined;
  renderRow(m);
  renderFooter(m);
  const all = zones.flatMap(z => [...z.querySelectorAll<HTMLElement>("[data-k]")]);
  const c = focusKey === FIRST ? controls.querySelector<HTMLElement>(".pop [data-k]:not(:disabled)") : all.find(x => x.dataset.k === focusKey);
  if (c && !(c as HTMLButtonElement).disabled) c.focus();
}
function renderRow(m: Model) {
  controls.replaceChildren();
  if (report) {
    if (report.kind === "dev") controls.append(button("Refresh", undefined, () => void refresh()));
    return;
  }
  if (m.kind === "none") return;
  const k = kindOf(base);
  const redraw = (t: Type) => { type = t; render(); tell(); };
  if (m.kind === "funnel") {
    controls.append(typeMenu([["bar", "Bar"], ["table", "Table"]], redraw, () => false), optionsPanel([periodSelect(), breakdownSelect(FUNNEL_BREAKDOWNS)]));
  } else if (m.kind === "retention") {
    controls.append(typeMenu([["bar", "Grid"], ["table", "Table"]], redraw, () => false), optionsPanel([periodSelect()]));
  } else if (k === "trends") {
    const timed = m.kind === "series";
    const on = base.compare !== "none";
    const items = [periodSelect(), button("Compare", on, () => void change(withChange(base, { compare: !on })), busy || !project), breakdownSelect(BREAKDOWNS)];
    if (m.kind !== "totals" && m.metrics.length > 1) items.push(select("Metric", m.metrics.map(x => [x, x]), m.metric, v => { metric = v; render(); tell(); }, busy));
    controls.append(typeMenu([["bar", "Bar"], ["line", "Line"], ["table", "Table"]], t => {
      if (t === "line" && !timed) void change(withChange(base, { type: "line" }), () => { type = "line"; });
      else redraw(t);
    }, t => t === "line" && !timed), optionsPanel(items));
  }
}

const ICON = "http://www.w3.org/2000/svg";
/** Four corners out (or in, when already full screen), drawn as one path. */
function fullIcon(full: boolean): SVGElement {
  const svg = document.createElementNS(ICON, "svg"), p = document.createElementNS(ICON, "path");
  svg.setAttribute("viewBox", "0 0 16 16"); svg.setAttribute("width", "14"); svg.setAttribute("height", "14"); svg.setAttribute("aria-hidden", "true");
  p.setAttribute("d", full ? "M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" : "M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4");
  svg.append(p);
  return svg;
}
/** A hairline, the full-screen button when the host offers it, and our name. */
function renderFooter(m: Model) {
  footer.replaceChildren();
  if (m.kind === "none" && !report) return;
  if (ctx.availableDisplayModes?.includes("fullscreen")) {
    const full = ctx.displayMode === "fullscreen", label = full ? "Exit full screen" : "Full screen";
    const b = button("", undefined, () => {
      host.fullscreen(!full).then(mode => { if (mode) ctx.displayMode = mode; render(); }, (e: Error) => { error = e.message; render(); });
    }, false);
    b.className = "icon"; b.dataset.k = "Full screen"; b.title = label; b.setAttribute("aria-label", label);
    b.append(fullIcon(full));
    footer.append(b);
  }
  footer.append(Object.assign(document.createElement("span"), { className: "brand", textContent: "nextanalytica" }));
}

/** The report drawn, when the answer is one (dev_report, check_release) rather than a chart. */
let report: ReturnType<typeof reportOf> = null;
function render() {
  report = shown ? reportOf(shown.text, args) : null;
  const sub = el("sub");
  sub.className = "sub";
  if (report) {
    current = { kind: "none", reason: "" };
    el("title").textContent = report.title;
    const [verdict, tone] = report.kind === "release" ? VERDICTS[report.verdict] ?? [report.verdict, ""] : ["", ""];
    sub.textContent = verdict;
    if (tone) sub.classList.add("verdict", tone);
    renderControls(current);
    drawReport(chart, report, { now: new Date(), expanded, onExpand: () => { expanded = true; } });
    status.className = error ? "status error" : "status";
    status.textContent = busy ? "Loading…" : error;
    collapsed = false;
    reportSize();
    return;
  }
  const m: Model = shown ? modelOf(shown.text, shown.spec, metric) : { kind: "none", reason: "" };
  const theme = ctx.theme === "dark" ? "dark" : "light";
  current = m;
  if (m.kind === "none") {
    el("title").textContent = ""; sub.textContent = "";
    open = null;
    controls.replaceChildren(); footer.replaceChildren(); chart.replaceChildren();
    status.className = "status";
    status.textContent = shown && !cancelled ? m.reason : "";
    collapsed = true;
    reportSize();
    return;
  }
  el("title").textContent = m.kind === "series" || m.kind === "bars" ? m.metric
    : m.kind === "totals" ? m.items.map(i => i.metric).join(", ") : m.kind === "funnel" ? "Funnel" : "Retention";
  const p = m.period;
  sub.textContent = p?.from && p?.to ? rangeF.formatRange(new Date(`${p.from}T00:00:00Z`), new Date(`${p.to}T00:00:00Z`)) : "";
  renderControls(m);
  draw(chart, m, { type, theme, leftOut: shown?.leftOut, more: shown?.more });
  status.className = error ? "status error" : "status";
  status.textContent = busy ? "Loading…" : error;
  collapsed = false;
  reportSize();
}

/** After every draw and whenever the page's height changes (fonts, the frame's first layout). */
function reportSize() {
  if (!shown) return;
  // near zero when there is no chart, so no empty card stays in the conversation; a host with a minimum height shows the reason
  let height = Math.ceil(document.body.getBoundingClientRect().height);
  // an open menu may hang below a short chart: the frame grows to show it
  const pop = controls.querySelector(".pop");
  if (pop) height = Math.max(height, Math.ceil(pop.getBoundingClientRect().bottom) + 12);
  // 0 is a frame not laid out yet: the observer below reports again once it is
  if (collapsed) host.size(1); else if (height > 0) host.size(height);
}
new ResizeObserver(reportSize).observe(document.body);

function applyContext(c: HostContext) {
  ctx = { ...ctx, ...c, styles: c.styles ?? ctx.styles };
  const root = document.documentElement;
  root.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
  for (const [k, v] of Object.entries(ctx.styles?.variables ?? {})) if (k.startsWith("--") && typeof v === "string") root.style.setProperty(k, v);
  const fonts = ctx.styles?.css?.fonts;
  if (fonts && !document.getElementById("host-fonts")) {
    const st = document.createElement("style");
    st.id = "host-fonts"; st.textContent = fonts;
    document.head.append(st);
  }
}

host.onToolInput(a => {
  args = a;
  project = typeof a.project === "string" ? a.project : undefined;
  base = a.spec && typeof a.spec === "object" && !Array.isArray(a.spec) ? a.spec as Spec : {};
});
host.onToolResult(r => {
  cancelled = false; expanded = false;
  const t = r.isError ? "" : textOf(r);
  shown = { spec: base, text: t, leftOut: 0, more: false };
  const m = modelOf(t, base);
  type = m.kind === "series" ? "line" : "bar";
  render();
  // a cut answer over time has holes: ask again in the view's own shape, the agent's answer stays drawn meanwhile
  if (project && needsRefetch(base, t)) {
    busy = true; render();
    overTime(base).then(s => { shown = s; }, (e: Error) => { error = e.message; }).finally(() => { busy = false; render(); });
  }
});
host.onCancelled(() => {
  cancelled = true;
  shown = { spec: base, text: "", leftOut: 0, more: false };
  render();
});
host.onContext(c => { applyContext(c); render(); });

// the svg is drawn to the frame's width: redraw when it changes (a height change is the host following our size)
let frame = 0, width = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth === width) return;
  width = window.innerWidth;
  cancelAnimationFrame(frame);
  // the cards follow the width by themselves: only an svg is drawn to it
  frame = requestAnimationFrame(() => { if (shown && !report) render(); });
});
host.init().then(c => { applyContext(c); render(); }, () => { /* no host: nothing to draw */ });
