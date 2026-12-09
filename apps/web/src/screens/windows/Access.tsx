/**
 * The Access window (`?w=access…`, prototype `W2.Access`): who gets in, and what waits for a yes. Needs you (only
 * when something waits: a request or a stopped agent, three and All requests past that), Invite by email, People with
 * access with their role menus. Its pages (access/*.tsx): a request, a stopped agent, All requests, What we stop and
 * the confirm pages. Replaces the Access and Security overlays; agent keys moved to Site › For developers › Keys.
 */
import { label, type Project } from "../../lib/api.ts";
import { asks } from "../../lib/access-window.ts";
import { useSecurity } from "../../lib/queries.ts";
import { Note, Section, Win, WinHead } from "../../ui/win.tsx";
import { ConfirmPage } from "./access/Confirm.tsx";
import { IncidentPage } from "./access/Incident.tsx";
import { AskRow, type Go } from "./access/parts.tsx";
import { Invite, People } from "./access/People.tsx";
import { AllRequests, RequestPage } from "./access/Request.tsx";
import { Rules } from "./access/Rules.tsx";

export function Access({ p, w, go }: { p: Project; w: string; go: Go }) {
  const q = useSecurity(p.id, p.role), sec = q.data, error = q.error?.message;
  let page;
  if (w.startsWith("access/request:")) page = <RequestPage key={w} p={p} id={w.slice(15)} sec={sec} error={error} go={go} />;
  else if (w.startsWith("access/incident:")) page = <IncidentPage key={w} p={p} id={w.slice(16)} sec={sec} error={error} go={go} />;
  else if (w.startsWith("access/confirm:")) {
    const [action = "", id = ""] = w.slice(15).split(":");
    page = <ConfirmPage key={w} p={p} action={action} id={id} sec={sec} error={error} go={go} />;
  } else if (w === "access/requests") page = <AllRequests p={p} sec={sec} error={error} go={go} />;
  else if (w === "access/rules") page = <Rules p={p} sec={sec} error={error} go={go} />;
  else page = <Main p={p} go={go} />;
  return <Win>{page}</Win>;
}

function Main({ p, go }: { p: Project; go: Go }) {
  const sec = useSecurity(p.id, p.role);
  const waiting = asks(sec.data, new Date());
  const manage = p.role !== "member";
  return <>
    <WinHead title="Access" project={label(p)} />
    {sec.error && <Note>What waits for a yes didn’t load: {sec.error.message}</Note>}
    {waiting.length > 0 && <Section label={sec.data?.canManage ? "Needs you" : "Waiting for a yes"}>
      {waiting.map(a => <AskRow key={a.id} a={a} go={go} />)}
    </Section>}
    {manage && <Invite p={p} main={!waiting.length} />}
    <People p={p} go={go} />
    <Note><button className="w-inl" type="button" onClick={() => go("access/rules")}>What we stop, and why</button></Note>
  </>;
}
