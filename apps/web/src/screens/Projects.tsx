/** Your projects: the dark home with the calm field of dots, one row per project with its state. */
import { useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { label, listLine, type Me } from "../lib/api.ts";
import { ee } from "../lib/ee.ts";
import { startField } from "../lib/field.js";
import { Icon } from "../lib/icons.tsx";
import { NotVerified, Row } from "../ui/kit.tsx";
import { Lead } from "../ui/Lead.tsx";

const { Studio } = ee;

export function Projects({ me, onAdd }: { me: Me; onAdd: () => void }) {
  const nav = useNavigate();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => { startField(canvas.current); }, []);
  const n = me.projects.length, live = me.projects.filter(p => p.live).length;
  return <>
    <section className="intro fieldhost">
      <div className="field-wrap" aria-hidden="true"><canvas className="field" ref={canvas} /></div><span className="field-tip" aria-hidden="true" />
      <Lead title="Your projects" sub={n ? `${n} ${n === 1 ? "project" : "projects"}, ${live} live` : "None yet"} />
    </section>
    <section className="sitelist">
      {me.projects.map(p => (
        <Row key={p.id} title={label(p)} sub={listLine(p)} badge={p.live ? null : <NotVerified />}
          right={<Icon n="arrow" />} onClick={() => nav({ to: "/projects/$id", params: { id: p.id } })} />
      ))}
      {!n && <Row title="Add your first project" sub="One tag line on your website proves it is yours" right={<Icon n="plus" />} onClick={onAdd} />}
      {Studio && me.projects.some(p => p.role === "owner") && <Studio />}
    </section>
  </>;
}
