/**
 * The AI visibility checker (/tools/ai-visibility-check): a domain in, what AI crawlers get from it out (apps/api
 * aicheck.ts), then the step to see what they actually do: nextanalytica. Its words are in lib/site.ts (AI_CHECK), the
 * same ones the prerendered page carries.
 */
import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AI_CHECK, sitePages } from "../lib/site.ts";
import { copy } from "../ui/kit.tsx";
import { Footer } from "./Public.tsx";

type Rule = "allowed" | "blocked" | "unspecified";
interface Result {
  domain: string; url: string; measuredAt: string; title: string; words: number;
  checks: { key: string; pass: boolean; value: string }[];
  bots: { name: string; owner: string; purpose: string; rule: Rule }[];
}

const MCP_LINE = "claude mcp add --transport http nextanalytica https://mcp.nextanalytica.app/mcp";
const RULE: Record<Rule, string> = { allowed: "Allowed", blocked: "Blocked", unspecified: "Not mentioned" };

export function AiCheckPage() {
  const nav = useNavigate();
  const [domain, setDomain] = useState(() => new URLSearchParams(location.search).get("domain") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [out, setOut] = useState<Result | null>(null);
  useEffect(() => {
    const title = sitePages().find(p => p.path === AI_CHECK.path)?.title;
    if (title) document.title = title;
    return () => { document.title = "nextanalytica"; };
  }, []);

  async function run(d: string) {
    if (!d.trim() || busy) return;
    setBusy(true); setError(""); setOut(null);
    try {
      const res = await fetch("/api/tools/ai-check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ domain: d }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "The check didn't finish. Try again.");
      setOut(body as Result);
      history.replaceState(null, "", `${AI_CHECK.path}?domain=${encodeURIComponent((body as Result).domain)}`);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  useEffect(() => { if (domain) void run(domain); }, []); // a shared link (?domain=) runs at once

  const passed = out ? out.checks.filter(c => c.pass).length : 0;
  return <><section className="changes legal aic">
    <h1>{AI_CHECK.h}</h1>
    <p className="llede">{AI_CHECK.lede}</p>
    <form className="field aic-f" onSubmit={e => { e.preventDefault(); void run(domain); }}>
      <input value={domain} onChange={e => setDomain(e.target.value)} placeholder="yourdomain.com" aria-label="Your domain" autoComplete="url" inputMode="url" spellCheck={false} />
      <button className="btn dark" disabled={busy || !domain.trim()}>{busy ? "Reading your site…" : "Check my site"}</button>
    </form>
    {error && <p className="aic-err" role="alert">{error}</p>}

    {out && <>
      <div className="aic-sum"><b>{passed} of {out.checks.length}</b><span>checks passed for <a href={out.url} target="_blank" rel="noreferrer">{out.domain}</a>{out.title ? `, ${out.title}` : ""}</span></div>
      {AI_CHECK.checks.map(([key, name, why, fix]) => {
        const c = out.checks.find(x => x.key === key);
        if (!c) return null;
        return <div className="chg" key={key}>
          <code className={c.pass ? "aic-ok" : "aic-no"}>{c.pass ? "Pass" : "Fix"}</code>
          <div><h3>{name}</h3><p className="aic-val">{c.value}</p><p>{why}</p>{!c.pass && <p><b>How to fix:</b> {fix}</p>}</div>
        </div>;
      })}

      <h2 className="aic-h2">What robots.txt says to each AI bot</h2>
      {AI_CHECK.purposes.map(([key, name]) => <div className="chg" key={key}>
        <code>{name}</code>
        <div><ul className="aic-bots">{out.bots.filter(b => b.purpose === key).map(b =>
          <li key={b.name}><span>{b.name} <em>{b.owner}</em></span><span className={`aic-r ${b.rule}`}>{RULE[b.rule]}</span></li>)}</ul></div>
      </div>)}
      <p className="lmeta">Read on {new Date(out.measuredAt).toLocaleString()}. "Not mentioned" means robots.txt has no rule for the bot, so it may read the site.</p>
    </>}

    <div className="aic-next">
      <h2 className="aic-h2">Now see what AI actually does on your site</h2>
      <p>{AI_CHECK.cantSee}</p>
      <div className="aic-acts">
        <button className="btn dark" type="button" onClick={() => nav({ to: "/signin" })}>Get started</button>
        <button className="btn" type="button" onClick={() => void copy(MCP_LINE)}>Copy the Claude Code command</button>
        <a className="lnk" href="/docs/tracking/ai-crawlers">How AI crawlers are counted</a>
        <a className="lnk" href={`${AI_CHECK.path}/sites`}>How well-known sites do</a>
      </div>
    </div>
  </section><Footer /></>;
}
