/**
 * The owner's page (/admin, only for ADMIN_EMAILS; the API answers 404 to anyone else): the four growth numbers by
 * week (checklist H2, D5), sign-ups by day, how far people got from sign-up to their agent's first answer, and who they are.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api.ts";

type Step = "signed_up" | "has_project" | "tag_found" | "agent_signed_in" | "agent_opened_project" | "agent_answered" | "first_schedule";
interface Overview {
  members: number; newThisWeek: number; projects: number;
  signups: { day: string; n: number }[];
  funnel: { step: Step; reached: number; stuck_here: number }[];
  medianHoursToFirstAnswer: number | null;
  clients: { client: string; members: number }[];
  people: { email: string; since: string; step: Step; client: string | null }[];
  weeks?: { week: string; complete: boolean; new: number; activated: number; median_hours_to_first_answer: number | null;
    answered_in_24h: number; median_hours_to_first_schedule: number | null; active_projects: number }[];
}
const STEP: Record<Step, string> = {
  signed_up: "Signed up", has_project: "Added a project", tag_found: "Tag found", agent_signed_in: "Agent connected",
  agent_opened_project: "Agent opened a project", agent_answered: "Agent answered", first_schedule: "First scheduled skill",
};
const day = (iso: string) => new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });
const hours = (h: number | null) => h === null ? "–" : h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
const pct = (n: number, of: number) => of ? `${n} (${Math.round(n / of * 100)}%)` : "–";

export function Admin() {
  const q = useQuery<Overview>({ queryKey: ["admin"], queryFn: () => api("/admin"), refetchInterval: 60_000 });
  if (q.isError) return <section className="changes admin"><h1>Admin</h1><p className="lmeta">{q.error.message}</p></section>;
  const o = q.data;
  if (!o) return <section className="changes admin"><h1>Admin</h1></section>;
  const top = Math.max(1, ...o.signups.map(d => d.n));
  return <section className="changes admin"><h1>Admin</h1>
    <div className="adm-kpis">
      {([["Members", o.members], ["New this week", o.newThisWeek], ["Projects", o.projects], ["New today", o.signups.at(-1)?.n ?? 0]] as const).map(([k, v]) =>
        <div key={k}><b>{v.toLocaleString("en")}</b><span>{k}</span></div>)}
    </div>

    <div className="chg"><code>Growth</code><div><h3>By week, newest first</h3>
      <div className="adm-scroll"><table className="adm-table">
        <thead><tr><th>Week of</th><th>New accounts</th><th>Activated in 7 days</th><th>First answer, median</th><th>Answered in 24 h</th><th>First scheduled skill, median</th><th>Active projects</th></tr></thead>
        <tbody>{(o.weeks ?? []).map(w => <tr key={w.week}>
          <td>{day(w.week)}</td><td>{w.new}</td><td>{pct(w.activated, w.new)}{w.new && !w.complete ? " so far" : ""}</td>
          <td>{hours(w.median_hours_to_first_answer)}</td><td>{pct(w.answered_in_24h, w.new)}</td>
          <td>{hours(w.median_hours_to_first_schedule)}</td><td>{w.active_projects}</td></tr>)}</tbody>
      </table></div>
      <p className="adm-note">Weeks run Monday to Sunday, UTC; each account counts in the week it was made. Activated: the tag found and the agent’s first answer, both within 7 days. Active: an agent read the project that week. Sign-ups by channel: the signup conversion in the nextanalytica.app project.</p>
    </div></div>

    <div className="chg"><code>30 days</code><div><h3>Sign-ups</h3>
      <div className="adm-bars" aria-label="Sign-ups per day, last 30 days">
        {o.signups.map(d => <i key={d.day} title={`${day(d.day)}: ${d.n}`} style={{ height: `${Math.max(d.n ? 8 : 2, (d.n / top) * 100)}%` }} className={d.n ? "on" : ""} />)}
      </div>
      <div className="adm-axis"><span>{day(o.signups[0]!.day)}</span><span>Today</span></div>
    </div></div>

    <div className="chg"><code>Funnel</code><div><h3>From sign-up to the first answer</h3>
      {o.funnel.map(f => <div className="adm-row" key={f.step}><span>{STEP[f.step]}</span><b>{f.reached}</b><em>{f.stuck_here ? `${f.stuck_here} stopped here` : ""}</em></div>)}
      {o.medianHoursToFirstAnswer !== null && <p className="adm-note">Median time to the agent’s first answer: {o.medianHoursToFirstAnswer} h</p>}
    </div></div>

    <div className="chg"><code>People</code><div><h3>Newest first</h3>
      {o.people.length ? o.people.map(p => <div className="adm-row" key={p.email}><span>{p.email}</span><em>{day(p.since)}</em><em>{STEP[p.step]}{p.client ? `, ${p.client}` : ""}</em></div>)
        : <p className="adm-note">Nobody yet</p>}
    </div></div>

  </section>;
}
