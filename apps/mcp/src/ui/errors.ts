/**
 * The error cards' model (spec 2026-11-20 charts v2 §2): a `dev_report` or `check_release` answer (text) becomes the
 * cards and short rows the view draws. The view tells them apart from a `query` answer by their shape. Pure: no DOM.
 *
 * The texts are the edge's: a dev signal's error is "message at file:line:col" (apps/edge/src/devsignals.ts), a stored
 * error "message (file:line:col)" (apps/edge/src/collect.ts), a failed request "METHOD /path → status".
 */
import { fitContext, NOTICE, quote } from "./model.ts";

export type ErrorCard = {
  type: string; message: string; where?: string; page?: string; count: number; sessions?: number; lastSeen?: string;
  tag?: "new" | "rising"; release?: string;
};
export type Report =
  | { kind: "dev"; title: string; cards: ErrorCard[]; requests: string[]; statuses: string[]; vitals: string[]; note?: string }
  | { kind: "release"; title: string; verdict: string; cards: ErrorCard[]; rows: string[]; notes: string[] };

type Json = Record<string, unknown>;
const parse = (text: string): Json | null => {
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
};
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === "object") : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const numF = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const pctF = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
/** "×3" after a row seen more than once. */
const times = (text: string, count: number) => (count > 1 ? `${text} ×${numF.format(count)}` : text);

// "Uncaught " is how the browser starts an uncaught error's message; a type is a name ending in Error or Exception
const TYPED = /^(?:Uncaught\s+(?:\(in promise\)\s+)?)?((?:[A-Z][\w$]*)?(?:Error|Exception)):\s*([\s\S]*)$/;
// where it was thrown, at the end: " at file:line:col" (a dev signal) or " (file:line:col)" (a stored error)
const WHERE = /^([\s\S]*?)\s+(?:at\s+(\S+:\d+(?::\d+)?)|\((\S+:\d+(?::\d+)?)\))$/;

/** An error's text as the edge wrote it: its type ("Error" when it names none), the message, and the file it was thrown in. */
export function splitError(text: string): { type: string; message: string; where?: string } {
  let rest = text.trim(), where: string | undefined;
  const w = WHERE.exec(rest);
  if (w && w[1]) { rest = w[1]; where = w[2] ?? w[3]; }
  const t = TYPED.exec(rest);
  const out = t ? { type: t[1]!, message: t[2]!.trim() || t[1]! } : { type: "Error", message: rest.replace(/^Uncaught\s+/, "") };
  return where ? { ...out, where } : out;
}

/** "last 60 min", "last 48 hours". */
function windowOf(minutes: number): string {
  return minutes >= 120 && minutes % 60 === 0 ? `last ${minutes / 60} hours` : `last ${minutes} min`;
}
const VITALS: Record<string, [string, string]> = { lcp: ["LCP", " ms"], inp: ["INP", " ms"], cls: ["CLS", ""], fcp: ["FCP", " ms"], ttfb: ["TTFB", " ms"] };
/** "lcp=2400 cls=0.12" (the edge's vital text) as "LCP 2,400 ms, CLS 0.12"; any other text as it came. */
function vitals(text: string): string {
  const parts = [...text.matchAll(/(\w+)=(-?[\d.]+)/g)].map(([, k, v]) => {
    const m = VITALS[k!];
    return m ? `${m[0]} ${numF.format(Number(v))}${m[1]}` : `${k} ${v}`;
  });
  return parts.length ? parts.join(", ") : text;
}

function devReport(a: Json, args: Json): Report {
  const pages = list(a.pages);
  const since = typeof args.since_minutes === "number" ? args.since_minutes : 60;
  const hosts = [...new Set(pages.map(p => str(p.host)).filter(Boolean))];
  const where = hosts.length === 1 ? hosts[0] : hosts.length === 2 ? `${hosts[0]} and ${hosts[1]}`
    : hosts.length > 2 ? `${hosts.length} development hosts` : str(args.host) || "a development host";
  const cards: ErrorCard[] = [];
  const requests = new Map<string, number>(), statuses = new Map<string, number>(), vits: string[] = [];
  for (const p of pages) {
    const host = str(p.host), path = str(p.path);
    for (const e of list(p.errors)) cards.push({ ...splitError(str(e.text)), page: `${host}${path}`, count: n(e.count), lastSeen: str(e.last_seen) });
    // the same failure on two pages is one row
    for (const r of list(p.requests)) requests.set(str(r.text), (requests.get(str(r.text)) ?? 0) + n(r.count));
    for (const s of list(p.statuses)) { const k = `${str(s.text)} ${path}`; statuses.set(k, (statuses.get(k) ?? 0) + n(s.count)); }
    // the newest load times of each page
    const v = list(p.vitals)[0];
    if (v) vits.push(`${path}: ${vitals(str(v.text))}`);
  }
  cards.sort((x, y) => (y.lastSeen ?? "").localeCompare(x.lastSeen ?? ""));
  const rows = (m: Map<string, number>) => [...m].map(([t, c]) => times(t, c));
  const out: Report = { kind: "dev", title: `On ${where}, ${windowOf(since)}`, cards, requests: rows(requests), statuses: rows(statuses), vitals: vits };
  return pages.length ? out : { ...out, note: str(a.next_step) };
}

function releaseReport(a: Json): Report {
  const verdict = str(a.verdict), release = str(a.release), against = str(a.against);
  const title = release && against ? `${release} against ${against}` : release || "Release check";
  const card = (tag: "new" | "rising") => (e: Json): ErrorCard =>
    ({ ...splitError(str(e.text)), count: n(e.count), sessions: n(e.sessions), tag, ...(release ? { release } : {}) });
  const cards = [...list(a.new_errors).map(card("new")), ...(Array.isArray(a.rising_errors) ? list(a.rising_errors).map(card("rising")) : [])];
  const ms = (v: unknown) => `${numF.format(n(v))} ms`;
  const rows = [
    ...list(a.new_requests).map(r => times(str(r.text), n(r.count))),
    ...list(a.new_statuses).map(s => times(`${n(s.status)} ${str(s.path)}`, n(s.count))),
    ...(Array.isArray(a.slower_routes) ? list(a.slower_routes) : []).map(r => `Slower ${str(r.route)}: ${str(r.metric).toUpperCase()} ${ms(r.now_ms)}, was ${ms(r.before_ms)}`),
    ...(Array.isArray(a.conversions) ? list(a.conversions) : []).filter(c => c.lower === true)
      .map(c => `Lower conversion ${str(c.name)}: ${pctF.format(n(c.now_rate))} of visits, was ${pctF.format(n(c.before_rate))}`),
  ];
  // nothing compared (no releases, a baseline, too few visits): the answer's own next step says why
  if (verdict !== "regressions" && verdict !== "clean") return { kind: "release", title, verdict, cards: [], rows: [], notes: [str(a.next_step)] };
  const why = [a.rising_errors, a.slower_routes, a.conversions].filter((x): x is string => typeof x === "string" && !!x);
  const notes = verdict === "clean" ? [str(a.next_step), ...why] : why;
  return { kind: "release", title, verdict, cards, rows, notes: [...new Set(notes)] };
}

/** A dev_report or check_release answer as a report; null for anything else (a `query` answer is drawn as a chart). */
export function reportOf(text: string, args: Record<string, unknown>): Report | null {
  const a = parse(text);
  if (!a || typeof a.next_step !== "string") return null;
  if (Array.isArray(a.pages)) return devReport(a, args);
  if (typeof a.verdict === "string") return releaseReport(a);
  return null;
}

/** What the agent is told when the person refreshes a report: the count, and the first error's type and where. */
export function describeReport(r: Report): string {
  const first = r.cards[0];
  const what = first ? `The first is ${quote(first.type)}${first.where ? ` at ${quote(first.where)}` : first.page ? ` on ${quote(first.page)}` : ""}: ${quote(first.message)}.` : "";
  const count = r.cards.length;
  return fitContext([
    `The person is looking at: ${quote(r.title)}${r.kind === "release" && r.verdict ? `, verdict ${quote(r.verdict)}` : ""}.`,
    `${[`${count} ${count === 1 ? "error" : "errors"}`, ...(r.kind === "dev" ? [
      r.requests.length ? `${r.requests.length} failed ${r.requests.length === 1 ? "request" : "requests"}` : "",
      r.statuses.length ? `${r.statuses.length} error ${r.statuses.length === 1 ? "status" : "statuses"}` : "",
    ] : [])].filter(Boolean).join(", ")}.`, what,
  ], NOTICE);
}
