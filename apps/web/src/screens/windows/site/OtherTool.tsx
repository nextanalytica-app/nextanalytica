/**
 * Site › For developers › Connect any other tool (`site/other-tool`, was Add a connector): any remote MCP server by
 * its address, connected once for the project. OAuth sends the person to the tool's sign-in; an API key or no
 * sign-in is checked at once, and the tool's page in Connections opens. Owners and admins only.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, label, type Project } from "../../../lib/api.ts";
import { toolName } from "../../../lib/site-window.ts";
import { toast } from "../../../ui/kit.tsx";
import { Intro, Line, Note, Pill, Section, Select, WinHead } from "../../../ui/win.tsx";

type Auth = "oauth" | "api_key" | "none";
interface Added { id?: string; redirect?: string; connected?: { id: string; kind: string }[] }

export function OtherTool({ p, go }: { p: Project; go: (w?: string) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(""), [name, setName] = useState(""), [auth, setAuth] = useState<Auth>("oauth"), [key, setKey] = useState("");
  const nm = name.trim() || toolName(url);
  const add = useMutation({
    mutationFn: () => api<Added>(`/projects/${p.id}/connectors`, { method: "POST", body: { name: nm, url: url.trim(), auth, ...(auth === "api_key" ? { apiKey: key } : {}) } }),
    onSuccess: r => {
      if (r.redirect) return location.assign(r.redirect);
      void qc.invalidateQueries({ queryKey: ["connectors", p.id] });
      toast(`${nm} connected`);
      const kind = r.connected?.find(c => c.id === r.id)?.kind;
      go(kind ? `connections/tool:${kind}` : "connections");
    },
    onError: e => toast(e.message),
  });
  return <>
    <WinHead title="Connect any other tool" project={label(p)} back={{ label: "Site", to: "site" }} />
    <Intro>Any MCP server. Everyone on the project can use it.</Intro>
    <form className="w-bar" onSubmit={e => { e.preventDefault(); if (!add.isPending) add.mutate(); }}>
      <input className="w-field" placeholder="https://mcp.example.com" aria-label="Server address" autoComplete="off" spellCheck={false} inputMode="url"
        value={url} onChange={e => setUrl(e.target.value)} />
      <Pill main busy={add.isPending} onClick={() => add.mutateAsync()}>Add</Pill>
    </form>
    <Section label="Details" compact>
      <Line title="Name" end={<input className="w-field" placeholder={toolName(url) || "Its name"} aria-label="Name" autoComplete="off" maxLength={60}
        value={name} onChange={e => setName(e.target.value)} />} />
      <Line title="Sign-in" end={<Select label="Sign-in" value={auth} onChange={setAuth}
        options={[{ value: "oauth", label: "OAuth" }, { value: "api_key", label: "API key" }, { value: "none", label: "None" }]} />} />
      {auth === "api_key" && <Line title="API key" end={<input className="w-field" type="password" aria-label="API key" autoComplete="off" spellCheck={false}
        value={key} onChange={e => setKey(e.target.value)} />} />}
    </Section>
    <Note>Connected once for the project. Everyone with access can use it through their agent.</Note>
  </>;
}
