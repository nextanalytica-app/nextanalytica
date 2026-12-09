/**
 * Add a project: the website, its data region (guessed from the browser's time zone, fixed later) and its time zone.
 * Then the project page, where the tag goes on the site.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, type Project, type Region } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { guessRegion, guessTz, REGIONS, tzList, tzName, tzOffset } from "../lib/zones.ts";
import { CloseX, Dropdown, Modal, toast } from "../ui/kit.tsx";
import { useConfig } from "../lib/queries.ts";
import { track } from "../lib/track.ts";
import { Steps } from "./Onboard.tsx";

export const tzOptions = (cur: string) => tzList(cur).map(z => ({ value: z, label: <>{tzName(z)} <i className="dd-sub">{tzOffset(z)}</i></> }));

/** The regions open for new projects (the US isn't, in production, for now): with region hosts, the ones that have a host. */
export function openRegions(cfg: { hosts?: Partial<Record<Region, string>>; regions?: Region[] } | undefined): Region[] {
  const hosts = cfg?.hosts ?? {};
  return Object.keys(hosts).length ? (Object.keys(hosts) as Region[]) : cfg?.regions ?? (Object.keys(REGIONS) as Region[]);
}

export function AddProject({ onClose, site = "" }: { onClose: () => void; site?: string }) {
  const [domain, setDomain] = useState(site);
  const cfg = useConfig().data, hosts = cfg?.hosts ?? {};
  const open = openRegions(cfg);
  const [picked, setRegion] = useState<Region>(guessRegion);
  const region = open.includes(picked) ? picked : open[0] ?? "eu";
  const [tz, setTz] = useState(guessTz);
  const [help, setHelp] = useState(false);
  const qc = useQueryClient(), nav = useNavigate();
  const add = useMutation({
    // added on its region's server; then it opens there (a page load when that is another host)
    mutationFn: () => api<Project>("/projects", { method: "POST", body: { domain, region, tz }, host: hosts[region] }),
    onSuccess: p => {
      track("project_added");
      const there = hosts[region];
      if (there && there !== location.origin) return void location.assign(`${there}/projects/${p.id}${site ? "?w=start" : ""}`);
      qc.setQueryData(["project", p.id], p); void qc.invalidateQueries({ queryKey: ["me"] }); onClose(); void nav({ to: "/projects/$id", params: { id: p.id }, search: site ? { w: "start" } : {} });
    },
    onError: e => toast(e.message),
  });

  if (help) return <RegionHelp onClose={() => setHelp(false)} />;
  return (
    <Modal onClose={onClose} label="Add a project">
      {site && <Steps at={0} />}
      <h2>{site ? "Add your site" : "Add a project"}</h2><p>Then add one tag line to the website. It proves it’s yours.</p>
      <form className="addsite" onSubmit={e => { e.preventDefault(); if (domain.trim()) add.mutate(); }}>
        <label className="as-l">Website<input placeholder="example.com" autoComplete="off" spellCheck={false} value={domain} onChange={e => setDomain(e.target.value)} /></label>
        <div className="as-l"><span className="as-row"><span>Data region</span>{open.length > 1 && <button type="button" className="lnk" onClick={() => setHelp(true)}>What’s the difference?</button>}</span>
          <Dropdown label="Data region" value={region} onChange={setRegion}
            options={open.map(k => ({ value: k, label: REGIONS[k].name, lead: <i className="dd-flag">{REGIONS[k].flag}</i> }))} />
          <span className="as-note">Data for this project stays in {REGIONS[region].name}. It can’t be moved later.</span></div>
        <div className="as-l"><span className="as-row"><span>Time zone</span></span><Dropdown label="Time zone" value={tz} onChange={setTz} options={tzOptions(tz)} /></div>
        <div className="row-end"><button type="button" className="btn" onClick={onClose}>Cancel</button><button className="btn dark" disabled={!domain.trim() || add.isPending}>{site ? "Add site" : "Add project"}</button></div>
      </form>
    </Modal>
  );
}

function RegionHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} label="Europe or the United States">
      <CloseX onClick={onClose} />
      <h2>Europe or the United States</h2><p>Each project’s data is stored only in the region you choose for it. You choose once per project.</p>
      {(Object.keys(REGIONS) as Region[]).map(k => (
        <div className="regsec" key={k}><h3><i className="dd-flag">{REGIONS[k].flag}</i>{REGIONS[k].name}</h3>
          <ul className="regpts">{REGIONS[k].points.map(t => <li key={t}><Icon n="check" />{t}</li>)}</ul></div>
      ))}
    </Modal>
  );
}
