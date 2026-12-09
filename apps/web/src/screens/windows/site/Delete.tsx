/**
 * Site › Delete (`site/delete`, owner only): type the site's name, then the red button. Access ends and the tag
 * stops counting at once; the data goes within 30 days. The server checks the name again.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, label, type Project } from "../../../lib/api.ts";
import { toast } from "../../../ui/kit.tsx";
import { Danger, Intro, Section, WinHead } from "../../../ui/win.tsx";

export function DeleteProject({ p }: { p: Project }) {
  const [typed, setTyped] = useState("");
  const qc = useQueryClient(), nav = useNavigate(), name = label(p);
  const ok = typed.trim().toLowerCase() === name.toLowerCase();
  const del = useMutation({
    mutationFn: () => api(`/projects/${p.id}?confirm=${encodeURIComponent(name)}`, { method: "DELETE" }),
    onSuccess: () => { qc.removeQueries({ queryKey: ["project", p.id] }); void qc.invalidateQueries({ queryKey: ["me"] }); void nav({ to: "/" }); toast(`${name} deleted. Its data is gone within 30 days`); },
    onError: e => toast(e.message),
  });
  const go = () => { if (ok && !del.isPending) del.mutate(); };
  return <>
    <WinHead title={`Delete ${name}`} project={name} back={{ label: "Site", to: "site" }} />
    <Intro>Everything goes: visits, skills, connections and everyone’s access. Owner only.</Intro>
    <Section label="Type the site’s name to confirm">
      <form onSubmit={e => { e.preventDefault(); go(); }}>
        <input className="w-field w-wide" placeholder={name} aria-label="Site name" autoComplete="off" autoCapitalize="off" spellCheck={false}
          value={typed} onChange={e => setTyped(e.target.value)} />
      </form>
    </Section>
    <Danger text={`Delete ${name}`} line="Its data is deleted within 30 days." disabled={!ok || del.isPending} onClick={go} />
  </>;
}
