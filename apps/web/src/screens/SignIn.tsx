/**
 * Sign in, which also creates the account (§8.2; prototype `signinPage`): email, or Google, GitHub and Microsoft where
 * the server has an app for them (a logo never leads nowhere). "Last used" is this browser's own memory. No region
 * here: an account holds projects in both.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api } from "../lib/api.ts";
import { Icon } from "../lib/icons.tsx";
import { useConfig } from "../lib/queries.ts";
import { toast } from "../ui/kit.tsx";
import { cleanDomain } from "./Public.tsx";

const IDS = [["google", "Google", "google.com"], ["github", "GitHub", "github.com"], ["microsoft", "Microsoft", "microsoft.com"]] as const;
const LAST = "na_last_auth";
const lastUsed = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const remember = (k: string) => { try { localStorage.setItem(LAST, k); } catch { /* private window */ } };

const okMail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

export function SignIn() {
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [join, setJoin] = useState(false);
  // the email field is marked invalid while a refused send stands (the toast says why), until it is changed
  const [bad, setBad] = useState(false);
  // once the link is sent, focus goes to the new heading, so screen readers start from "Check your email"
  const sentHead = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (sentTo) sentHead.current?.focus(); }, [sentTo]);
  const nav = useNavigate();
  const ids = useConfig().data?.signIn ?? [], last = lastUsed();
  // back from a provider: what happened there
  const q = new URLSearchParams(location.search);
  const emailed = q.get("emailed") === "1";
  const adding = cleanDomain(q.get("add") ?? ""); // the site typed on the landing: it is added right after sign-in
  useEffect(() => {
    if (q.get("provider") === "failed") toast("That sign-in didn’t go through. Try again, or use your email");
    if (q.get("provider") === "off") toast("That sign-in isn’t open yet. Use your email");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const withProvider = (k: string) => { remember(k); location.href = `/api/signin/${k}?next=${encodeURIComponent(location.pathname === "/signin" ? (adding ? `/?add=${encodeURIComponent(adding)}` : "/") : location.pathname + location.search)}`; };
  const send = useMutation({
    mutationFn: (to: string) => api("/signin/email", { method: "POST", body: { email: to, next: location.pathname + location.search.replace(/[?&](signin|invite)=expired/, "") } }),
    onSuccess: (_r, to) => { remember("email"); setBad(false); setSentTo(to); },
    onError: e => { setBad(true); toast(e.message); },
  });

  // a provider that doesn't vouch for the address: we emailed a link, without saying the address here
  if (emailed && !sentTo) return (
    <section className="auth">
      <h1 className="auth-h">Check your email</h1>
      <p className="auth-sub">We sent a sign-in link to the address on that account. It works once, for 15 minutes.</p>
    </section>
  );

  if (sentTo) return (
    <section className="auth">
      <h1 className="auth-h" tabIndex={-1} ref={sentHead}>Check your email</h1>
      <p className="auth-sub">We sent a sign-in link to {sentTo}. It works once, for 15 minutes.</p>
      <div className="auth-f">
        <button className="btn wide" type="button" disabled={send.isPending} onClick={() => send.mutate(sentTo, { onSuccess: () => toast("Sent again. Use the newest link") })}>Send it again</button>
      </div>
      <p className="auth-fine"><button className="lnk" type="button" onClick={() => { setBad(false); setSentTo(null); }}>Use another address</button></p>
    </section>
  );

  return (
    <section className="auth">
      <h1 className="auth-h">Sign in to <button className="auth-brand" type="button" onClick={() => nav({ to: "/" })}><Icon n="logo" />nextanalytica</button></h1>
      <p className="auth-sub">{adding ? <>Sign in to add {adding}. This also creates your account.</> : "Welcome. This also creates your account."}</p>
      <div className="auth-lbl"><span>Email</span></div>
      <form className="auth-f" onSubmit={e => { e.preventDefault(); if (okMail(email)) send.mutate(email.trim()); }}>
        <input type="email" placeholder="you@company.com" autoComplete="email" autoFocus value={email} onChange={e => { setBad(false); setEmail(e.target.value); }} aria-label="Email" aria-invalid={bad || undefined} />
        <button className="btn dark wide" disabled={!okMail(email) || send.isPending}>Continue</button>
      </form>
      {ids.length > 0 && <>
        <div className="auth-or"><span>or continue with</span></div>
        <div className="auth-ids">{IDS.filter(([k]) => ids.includes(k)).map(([k, nm, d]) => (
          <button key={k} type="button" className={`auth-id${last === k ? " last" : ""}`} data-tip={nm} aria-label={`Continue with ${nm}${last === k ? ", last used" : ""}`} onClick={() => withProvider(k)}>
            {last === k && <span className="auth-last">Last used</span>}<img src={`https://www.google.com/s2/favicons?domain=${d}&sz=128`} alt="" />
          </button>))}</div>
      </>}
      <button className="auth-join" type="button" aria-expanded={join} onClick={() => setJoin(!join)}>Trying to join your team?</button>
      {join && <p className="auth-joinbox">You need your invite link. When a teammate adds you in Access, we email you a personal link. Didn’t get one? Check spam, or ask them to send it again from Access.</p>}
    </section>
  );
}
