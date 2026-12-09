/**
 * The design system of the project windows (Site, Connections, Agent, Access), from `prototype/windows.html`.
 * A window's content sits inside `<Win>`: it carries the `.win` class, which holds the tokens and every rule below
 * (`styles/app.css`). Class names are `w-…`, so nothing here picks up a rule written for the older screens.
 * The parts, top to bottom: `WinHead`, `State` or `Summary`, `Section` of `Line`s, `Fold`, `Note`, `Danger`; `Pill` and `Switch`
 * are the controls; `Confirm` is the page that asks before something that can't be undone.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Icon, type IconName } from "../lib/icons.tsx";
import { hasUnsaved, markUnsaved } from "../lib/unsaved.ts";
import { toast } from "./kit.tsx";

/** The wrapper every window's content goes in. */
export const Win = ({ children }: { children: ReactNode }) => <div className="win">{children}</div>;

const PEN = (
  <svg className="w-pen" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" />
  </svg>
);

/** While `on`, this page has unsaved changes: the window's Back and Close don't leave (`leaveBlocked`). */
export function useUnsaved(on: boolean) {
  useEffect(() => (on ? markUnsaved() : undefined), [on]);
}
/** Back and Close ask this first: with unsaved changes it says so and they stay. */
export function leaveBlocked(): boolean {
  if (!hasUnsaved()) return false;
  toast("Save or discard your changes first");
  return true;
}

/** How many characters still fit in the name, counting the selection as replaced. */
const roomIn = (el: HTMLElement, max: number) => max - ((el.textContent ?? "").length - (window.getSelection()?.toString().length ?? 0));
const overCap = (el: HTMLElement, text: string, max: number) => text.length > roomIn(el, max);
/** Puts pasted (or too much typed) text into the name, one line, cut to what fits under `max`. */
function insertCapped(el: HTMLElement, text: string, max: number | undefined) {
  const one = text.replace(/\s+/g, " ");
  const t = max === undefined ? one : one.slice(0, Math.max(0, roomIn(el, max)));
  if (t) document.execCommand("insertText", false, t);
}

/**
 * The name of an editable page, as a file's name is: type in the head, Enter or leaving the field saves, Escape undoes.
 * `max`: no more characters go in than that (the server would cut them silently).
 */
function EditableName({ value, onSave, placeholder, max }: { value: string; onSave: (v: string) => void; placeholder?: string; max?: number }) {
  const [bad, setBad] = useState(false);
  const done = (el: HTMLElement) => {
    const v = (el.textContent ?? "").trim();
    // an empty name goes back to what it was, unless the page shows a placeholder for it (a new skill's name)
    if (!v && !placeholder) { setBad(true); el.textContent = value; return; }
    setBad(false);
    if (v !== value) onSave(v);
    else el.textContent = value;
  };
  return (
    <>
      <span key={value} className={`w-cur w-name${bad ? " w-bad" : ""}`} contentEditable="plaintext-only" suppressContentEditableWarning spellCheck={false}
        role="textbox" aria-label="Name" aria-invalid={bad || undefined} data-ph={placeholder}
        onBlur={e => done(e.currentTarget)}
        onBeforeInput={e => {
          // past the limit, only what fits goes in (and then it fits, so this lets that insert through)
          const data = e.data ?? "";
          if (max === undefined || !data || !overCap(e.currentTarget, data, max)) return;
          e.preventDefault();
          insertCapped(e.currentTarget, data, max);
        }}
        onPaste={e => { e.preventDefault(); insertCapped(e.currentTarget, e.clipboardData.getData("text/plain"), max); }}
        onKeyDown={e => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.currentTarget.textContent = value; setBad(false); e.currentTarget.blur(); }
        }}>{value}</span>
      {PEN}
    </>
  );
}

/**
 * A window's head: its name in black over the project in grey. On an inner page (`back`) it is one line, the way
 * back and where you are, "← Agent / Instructions"; `back.to` is the address to go back to (`agent`, `site/tags`).
 */
export function WinHead({ title, project, back, editable }: {
  title: string; project: string;
  back?: { label: string; to: string };
  /** `placeholder`: what the empty name shows (a new skill's "Name it, like …"). */
  editable?: { value: string; onSave(v: string): void; placeholder?: string; max?: number };
}) {
  const nav = useNavigate();
  const { id } = useParams({ strict: false }) as { id?: string };
  if (!back) return <h1 className="w-hd"><span>{title}</span><span>{project}</span></h1>;
  return (
    <h1 className="w-crumb">
      <button type="button" aria-label={`Back to ${back.label}`}
        onClick={() => { if (id && !leaveBlocked()) void nav({ to: "/projects/$id", params: { id }, search: { w: back.to } }); }}>
        <Icon n="back" /><span>{back.label}</span>
      </button>
      <i aria-hidden="true">/</i>
      {editable ? <EditableName value={editable.value} onSave={editable.onSave} placeholder={editable.placeholder} max={editable.max} /> : <span className="w-cur">{title}</span>}
    </h1>
  );
}

/** A grey label over its rows, with the section's one action on the right of that line. `compact`: 46-high rows. */
export function Section({ label, action, compact, children }: {
  label: string; action?: { text: string; onClick(): void }; compact?: boolean; children: ReactNode;
}) {
  return (
    <section className={`w-sec${compact ? " w-compact" : ""}`}>
      <h2 className="w-lbl"><span>{label}</span>{action && <button type="button" onClick={action.onClick}>{action.text}</button>}</h2>
      {children}
    </section>
  );
}

/**
 * One line, 56 high: `left` in the 28px slot (an icon, an avatar), the title cut with an ellipsis, the value kept whole,
 * and a chevron when it opens something. `tone="stop"` makes the value orange: it needs you. A `<small>` in the
 * title is a second line under it. `end` holds the controls after the value (an icon button, a field and its pill);
 * a line with `end` doesn't open.
 */
export function Line({ title, value, left, onClick, tone, mono, end }: {
  title: ReactNode; value?: ReactNode; left?: ReactNode; onClick?: () => void; tone?: "stop"; mono?: boolean; end?: ReactNode;
}) {
  const inner = (
    <>
      {left != null && <span className="w-slot">{left}</span>}
      <span className="w-tx">{title}</span>
      {value != null && value !== "" && <span className={`w-val${tone === "stop" ? " w-stop" : ""}${mono ? " w-mono" : ""}`}>{value}</span>}
      {end}
      {onClick && !end && <Icon n="fwd" className="w-chev" />}
    </>
  );
  return onClick && !end
    ? <button type="button" className="w-row w-link" onClick={onClick}>{inner}</button>
    : <div className="w-row">{inner}</div>;
}

/**
 * A button 32 high. `main` is the black one, the thing the window is for. `busy` shows a spinner and waits.
 * `done` is the word it shows for 1.6 s once `onClick` has succeeded (a promise that resolves, or no promise);
 * a promise that rejects shows no word, so the caller says what went wrong. `label` names it for a screen reader
 * when its word alone doesn't say what it acts on (Revoke which key). `disabled`: not yet (a form not filled in).
 */
export function Pill({ children, main, onClick, busy, done, label, disabled }: {
  children: ReactNode; main?: boolean; onClick: () => void | Promise<unknown>; busy?: boolean; done?: string; label?: string; disabled?: boolean;
}) {
  const [word, setWord] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const press = async () => {
    try { await onClick(); } catch { return; }
    if (!done) return;
    setWord(done);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setWord(undefined), 1600);
  };
  return (
    <button type="button" className={`w-pill${main ? " w-main" : ""}${word ? " w-done" : ""}`} disabled={busy || disabled} aria-busy={busy || undefined} aria-label={label}
      aria-live={done ? "polite" : undefined} onClick={() => { if (!word) void press(); }}>
      {busy && <span className="w-spin" aria-hidden="true" />}
      {word ? <><Icon n="check" className="w-ok" />{word}</> : children}
    </button>
  );
}

/** A switch (28 high): green when on. `label` is its accessible name. */
export const Switch = ({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) => (
  <button type="button" className="w-sw" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />
);

/**
 * The state of the window, a grey bar with a dot: green for live, orange (`wait`) for waiting. `children` (the
 * buttons) sit under the text. `plain` is the quiet line with no fill (something that works). `alarm` tints the bar
 * orange for a state that needs you; `right` is for what sits at the bar's right end (a week of bars, a count).
 */
export function State({ title, sub, wait, plain, alarm, right, children }: {
  title: ReactNode; sub?: ReactNode; wait?: boolean; plain?: boolean; alarm?: boolean; right?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={`w-state${plain ? " w-plain" : ""}${alarm ? " w-alarm" : ""}${children ? " w-top" : ""}`}>
      <span className={`w-dot${wait || alarm ? " w-wait" : ""}`} aria-hidden="true" />
      <span className="w-t">{title}{sub && <small>{sub}</small>}</span>
      {right}
      {children && <div className="w-acts">{children}</div>}
    </div>
  );
}

/** What something is now, in one big line and one small, with its one control on the right (prototype `summary`). `tone="stop"`: orange, it needs you. */
export const Summary = ({ title, sub, right, tone }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; tone?: "stop" }) => (
  <div className="w-summary"><div className="w-st"><b className={tone === "stop" ? "w-stop" : undefined}>{title}</b>{sub && <span className="w-sub">{sub}</span>}</div>{right}</div>
);

/** A row that opens: a title and a chevron; inside, plain rows. */
export const Fold = ({ title, children }: { title: ReactNode; children: ReactNode }) => (
  <details className="w-fold"><summary>{title}</summary>{children}</details>
);

export const Note = ({ children }: { children: ReactNode }) => <p className="w-note">{children}</p>;

/** The one sentence under an inner page's head. */
export const Intro = ({ children }: { children: ReactNode }) => <p className="w-intro">{children}</p>;

/** What can't be undone: one red word at the foot of the window, which opens a `Confirm`; `line` says what it does. */
export const Danger = ({ text, onClick, line, disabled }: { text: string; onClick: () => void; line?: string; disabled?: boolean }) => (
  <div className="w-danger"><button type="button" onClick={onClick} disabled={disabled}>{text}</button>{line && <p>{line}</p>}</div>
);

/** A round 32px button with one icon, in a line (copy, make a new one, remove). `label` is its name and tooltip. */
export const IconBtn = ({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean }) => (
  <button type="button" className="w-ic" aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon n={icon} /></button>
);

/** A picker in a line: the browser's own menu, so it works the same with a keyboard and on a phone. */
export function Select<V extends string>({ value, options, onChange, label, disabled }: {
  value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string; disabled?: boolean;
}) {
  return (
    <select className="w-sel" value={value} aria-label={label} disabled={disabled} onChange={e => onChange(e.target.value as V)}>
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

/** Code to copy, in a grey card: the code, then a line with where it goes and the button. */
export const CodeBox = ({ code, foot, children }: { code: ReactNode; foot: ReactNode; children: ReactNode }) => (
  <div className="w-tag"><code>{code}</code><div className="w-tagbar"><span>{foot}</span>{children}</div></div>
);

/** Whether the typed confirmation matches: exactly, or (`loose`) ignoring capitals and spaces around it. */
export const typedOk = (text: string, typed: string, loose?: boolean) => loose ? text.trim().toLowerCase() === typed.toLowerCase() : text === typed;

/**
 * The page that asks before something that can't be undone: what happens, a red button that names the action, Cancel.
 * With `typed`, the red button waits until the field says exactly that; `loose` lets spaces around it and capitals
 * pass (a project's name, as the old Make owner did). `busy`: it waits while the action runs.
 */
export function Confirm({ lead, verb, onConfirm, onCancel, typed, loose, busy }: { lead: ReactNode; verb: string; onConfirm: () => void; onCancel: () => void; typed?: string; loose?: boolean; busy?: boolean }) {
  const [text, setText] = useState("");
  const ready = typed === undefined || typedOk(text, typed, loose);
  return (
    <>
      <p className="w-lead">{lead}</p>
      {typed !== undefined && (
        <div className="w-bar"><input className="w-field" value={text} onChange={e => setText(e.target.value)} placeholder={typed}
          aria-label={`Type ${typed} to confirm`} autoComplete="off" autoCapitalize="off" spellCheck={false} /></div>
      )}
      <div className="w-danger"><button type="button" disabled={!ready || busy} aria-busy={busy || undefined} onClick={onConfirm}>{verb}</button></div>
      <div className="w-acts"><button type="button" className="w-pill" onClick={onCancel}>Cancel</button></div>
    </>
  );
}

/** A soft card with one big line, one small, and its button (the Agent window's goal, Allow schedules). */
export const Card = ({ title, line, children }: { title: ReactNode; line: ReactNode; children: ReactNode }) => (
  <div className="w-card"><div className="w-card-t">{title}</div><p>{line}</p>{children}</div>
);

/** Text changed and not saved yet: one dark bar at the foot of the page until it is saved or discarded. */
export const SaveBar = ({ onSave, onDiscard, busy }: { onSave: () => void | Promise<unknown>; onDiscard: () => void; busy?: boolean }) => (
  <div className="w-savebar" role="status">
    <span>Unsaved changes</span>
    <button type="button" className="w-pill" onClick={onDiscard} disabled={busy}>Discard</button>
    <Pill main onClick={onSave} busy={busy}>Save</Pill>
  </div>
);
