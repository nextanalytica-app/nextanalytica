/**
 * Draws a report (spec 2026-11-20 charts v2 §2): error cards, at most five and then "N more", the short rows under
 * them, and the muted notes. Text from the answer is only ever set as text (`textContent`), never parsed as markup.
 */
import type { ErrorCard, Report } from "./errors.ts";

const MAX_CARDS = 5;
const numF = new Intl.NumberFormat("en-US");
/** The verdict as the header shows it, and whether it is bad news. */
export const VERDICTS: Record<string, [string, "bad" | "ok" | ""]> = {
  regressions: ["Regressions", "bad"], clean: ["No regressions", "ok"], not_enough: ["Not enough visits yet", ""],
  baseline: ["Baseline", ""], no_releases: ["No releases yet", ""],
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** "2 min ago", from the time it was last seen; "" when the time can't be read. */
export function ago(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const min = Math.max(0, Math.floor((now.getTime() - t) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}
/** "3 times, last 2 min ago" (dev_report) or "14 times in 9 visits" (check_release). */
function seen(c: ErrorCard, now: Date): string {
  const count = c.count === 1 ? "Once" : `${numF.format(c.count)} times`;
  if (c.sessions !== undefined) return `${count} in ${numF.format(c.sessions)} ${c.sessions === 1 ? "visit" : "visits"}`;
  const when = c.lastSeen ? ago(c.lastSeen, now) : "";
  return when ? `${count}, ${c.count === 1 ? "" : "last "}${when}` : count;
}

function card(c: ErrorCard, now: Date): HTMLElement {
  const el = h("article", "ecard"), top = h("div", "etop");
  top.append(h("span", "badge", c.type));
  if (c.tag) top.append(h("span", `tag ${c.tag}`, c.tag === "new" ? "New in this release" : "Rising"));
  if (c.release) top.append(h("span", "rel", c.release));
  const facts = h("dl", "facts");
  const fact = (k: string, v: string, cls?: string) => facts.append(h("dt", undefined, k), h("dd", cls, v));
  if (c.where) fact("Where", c.where, "mono");
  if (c.page) fact("Page", c.page);
  fact("Seen", seen(c, now));
  el.append(top, h("code", "msg", c.message), facts);
  return el;
}

/** A small heading and its rows, in monospace; nothing when there are no rows. */
function rows(root: HTMLElement, title: string, items: string[]) {
  if (!items.length) return;
  const sec = h("section", "rows");
  sec.append(h("h3", undefined, title));
  for (const t of items) sec.append(h("div", "row", t));
  root.append(sec);
}

export function drawReport(root: HTMLElement, r: Report, o: { now: Date; expanded?: boolean; onExpand?: () => void }): void {
  root.replaceChildren();
  if (r.cards.length) {
    const list = h("div", "cards");
    for (const c of r.cards.slice(0, o.expanded ? undefined : MAX_CARDS)) list.append(card(c, o.now));
    root.append(list);
    const rest = r.cards.length - MAX_CARDS;
    if (rest > 0 && !o.expanded) {
      const more = h("button", "more", `${rest} more`);
      more.type = "button"; more.dataset.k = "more";
      more.addEventListener("click", () => {
        for (const c of r.cards.slice(MAX_CARDS)) list.append(card(c, o.now));
        more.remove();
        o.onExpand?.();
      });
      root.append(more);
    }
  }
  if (r.kind === "dev") {
    rows(root, "Failed requests", r.requests);
    rows(root, "Error statuses", r.statuses);
    rows(root, "Load times (only a hint on a development server)", r.vitals);
    if (r.note) root.append(h("p", "note", r.note));
    return;
  }
  rows(root, "Also in this release", r.rows);
  for (const n of r.notes) root.append(h("p", "note", n));
}
