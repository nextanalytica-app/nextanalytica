/**
 * A docs page as markdown (its `.md` copy) and as the article's HTML. Only markdown that survives as plain markdown is
 * used: headings, lists, tables, code blocks (with an optional `title="file"`), blockquote callouts (`> **Note:**`,
 * `> **Tip:**`, `> **Warning:**`) and links. What the HTML shows, the `.md` holds.
 */
import { Marked, type Tokens } from "marked";
import { SITE } from "./content.ts";
import type { DocPage } from "./content.ts";

export const DOCS_HINT = `> AI agents: this is one page of nextanalytica's docs. The full index for agents: ${SITE}/llms.txt`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A heading's anchor: its text, lowercase, anything else a dash. */
export const anchor = (text: string) => text.toLowerCase().replace(/<[^>]+>/g, "").replace(/&#39;|'|’/g, "").replace(/&#?\w+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const md = new Marked({
  gfm: true,
  renderer: {
    heading({ tokens, depth }: Tokens.Heading) {
      const inner = this.parser.parseInline(tokens);
      return depth === 2 || depth === 3 ? `<h${depth} id="${anchor(inner)}">${inner}</h${depth}>\n` : `<h${depth}>${inner}</h${depth}>\n`;
    },
    code({ text, lang }: Tokens.Code) {
      const info = lang ?? "", title = /title="([^"]+)"/.exec(info)?.[1], language = info.split(/\s/)[0] ?? "";
      return `<div class="code">${title ? `<div class="codetitle">${esc(title)}</div>` : ""}<pre><code${language ? ` class="language-${esc(language)}"` : ""}>${esc(text)}</code></pre></div>\n`;
    },
    blockquote({ tokens }: Tokens.Blockquote) {
      const inner = this.parser.parse(tokens), kind = /^<p><strong>(Note|Tip|Warning):<\/strong>/.exec(inner)?.[1];
      return kind ? `<aside class="callout ${kind.toLowerCase()}">${inner}</aside>\n` : `<blockquote>${inner}</blockquote>\n`;
    },
    table(t: Tokens.Table) {
      const cell = (c: Tokens.TableCell) => this.parser.parseInline(c.tokens);
      return `<div class="table"><table><thead><tr>${t.header.map(c => `<th>${cell(c)}</th>`).join("")}</tr></thead><tbody>${t.rows.map(r => `<tr>${r.map(c => `<td>${cell(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>\n`;
    },
  },
});

export const renderMarkdown = (s: string) => md.parse(s, { async: false }) as string;

/** The `.md` copy: the hint, the title, the description as a quote, the body, the canonical address. */
export function docMarkdown(p: DocPage): string {
  return `${DOCS_HINT}\n\n# ${p.title}\n\n> ${p.description}\n\nUpdated: ${p.updated}\n\n${p.body.trim()}\n\nCanonical address: ${SITE}${p.path}\n`;
}

/** The H2s of a page, for "On this page". */
export const headings = (p: DocPage) => [...p.body.matchAll(/^## (.+)$/gm)].map(m => m[1]!.replace(/`/g, "").trim());
