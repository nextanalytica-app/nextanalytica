/** The Connections window's tools (lib/tools.ts): sources and connectors as one list, and the words on a tool's row. */
import { describe, expect, it } from "vitest";
import type { SourceItem, Sources } from "../src/lib/api.ts";
import {
  actionName, actsLine, closedNote, closedNoteShown, connectionsLine, memberNotes, findTool, lastSynced, mergeTools, POPULAR, readsLine, searchTools, sourcesCard, shortDay, summaryOf, toolGroups, toolValue, usedBy,
  type ConnectorsList, type Tool,
} from "../src/lib/tools.ts";

const NOW = new Date("2026-11-27T12:00:00Z");

const src = (kind: string, name: string, more: Partial<SourceItem> = {}): SourceItem => ({
  kind, name, cat: "revenue", desc: `${name} numbers.`, site: `${kind}.com`, signIn: "other", reads: [], available: true, keyHelp: null, keyFields: [], connected: null, ...more,
});
const on = (more: Partial<NonNullable<SourceItem["connected"]>> = {}): SourceItem["connected"] => ({
  sourceId: "s1", account: "Acme Inc.", status: "connected", lastSync: "2026-11-27T11:58:00Z", error: null, choice: null, candidates: [], history: null, ...more,
});
const sources = (list: SourceItem[]): Sources => ({
  canConnect: true, recommended: [], sources: list,
  categories: [{ id: "ads", name: "Ad accounts" }, { id: "revenue", name: "Revenue & CRM" }, { id: "search", name: "Search analytics" }],
});
const row = (kind: string, more: Partial<ConnectorsList["connected"][number]> = {}): ConnectorsList["connected"][number] => ({
  id: `row-${kind}`, kind, name: kind, url: null, auth: "oauth", status: "connected", blocked: false, error: null, connectedBy: "Olena", connectedAt: "2026-11-20T10:00:00Z", tools: [], ...more,
});
const connectors = (connected: ConnectorsList["connected"] = []): ConnectorsList => ({
  catalogue: [
    { id: "stripe", name: "Stripe", site: "stripe.com", category: "biz", description: "Stripe tools.", url: "https://mcp.stripe.com", auth: "oauth", connected: false },
    { id: "hubspot", name: "HubSpot", site: "hubspot.com", category: "biz", description: "HubSpot tools.", auth: "oauth", connected: false },
    { id: "linear", name: "Linear", site: "linear.app", category: "prod", description: "Linear tools.", url: "https://mcp.linear.app/mcp", auth: "oauth", connected: false },
  ],
  connected, policy: "allow_all", canManage: true, activity: [],
});

describe("mergeTools", () => {
  it("both lists not loaded: no tools", () => expect(mergeTools(undefined, undefined)).toEqual([]));

  it("a source-only tool, a connector-only tool, and Stripe with both as one", () => {
    const t = mergeTools(sources([src("gsc", "Google Search Console", { cat: "search" }), src("stripe", "Stripe")]), connectors());
    expect(t.map(x => x.id)).toEqual(["gsc", "stripe", "hubspot", "linear"]);
    expect(t[0]).toMatchObject({ id: "gsc", name: "Google Search Console", kind: "search", source: "gsc", status: "off", reads: "Google Search Console numbers." });
    expect(t[0]!.connector).toBeUndefined();
    expect(t[0]!.acts).toBeUndefined();
    expect(t[1]).toMatchObject({ id: "stripe", name: "Stripe", source: "stripe", connector: "stripe", reads: "Stripe numbers.", acts: "Stripe tools.", site: "stripe.com" });
    expect(t[3]).toMatchObject({ id: "linear", kind: "prod", connector: "linear", acts: "Linear tools." });
    expect(t[3]!.source).toBeUndefined();
  });

  it("the cloud's, in a build without it: a source carries its line, and the connectors the list names apart are tools that connect nothing", () => {
    const cloud = [{ id: "klaviyo", name: "Klaviyo", site: "klaviyo.com", category: "biz" as const, description: "Read Klaviyo campaigns." }];
    const t = mergeTools(sources([src("gsc", "Google Search Console", { cat: "search" }), src("gads", "Google Ads", { cat: "ads", available: false, cloud: true })]), { ...connectors(), cloud });
    expect(t.find(x => x.id === "gsc")).not.toHaveProperty("cloud");
    expect(t.find(x => x.id === "gads")).toMatchObject({ status: "off", cloud: "Google Ads numbers." });
    expect(t.at(-1)).toEqual({ id: "klaviyo", name: "Klaviyo", kind: "biz", site: "klaviyo.com", status: "off", cloud: "Read Klaviyo campaigns." });
    // a row stored by a build that had it still shows as its own tool, once
    const kept = mergeTools(sources([]), { ...connectors([row("klaviyo", { name: "Klaviyo" })]), cloud });
    expect(kept.filter(x => x.id === "klaviyo")).toEqual([expect.objectContaining({ connector: "klaviyo", status: "connected" })]);
    // the cloud's own list names none apart, and no tool there is marked
    expect(mergeTools(sources([src("gads", "Google Ads", { cat: "ads" })]), connectors()).some(x => "cloud" in x)).toBe(false);
  });

  it("HubSpot CRM, the source, and HubSpot, the connector, are one tool", () => {
    const t = mergeTools(sources([src("hubspot-crm", "HubSpot CRM")]), connectors());
    expect(t.filter(x => /hubspot/i.test(x.name))).toEqual([expect.objectContaining({ id: "hubspot", name: "HubSpot", source: "hubspot-crm", connector: "hubspot" })]);
  });

  it("a source not open yet gives nothing to read until it is connected", () => {
    const t = mergeTools(sources([src("linear", "Linear", { available: false })]), connectors());
    expect(t.find(x => x.id === "linear")).toMatchObject({ source: "linear", connector: "linear" });
    expect(t.find(x => x.id === "linear")!.reads).toBeUndefined();
  });

  it("connected on either side", () => {
    expect(mergeTools(sources([src("stripe", "Stripe", { connected: on() })]), connectors())[0]!.status).toBe("connected");
    expect(mergeTools(sources([src("stripe", "Stripe")]), connectors([row("stripe")]))[0]!.status).toBe("connected");
    expect(mergeTools(sources([src("stripe", "Stripe")]), connectors([row("stripe", { status: "disconnected" })]))[0]!.status).toBe("off");
  });

  it("an error on either side needs a sign-in", () => {
    expect(mergeTools(sources([src("stripe", "Stripe", { connected: on({ status: "error", error: "Sign in again" }) })]), connectors([row("stripe")]))[0]!.status).toBe("needs-sign-in");
    expect(mergeTools(sources([src("stripe", "Stripe", { connected: on() })]), connectors([row("stripe", { status: "error" })]))[0]!.status).toBe("needs-sign-in");
  });

  it("a source whose first sync hasn't finished is syncing; one with several properties asks to choose", () => {
    expect(mergeTools(sources([src("gsc", "GSC", { connected: on({ lastSync: null }) })]), undefined)[0]!.status).toBe("syncing");
    expect(mergeTools(sources([src("gsc", "GSC", { connected: on({ status: "choose" }) })]), undefined)[0]!.status).toBe("choose");
  });

  it("a tool connected by its address comes last, under Your own", () => {
    const t = mergeTools(undefined, connectors([row("own-abc", { name: "Acme MCP", url: "https://mcp.acme.test" })]));
    expect(t.at(-1)).toMatchObject({ id: "own-abc", name: "Acme MCP", kind: "own", connector: "own-abc", acts: "https://mcp.acme.test", status: "connected" });
  });

  it("a stored connector this build's catalogue lacks is still a tool, under Your own", () => {
    const t = mergeTools(undefined, connectors([row("klaviyo", { name: "Klaviyo" })]));
    expect(t.filter(x => x.id === "klaviyo")).toEqual([expect.objectContaining({ id: "klaviyo", name: "Klaviyo", kind: "own", connector: "klaviyo", status: "connected" })]);
  });

  it("a stored connector whose source is a tool already takes that tool, once", () => {
    const t = mergeTools(sources([src("gorgias", "Gorgias", { available: false })]), connectors([row("gorgias", { name: "Gorgias", status: "error" })]));
    expect(t.filter(x => x.id === "gorgias")).toEqual([expect.objectContaining({ id: "gorgias", source: "gorgias", connector: "gorgias", status: "needs-sign-in" })]);
  });

  it("a stored connector the catalogue has stays one tool", () => {
    const t = mergeTools(undefined, connectors([row("linear", { name: "Linear" })]));
    expect(t.filter(x => x.id === "linear")).toHaveLength(1);
    expect(t.find(x => x.id === "linear")).toMatchObject({ kind: "prod", connector: "linear", status: "connected" });
  });
});

describe("findTool", () => {
  const t = mergeTools(sources([src("hubspot-crm", "HubSpot CRM"), src("gads", "Google Ads", { cat: "ads" })]), connectors());
  it("by its id, its source kind or its connector id", () => {
    expect(findTool(t, "hubspot")?.id).toBe("hubspot");
    expect(findTool(t, "hubspot-crm")?.id).toBe("hubspot");
    expect(findTool(t, "gads")?.id).toBe("gads");
    expect(findTool(t, "nope")).toBeUndefined();
  });
  it("the popular ones are the catalogue's real ids", () => {
    const all = mergeTools(sources([src("gads", "Google Ads"), src("meta", "Meta Ads"), src("hubspot-crm", "HubSpot CRM"), src("shopify", "Shopify")]), connectors());
    expect(POPULAR.map(id => findTool(all, id)?.name)).toEqual(["Google Ads", "Meta Ads", "HubSpot", "Shopify"]);
  });
});

describe("toolValue", () => {
  const t = (status: Tool["status"]): Tool => ({ id: "x", name: "X", kind: "biz", status });
  it("needs a sign-in: orange, in and out of Connected", () => {
    expect(toolValue(t("needs-sign-in"), false)).toEqual({ text: "Needs sign-in", tone: "stop" });
    expect(toolValue(t("needs-sign-in"), true)).toEqual({ text: "Needs sign-in", tone: "stop" });
  });
  it("connected says so only outside the Connected list", () => {
    expect(toolValue(t("connected"), false)).toEqual({ text: "Connected" });
    expect(toolValue(t("connected"), true)).toEqual({ text: "" });
  });
  it("syncing, choose one, off", () => {
    expect(toolValue(t("syncing"), true)).toEqual({ text: "Syncing" });
    expect(toolValue(t("choose"), true)).toEqual({ text: "Choose one", tone: "stop" });
    expect(toolValue(t("off"), false)).toEqual({ text: "" });
  });
  it("the cloud's, in a build without it: Cloud until something is connected", () => {
    expect(toolValue({ ...t("off"), cloud: "Reads tickets." }, false)).toEqual({ text: "Cloud" });
    expect(toolValue({ ...t("connected"), cloud: "Reads tickets." }, false)).toEqual({ text: "Connected" });
  });
});

describe("searchTools", () => {
  const t = mergeTools(sources([src("gads", "Google Ads"), src("gsc", "Google Search Console")]), connectors());
  it("by name, any case; nothing typed is nothing found", () => {
    expect(searchTools(t, "  google s").map(x => x.id)).toEqual(["gsc"]);
    expect(searchTools(t, "zzz")).toEqual([]);
    expect(searchTools(t, " ")).toEqual([]);
  });
});

describe("toolGroups", () => {
  it("All tools by kind, in the catalogues' order, empty kinds left out", () => {
    const t = mergeTools(sources([src("gads", "Google Ads", { cat: "ads" }), src("stripe", "Stripe")]), connectors([row("own-a", { name: "Mine" })]));
    expect(toolGroups(t, sources([])).map(([n, l]) => [n, l.map(x => x.id)])).toEqual([
      ["Ad accounts", ["gads"]], ["Revenue & CRM", ["stripe"]], ["Business operations", ["hubspot"]], ["Productivity & collaboration", ["linear"]], ["Your own", ["own-a"]],
    ]);
  });
});

describe("connectionsLine", () => {
  const t = (names: string[]): Tool[] => names.map(n => ({ id: n, name: n, kind: "biz", status: "connected" }));
  it("none, a few, and more", () => {
    expect(connectionsLine(undefined)).toBe("");
    expect(connectionsLine([{ id: "a", name: "A", kind: "biz", status: "off" }])).toBe("None yet");
    expect(connectionsLine(t(["Stripe", "Linear"]))).toBe("Stripe, Linear");
    expect(connectionsLine(t(["Stripe", "Linear", "Sentry", "Wix"]))).toBe("Stripe, Linear and 2 more");
  });
});

describe("lastSynced and shortDay", () => {
  it("how long ago, in words", () => {
    expect(lastSynced(null, NOW)).toBe("Not synced yet");
    expect(lastSynced("2026-11-27T11:59:40Z", NOW)).toBe("Last synced just now");
    expect(lastSynced("2026-11-27T11:58:00Z", NOW)).toBe("Last synced 2 minutes ago");
    expect(lastSynced("2026-11-27T11:00:00Z", NOW)).toBe("Last synced 1 hour ago");
    expect(lastSynced("2026-11-25T12:00:00Z", NOW)).toBe("Last synced 2 days ago");
    expect(lastSynced("2026-11-02T12:00:00Z", NOW)).toBe("Last synced on Nov 2");
  });
  it("Nov 24, with the year when it isn't this one", () => {
    expect(shortDay("2026-11-24T12:00:00Z", NOW)).toBe("Nov 24");
    expect(shortDay("2025-03-02T12:00:00Z", NOW)).toBe("Mar 2, 2025");
  });
});

describe("actionName", () => {
  it("an MCP tool's name in words", () => {
    expect(actionName("create_coupon")).toBe("Create coupon");
    expect(actionName("listPayments")).toBe("List payments");
    expect(actionName("search-issues")).toBe("Search issues");
  });
});

describe("usedBy", () => {
  const skills = [
    { id: "1", name: "Wasted ad spend", needs: "an ad account", on: true },
    { id: "2", name: "Search titles", needs: "Search Console", on: true },
    { id: "3", name: "Weekly check-up", needs: null, on: true },
    { id: "4", name: "Off one", needs: "an ad account", on: false },
  ];
  const t = mergeTools(sources([src("gads", "Google Ads", { cat: "ads" }), src("gsc", "Google Search Console", { cat: "search" })]), undefined);
  it("the skills that are on and need it", () => {
    expect(usedBy(t[0]!, skills).map(s => s.name)).toEqual(["Wasted ad spend"]);
    expect(usedBy(t[1]!, skills).map(s => s.name)).toEqual(["Search titles"]);
  });
});

describe("summaryOf: what the top of a tool's page says, and no more than is true", () => {
  const stripe: Tool = { id: "stripe", name: "Stripe", kind: "revenue", source: "stripe", connector: "stripe", status: "connected", reads: "Payments.", acts: "Stripe tools." };
  const gsc: Tool = { id: "gsc", name: "Google Search Console", kind: "search", source: "gsc", status: "connected", reads: "Queries." };
  const linear: Tool = { id: "linear", name: "Linear", kind: "prod", connector: "linear", status: "connected", acts: "Linear tools." };
  const sc = on()!, conn = row("stripe");
  it("both sides connected", () => expect(summaryOf(stripe, sc, conn, NOW)).toEqual({
    title: "Connected as Acme Inc", sub: "Last synced 2 minutes ago. Olena connected it on Nov 20." }));
  it("a source alone", () => expect(summaryOf(gsc, sc, undefined, NOW)).toEqual({ title: "Connected as Acme Inc", sub: "Last synced 2 minutes ago." }));
  it("a connector alone", () => expect(summaryOf(linear, null, row("linear"), NOW)).toEqual({ title: "Connected", sub: "Olena connected it on Nov 20." }));
  it("Stripe connected only to act: it doesn't read yet", () => expect(summaryOf(stripe, null, conn, NOW)).toEqual({
    title: "Connected to act", sub: "Olena connected it on Nov 20. Your agent doesn’t read its numbers yet." }));
  it("Stripe connected only to read: it can't act yet", () => expect(summaryOf(stripe, sc, undefined, NOW)).toEqual({
    title: "Connected as Acme Inc", sub: "Last synced 2 minutes ago. Your agent can’t act in it yet." }));
  it("waiting for a choice reads nothing: Choose one, in orange", () =>
    expect(summaryOf(gsc, on({ status: "choose", lastSync: null }), undefined, NOW)).toEqual({ title: "Choose one", sub: "Pick which one this project reads, below.", tone: "stop" }));
  it("syncing", () => expect(summaryOf(gsc, on({ account: null, lastSync: null }), undefined, NOW)).toEqual({ title: "Connected", sub: "Syncing now, about a minute." }));
});

describe("readsLine and actsLine", () => {
  const t: Tool = { id: "stripe", name: "Stripe", kind: "revenue", source: "stripe", connector: "stripe", status: "connected", reads: "Payments, tied to the visit.", acts: "Manage Stripe payments." };
  it("reads: as it is once connected, with its history; before that, after you connect", () => {
    expect(readsLine(t, true)).toBe("Payments, tied to the visit.");
    expect(readsLine(t, true, "From 2021-03-14")).toBe("Payments, tied to the visit. From 2021-03-14.");
    expect(readsLine(t, false)).toBe("After you connect, your agent reads it. Payments, tied to the visit.");
  });
  it("acts: the count once connected; before that, after you connect", () => {
    expect(actsLine(t, true, 3)).toBe("3 actions, when someone asks.");
    expect(actsLine(t, true, 1)).toBe("1 action, when someone asks.");
    expect(actsLine(t, true, 0)).toBe("Its actions show up here after its first sign-in.");
    expect(actsLine(t, false, 0)).toBe("After you connect, you choose. Manage Stripe payments.");
  });
  it("a tool added by its address: no raw address in the sentence", () =>
    expect(actsLine({ id: "own-a", name: "Acme", kind: "own", connector: "own-a", status: "off", acts: "https://mcp.acme.test" }, false, 0))
      .toBe("After you connect, you choose whether agents may act in it."));
});

describe("closedNote: what a source that can't be connected here says", () => {
  it("the cloud's: where it is available; anything else: not open yet", () => {
    expect(closedNote({ cloud: true })).toBe("Available in nextanalytica Cloud.");
    expect(closedNote({})).toBe("Not open yet.");
    expect(closedNote(undefined)).toBe("Not open yet.");
  });

  it("closedNoteShown: a source that isn't open says it when no button shows, or when it is the cloud's", () => {
    expect(closedNoteShown(false, false, undefined)).toBe(true);
    expect(closedNoteShown(false, true, undefined)).toBe(false);
    expect(closedNoteShown(false, true, { cloud: true })).toBe(true);
    expect(closedNoteShown(false, false, { cloud: true })).toBe(true);
    expect(closedNoteShown(true, false, { cloud: true })).toBe(false);
    expect(closedNoteShown(true, false, undefined)).toBe(false);
  });

  it("memberNotes: a member who can't connect reads who can, and where a source of the cloud's is", () => {
    const admins = "The project’s owners and admins connect tools.";
    expect(memberNotes(undefined, false)).toEqual([admins]);
    expect(memberNotes({}, true)).toEqual([admins]);
    // only a build without the cloud's code marks a source `cloud`: nobody here can connect it
    expect(memberNotes({ cloud: true }, false)).toEqual(["Available in nextanalytica Cloud."]);
    // its connector (Stripe's own server) is still the admins' to connect
    expect(memberNotes({ cloud: true }, true)).toEqual([admins, "Available in nextanalytica Cloud."]);
  });
});

describe("sourcesCard", () => {
  it("the cloud's card, also before the list arrives", () => {
    const cloud = { todo: "Ads, Search Console, Stripe", sites: ["ads.google.com", "meta.com", "stripe.com", "linkedin.com"] };
    expect(sourcesCard(undefined)).toEqual(cloud);
    expect(sourcesCard(sources([src("gads", "Google Ads", { cat: "ads" }), src("gsc", "Google Search Console")]))).toEqual(cloud);
  });
  it("a build without the cloud's rows offers the sources it can connect", () =>
    expect(sourcesCard(sources([src("gads", "Google Ads", { cat: "ads", cloud: true }), src("gsc", "Google Search Console")])))
      .toEqual({ todo: "Search Console, Analytics, Bing", sites: ["search.google.com", "analytics.google.com", "bing.com"] }));
});
