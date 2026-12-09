/**
 * Connect a site from a CMS plugin (/connect, docs/superpowers/specs/2026-11-20-wordpress-plugin-design.md): pick the
 * project for the site, or make one, and the browser goes back to the plugin with the project key. Signed out, Sign in
 * comes back here with the same query. Only projects whose tracking you can edit (owner or admin) are offered.
 *
 * A mode of the screen (in ee/, through its door) may answer a link instead: its projects are in its one region, and
 * what goes back for the chosen project is its own answer, never the key.
 */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, label, type Me, type Project, type Region } from "../lib/api.ts";
import { backTo, bareHost, parseConnect, sortForHost, type ConnectRequest } from "../lib/connect.ts";
import { ee } from "../lib/ee.ts";
import { Icon } from "../lib/icons.tsx";
import { useConfig } from "../lib/queries.ts";
import { guessRegion, guessTz, REGIONS } from "../lib/zones.ts";
import { Dropdown, Row, toast } from "../ui/kit.tsx";
import { Lead } from "../ui/Lead.tsx";
import { openRegions, tzOptions } from "./AddProject.tsx";

export function Connect({ me, search }: { me: Me; search: string }) {
  const req = parseConnect(search, ee.connect ?? []);
  if ("error" in req) return <>
    <section className="intro"><Lead title="Can’t connect this site" sub={req.error} /></section>
    <section className="sitelist"><Row title="Back to nextanalytica" right={<Icon n="arrow" />} onClick={() => location.assign("/")} /></section>
  </>;
  return <Choose me={me} req={req} />;
}

function Choose({ me, req }: { me: Me; req: ConnectRequest }) {
  const cfg = useConfig().data, hosts = cfg?.hosts ?? {};
  const open = openRegions(cfg);
  const [creating, setCreating] = useState(false);
  const [picked, setRegion] = useState<Region>(guessRegion);
  const via = req.via;
  const region = via ? via.region : open.includes(picked) ? picked : open[0] ?? "eu";
  const [tz, setTz] = useState(guessTz);
  const mine = sortForHost(me.projects.filter(p => (p.role === "owner" || p.role === "admin") && (!via || p.region === via.region)), req.host);

  const connect = useMutation({
    mutationFn: async (to: { id: string; region: Region } | "new"): Promise<Record<string, string>> => {
      if (via) {
        const id = to === "new" ? (await api<Project>("/projects", { method: "POST", body: { domain: req.host, region: via.region, tz }, host: hosts[via.region] })).id : to.id;
        return via.answer(id, hosts[via.region]);
      }
      if (to === "new") {
        const body = req.dev ? { name: req.host, region, tz } : { domain: req.host, region, tz };
        const p = await api<Project>("/projects", { method: "POST", body, host: hosts[region] });
        return { na_key: p.token };
      }
      const host = hosts[to.region];
      const p = await api<Project>(`/projects/${to.id}`, { host });
      const has = [p.domain, ...p.domains.map(d => d.domain)].some(d => d != null && bareHost(d) === req.host);
      if (!req.dev && !has) await api(`/projects/${to.id}/domains`, { method: "POST", body: { domain: req.host }, host });
      return { na_key: p.token };
    },
    onSuccess: v => location.assign(backTo(req.ret, { ...v, state: req.state })),
    onError: e => toast(e.message),
  });
  const cancel = () => location.assign(backTo(req.ret, { na_error: "cancelled", state: req.state }));
  const busy = connect.isPending || connect.isSuccess;

  return <>
    <section className="intro">
      <Lead title={`Connect ${req.host}`} sub={via ? (mine.length ? `Choose its project. ${via.then}` : `Make its project. ${via.then}`)
        : mine.length ? "Choose its project. We send its project key back to your site." : "Make its project. We send its project key back to your site."} />
    </section>
    <section className="sitelist">
      {mine.map(p => (
        <Row key={p.id} title={label(p)} sub={p.domain && bareHost(p.domain) === req.host ? "This site’s project" : req.dev ? "Use this project" : `Adds ${req.host} to this project`}
          right={<Icon n="arrow" />} onClick={() => !busy && connect.mutate({ id: p.id, region: p.region })} />
      ))}
      {!creating && <Row title={`New project for ${req.host}`} sub="Choose where its data is kept" right={<Icon n="plus" />} onClick={() => setCreating(true)} />}
    </section>
    {creating && <section>
      <form className="addsite" onSubmit={e => { e.preventDefault(); if (!busy) connect.mutate("new"); }}>
        {!via && <div className="as-l"><span className="as-row"><span>Data region</span></span>
          <Dropdown label="Data region" value={region} onChange={setRegion}
            options={open.map(k => ({ value: k, label: REGIONS[k].name, lead: <i className="dd-flag">{REGIONS[k].flag}</i> }))} />
          <span className="as-note">Data for this project stays in {REGIONS[region].name}. It can’t be moved later.</span></div>}
        <div className="as-l"><span className="as-row"><span>Time zone</span></span><Dropdown label="Time zone" value={tz} onChange={setTz} options={tzOptions(tz)} /></div>
        <div className="row-end"><button type="button" className="btn" onClick={() => setCreating(false)}>Back</button><button className="btn dark" disabled={busy}>Create and connect</button></div>
      </form>
    </section>}
    <section><p className="auth-fine"><button className="lnk" type="button" onClick={cancel} disabled={busy}>Cancel and go back to {via ? via.name : req.host}</button></p></section>
  </>;
}
