# nextanalytica docs

The public docs at [nextanalytica.app/docs](https://nextanalytica.app/docs): what people and agents read to set up nextanalytica and use it.

## Table of contents

- [Quick start](#quick-start)
- [How it's laid out](#how-its-laid-out)
- [Pages generated from the code](#pages-generated-from-the-code)
- [What the build writes](#what-the-build-writes)
- [Checks](#checks)
- [Contributing](#contributing)

## Quick start

```bash
pnpm install
pnpm --filter @nextanalytica/web build
```

Then open `apps/web/dist/docs/index.html` through any static server.

## How it's laid out

```text
contents/docs/
  index.mdx                         /docs (Introduction)
  getting-started/                  Quickstart, For agents, Projects and regions
  tracking/                         the tag: what it collects, installation, consent, events
  sources/                          one page per source open in production or in its vendor's review
  model-context-protocol/           your agent: overview, use cases, FAQ, one page per client
    _snippets/                      text several pages share, and the tools' example prompts
  skills/                           skills, runs, findings; pocket-guide/ has a chapter per built-in
  privacy/                          data and privacy
  reference/                        the tag's JavaScript API (the other references are generated)
  troubleshooting.mdx
apps/web/src/navs/index.ts          the sidebar: every page, its group and order
```

A page's address is its path, and an `index.mdx` is its folder. Front matter:

```yaml
---
title: Codex
description: Add nextanalytica to OpenAI's Codex with one command.
showTitle: true
---
```

## Pages generated from the code

These pages are written by `apps/web/src/docs/gen/*` from the modules the product runs on, so they can't say something the product doesn't do:

| Page | From |
| --- | --- |
| `/docs/model-context-protocol/tools` | the MCP server's own `tools/list` (`apps/web/src/lib/mcp-tools.json`) and `_snippets/tool-examples.mdx`; the cloud-only marks come from `apps/web/src/docs/gen/cloud.ts` |
| `/docs/reference/metrics` | `packages/data/src/catalog.ts` |
| `/docs/reference/sources` and each source page's head | `packages/core/src/sources.ts`; the cloud-only marks come from `CLOUD_SOURCES` |
| `/docs/reference/changelog` | `apps/web/src/lib/legal.ts` |
| `/docs/skills/built-in` and `/docs/skills/pocket-guide/*` | `packages/core/src/skills.ts` |
| `/docs/platforms/*` | the platform list and install snippets the Site screen shows (`apps/web/src/lib/tag.ts`), by `gen/platforms.ts` |

## What the build writes

`apps/web/site.plugin.ts` runs `apps/web/src/docs/build.ts` after `vite build`. For every page it writes `dist/docs/<path>/index.html` (a static page, no JavaScript needed) and `dist/docs/<path>.md` (the copy agents read), and it adds the docs to `llms.txt`, `llms-full.txt` and `sitemap.xml`. Caddy answers a page's own address with its `.md` when the client asks for markdown.

## Checks

`apps/web/test/docs.test.ts` fails when:

- a nav item points at no page, or a page is in no nav item;
- a link or a `#fragment` lands nowhere;
- a page breaks a house rule (see [STYLEGUIDE.md](../STYLEGUIDE.md));
- a tool, metric, source, built-in skill or tag method changes without its docs;
- a cloud-only tool, source or feature page loses its note, or a name in the tool or source lists is no longer in the code. The connectors' list is checked by the tests in `ee/`.

## Contributing

1. Write or change the `.mdx` file, as [STYLEGUIDE.md](../STYLEGUIDE.md) says.
2. Add a new page to `apps/web/src/navs/index.ts`.
3. Moved a page? It needs a redirect from the old address: add it to the `docs_to` map in `infra/docker/Caddyfile.prod`
   where you have that file (the private repository), or say so in the pull request.
4. Run the tests and the build, and look at the page.
