/**
 * Site › Google Analytics and pixels (`site/tags`, was the Tags window): the biggest vendors' standard tags, switched
 * on by their id and loaded by our tag, with no code on the site. Ids only. One setting says whether they wait for
 * the visitor's yes (the default) or load right away. Owners and admins change them; members see them.
 */
import { useState } from "react";
import { api, label, NO_TAGS, type Project } from "../../../lib/api.ts";
import { useProjectChange } from "../../../lib/queries.ts";
import { toast } from "../../../ui/kit.tsx";
import { Intro, Line, Note, Pill, Section, Select, WinHead } from "../../../ui/win.tsx";

type Key = "ga" | "aw" | "fb";
const VENDORS: { k: Key; name: string; where: string; example: string }[] = [
  { k: "ga", name: "Google Analytics 4", where: "Admin → Data streams", example: "G-XXXXXXXXXX" },
  { k: "aw", name: "Google Ads", where: "Tools → Google tag", example: "AW-123456789" },
  { k: "fb", name: "Meta Pixel", where: "Events Manager → Data sources", example: "1234567890123456" },
];
type Body = Partial<Record<Key, string>> & { wait?: boolean };
const initials = (n: string) => n.split(/\s+/).map(w => w[0]).join("").slice(0, 2);
const WHEN = [{ value: "wait", label: "After the visitor’s yes" }, { value: "now", label: "Right away, before the visitor agrees" }] as const;

export function VendorTags({ p, can }: { p: Project; can: boolean }) {
  const save = useProjectChange(p.id, (b: Body) => api<Project>(`/projects/${p.id}/tags`, { method: "PUT", body: b }));
  const t = p.tags ?? NO_TAGS; // an API from before vendor tags sends none
  return <>
    <WinHead title="Google Analytics and pixels" project={label(p)} back={{ label: "Site", to: "site" }} />
    <Intro>Our tag puts these on every page. No code on your site.</Intro>
    <div className="w-hero">
      {VENDORS.map(v => <Vendor key={v.k} v={v} id={t[v.k]} can={can} busy={save.isPending} onSave={id => save.mutateAsync({ [v.k]: id })} />)}
    </div>
    <Section label="When they load">
      {can
        ? <Line title="Load" end={<Select label="When tags load" value={t.wait ? "wait" : "now"} disabled={save.isPending} options={[...WHEN]}
            onChange={v => save.mutate({ wait: v === "wait" }, { onSuccess: () => toast(v === "wait" ? "Tags now wait for the visitor’s yes" : "Tags now load right away") })} />} />
        : <Line title="Load" value={t.wait ? WHEN[0].label : WHEN[1].label} />}
    </Section>
    <Note>{t.wait ? "One yes from your cookie banner loads them all."
      : "If your visitors are in the EU or the UK, or you sell to California, the law usually asks for their yes first. Choose After the visitor’s yes."}</Note>
    {t.changedAt && <Note>Last changed {new Date(t.changedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}. Every change is in the project’s audit log.</Note>}
  </>;
}

/** One vendor: where its id is, the id, and Turn on, Save or Turn off. */
function Vendor({ v, id, can, busy, onSave }: { v: (typeof VENDORS)[number]; id: string | null; can: boolean; busy: boolean; onSave: (id: string) => Promise<unknown> }) {
  const [text, setText] = useState(id ?? "");
  const changed = text.trim() !== (id ?? "");
  const title = <>{v.name}<small>Its ID is in {v.where}</small></>;
  if (!can) return <Line left={initials(v.name)} title={title} value={id ?? "Off"} mono={!!id} />;
  return <Line left={initials(v.name)} title={title} end={<>
    <input className="w-field w-mono" placeholder={v.example} aria-label={`${v.name} ID`} autoComplete="off" spellCheck={false} maxLength={30}
      value={text} onChange={e => setText(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.closest(".w-row")?.querySelector<HTMLButtonElement>(".w-pill")?.click(); } }} />
    {id && !changed
      ? <Pill busy={busy} done="Off" onClick={async () => { await onSave(""); setText(""); }}>Turn off</Pill>
      : <Pill busy={busy} done={id ? "Saved" : "On"} onClick={() => {
        if (!text.trim() && !id) { toast(`Paste the ${v.name} ID first`); return Promise.reject(new Error("no id")); }
        return onSave(text.trim());
      }}>{id ? "Save" : "Turn on"}</Pill>}
  </>} />;
}
