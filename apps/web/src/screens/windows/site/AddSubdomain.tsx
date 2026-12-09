/** The site menu's Add a subdomain (App): type only its start, the project's domain is already there; the same tag line covers it. */
import { useState } from "react";
import { api, type Project } from "../../../lib/api.ts";
import { useProjectChange } from "../../../lib/queries.ts";
import { Modal, toast } from "../../../ui/kit.tsx";

export function AddSubdomain({ p, domain, onClose }: { p: Project; domain: string; onClose: () => void }) {
  const [v, setV] = useState("");
  // marked invalid after a refused address, until it is changed (the toast says why)
  const [bad, setBad] = useState(false);
  const add = useProjectChange(p.id, (domain: string) => api<Project>(`/projects/${p.id}/domains`, { method: "POST", body: { domain } }));
  const submit = () => {
    let s = v.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (s.endsWith("." + domain)) s = s.slice(0, -(domain.length + 1));
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s)) { setBad(true); return toast("Type the start of the address, like shop or blog"); }
    const d = `${s}.${domain}`;
    add.mutate(d, { onSuccess: () => { onClose(); toast(`${d} added. Put the same tag line there`); } });
  };
  return (
    <Modal onClose={onClose} label="Add a subdomain">
      <h2>Add a subdomain</h2><p>Same tag line, no new code. We start counting it once the tag is found there.</p>
      <form className="field subf" onSubmit={e => { e.preventDefault(); submit(); }}>
        <label className="subin"><input placeholder="shop" autoComplete="off" spellCheck={false} aria-label="Subdomain" aria-invalid={bad || undefined} value={v} onChange={e => { setBad(false); setV(e.target.value); }} /><span>.{domain}</span></label>
        <button className="btn dark" disabled={add.isPending}>Add</button>
      </form>
    </Modal>
  );
}
