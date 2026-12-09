/** The parts the Connections window's pages share: a tool's row and logo, and the connectors' one mutation. */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Project } from "../../../lib/api.ts";
import { toolValue, type ConnectorsList, type Tool } from "../../../lib/tools.ts";
import { toast } from "../../../ui/kit.tsx";
import { Line } from "../../../ui/win.tsx";

export type Go = (w?: string) => void;

/** A tool as a row, the same everywhere: its logo, its name, and what needs you or Connected. */
export function ToolRow({ t, inConnected = false, go }: { t: Tool; inConnected?: boolean; go: Go }) {
  const v = toolValue(t, inConnected);
  return <Line left={<ToolLogo name={t.name} site={t.site} />} title={t.name} value={v.text} tone={v.tone} onClick={() => go(`connections/tool:${t.id}`)} />;
}

const initials = (name: string) => name.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase();
/** The vendor's icon in the row's slot, or its initials when there is none (a 16px icon is the stand-in for none). */
export function ToolLogo({ name, site }: { name: string; site?: string }) {
  const [real, setReal] = useState(!!site);
  return site && real
    ? <img className="w-logo" src={`https://www.google.com/s2/favicons?domain=${site}&sz=64`} alt="" loading="lazy"
        onError={() => setReal(false)} onLoad={e => { if (e.currentTarget.naturalWidth <= 16) setReal(false); }} />
    : <>{initials(name)}</>;
}

/**
 * Connect, Reconnect, Disconnect, Block and the team rule: the server answers with the whole list (kept as the
 * query's data), or with `redirect` for a tool's own sign-in. Errors are toasted here.
 */
export function useConnectorChange(p: Project) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { method: string; path: string; body?: unknown }) =>
      api<(ConnectorsList & { redirect?: string }) | undefined>(`/projects/${p.id}${a.path}`, { method: a.method, body: a.body }),
    onSuccess: r => {
      if (r?.redirect) { location.assign(r.redirect); return; }
      if (r && "connected" in r) qc.setQueryData(["connectors", p.id], r);
      else void qc.invalidateQueries({ queryKey: ["connectors", p.id] });
    },
    onError: e => toast(e.message),
  });
}
