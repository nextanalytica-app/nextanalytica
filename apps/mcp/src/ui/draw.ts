/**
 * Draws a chart model into an element (spec 2026-11-20 charts v2 §1): SVG by hand for bars and lines, HTML for the
 * funnel, tiles and tables, and a hover tooltip. Text from the data is only ever set as text (`textContent`), never
 * parsed as markup. Colours come from the page's CSS classes (`s0`…`s4`), so the theme lives in the stylesheet.
 */
import type { FunnelStep, Model } from "./model.ts";

/**
 * `leftOut`: values the view did not ask for so the series fit in 50 rows (added to the model's own count); `more`:
 * the top values were cut too, so there are more than anyone counted.
 */
export type DrawOptions = { type: "bar" | "line" | "table"; theme: "light" | "dark"; leftOut?: number; more?: boolean };

const SVG = "http://www.w3.org/2000/svg";
const H = 220, LEFT = 4, RIGHT = 4, TOP = 10, BOTTOM = 24;
const numF = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const pctF = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });
const changeF = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" });
const dayF = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthF = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

export const num = (v: number | null | undefined) => (v === null || v === undefined ? "–" : numF.format(v));
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "–" : pctF.format(v));
export const change = (v: number | null | undefined) => (v === null || v === undefined ? "" : changeF.format(v));
/** An x value as a person reads it; a month comes as its first day (`2026-11-01`), so the grain says it is a month. */
export function fmtX(v: string, grain?: string): string {
  const d = /^(\d{4}-\d{2})(-\d{2})?$/.exec(v);
  if (d && (grain === "month" || !d[2])) return monthF.format(new Date(`${d[1]}-01T00:00:00Z`));
  if (d) return dayF.format(new Date(`${v}T00:00:00Z`));
  return v;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function s(tag: string, attrs: Record<string, string | number>, title?: string): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (title !== undefined) { const t = document.createElementNS(SVG, "title"); t.textContent = title; e.append(t); }
  return e;
}
function text(x: number, y: number, value: string, cls: string, anchor = "start"): SVGElement {
  const t = s("text", { x, y, class: cls, "text-anchor": anchor });
  t.textContent = value;
  return t;
}
const short = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}…` : v);
const color = (i: number) => `s${i % 5}`;

function table(head: string[], rows: string[][]): HTMLElement {
  const t = h("table", "data"), thead = h("thead"), tr = h("tr"), tbody = h("tbody");
  for (const c of head) tr.append(h("th", undefined, c));
  thead.append(tr);
  for (const r of rows) { const row = h("tr"); for (const c of r) row.append(h("td", undefined, c)); tbody.append(row); }
  t.append(thead, tbody);
  const wrap = h("div", "scroll");
  wrap.append(t);
  return wrap;
}

function legend(items: { name: string; cls: string }[]): HTMLElement {
  const l = h("div", "legend");
  for (const it of items) { const k = h("span", "key"); k.append(h("span", `sw ${it.cls}`), h("span", undefined, it.name)); l.append(k); }
  return l;
}

type Series = Extract<Model, { kind: "series" }>;
/** One line of a tooltip: a colored dot (when `cls`), the name and its value. */
type TipRow = { name: string; value: string; cls?: string };

/** The x labels drawn: every point up to 8, else about five evenly spaced from the first to the last. */
export function xLabelIndexes(n: number): number[] {
  if (n <= 8) return Array.from({ length: Math.max(0, n) }, (_, i) => i);
  return [...new Set(Array.from({ length: 5 }, (_, k) => Math.round((k * (n - 1)) / 4)))];
}
/** The previous period is drawn (and named in the legend) only when some previous value exists. */
export function showPrevious(model: Model): boolean {
  return model.kind === "series" && model.series.some(x => x.previous?.some(v => v !== null && v !== undefined));
}
function seriesTip(m: Series, i: number): { head: string; rows: TipRow[] } {
  const prev = showPrevious(m);
  return {
    head: fmtX(m.x[i] ?? "", m.grain),
    rows: m.series.map((ser, k) => ({ name: ser.name, cls: color(k), value: `${num(ser.values[i])}${prev ? ` (prev ${num(ser.previous?.[i])})` : ""}` })),
  };
}
/** What the tooltip at point `i` says, as one line: the x label, then each series' value (and the previous one). */
export function tooltipText(model: Model, i: number): string {
  if (model.kind !== "series") return "";
  const t = seriesTip(model, i);
  return [t.head, ...t.rows.map(r => `${r.name} ${r.value}`)].join("; ");
}

/** The hover tooltip: one per drawing, filled and placed when the pointer enters a part of the chart. */
function tooltip(root: HTMLElement) {
  const tip = h("div", "tip");
  tip.hidden = true;
  tip.setAttribute("aria-hidden", "true");
  root.append(tip);
  return (target: Element, content: () => { head: string; rows: TipRow[] }) => {
    target.addEventListener("mouseenter", () => {
      const c = content();
      tip.replaceChildren(h("div", "head", c.head));
      for (const r of c.rows) {
        const row = h("div", "row");
        if (r.cls) row.append(h("span", `sw ${r.cls}`));
        row.append(h("span", "n", r.name), h("span", "v", r.value));
        tip.append(row);
      }
      tip.hidden = false;
      // beside the hovered part, from its own box: the legend or other rows may sit above it
      const r = target.getBoundingClientRect(), b = root.getBoundingClientRect(), w = root.clientWidth || 600;
      const p = { x: r.left + r.width / 2 - b.left, y: Math.max(0, r.top - b.top) }, tw = tip.offsetWidth;
      // to the right of the point in the left half, to its left in the right half; never past either edge
      const left = p.x < w / 2 ? p.x + 12 : p.x - 12 - tw;
      tip.style.top = `${p.y}px`;
      tip.style.left = `${Math.max(0, Math.min(left, w - tw))}px`;
      target.classList.add("on");
    });
    target.addEventListener("mouseleave", () => { tip.hidden = true; target.classList.remove("on"); });
  };
}

/** A bar with its top corners rounded (radius `r`, smaller for a narrow or short bar). */
function bar(x: number, y: number, w: number, hgt: number, r = 3): string {
  const k = Math.max(0, Math.min(r, w / 2, hgt));
  return `M${x},${y + hgt}V${y + k}Q${x},${y} ${x + k},${y}H${x + w - k}Q${x + w},${y} ${x + w},${y + k}V${y + hgt}Z`;
}

function seriesChart(m: Series, type: "bar" | "line", width: number, hover: ReturnType<typeof tooltip>): SVGElement {
  const svg = s("svg", { viewBox: `0 0 ${width} ${H}`, width: "100%", height: H, role: "img", "aria-label": `${m.metric} by ${m.grain}` });
  const plotW = width - LEFT - RIGHT, plotH = H - TOP - BOTTOM, n = m.x.length, prev = showPrevious(m);
  const all = m.series.flatMap(x => [...x.values, ...(prev ? x.previous ?? [] : [])]).filter((v): v is number => v !== null);
  // no numbers on the axis, so no round steps: the tallest value just under the top line
  const top = Math.max(0, ...all), max = top > 0 ? top * 1.08 : 1;
  const y = (v: number) => TOP + plotH - (v / max) * plotH;
  // three faint lines, no numbers: the values are in the tooltip
  for (const g of [0, max / 2, max]) svg.append(s("line", { x1: LEFT, x2: width - RIGHT, y1: y(g), y2: y(g), class: "grid" }));
  const band = plotW / Math.max(1, n);
  const cx = (i: number) => LEFT + band * (i + 0.5);
  for (const i of xLabelIndexes(n)) {
    const edge = n > 8 || band < 48;
    svg.append(text(cx(i), H - 6, fmtX(m.x[i]!, m.grain), "axis", !edge || n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle"));
  }
  // one hover band per point, over the marks (a mark on top would take the pointer away from its band)
  const hits = s("g", { class: "hits" });
  for (let i = 0; i < n; i++) {
    const hit = s("rect", { x: LEFT + band * i, y: TOP, width: band, height: plotH, class: "hit" });
    hover(hit, () => seriesTip(m, i));
    hits.append(hit);
  }

  if (type === "bar") {
    const k = Math.max(1, m.series.length), gap = k > 1 ? Math.min(2, band * 0.04) : 0;
    const inner = band * (n > 20 ? 0.8 : 0.66), w = Math.max(1, (inner - gap * (k - 1)) / k);
    m.series.forEach((ser, j) => {
      const g = s("g", { class: `series ${color(j)}` });
      ser.values.forEach((v, i) => {
        const x = LEFT + band * i + (band - inner) / 2 + (w + gap) * j, p = ser.previous?.[i];
        if (prev && p !== null && p !== undefined) g.append(s("path", { d: bar(x, y(p), w, y(0) - y(p)), class: "prev" }));
        if (v !== null) g.append(s("path", { d: bar(x, y(v), w, y(0) - y(v)), class: "bar" }));
      });
      svg.append(g);
    });
    svg.append(hits);
    return svg;
  }
  const path = (vals: (number | null)[]) => {
    let d = "", gap = true;
    vals.forEach((v, i) => { if (v === null) { gap = true; return; } d += `${gap ? "M" : "L"}${cx(i).toFixed(1)},${y(v).toFixed(1)}`; gap = false; });
    return d;
  };
  m.series.forEach((ser, j) => {
    const g = s("g", { class: `series ${color(j)}` });
    if (prev && ser.previous) g.append(s("path", { d: path(ser.previous), class: "previous" }));
    g.append(s("path", { d: path(ser.values), class: "line" }));
    if (n <= 40) ser.values.forEach((v, i) => { if (v !== null) g.append(s("circle", { cx: cx(i), cy: y(v), r: 3, class: "pt" })); });
    svg.append(g);
  });
  svg.append(hits);
  return svg;
}

function hbars(bars: { name: string; value: number | null; change?: number | null }[], width: number): SVGElement {
  const row = 26, labelW = Math.min(180, Math.round(width * 0.35)), valueW = 96;
  const svg = s("svg", { viewBox: `0 0 ${width} ${bars.length * row}`, width: "100%", height: bars.length * row, role: "img" });
  const max = Math.max(0, ...bars.map(b => b.value ?? 0)) || 1, plotW = Math.max(20, width - labelW - valueW);
  bars.forEach((b, i) => {
    const y = i * row, w = ((b.value ?? 0) / max) * plotW;
    const label = text(0, y + 17, short(b.name, Math.max(8, Math.floor(labelW / 7))), "label");
    label.append(Object.assign(document.createElementNS(SVG, "title"), { textContent: b.name }));
    svg.append(label, s("rect", { x: labelW, y: y + 5, width: Math.max(1, w), height: row - 10, class: "bar s0" }, `${b.name}: ${num(b.value)}`));
    const v = text(labelW + w + 6, y + 17, num(b.value), "value");
    if (b.change !== null && b.change !== undefined) {
      const c = document.createElementNS(SVG, "tspan");
      c.setAttribute("class", b.change >= 0 ? "up" : "down");
      c.textContent = ` ${change(b.change)}`;
      v.append(c);
    }
    svg.append(v);
  });
  return svg;
}

type Funnel = Extract<Model, { kind: "funnel" }>;
/** A step as the engine names it ("page /pricing", "event signup", "conversion demo"), shown plainly: "/pricing". */
export const stepLabel = (step: string) => step.replace(/^(page|event|conversion) /, "");
/** "Overall conversion 40%, 4 of 10": the last step's people of the first's. */
function overall(steps: FunnelStep[]): string {
  const first = steps[0]?.people ?? 0, last = steps.at(-1)?.people ?? 0;
  return `Overall conversion ${pct(first > 0 ? last / first : null)}, ${num(last)} of ${num(first)}`;
}
/** One funnel: a column per step, a light track behind the filled bar; the labels under it unless `small`. */
function funnelColumns(steps: FunnelStep[], cls: string, small: boolean, hover: ReturnType<typeof tooltip>, name = ""): HTMLElement {
  const f = h("div", small ? "funnel small" : "funnel");
  f.style.gridTemplateColumns = `repeat(${Math.max(1, steps.length)}, minmax(0, 1fr))`;
  steps.forEach((st, i) => {
    const col = h("div", "step"), track = h("div", "track"), fill = h("div", `fill ${cls}`);
    fill.style.height = `${Math.max(0, Math.min(1, st.from_first ?? 0)) * 100}%`;
    track.append(fill);
    col.append(track);
    if (!small) col.append(h("div", "name", stepLabel(st.step)));
    col.append(h("div", "count", num(st.people)), h("div", "share", pct(st.from_first)));
    hover(col, () => ({
      head: name ? `${name}: ${stepLabel(st.step)}` : stepLabel(st.step),
      rows: [
        { name: "People", value: num(st.people) },
        { name: "Of the first step", value: pct(st.from_first) },
        ...(i > 0 ? [{ name: "From the previous step", value: pct(st.from_previous) }] : []),
      ],
    }));
    f.append(col);
  });
  return f;
}

function funnel(m: Funnel, root: HTMLElement, type: "bar" | "line" | "table") {
  const steps = m.breakdown?.[0]?.steps ?? m.steps ?? [];
  if (type === "table") {
    const head = [...(m.breakdown ? ["Value"] : []), "Step", "People", "Of first", "From previous"];
    const rows = (m.breakdown ?? [{ value: "", steps }]).flatMap(g => g.steps.map((st: FunnelStep) =>
      [...(m.breakdown ? [g.value || "(none)"] : []), stepLabel(st.step), num(st.people), pct(st.from_first), pct(st.from_previous)]));
    root.append(table(head, rows));
    return;
  }
  const hover = tooltip(root);
  if (!m.breakdown) {
    root.append(funnelColumns(steps, "s0", false, hover), h("p", "overall", overall(steps)));
    return;
  }
  // one row of small funnels per value: the step names once, above them
  const names = h("div", "funnel names");
  names.style.gridTemplateColumns = `repeat(${Math.max(1, steps.length)}, minmax(0, 1fr))`;
  for (const st of steps) names.append(h("div", "name", stepLabel(st.step)));
  root.append(names);
  m.breakdown.slice(0, 5).forEach((g, k) => {
    const group = h("div", "fgroup"), label = h("div", "glabel");
    label.append(h("span", `sw ${color(k)}`), h("span", "gname", g.value || "(none)"), h("span", "gconv", overall(g.steps)));
    group.append(label, funnelColumns(g.steps, color(k), true, hover, g.value || "(none)"));
    root.append(group);
  });
}

function retention(m: Extract<Model, { kind: "retention" }>, root: HTMLElement, type: "bar" | "line" | "table") {
  const n = Math.max(0, ...m.cohorts.map(c => c.retained.length));
  const unit = m.unit === "day" ? "Day" : "Week";
  const t = table(["Cohort", "People", ...Array.from({ length: n }, (_, i) => `${unit} ${i}`)],
    m.cohorts.map(c => [fmtX(c.cohort), num(c.people), ...Array.from({ length: n }, (_, i) => (c.retained[i] === null || c.retained[i] === undefined ? "" : pct(c.retained[i])))]));
  if (type !== "table") {
    t.querySelector("table")!.classList.add("grid");
    t.querySelectorAll("tbody tr").forEach((tr, r) => tr.querySelectorAll("td").forEach((td, i) => {
      const v = m.cohorts[r]!.retained[i - 2];
      if (i >= 2 && v !== null && v !== undefined) {
        const a = Math.max(0, Math.min(1, v));
        td.classList.add("cell");
        // near 100% (day 0): the solid color, with text that reads on it; below, a shade light enough for the text color
        if (a >= 0.9) td.classList.add("hi");
        td.style.setProperty("--a", String(a));
      }
    }));
  }
  root.append(t);
}

export function draw(root: HTMLElement, model: Model, o: DrawOptions): void {
  root.replaceChildren();
  root.setAttribute("data-theme", o.theme);
  const width = Math.max(280, root.clientWidth || 600);
  switch (model.kind) {
    case "none": return;
    case "series": {
      if (o.type === "table") {
        const prev = showPrevious(model);
        const cols = model.series.flatMap(x => (prev ? [x.name, `${x.name} (previous)`] : [x.name]));
        root.append(table(["", ...cols], model.x.map((x, i) => [fmtX(x, model.grain), ...model.series.flatMap(ser => (prev ? [num(ser.values[i]), num(ser.previous?.[i])] : [num(ser.values[i])]))])));
      } else {
        const keys = model.series.map((x, k) => ({ name: x.name, cls: color(k) }));
        if (showPrevious(model)) keys.push({ name: "Previous period", cls: o.type === "bar" ? "prev-key bar" : "prev-key" });
        root.append(legend(keys));
        const hover = tooltip(root);
        root.append(seriesChart(model, o.type, width, hover));
      }
      const n = model.leftOut + (o.leftOut ?? 0), values = n === 1 ? "value" : "values";
      if (n > 0 && o.more) root.append(h("p", "note", `${n} ${values} left out, and more.`));
      else if (n > 0) root.append(h("p", "note", `${n} more ${values} left out.`));
      else if (o.more) root.append(h("p", "note", "Only the largest values are shown; more are left out."));
      return;
    }
    case "bars":
      if (o.type === "table") root.append(table(["", model.metric, "Change"], model.bars.map(b => [b.name, num(b.value), change(b.change)])));
      else root.append(hbars(model.bars, width));
      return;
    case "totals": {
      if (o.type === "table") { root.append(table(["Metric", "Value", "Change"], model.items.map(t => [t.metric, num(t.value), change(t.change)]))); return; }
      const tiles = h("div", "tiles");
      for (const t of model.items) {
        const tile = h("div", "tile");
        tile.append(h("div", "k", t.metric), h("div", "v", num(t.value)));
        if (t.change !== null && t.change !== undefined) tile.append(h("div", `chg ${t.change >= 0 ? "up" : "down"}`, change(t.change)));
        tiles.append(tile);
      }
      root.append(tiles);
      return;
    }
    case "funnel": funnel(model, root, o.type); return;
    case "retention": retention(model, root, o.type); return;
  }
}
