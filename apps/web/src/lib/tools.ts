/**
 * The Connections window's tools (screens/windows/Connections.tsx), kept pure so they are tested without a page.
 * A tool is one name in one list: what your agent reads from it (a source, `/sources`) and what it can do in it
 * (a connector, `/connectors`). Stripe is both, so it is one tool with both ids.
 */
import { IN_CLOUD } from "@nextanalytica/core/features";
import { CONNECTOR_CATEGORIES, type CatalogConnector } from "@nextanalytica/core/connectors";
import type { SourceItem, Sources } from "./api.ts";
import { syncing } from "./queries.ts";

export interface ConnectedConnector {
  id: string; kind: string; name: string; url: string | null; auth: string | null; status: string; blocked: boolean; error: string | null;
  connectedBy: string; connectedAt: string; tools: { name: string; description: string }[];
}
/** GET `/projects/:id/connectors`. */
export interface ConnectorsList {
  catalogue: (CatalogConnector & { connected: boolean })[];
  /** The cloud's connectors, by name and description, in a build that has no row for them: listed, never connected. */
  cloud?: Pick<CatalogConnector, "id" | "name" | "site" | "category" | "description">[];
  connected: ConnectedConnector[]; policy: "allow_all" | "block_all"; canManage: boolean;
  activity: { connector: string; who: string; action: string; target: string | null; result: string; at: string }[];
}

/** `choose`: the sign-in can read several properties (or none for this site), and the person picks one. */
export type ToolStatus = "connected" | "needs-sign-in" | "syncing" | "choose" | "off";
export interface Tool {
  /** The connector's id when it has one, else the source's kind: the address is `connections/tool:<id>`. */
  id: string; name: string;
  /** Its category's id: a source's (`ads`, `revenue`…), else the connector's (`biz`, `dev`…), or `own`. */
  kind: string;
  /** The vendor's site, for its logo. */
  site?: string;
  source?: string; connector?: string;
  status: ToolStatus;
  /** What your agent reads from it: only once the source can be connected (or is). */
  reads?: string;
  /** What your agent can do in it: the connector's description, or the address of one added by hand. */
  acts?: string;
  /** Only in a build without it: the tool is the cloud's, and this is the line on what it gives. */
  cloud?: string;
}

/** The catalogue's real ids (core sources: gads, meta, shopify; core connectors: hubspot). */
export const POPULAR = ["gads", "meta", "hubspot", "shopify"];

/** A source and a connector with different names that are the same tool: source kind → connector id. */
const SAME: Record<string, string> = { "hubspot-crm": "hubspot" };

const statusOf = (c: SourceItem["connected"] | undefined, row: ConnectedConnector | undefined): ToolStatus => {
  const linked = !!row && row.status !== "disconnected";
  if (c?.status === "error" || row?.status === "error") return "needs-sign-in";
  if (c?.status === "choose") return "choose";
  if (c && syncing(c)) return "syncing";
  return c || linked ? "connected" : "off";
};

/** The project's row for a connector: the live one, else the last one disconnected. */
export const connectorRow = (c: ConnectorsList | undefined, kind: string) =>
  c?.connected.find(r => r.kind === kind && r.status !== "disconnected") ?? c?.connected.find(r => r.kind === kind);

/** What the project page's "Connect sources" card offers: what this build connects. Only a build without the cloud's rows sees `cloud` on a source, so the cloud (and the time before the list arrives) gets the cloud's card. */
export function sourcesCard(sources: Sources | undefined): { todo: string; sites: string[] } {
  return sources?.sources.some(x => x.cloud)
    ? { todo: "Search Console, Analytics, Bing", sites: ["search.google.com", "analytics.google.com", "bing.com"] }
    : { todo: "Ads, Search Console, Stripe", sites: ["ads.google.com", "meta.com", "stripe.com", "linkedin.com"] };
}

/** One tool per name, in the catalogues' order: the sources, then the connectors no source shares, then the ones added by hand or stored by a build that offered more. */
export function mergeTools(sources: Sources | undefined, connectors: ConnectorsList | undefined): Tool[] {
  const cat = connectors?.catalogue ?? [], rows = connectors?.connected ?? [];
  const rowOf = (kind: string) => connectorRow(connectors, kind);
  const shared = new Set<string>();
  const out: Tool[] = (sources?.sources ?? []).map(x => {
    const k = cat.find(k => k.id === SAME[x.kind] || k.name === x.name), row = k && rowOf(k.id);
    if (k) shared.add(k.id);
    return {
      id: k?.id ?? x.kind, name: k?.name ?? x.name, kind: x.cat, site: x.site, source: x.kind, connector: k?.id,
      status: statusOf(x.connected, row), reads: x.available || x.connected ? x.desc : undefined, acts: k?.description,
      ...(x.cloud ? { cloud: x.desc } : {}),
    };
  });
  for (const k of cat) if (!shared.has(k.id)) out.push({ id: k.id, name: k.name, kind: k.category, site: k.site, connector: k.id, status: statusOf(undefined, rowOf(k.id)), acts: k.description });
  // A stored row no catalogue row carries (an address added by hand, or a connector this build doesn't offer) still shows, so it can be blocked, disconnected or reconnected.
  for (const r of rows) {
    if (out.some(t => t.connector === r.kind) || (!r.kind.startsWith("own-") && r.status === "disconnected")) continue;
    const t = out.find(t => t.id === r.kind && !t.connector);
    if (t) {
      t.connector = r.kind;
      t.status = statusOf(sources?.sources.find(x => x.kind === t.source)?.connected, rowOf(r.kind));
      t.acts ??= r.url ?? undefined;
    } else out.push({ id: r.kind, name: r.name, kind: "own", connector: r.kind, status: statusOf(undefined, rowOf(r.kind)), acts: r.url ?? undefined });
  }
  // the cloud's connectors this build has no row for: named last in their kind, unless a stored row already shows the tool
  for (const c of connectors?.cloud ?? []) if (!out.some(t => t.id === c.id)) out.push({ id: c.id, name: c.name, kind: c.category, site: c.site, status: "off", cloud: c.description });
  return out;
}

/** A tool by its own id, its source's kind or its connector's id (old `src:<kind>` and `conn:<id>` links land here). */
export const findTool = (tools: Tool[], id: string) => tools.find(t => t.id === id) ?? tools.find(t => t.source === id || t.connector === id);

/** The value on a tool's row: what needs you in orange; Connected only outside the Connected list, which says it already; Cloud on one this build doesn't connect. */
export function toolValue(t: Tool, inConnected: boolean): { text: string; tone?: "stop" } {
  if (t.status === "needs-sign-in") return { text: "Needs sign-in", tone: "stop" };
  if (t.status === "choose") return { text: "Choose one", tone: "stop" };
  if (t.status === "syncing") return { text: "Syncing" };
  return { text: t.status === "connected" && !inConnected ? "Connected" : t.status === "off" && t.cloud ? "Cloud" : "" };
}

/** Search by name; nothing typed finds nothing (the window then shows Connected and Popular). */
export function searchTools(tools: Tool[], q: string): Tool[] {
  const needle = q.trim().toLowerCase();
  return needle ? tools.filter(t => t.name.toLowerCase().includes(needle)) : [];
}

/** All tools by kind: the source categories, then the connector ones, then Your own; a kind with no tool is left out. */
export function toolGroups(tools: Tool[], sources: Sources | undefined): [string, Tool[]][] {
  const kinds: [string, string][] = [...(sources?.categories ?? []).map(c => [c.id, c.name] as [string, string]), ...CONNECTOR_CATEGORIES, ["own", "Your own"]];
  return kinds.map(([id, name]): [string, Tool[]] => [name, tools.filter(t => t.kind === id)]).filter(([, l]) => l.length > 0);
}

/** The Settings row's line: the tools connected, or None yet. */
export function connectionsLine(tools: Tool[] | undefined): string {
  if (!tools) return "";
  const on = tools.filter(t => t.status !== "off").map(t => t.name);
  return on.length > 2 ? `${on.slice(0, 2).join(", ")} and ${on.length - 2} more` : on.join(", ") || "None yet";
}

/** "Nov 24", and "Mar 2, 2025" when it isn't this year. */
export function shortDay(iso: string, now = new Date()): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC", ...(d.getUTCFullYear() === now.getUTCFullYear() ? {} : { year: "numeric" }) });
}

/** When a source last brought data: "Last synced 2 minutes ago"; a week or older reads as the day. */
export function lastSynced(iso: string | null, now = new Date()): string {
  if (!iso) return "Not synced yet";
  const m = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  const n = (x: number, unit: string) => `Last synced ${x} ${unit}${x === 1 ? "" : "s"} ago`;
  return m < 1 ? "Last synced just now" : m < 60 ? n(m, "minute") : h < 24 ? n(h, "hour") : d < 7 ? n(d, "day") : `Last synced on ${shortDay(iso, now)}`;
}

const period = (s: string) => /[.!?]$/.test(s) ? s : `${s}.`;

/**
 * The top of a tool's page once something is connected: whose account, when it last synced, who connected it, and
 * for a tool that is both (Stripe) what it doesn't do yet. A source waiting for a choice reads nothing: Choose one.
 */
export function summaryOf(t: Tool, sc: SourceItem["connected"] | null, row: ConnectedConnector | undefined, now = new Date()): { title: string; sub: string; tone?: "stop" } {
  if (sc?.status === "choose") return { title: "Choose one", sub: "Pick which one this project reads, below.", tone: "stop" };
  const linked = !!row && row.status !== "disconnected";
  const sub = [
    sc ? (syncing(sc) ? "Syncing now, about a minute." : `${lastSynced(sc.lastSync, now)}.`) : "",
    linked ? `${row!.connectedBy} connected it on ${shortDay(row!.connectedAt, now)}.` : "",
    t.source && t.connector && !sc && linked ? "Your agent doesn’t read its numbers yet." : "",
    t.source && t.connector && sc && !linked ? "Your agent can’t act in it yet." : "",
  ].filter(Boolean).join(" ");
  const title = sc?.account ? `Connected as ${sc.account.replace(/\.$/, "")}` : t.source && t.connector && !sc ? "Connected to act" : "Connected";
  return { title, sub };
}

/** The Reads block: what it reads, and the history once connected; before the source is connected, after you connect. */
export function readsLine(t: Tool, connected: boolean, history?: string): string {
  const reads = t.reads ?? "";
  if (!connected) return `After you connect, your agent reads it. ${reads}`.trim();
  return history ? `${period(reads)} ${period(history)}` : reads;
}

/** The Can act block: how many actions once connected; before that, after you connect (never a raw address). */
export function actsLine(t: Tool, linked: boolean, actions: number): string {
  if (linked) return actions ? `${actions} ${actions === 1 ? "action" : "actions"}, when someone asks.` : "Its actions show up here after its first sign-in.";
  return t.kind === "own" ? "After you connect, you choose whether agents may act in it." : `After you connect, you choose. ${t.acts ?? ""}`.trim();
}

/** An MCP tool's name in words: `create_coupon`, `createCoupon` and `create-coupon` are "Create coupon". */
export function actionName(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The skills that are on and need this tool: "an ad account" is any ad account; anything else names the tool. */
export function usedBy<S extends { needs: string | null; on: boolean }>(t: Tool, skills: S[]): S[] {
  return skills.filter(s => s.on && !!s.needs && (s.needs === "an ad account" ? t.kind === "ads" : t.name.toLowerCase().includes(s.needs.toLowerCase())));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/**
 * GA4 and Search Console past days: "Importing, back to Mar 2023", "From 2021-03-14". A stopped import is tried again
 * a day later; a second connection of the kind in the project imports none (the worker's history.ts says why).
 */
export const historyText = (h: NonNullable<NonNullable<SourceItem["connected"]>["history"]>) => {
  const back = h.reached ? `back to ${MONTHS[Number(h.reached.slice(5, 7)) - 1]} ${h.reached.slice(0, 4)}` : "";
  if (h.status === "done") return h.reached ? `From ${h.reached}` : "Imported";
  if (h.status === "failed") return `Stopped after errors${back ? `, ${back}` : ""}. We try again a day later.`;
  if (h.status === "skipped") return "Not imported: another account connected to this project imports it. To import this one's, disconnect the other.";
  return h.status === "running" || h.reached ? `Importing${back ? `, ${back}` : ""}` : "Waiting to start";
};

/** What a source that can't be connected in this build says: where it is available when it is the cloud's, else that it isn't open. */
export const closedNote = (x?: { cloud?: boolean }): string => x?.cloud ? IN_CLOUD : "Not open yet.";

/** Whether a tool's page says so: its source isn't open and it has no Connect button, or its source is the cloud's (the button then connects the connector). */
export const closedNoteShown = (srcOpen: boolean, hasButton: boolean, x?: { cloud?: boolean }): boolean => !srcOpen && (!hasButton || !!x?.cloud);

/**
 * What a member who can't connect reads on a tool's page. A source of the cloud's (marked only in a build without its
 * code) can't be connected by anyone there, so the member reads where it is, and who connects only when a connector is
 * left to connect.
 */
export const memberNotes = (x: { cloud?: boolean } | undefined, connectorOpen: boolean): string[] => {
  const admins = "The project’s owners and admins connect tools.";
  return x?.cloud ? [...(connectorOpen ? [admins] : []), IN_CLOUD] : [admins];
};
