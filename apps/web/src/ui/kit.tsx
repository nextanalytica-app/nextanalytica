/**
 * The prototype's building blocks as React: toast, our own dropdown, modal, stage window, menu, code block, rows.
 * The markup and class names are the prototype's, so `app.css` styles them unchanged.
 */
import { isValidElement, useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as KeyEv, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../lib/icons.tsx";

// ---- keyboard focus: the blue focus rings in app.css show only after Tab, so a click into a field looks as before

if (typeof document !== "undefined") {
  const root = document.documentElement;
  document.addEventListener("keydown", e => { if (e.key === "Tab") root.dataset.kbd = ""; }, true);
  document.addEventListener("pointerdown", () => { delete root.dataset.kbd; }, true);
}

// ---- toast: one at a time, 2.4 s

let toastMsg: { text: string; n: number } | null = null;
let toastN = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string) {
  toastMsg = { text, n: ++toastN };
  listeners.forEach(l => l());
  clearTimeout(timer);
  timer = setTimeout(() => { toastMsg = null; listeners.forEach(l => l()); }, 2400);
}
const useToast = () => useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => toastMsg);
/** The toast people see. Screen readers hear it from `ToastAnnouncer` instead, so it is hidden from them here. */
export function Toast() {
  const m = useToast();
  return m ? <div className="toast" key={m.n} aria-hidden="true">{m.text}</div> : null;
}
/**
 * The one live region for toasts, mounted once for the app's life (a region added with its text is often not read).
 * Every other toast ends in a no-break space, so the same words twice in a row are read twice.
 */
export function ToastAnnouncer() {
  const m = useToast();
  return <div className="vh" role="status" aria-live="polite">{m ? `${m.text}${m.n % 2 ? " " : ""}` : ""}</div>;
}

export async function copy(text: string, msg = "Copied") {
  await navigator.clipboard?.writeText(text).catch(() => undefined);
  toast(msg);
}

/**
 * Copies text that is still being made (an agent key from the server). The clipboard is claimed during the click, as
 * browsers require, and filled when the text arrives; without ClipboardItem it waits, then writes.
 */
export async function copyLater(text: Promise<string>, msg = "Copied") {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write)
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then(t => new Blob([t], { type: "text/plain" })) })]);
    else await navigator.clipboard.writeText(await text);
    toast(msg);
  } catch { toast("Couldn't copy. Try again."); }
}

/**
 * Closes on Escape and on a click outside `ref`, while `on`. `close(true)` is the Escape: the caller puts focus back
 * on its button. Escape is taken in the capture phase and marked handled, so the window around it stays open.
 */
function useDismiss(on: boolean, close: (escape: boolean) => void, ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close(true); } };
    const click = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(false); };
    document.addEventListener("keydown", key, true);
    document.addEventListener("mousedown", click);
    return () => { document.removeEventListener("keydown", key, true); document.removeEventListener("mousedown", click); };
  }, [on, close, ref]);
}

/** The plain text of a label, for an accessible name that says the current value. */
function textOf(n: ReactNode): string {
  if (n == null || typeof n === "boolean") return "";
  if (typeof n === "string" || typeof n === "number") return String(n);
  if (Array.isArray(n)) return n.map(textOf).join("");
  return isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : "";
}

/** Arrow keys, Home and End over `items`; true when the key was one of them. */
function rove(e: KeyEv, items: HTMLElement[], wrap: boolean) {
  const i = items.indexOf(document.activeElement as HTMLElement), last = items.length - 1;
  const to = e.key === "ArrowDown" ? (i >= last ? (wrap ? 0 : last) : i + 1)
    : e.key === "ArrowUp" ? (i <= 0 ? (wrap ? last : 0) : i - 1)
    : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
  if (to < 0 || !items.length) return false;
  e.preventDefault();
  items[to]?.focus();
  return true;
}

// ---- our dropdown, used everywhere instead of the browser's own

interface Opt<V extends string> { value: V; label: ReactNode; lead?: ReactNode; className?: string }
/**
 * A listbox behind a button. Its name says the current value; opening focuses the chosen option, the arrows, Home and
 * End move between options, and choosing or Escape brings focus back to the button.
 */
export function Dropdown<V extends string>({ value, options, onChange, label }: { value: V; options: Opt<V>[]; onChange: (v: V) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null);
  const close = useCallback((back: boolean) => { setOpen(false); if (back) btn.current?.focus(); }, []);
  useDismiss(open, close, ref);
  useEffect(() => { if (open) ref.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus(); }, [open]);
  const cur = options.find(o => o.value === value) ?? options[0];
  const keys = (e: KeyEv) => {
    if (!open) {
      if (e.target === btn.current && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setOpen(true); }
      return;
    }
    // Tab leaves from the button, so focus moves on from where the dropdown is
    if (e.key === "Tab") { btn.current?.focus(); setOpen(false); return; }
    rove(e, [...(ref.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])], false);
  };
  return (
    <div className={`dd${open ? " open" : ""}`} ref={ref} data-value={cur.value} onKeyDown={keys}
      onBlur={e => { if (open && e.relatedTarget && !ref.current?.contains(e.relatedTarget)) setOpen(false); }}>
      <button type="button" className="dd-btn" ref={btn} aria-haspopup="listbox" aria-expanded={open} aria-label={label ? `${label}: ${textOf(cur.label)}` : undefined} onClick={() => setOpen(!open)}>
        {cur.lead}<span>{cur.label}</span><Icon n="chev" />
      </button>
      <div className="dd-menu" role="listbox" aria-label={label}>
        {options.map(o => (
          <button type="button" key={o.value} role="option" tabIndex={-1} aria-selected={o.value === cur.value}
            className={`dd-opt${o.value === cur.value ? " on" : ""}${o.className ? ` ${o.className}` : ""}`}
            onClick={() => { close(true); if (o.value !== cur.value) onChange(o.value); }}>
            {o.lead}<span>{o.label}</span><Icon n="check" />
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- modal and stage window

/** Windows sit on the screen itself, over the header and the column, wherever they are opened from. */
const onScreen = (node: ReactNode) => createPortal(node, document.querySelector(".screen") ?? document.body);

/** Open windows, innermost last. Only the innermost keeps Tab and answers Escape; all else on the screen is inert. */
const layers: HTMLElement[] = [];
const inerted = new Set<Element>();
function syncInert() {
  inerted.forEach(el => el.removeAttribute("inert"));
  inerted.clear();
  const top = layers.at(-1), scrim = top?.closest(".scrim") ?? top;
  for (const el of scrim?.parentElement?.children ?? []) if (el !== scrim) { el.setAttribute("inert", ""); inerted.add(el); }
}
/** What Tab can reach in `box`: enabled, in the tab order and shown. */
const tabbables = (box: HTMLElement) => [...box.querySelectorAll<HTMLElement>("a[href],button,input,select,textarea,[tabindex]")]
  .filter(el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
/** Tab and Shift+Tab go round inside `box`. */
function trap(e: KeyboardEvent, box: HTMLElement) {
  const list = tabbables(box), a = document.activeElement, out = !box.contains(a);
  if (!list.length) { e.preventDefault(); box.focus(); return; }
  const first = list[0]!, last = list.at(-1)!;
  if (e.shiftKey ? out || a === first || a === box : out || a === last) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
}

/**
 * A modal window's focus: on open, focus goes to `start(box)` (else the box), Tab stays inside, the page behind is
 * inert and Escape closes; on close, focus goes back where it was. Windows nest: the inner one pauses the outer.
 */
function useWindow(box: React.RefObject<HTMLElement | null>, onClose: () => void, start: (box: HTMLElement) => HTMLElement | null) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    layers.push(el);
    syncInert();
    (start(el) ?? el).focus();
    const key = (e: KeyboardEvent) => {
      if (layers.at(-1) !== el) return;
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close.current(); }
      if (e.key === "Tab") trap(e, el);
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      layers.splice(layers.indexOf(el), 1);
      syncInert();
      // back to the opener, unless focus already went somewhere else on purpose
      const a = document.activeElement;
      if (prev?.isConnected && (!a || a === document.body || el.contains(a))) prev.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
}

/** A small window over the screen; focus starts in its first field, else its first button. */
export function Modal({ onClose, children, label }: { onClose: () => void; children: ReactNode; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useWindow(ref, onClose, el => el.querySelector<HTMLElement>("input:not([disabled]):not([type=hidden])") ?? el.querySelector<HTMLElement>("button:not([disabled])"));
  return onScreen(
    <div className="scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={label} ref={ref} tabIndex={-1}>{children}</div>
    </div>
  );
}
export const CloseX = ({ onClick }: { onClick: () => void }) => <button className="mx" type="button" onClick={onClick} aria-label="Close"><Icon n="x" /></button>;

/** A row opened up: the window over the page, its name under it. Focus starts on the window itself. */
export function Stage({ cap, onClose, children, short }: { cap: string; onClose: () => void; children: ReactNode; short?: boolean }) {
  const [scrolled, setScrolled] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useWindow(ref, onClose, el => el);
  return onScreen(
    <div className="scrim lab" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`stagebox${short ? " short" : ""}${scrolled ? " scrolled" : ""}`} role="dialog" aria-modal="true" aria-label={cap} ref={ref} tabIndex={-1}>
        <button className="x" type="button" onClick={onClose} aria-label="Close"><Icon n="x" /></button>
        <div className="stage-in" onScroll={e => setScrolled(e.currentTarget.scrollTop > 6)}>{children}</div>
      </div>
      <div className="stage-cap">{cap}</div>
    </div>
  );
}

/** A window's header: the project in grey over the title (the window's heading), the one action on the right. */
export const StageHead = ({ eyebrow, title, action, back }: { eyebrow?: string; title: string; action?: ReactNode; back?: { label: string; onClick: () => void } }) => (
  <div className="sh sh-std"><div className="sh-top">{back && <button className="back" type="button" onClick={back.onClick}><Icon n="back" />{back.label}</button>}</div>
    <div className="sh-row"><div className="st-head">{eyebrow && <span>{eyebrow}</span>}{title && <h2>{title}</h2>}</div>{action}</div></div>
);
/** The stage's one action, top right. `busy`: the icon turns and the button waits (a check under way). */
export const HeadAct = ({ icon = "plus", children, onClick, disabled, busy }: { icon?: IconName; children: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }) => (
  <button className={`headact${busy ? " busy" : ""}`} type="button" onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined}><Icon n={icon} />{children}</button>
);

// ---- menu under the header

/**
 * A menu under a `data-menu-toggle` button. Opening focuses the first item; the arrows, Home and End move between
 * items; Escape, or an item that closes it, puts focus back on the toggle. Tabbing away closes it.
 */
export function Menu({ open, onClose, className = "", children }: { open: boolean; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  const opener = useRef<HTMLElement | null>(null), inside = useRef(false);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement | null;
    items()[0]?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close.current(); } };
    const click = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current?.contains(t) || t.closest("[data-menu-toggle]")) return;
      inside.current = false;
      close.current();
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("mousedown", click);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("mousedown", click);
      if (inside.current && opener.current?.isConnected) opener.current.focus();
      inside.current = false;
    };
  }, [open]);
  return open ? <div className={`pop ${className}`} role="menu" ref={ref} onKeyDown={e => rove(e, items(), true)}
    onFocus={() => { inside.current = true; }}
    onBlur={e => {
      const t = e.relatedTarget as HTMLElement | null;
      inside.current = !!t && !!ref.current?.contains(t);
      if (t && !inside.current && !t.closest("[data-menu-toggle]")) close.current();
    }}>{children}</div> : null;
}

// ---- rows and code

export const NotVerified = () => <> <span className="tag new">Not verified</span></>;

/**
 * A list row that opens something. `action` is a button of its own beside the row's button (Remove, Copy, Add), as
 * a sibling rather than inside it, so both are reachable by keyboard; the pair looks like one row.
 */
export function Row({ title, sub, right, badge, onClick, icon, action }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; badge?: ReactNode; onClick?: () => void; icon?: IconName; action?: ReactNode }) {
  const body = <>
    {icon && <span className="li-ic"><Icon n={icon} /></span>}
    <span className="lt"><span className="ln">{title}{badge}</span>{sub && <span className="ls">{sub}</span>}</span>
    {(!action || right) && <span className="lr">{right}</span>}
  </>;
  if (!action) return <button className="li" type="button" onClick={onClick}>{body}</button>;
  return <div className="li lirow"><button className="li-main" type="button" onClick={onClick}>{body}</button>{action}</div>;
}

const CopyBtn = ({ text, msg, className = "cpy", label = "Copy" }: { text: string; msg?: string; className?: string; label?: string }) => (
  <button className={className} type="button" title="Copy" aria-label={label} onClick={() => copy(text, msg)}><Icon n="copy" /></button>
);
export const Code = ({ text, className = "", msg }: { text: string; className?: string; msg?: string }) => (
  <div className={`code ${className}`}><pre>{text}</pre><CopyBtn text={text} msg={msg} /></div>
);
