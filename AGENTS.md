# AGENTS.md

nextanalytica: headless web analytics read by the customer's own agent over MCP. A pnpm monorepo: `apps/` (web, api, mcp, worker, edge), `packages/`, `services/ingest`, `integrations/`, `infra/` (the local stack) and the public docs in `contents/docs`.

If you're reading this, you're an agent (or a curious human). Welcome! A few ground rules keep this easy for the people who maintain it.

## Making changes

- Keep the diff small. Don't abstract what the feature doesn't need.
- Read the code before you change it, and the docs page before you rewrite it.
- Think about what you're asked to do. If it's a bad idea, say so.

## Content changes (the docs)

A **content change** touches files under `contents/` and, when a page is added, moved or removed, `apps/web/src/navs/index.ts`.

- Every page is an `.mdx` file under `contents/docs/`, with `title` and `description` in its front matter. Its address is its path: `contents/docs/model-context-protocol/codex.mdx` is `/docs/model-context-protocol/codex`; an `index.mdx` is its folder.
- Add every new page to `apps/web/src/navs/index.ts`, or the tests fail.
- Repeated text goes in a `_snippets/` folder: `import Shared from "./_snippets/shared.mdx"`, then `<Shared />`. No other components: only markdown is rendered.
- Moved or renamed a page? Say so in the pull request: the maintainers add the redirect.
- Write as [STYLEGUIDE.md](STYLEGUIDE.md) says.

### Before you finish

- Run `pnpm --filter @nextanalytica/web test` and `pnpm --filter @nextanalytica/web build`.
- Open the pages you changed in a browser: serve `apps/web/dist` with any static server.
- For a visual change, take a screenshot of the page before and after.

## Writing

- Sentence case for headings, American English, no Oxford comma.
- Relative links for the docs: `/docs/tracking`.
- "Your agent", never "your AI". Never `·`. Never prices.
- Describe a thing in its own terms. Never name another product as a model in a comment, a test title or a technical document ("as X does", "like X's"); name a product only when it is what the code talks to or the page compares.

## Detailed guides

- [contents/README.md](contents/README.md): how the docs are built, generated pages and the checks.
- [STYLEGUIDE.md](STYLEGUIDE.md): voice, words, formatting and facts.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): every part of the product and what it talks to.
- [CONTRIBUTING.md](CONTRIBUTING.md): setting up, tests and pull requests.

## Boundaries

### Always

- Use `pnpm`, never `npm`.
- Check a fact in the code before you write it in the docs.
- Run `pnpm typecheck` and `pnpm test` before you open a pull request.
- The company features (`ee/`) aren't in this repository, and nothing here imports from them; `scripts/without-ee.sh` checks the build holds none.

### Ask first

- Changing `infra/` or anything that touches customer data.
- Moving pages people link to.

### Never

- Put a real key, token, password or customer data in a page, an example or a commit.
- Move or rename a docs page without saying so in the pull request.
