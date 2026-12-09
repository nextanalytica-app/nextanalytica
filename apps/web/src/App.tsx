/**
 * The shell (E6.1): the header over one narrow column, the screens by route, and the overlays. Signed out, every
 * address shows Sign in and comes back to the same address after the link.
 *
 * Routes: `/` Your projects (signed out: the landing), `/signin`, `/connect` (a CMS plugin's Connect button), `/shopify`
 * (in the cloud: ee/'s page for the Shopify app in Shopify admin, signed with Shopify's session token, never our
 * sign-in), `/changes`, `/security`, `/privacy`, `/terms`, `/projects/:id` a project. Its windows are
 * `?w=site|connections|agent|access…` (lib/windows.ts), which also opens the old addresses (`?w=tracking`, `?w=skills`,
 * `?w=security` …) as them.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { QueryClientProvider, useMutation, useQueryClient } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, useLocation, useNavigate } from "@tanstack/react-router";
import { api, label, type Me, type Project } from "./lib/api.ts";
import { Icon } from "./lib/icons.tsx";
import { onboardMessage, setupMessage } from "./lib/onboard.ts";
import { AGENT_MARKS, MONO_MARKS } from "./lib/marks.ts";
import { useConfig, useInstall, useMe, useProject } from "./lib/queries.ts";
import { qc } from "./lib/client.ts";
import { hostFor, leavesPublic, ourHost, routingConfig, signedOut, signedOutView } from "./lib/hosts.ts";
import { copyLater, Menu, toast, Toast, ToastAnnouncer } from "./ui/kit.tsx";
import { SignIn } from "./screens/SignIn.tsx";
import { Projects } from "./screens/Projects.tsx";
import { Connect } from "./screens/Connect.tsx";
// the project's screens and Admin load on their own: the public landing doesn't carry them
const ProjectPage = lazy(() => import("./screens/Project.tsx").then(m => ({ default: m.ProjectPage })));
import { AddProject } from "./screens/AddProject.tsx";
import { AddSubdomain } from "./screens/windows/site/AddSubdomain.tsx";
import { IdeaStack } from "./screens/Ideas.tsx";
import { ChangesPage, cleanDomain, Landing, LegalPage, PUBLIC_PAGES, type PublicPage } from "./screens/Public.tsx";
import { AiCheckPage } from "./screens/AiCheck.tsx";
const Admin = lazy(() => import("./screens/Admin.tsx").then(m => ({ default: m.Admin })));
import { CHANGES } from "./lib/legal.ts";
import { parseWindow } from "./lib/windows.ts";
import { ee } from "./lib/ee.ts";


const rootRoute = createRootRoute({ component: Root });
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });
const adminRoute = createRoute({ getParentRoute: () => rootRoute, path: "/admin", component: AdminRoute });
const connectRoute = createRoute({ getParentRoute: () => rootRoute, path: "/connect", component: ConnectRoute });
const projectRoute = createRoute({
  getParentRoute: () => rootRoute, path: "/projects/$id", component: ProjectRoute,
  validateSearch: (s: Record<string, unknown>): { w?: string } => { const w = parseWindow(s.w); return w ? { w } : {}; },
});
// the public pages render in Root, signed in or not; these routes only make the addresses known
const publicRoutes = ["signin", ...PUBLIC_PAGES].map(path => createRoute({ getParentRoute: () => rootRoute, path: `/${path}`, component: () => null }));
// pages of ee/'s own render in Root, outside our sign-in; these routes only make the addresses known
const eeRoutes = (ee.pages ?? []).map(x => createRoute({ getParentRoute: () => rootRoute, path: x.path, component: () => null }));
const router = createRouter({ routeTree: rootRoute.addChildren([homeRoute, adminRoute, connectRoute, ...eeRoutes, projectRoute, ...publicRoutes]), defaultNotFoundComponent: () => { location.replace("/"); return null; } });
declare module "@tanstack/react-router" { interface Register { router: typeof router } }

/** The toast announcer sits outside the routes, so one live region lasts across pages. */
export const App = () => <QueryClientProvider client={qc}><RouterProvider router={router} /><ToastAnnouncer /></QueryClientProvider>;

/** The prototype styles pages by classes on body: dark home, no project, the sign-in page. */
function useBodyClass(on: Record<string, boolean>) {
  const key = JSON.stringify(on);
  useLayoutEffect(() => { for (const [c, v] of Object.entries(on)) document.body.classList.toggle(c, v); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Page entrance: each block rises a beat after the one before (motion.css), once per address. */
function useEnter(key: string) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const v = ref.current; if (!v) return;
    let n = v.querySelectorAll(".lead .w").length;
    const blocks = [...v.querySelectorAll<HTMLElement>(":scope > section")].flatMap(s =>
      s.classList.contains("intro") ? [...s.children].map(c => (c.matches(".lead") ? c.lastElementChild : c)).filter(Boolean) as HTMLElement[] : [s]);
    blocks.forEach(b => { b.classList.add("enter"); b.style.setProperty("--n", String(n++)); });
    v.classList.remove("entering"); void v.offsetWidth; v.classList.add("entering");
    const t = setTimeout(() => v.classList.remove("entering"), 2600);
    return () => clearTimeout(t);
  }, [key]);
  return ref;
}

/** A page of ee/'s own (the Shopify app's, inside Shopify admin: Shopify's session token, not our sign-in, whose cookie its frame can't carry). */
function Root() {
  const loc = useLocation();
  const own = (ee.pages ?? []).find(x => x.path === loc.pathname);
  return own ? <Frame view={<own.Page search={loc.searchStr ?? ""} />} /> : <Main />;
}

function Main() {
  const me = useMe();
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => { // the API sends people back here when a link has expired or was used
    const q = new URLSearchParams(loc.searchStr);
    if (q.get("signin") === "expired") toast("That sign-in link has expired or was used. Send a new one.");
    if (q.get("invite") === "expired") toast("That invite has expired or was used. Ask for a new one.");
  }, [loc.searchStr]);
  const page = loc.pathname.slice(1);
  const pubPage = (PUBLIC_PAGES as readonly string[]).includes(page) ? page as PublicPage : null;
  const cfg = useConfig();
  const selfHosted = !!cfg.data?.selfHosted;
  const pub = selfHosted ? null : pubPage; // a self-host has no public site
  const out = signedOut(me, loc.pathname, pub);
  // signed out: the landing at /, Sign in at /signin and at any other address (it comes back there after the link); on a self-host, Sign in everywhere
  const view = signedOutView(loc.pathname, pub, selfHosted);
  const signin = out && view === "signin";
  useBodyClass({ "signed-out": out, "auth-page": signin });
  const signedInAtSignIn = me.data != null && page === "signin";
  useEffect(() => {
    if (!signedInAtSignIn) return;
    const add = cleanDomain(new URLSearchParams(location.search).get("add") ?? ""); // a site typed on the landing goes on to Add a project
    if (add) location.replace(`/?add=${encodeURIComponent(add)}`); else void nav({ to: "/", replace: true });
  }, [signedInAtSignIn, nav]);
  const away = hostFor(routingConfig(cfg.data), me.data, location.origin, loc.pathname, pub);
  useEffect(() => { if (away) location.replace(away + loc.pathname + (loc.searchStr ?? "")); }, [away, loc.pathname, loc.searchStr]);
  // not ours: wait for /api/config, which may say this is a self-host (ours never waits: the landing shows at once)
  const leaving = leavesPublic(selfHosted, pubPage, me.data != null);
  useEffect(() => { if (leaving) void nav({ to: "/", replace: true }); }, [leaving, nav]);
  if (me.isPending || away || leaving || (cfg.isPending && !ourHost(location.hostname))) return <Frame />;
  if (me.isError && !out) return <Frame view={<section className="intro"><p className="lead"><span>Can’t reach nextanalytica</span>{me.error.message}</p></section>} />;
  if (pub) return <Frame enterKey={pub} header={<PublicHeader me={me.data ?? null} />} view={pub === "changes" ? <ChangesPage /> : pub === "tools/ai-visibility-check" ? <AiCheckPage /> : <LegalPage page={pub} />} />;
  if (out) return signin ? <Frame enterKey="signin" header={<PublicHeader me={null} hideSignIn />} view={<SignIn />} />
    : <Frame enterKey="welcome" header={<PublicHeader me={null} />} view={<Landing />} />;
  if (signedInAtSignIn) return <Frame />;
  return <Outlet />;
}

/**
 * The header of the public pages: the wordmark home. Signed out, the version chip and Sign in; signed in, the same
 * header as Your projects, with the account button (the page has no project, like the home).
 */
function PublicHeader({ me, hideSignIn }: { me: Me | null; hideSignIn?: boolean }) {
  const nav = useNavigate();
  const { selfHosted } = useInstall(); // a self-host has no changelog to lead to
  useLayoutEffect(() => {
    if (!me) return;
    document.body.classList.add("no-site");
    return () => document.body.classList.remove("no-site");
  }, [me]);
  return <>
    {/* .pub: the wordmark shows here whatever page was open before (Home's leaving takes its body class away) */}
    <div className="topleft pub"><button className="wordmark" type="button" onClick={() => nav({ to: "/" })}><Icon n="logo" /><span>nextanalytica</span></button>{!me && !selfHosted && <VersionChip />}</div>
    <div className="topmid" />
    <div className="topright">{me ? <Account me={me} /> : !hideSignIn && <button className="share" type="button" onClick={() => nav({ to: "/signin" })}>Open analytics</button>}</div>
  </>;
}

/**
 * The version chip by the wordmark (prototype `startVerChip`): the newest version from Changes, and on the day it
 * shipped it turns to "Updated today" and back. It opens Changes.
 */
function VersionChip() {
  const nav = useNavigate();
  const [version, date] = CHANGES[0]!;
  const today = new Date(date).toDateString() === new Date().toDateString();
  const ref = useRef<HTMLButtonElement>(null);
  const [alt, setAlt] = useState(false);
  useEffect(() => {
    if (!today) return;
    const t = setInterval(() => { if (ref.current?.offsetParent) setAlt(a => !a); }, 3200);
    return () => clearInterval(t);
  }, [today]);
  // the chip's width follows the line it shows, so the change slides. It is measured again whenever that line's size
  // changes: the chip mounts hidden (shown once we know the visitor is signed out) and the font may load late, and a
  // width taken then (0) left only "v0" showing
  useLayoutEffect(() => {
    const el = ref.current, line = el?.querySelector<HTMLElement>(alt ? ".vb" : ".va");
    if (!el || !line) return;
    const fitWidth = () => { if (line.scrollWidth) el.style.width = `${line.scrollWidth + 24}px`; };
    fitWidth();
    const ro = new ResizeObserver(fitWidth);
    ro.observe(line);
    return () => ro.disconnect();
  }, [alt]);
  return <button ref={ref} className={`verchip${alt ? " alt" : ""}`} type="button" onClick={() => nav({ to: "/changes" })}>
    <span className="va">v{version}</span>{today && <span className="vb"><i />Updated today</span>}</button>;
}

/** The screen: header, the column, overlays and the toast. */
/**
 * "scrolled" on the body once the page has moved from its top: the card under the bar
 * (the tag, onboarding, ideas) shows only at the very top and steps away as soon as the page scrolls.
 */
function useScrolled(ref: RefObject<HTMLElement | null>, key: string) {
  useEffect(() => {
    const v = ref.current; if (!v) return;
    const on = () => document.body.classList.toggle("scrolled", v.scrollTop > 1);
    on(); v.addEventListener("scroll", on, { passive: true });
    return () => { v.removeEventListener("scroll", on); document.body.classList.remove("scrolled"); };
  }, [ref, key]);
}

function Frame({ header, view, overlay, enterKey = "" }: { header?: ReactNode; view?: ReactNode; overlay?: ReactNode; enterKey?: string }) {
  const ref = useEnter(enterKey);
  useScrolled(ref, enterKey);
  return (
    <div className="stage"><div className="screen">
      <header className="top">{header ?? <div className="topleft"><span className="wordmark"><Icon n="logo" /><span>nextanalytica</span></span></div>}</header>
      <div className="layout"><main className="card" ref={ref}>{view}</main></div>
      {overlay}
      <DocsLink />
      <Toast />
    </div></div>
  );
}

/** The way to the docs, in the corner of every signed-in screen: quiet until hovered. Hidden signed out. */
function DocsLink() {
  const site = useConfig().data?.site ?? "";
  return <a className="docslink" href={`${site}/docs`}><Icon n="book" /><span>/docs</span><Icon n="arrow" /></a>;
}

function Home() {
  const me = useMe().data as Me;
  const nav = useNavigate();
  const [site] = useState(() => cleanDomain(new URLSearchParams(location.search).get("add") ?? ""));
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (site) setAdding(true); }, [site]); // after the first paint: a window opens onto the screen that is there by then
  useBodyClass({ "no-site": true, "home-dark": true });
  useEffect(() => () => { document.body.classList.remove("no-site", "home-dark"); }, []);
  return <Frame enterKey="home"
    header={<>
      <div className="topleft"><button className="wordmark" type="button" onClick={() => nav({ to: "/" })}><Icon n="logo" /><span>nextanalytica</span></button></div>
      <div className="topmid" />
      <div className="topright"><button className="share addtop" type="button" aria-label="Add a project" onClick={() => setAdding(true)}><Icon n="plus" /><span className="addt">Add a project</span></button><Account me={me} /></div>
    </>}
    view={<Projects me={me} onAdd={() => setAdding(true)} />}
    overlay={adding && <AddProject site={site} onClose={() => setAdding(false)} />} />;
}

/** The account menu: what's new, sign out. */
function Account({ me }: { me: Me }) {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const qc = useQueryClient();
  const out = useMutation({ mutationFn: () => api("/signout", { method: "POST", body: {} }), onSuccess: () => { qc.setQueryData(["me"], null); qc.removeQueries({ predicate: q => q.queryKey[0] !== "me" }); } });
  const who = me.member.name ?? me.member.email;
  const initials = who.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase();
  return <>
    <button className="me" type="button" aria-label="Your account" aria-haspopup="menu" aria-expanded={open} data-menu-toggle onClick={() => setOpen(!open)}><span>{initials}</span></button>
    <Menu open={open} onClose={() => setOpen(false)} className="right acct">
      {me.admin && <button type="button" role="menuitem" onClick={() => { setOpen(false); void nav({ to: "/admin" }); }}><Icon n="db" />Admin</button>}
      <button type="button" role="menuitem" onClick={() => { setOpen(false); void nav({ to: "/changes" }); }}><Icon n="sparkle" />What’s new</button>
      <button type="button" role="menuitem" onClick={() => out.mutate()}><Icon n="signout" />Sign out</button>
    </Menu>
  </>;
}

/** The owner's page: sign-ups and the funnel. Not an admin: home (the API says 404 anyway). */
function AdminRoute() {
  const me = useMe().data as Me;
  const nav = useNavigate();
  useEffect(() => { if (!me.admin) void nav({ to: "/", replace: true }); }, [me.admin, nav]);
  if (!me.admin) return <Frame />;
  return <Frame enterKey="admin" header={<PublicHeader me={me} />} view={<Suspense fallback={null}><Admin /></Suspense>} />;
}

/** Connect a site from a CMS plugin: signed out, Sign in comes back here with the same query. */
function ConnectRoute() {
  const me = useMe().data as Me;
  const loc = useLocation();
  return <Frame enterKey="connect" header={<PublicHeader me={me} />} view={<Connect me={me} search={loc.searchStr ?? ""} />} />;
}

function ProjectRoute() {
  const { id } = projectRoute.useParams();
  const { w } = projectRoute.useSearch();
  const nav = useNavigate();
  const q = useProject(id);
  const [overlay, setOverlay] = useState<null | "subdomain">(null);
  const [menu, setMenu] = useState(false);
  useVerifiedToast(q.data);
  useEffect(() => { if (q.error?.status === 404) { toast("That project isn’t yours, or it was deleted."); void nav({ to: "/", replace: true }); } }, [q.error, nav]);
  const p = q.data;
  if (!p) return <Frame />;
  const admin = p.role !== "member";
  const openWindow = (win?: string) => nav({ to: "/projects/$id", params: { id }, search: win ? { w: win } : {} });
  const pick = (win: "site" | "subdomain") => { setMenu(false); if (win === "subdomain") setOverlay("subdomain"); else void openWindow("site"); };

  return <Frame enterKey={`p:${id}`}
    header={<>
      <div className="topleft"><div className="namepill">
        <button className="mark" type="button" title="All projects" aria-label="All projects" onClick={() => nav({ to: "/" })}><Icon n="logo" /></button>
        <button className="sitepill" type="button" aria-haspopup="menu" aria-expanded={menu} data-menu-toggle onClick={() => setMenu(!menu)}>
          <span>{label(p)}</span>{!p.live && <i className="nvdot" title="Not verified: the tag isn’t on the site yet"><span className="vh">Not verified</span></i>}<Icon n="chev" /></button>
      </div>
      {/* right after its toggle, so Tab goes from the pill into the open menu (it is placed by CSS, not by order) */}
      <Menu open={menu} onClose={() => setMenu(false)}>
        {[...(p.domain ? [{ d: p.domain, ok: !!p.verifiedAt, main: true }] : []), ...p.domains.map(d => ({ d: d.domain, ok: !!d.verifiedAt, main: false }))].map(d => (
          <button key={d.d} type="button" role="menuitem" onClick={() => pick("site")}>{d.d}
            <span className="st">{d.ok ? (d.main ? "main" : "verified") : <span className="tag new">Not verified</span>}</span></button>))}
        <hr />
        <button type="button" role="menuitem" onClick={() => pick("site")}><Icon n="code" />Tag and domains</button>
        {admin && p.domain && <button type="button" role="menuitem" onClick={() => pick("subdomain")}><Icon n="plus" />Add a subdomain</button>}
      </Menu></div>
      <div className="topmid">{!p.live ? (
        // Install with AI: the one setup message (safe to paste again into a connected agent): the agent connects if it
        // isn't yet, then adds the tag. The tag line itself is in Tag and domains, under the site's name.
        <button className="pillcard" type="button" onClick={() => copyLater(setupMessage(label(p)), "Copied. Paste it into your agent.")}>
          <span className="pc-ic dark pc-mark" dangerouslySetInnerHTML={{ __html: MONO_MARKS[0]! }} />
          <span className="pc-tx"><span>Install with AI</span><span>Your agent connects and adds the tag</span></span>
          <span className="pc-go" title="Copy"><Icon n="copy" /></span></button>
      ) : !p.setup.agentConnected ? (
        <button className="pillcard" type="button" onClick={() => copyLater(onboardMessage(label(p), p.setup.agentConnected), "Copied. Paste it into your agent.")}>
          <span className="pc-ic blue"><Icon n="chat" /></span><span className="pc-tx"><span>Install with AI</span><span>Copy one message, then ask it anything</span></span>
          <span className="pc-go"><Icon n="plus" /></span></button>
      ) : <IdeaStack p={p} openWindow={openWindow} />}</div>
      <div className="topright">{p.live && <Onboard domain={label(p)} connected={p.setup.agentConnected} />}<button className="share" type="button" onClick={() => openWindow("access")}>Access</button></div>
    </>}
    view={<Suspense fallback={null}><ProjectPage p={p} window={w} openWindow={openWindow} /></Suspense>}
    overlay={overlay === "subdomain" && p.domain ? <AddSubdomain p={p} domain={p.domain} onClose={() => setOverlay(null)} /> : null} />;
}

/** Says so once when the tag is found while the page is open. */
function useVerifiedToast(p: Project | undefined) {
  const seen = useRef<{ id: string; verified: boolean } | null>(null);
  useEffect(() => {
    if (!p) return;
    const was = seen.current;
    if (was && was.id === p.id && !was.verified && p.verifiedAt) toast(`Tag found. ${label(p)} is verified.`);
    seen.current = { id: p.id, verified: !!p.verifiedAt };
  }, [p]);
}

/** One pill that copies a ready setup message for any agent. */
function Onboard({ domain, connected }: { domain: string; connected: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button className={`agentbtn${done ? " done" : ""}`} type="button" title="Copies a message to paste into your agent"
      onClick={() => { void copyLater(onboardMessage(domain, connected), "Copied. Paste it into your agent."); setDone(true); setTimeout(() => setDone(false), 1800); }}>
      <span className="ag-logos">{AGENT_MARKS.map((m, i) => <i key={i} dangerouslySetInnerHTML={{ __html: m }} />)}</span>
      <span className="ag-t">{done ? "Copied" : "Install with AI"}</span><span className="ag-c"><Icon n={done ? "check" : "copy"} /></span>
    </button>
  );
}
