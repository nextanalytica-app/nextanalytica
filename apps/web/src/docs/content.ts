/**
 * The docs' pages: MDX files under `contents/docs/` at the repo's root, one folder per
 * section with an `index.mdx` for its overview, and reusable parts in `_snippets/` folders. A page's address is its
 * path: `contents/docs/model-context-protocol/codex.mdx` is `/docs/model-context-protocol/codex`, an `index.mdx` is its
 * folder. Which pages the sidebar shows, and in what order, is `src/navs/index.ts`.
 *
 * Front matter: `title` and `description` (required), `sidebarTitle` and `showTitle` (optional; the sidebar's
 * names come from the nav). A page imports a snippet with `import Name from "./_snippets/file.mdx"` and places it with
 * `<Name />`; the snippet's text takes that place, in the HTML and in the `.md` copy alike. Only markdown is rendered:
 * no other components.
 */
/** The public site's address (the same as `SITE_URL` in lib/site.ts; kept here so the docs don't import the site module). */
export const SITE = "https://nextanalytica.app";

export interface DocPage {
  /** The path under contents/docs without `.mdx` and without a final `index`: `model-context-protocol/codex`, `` for the docs' home. */
  slug: string;
  /** `/docs` or `/docs/<slug>`. */
  path: string;
  /** Where its markdown copy is served: `path + ".md"`. */
  md: string;
  title: string;
  /** One line, under 160 characters. */
  description: string;
  /** The page's markdown, snippets placed, without its title and description. */
  body: string;
  /** The title for search results and the browser tab, under 60 characters (front matter `seoTitle`); else the title. */
  seoTitle?: string;
  /** YYYY-MM-DD: the file's last commit (contents/docs/updated.json), or the newest docs date for a generated page. */
  updated: string;
}

/** Each page file's last commit date, written by scripts/docs-dates.mjs (Docker builds have no .git). */
import UPDATED from "../../../../contents/docs/updated.json";
export const DATES = UPDATED as Record<string, string>;
export const NEWEST = Object.values(DATES).sort().at(-1) ?? new Date().toISOString().slice(0, 10);

/** Every MDX file under contents/docs, by its path from there (`skills/index.mdx`). */
const RAW = import.meta.glob("../../../../contents/docs/**/*.mdx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
export const DOC_FILES: Record<string, string> = Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k.replace(/^.*?contents\/docs\//, ""), v]));

export const slugOf = (file: string) => file.replace(/\.mdx$/, "").replace(/(^|\/)index$/, "");
export const pathOf = (slug: string) => (slug ? `/docs/${slug}` : "/docs");

/** Places a page's snippets: each `import X from "./_snippets/y.mdx"` line goes, each `<X />` becomes y's text. */
export function withSnippets(file: string, body: string, files = DOC_FILES): string {
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
  const names = new Map<string, string>();
  const rest = body.replace(/^import (\w+) from ["']\.\/(_snippets\/[\w./-]+\.mdx)["'];?\n/gm, (_m, name: string, rel: string) => {
    const text = files[dir + rel];
    if (text === undefined) throw new Error(`${file}: no snippet ${dir + rel}`);
    names.set(name, text.trim()); return "";
  });
  return rest.replace(/<(\w+) \/>/g, (m, name: string) => names.get(name) ?? m);
}

export function parseDoc(file: string, raw: string, files = DOC_FILES): DocPage {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  if (!m) throw new Error(`${file}: missing front matter`);
  const f: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) { const i = line.indexOf(":"); if (i > 0) f[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  for (const k of ["title", "description"] as const) if (!f[k]) throw new Error(`${file}: missing ${k}`);
  const slug = slugOf(file), path = pathOf(slug), body = withSnippets(file, m[2]!, files);
  // outside code blocks: a component other than a snippet would render nothing here (only markdown is rendered)
  if (/^import |^<[A-Z]\w*[ />]/m.test(body.replace(/```[\s\S]*?```/g, ""))) throw new Error(`${file}: only snippets from _snippets/ can be imported and placed`);
  return { slug, path, md: `${path}.md`, title: f.title!, description: f.description!, body, ...(f.seoTitle ? { seoTitle: f.seoTitle } : {}), updated: DATES[file] ?? NEWEST };
}

/** The hand-written pages: every MDX file outside `_snippets/`. */
export function handWritten(): DocPage[] {
  return Object.entries(DOC_FILES).filter(([f]) => !f.includes("_snippets/")).map(([f, raw]) => parseDoc(f, raw));
}
