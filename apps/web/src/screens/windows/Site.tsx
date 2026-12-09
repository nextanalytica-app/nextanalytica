/**
 * The Site window (`?w=site…`, prototype `W2.Site`): before the first visit it is for installing the tag; after it,
 * the tag folds into a card and the window holds the domains, the settings and, folded, what developers need. Its
 * pages: Google Analytics and pixels (`site/tags`), Keys (`site/keys…`, `site/confirm:…`), Connect any other tool
 * (`site/other-tool`) and Delete (`site/delete`, owner only). Replaces the Tracking and Tags windows.
 */
import { useState } from "react";
import { IN_CLOUD } from "@nextanalytica/core/features";
import { api, appLine, label, type Project } from "../../lib/api.ts";
import { eeSite } from "../../lib/ee-site.ts";
import { Icon } from "../../lib/icons.tsx";
import { setupMessage } from "../../lib/onboard.ts";
import { useConfig, useProjectChange } from "../../lib/queries.ts";
import { domainValue, keysValue, siteCanEdit, siteState, subdomain, tagsValue } from "../../lib/site-window.ts";
import { REGIONS, tzList, tzName, tzOffset } from "../../lib/zones.ts";
import { toast } from "../../ui/kit.tsx";
import { CloudOnly } from "../../ui/cloud.tsx";
import { CodeBox, Danger, Fold, IconBtn, Line, Note, Pill, Section, Select, State, Win, WinHead } from "../../ui/win.tsx";
import { copyText } from "./site/clip.ts";
import { DeleteProject } from "./site/Delete.tsx";
import { KeyConfirm, Keys, NewKey, ServerKey, type KeyConfirmKind } from "./site/Keys.tsx";
import { OtherTool } from "./site/OtherTool.tsx";
import { UsePackage } from "./site/Package.tsx";
import { VendorTags } from "./site/Tags.tsx";

const { Plan, Survey } = eeSite;

export interface SiteProps {
  p: Project; w: string; go: (w?: string) => void;
  /** Today's visits, once the site is live. */
  visitsToday?: number;
  /** Check again: opens the site and watches for the first visit (Project.tsx), and whether it is watching now. */
  onCheck: () => void; checking: boolean;
}

export function Site(props: SiteProps) {
  const { p, w, go } = props;
  const can = siteCanEdit(p.role);
  const page = w === "site/tags" ? <VendorTags p={p} can={can.tags} />
    : w === "site/keys" ? <Keys p={p} can={can.keys} go={go} />
    : w === "site/keys/new" ? <NewKey p={p} can={can.keys} go={go} />
    : w === "site/keys/server" ? <ServerKey p={p} can={can.keys} go={go} />
    : w.startsWith("site/confirm:") && can.keys ? <KeyConfirm p={p} kind={w.slice(13) as KeyConfirmKind} go={go} />
    : w === "site/other-tool" && can.tools ? <OtherTool p={p} go={go} />
    : w === "site/delete" && can.delete ? <DeleteProject p={p} />
    : <Main {...props} />;
  return <Win>{page}</Win>;
}

const GUIDES = <>
  <a className="w-inl" href="/docs/tracking/installation#where-does-the-tag-go" target="_blank" rel="noreferrer">Wix, Shopify</a>,{" "}
  <a className="w-inl" href="/docs/tracking/wordpress" target="_blank" rel="noreferrer">WordPress</a> and{" "}
  <a className="w-inl" href="/docs/tracking/installation" target="_blank" rel="noreferrer">other platforms</a>
</>;

function Main({ p, go, visitsToday, onCheck, checking }: SiteProps) {
  const can = siteCanEdit(p.role);
  const s = siteState(p);
  const setTz = useProjectChange(p.id, (tz: string) => api<Project>(`/projects/${p.id}`, { method: "PATCH", body: { tz } }),
    () => toast("Time zone changed. Days are counted again for the data we keep"));
  // the setup message: the agent connects if it isn't yet, then adds the tag and checks that visits count
  const install = () => copyText(setupMessage(label(p)));

  return <>
    <WinHead title="Site" project={label(p)} />
    {s.live ? <>
      <State title={s.title} right={visitsToday !== undefined
        ? <span className="w-n"><b>{visitsToday.toLocaleString("en")}</b> {visitsToday === 1 ? "visit" : "visits"} today</span> : undefined} />
      <div className="w-hero">
        <TagCode p={p} />
        <div className="w-acts"><Pill onClick={install} done="Copied. Paste it into Claude">Install with your agent</Pill></div>
        <Note>Or follow the guides for {GUIDES}.</Note>
        <Command p={p} />
        <UsePackage p={p} />
      </div>
    </> : <>
      <State wait title={s.title} sub={s.sub}>
        <Pill main onClick={install} done="Copied. Paste it into Claude">Install with your agent</Pill>
        {p.domain && <Pill onClick={onCheck} busy={checking}>{checking ? "Checking…" : "Check again"}</Pill>}
      </State>
      {checking && p.domain && <Note>Waiting for the first visit on {p.domain}.</Note>}
      <TagHealth p={p} />
      <Section label="Or put the tag on by hand">
        <TagCode p={p} />
        <Note>Guides for {GUIDES}.</Note>
        <Command p={p} />
        <UsePackage p={p} />
      </Section>
    </>}

    <Domains p={p} can={can.domains} />
    {p.apps?.length > 0 && <Section label="Apps">
      {p.apps.map(a => { const l = appLine(a); return <Line key={a.id} title={<>{l.appId}<small>{l.platform}</small></>} {...domainValue(!!a.verifiedAt, false)} />; })}
    </Section>}

    <Section label="Settings">
      {can.timeZone
        ? <Line title="Time zone" end={<Select label="Time zone" value={p.tz} disabled={setTz.isPending} onChange={v => setTz.mutate(v)}
            options={tzList(p.tz).map(z => ({ value: z, label: `${tzName(z)}, ${tzOffset(z)}` }))} />} />
        : <Line title="Time zone" value={`${tzName(p.tz)}, ${tzOffset(p.tz)}`} />}
      <Line title="Google Analytics and pixels" value={tagsValue(p.tags)} onClick={() => go("site/tags")} />
      {Survey ? <Survey p={p} can={can.tags} /> : <Line title={<>Ask how they heard about you<small>A short question right after a conversion</small></>} value={IN_CLOUD} />}
    </Section>

    {/* without the Plan section this is a build without the cloud's parts: it lists them, and the way to them */}
    {Plan ? <Plan p={p} /> : <CloudOnly />}

    <Fold title={<><span className="w-fi"><Icon n="code" /></span>For developers</>}>
      <div className="w-rows">
        <Line title="Project ID" value={String(p.num)} mono
          end={<IconBtn icon="copy" label="Copy project ID" onClick={() => void copyText(String(p.num)).then(() => toast("Project ID copied"), () => undefined)} />} />
        <Line title="Data region" value={REGIONS[p.region].name} />
        <Line title="Keys" value={keysValue(p)} onClick={() => go("site/keys")} />
        {can.tools && <Line title="Connect any other tool" value="Any MCP server" onClick={() => go("site/other-tool")} />}
      </div>
    </Fold>

    {can.delete && <Danger text={`Delete ${label(p)}`} onClick={() => go("site/delete")} />}
  </>;
}

/** The tag line, its token in black, with Copy. */
function TagCode({ p }: { p: Project }) {
  const at = p.tag.indexOf(p.token);
  const code = at < 0 ? p.tag : <>{p.tag.slice(0, at)}<em>{p.token}</em>{p.tag.slice(at + p.token.length)}</>;
  return <CodeBox code={code} foot="In the <head> of every page"><Pill onClick={() => copyText(p.tag)} done="Copied">Copy</Pill></CodeBox>;
}

/** The Command way: one line in the site's folder finds the framework and adds the tag (while the wizard is on). */
function Command({ p }: { p: Project }) {
  const cfg = useConfig().data;
  if (!cfg?.wizard || cfg.selfHosted) return null;
  const cmd = `npx -y @nextanalytica/wizard@latest ${p.token}`;
  return <>
    <Note>Or run this in your site’s folder. It finds the framework and adds the tag.</Note>
    <CodeBox code={cmd} foot="In a terminal"><Pill onClick={() => copyText(cmd)} done="Copied">Copy</Pill></CodeBox>
  </>;
}

/** The tag check's last reading of the main domain: what blocks the tag, in the site's own words to fix. */
function TagHealth({ p }: { p: Project }) {
  const h = p.health.find(x => x.domain === p.domain);
  if (!h) return null;
  if (!h.reachable) return <Section label={`We couldn’t open ${p.domain}`}><Note>{h.error}</Note></Section>;
  return <>
    {h.cspFixes.length > 0 && <Section label="Your site’s security policy blocks the tag">
      <CodeBox code={h.cspFixes.join(";\n")} foot="Add this to its Content-Security-Policy">
        <Pill onClick={() => copyText(h.cspFixes.join(";\n"))} done="Copied">Copy</Pill></CodeBox>
    </Section>}
    {h.tagInHtml && !h.keyOk && <Section label={`The tag on ${p.domain} has another key`}><Note>Copy the line again from here.</Note></Section>}
  </>;
}

/** The main domain, its subdomains (each removable) and a field to add one: the same tag line covers them all. */
function Domains({ p, can }: { p: Project; can: boolean }) {
  const [v, setV] = useState("");
  const add = useProjectChange(p.id, (domain: string) => api<Project>(`/projects/${p.id}/domains`, { method: "POST", body: { domain } }));
  const remove = useProjectChange(p.id, (d: { id: string; domain: string }) => api<Project>(`/projects/${p.id}/domains/${d.id}`, { method: "DELETE" }));
  const submit = async () => {
    const d = p.domain && subdomain(v, p.domain);
    if (!d) { toast("Type the start of the address, like shop or blog"); throw new Error("not an address"); }
    await add.mutateAsync(d);
    setV("");
    toast(`${d} added. Put the same tag line there`);
  };
  return (
    <Section label="Domains">
      {p.domain ? <Line title={p.domain} {...domainValue(!!p.verifiedAt, true)} /> : <Line title="No address yet: your agent adds it when the app is deployed" />}
      {p.domains.map(d => <Line key={d.id} title={d.domain} {...domainValue(!!d.verifiedAt, false)}
        end={can ? <IconBtn icon="x" label={`Remove ${d.domain}`} disabled={remove.isPending}
          onClick={() => remove.mutate(d, { onSuccess: () => toast(`${d.domain} removed`) })} /> : undefined} />)}
      {can && p.domain && <form className="w-bar" onSubmit={e => { e.preventDefault(); if (!add.isPending) void submit().catch(() => undefined); }}>
        <input className="w-field" placeholder={`Add a subdomain, like shop.${p.domain}`} aria-label="Subdomain" autoComplete="off" spellCheck={false}
          value={v} onChange={e => setV(e.target.value)} />
        <Pill onClick={submit} busy={add.isPending}>Add</Pill>
      </form>}
    </Section>
  );
}
