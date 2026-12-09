/**
 * The sources' pages: one per source open in production or in its vendor's review (contents/docs/sources/<kind>.mdx,
 * with a head generated from the catalogue in packages/core/src/sources.ts) and Reference > Sources (one table).
 */
import { IN_CLOUD } from "@nextanalytica/core/features";
import { SOURCE_CATEGORIES, sourceByKind, sourceReads, type CatalogSource } from "@nextanalytica/core/sources";
import { CLOUD_NOTE, isCloudSource } from "./cloud.ts";
import { NEWEST, pathOf, type DocPage } from "../content.ts";

/**
 * The sources with a page: the ones open in production, in the order Learn > Sources lists them, then the ones in their
 * vendor's review (their page says they aren't open yet).
 */
import { OPEN_SOURCES, REVIEW_SOURCES } from "../../lib/site.ts";
export const DOC_SOURCES = [...OPEN_SOURCES, ...REVIEW_SOURCES];

/** Who reviews a source's access before it opens. */
const REVIEWER: Record<string, string> = { gads: "Google", meta: "Meta" };

function connects(x: CatalogSource): string[] {
  const lines = connectLines(x);
  return isCloudSource(x.kind) ? [...lines, "", CLOUD_NOTE] : lines;
}

function connectLines(x: CatalogSource): string[] {
  const where = `**Connections** > **${x.name}**`;
  const review = REVIEW_SOURCES.includes(x.kind)
    ? ["", `> **Note:** ${x.name} isn't open in nextanalytica yet: it opens once ${REVIEWER[x.kind] ?? "the vendor"} approves our access. Until then, **Connections** shows it as **Not open yet**.`] : [];
  if (x.signIn === "google") return [`Open ${where} in your project and click **Connect ${x.name}**. You sign in with the Google account that can see the ${x.cat === "ads" ? "ad accounts" : "property"}; we ask for read-only access.`, ...review];
  if (x.signIn === "facebook") return [`Open ${where} in your project and click **Connect ${x.name}**. You sign in with Facebook and choose the ad accounts to share; we ask only for \`ads_read\`, read-only access to their reports.`, ...review];
  const fields = x.keyFields ?? [], key = x.keyLabel ?? "API key";
  return [
    fields.length
      ? `Open ${where} in your project, fill in ${fields.map(f => `**${f.label}**${f.optional ? " (only if needed)" : ""}`).join(" and ")}, paste your ${key}, and click **Connect**.`
      : `Open ${where} in your project, paste your ${key}, and click **Connect**.`,
    "",
    ...(x.keyHelp && !x.keyLabel ? [`To find the key: ${x.keyHelp.replace(/^In /, "in ")}`, ""] : []),
    `We check the ${key} with the vendor at once. It is kept encrypted for this project, never shown again, and deleted when you disconnect.`,
    ...review,
  ];
}

/** A source's hand-written page (contents/docs/sources/<kind>.mdx) with its generated head: what it reads and how it connects. */
export function withSourceHead(p: DocPage): DocPage {
  const kind = p.slug.replace(/^sources\//, ""), x = DOC_SOURCES.includes(kind) ? sourceByKind(kind) : undefined;
  if (!p.slug.startsWith("sources/") || !x) return p;
  return { ...p, title: x.name, body: ["## What we read", "", ...sourceReads(x).map(r => `- ${r}`), "", "## How it connects", "", ...connects(x), "", p.body.trim(), ""].join("\n") };
}

export function sourcesRefPage(): DocPage {
  const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
  const how = (x: CatalogSource) => (x.signIn === "google" ? "Google sign-in" : x.signIn === "facebook" ? "Meta sign-in"
    : x.keyLabel ? (x.keyFields?.length ? `${x.keyFields.map(f => f.label).join(", ")} and ${x.keyLabel}` : cap(x.keyLabel)) : x.keyFields?.length ? "Address and API key" : "API key");
  const link = (k: string) => `[${sourceByKind(k)!.name}](/docs/sources/${k})`;
  const body = ["Every source you can connect today, what it reads and how it connects. Each name opens its page.", "",
    "| Source | Category | Connects with | Reads | Available in |", "| --- | --- | --- | --- | --- |",
    ...OPEN_SOURCES.map(k => { const x = sourceByKind(k)!; return `| ${link(k)} | ${SOURCE_CATEGORIES.find(c => c.id === x.cat)?.name ?? x.cat} | ${how(x)} | ${sourceReads(x)[0]} | ${isCloudSource(k) ? "Cloud" : ""} |`; }), "",
    `**Cloud** in the last column: ${IN_CLOUD}`, "",
    `In review: ${REVIEW_SOURCES.map(link).join(" and ")}. Each opens the day its vendor approves our access.`, "",
    "> **Note:** More sources are listed in the app as not open yet. They join this table the day they open."].join("\n");
  return { slug: "reference/sources", path: pathOf("reference/sources"), md: `${pathOf("reference/sources")}.md`, title: "Sources", seoTitle: "Analytics sources reference | nextanalytica", updated: NEWEST,
    description: "Every source you can connect to nextanalytica today, from Google Search Console to Odoo: what each one reads and how it connects.", body };
}
