# Contributing

Thanks for helping. This page covers how to run the project, how changes are made and what we check before merging.

## How your pull request lands

This repository is a copy of our private working repository, synced from it. We review pull requests here, in the open.
When we accept one, we apply it to the private repository, and it appears here with the next sync. So a pull request
is closed when it's applied, not merged with GitHub's button.

## Set up

You need Node 24 (`.nvmrc`), pnpm and Docker. Go is only needed for `services/ingest`.

```bash
pnpm install
pnpm stack:up
pnpm --filter @nextanalytica/db migrate
```

`pnpm stack:up` starts Postgres and ClickHouse from `infra/compose.yaml`. The README shows how to run the web app against it.
The integration tests also need Redpanda and the object store, which sit behind compose profiles: start the stack as CI
does, with `docker compose -f infra/compose.yaml --profile kafka --profile objects up -d --wait`.

## Making a change

- Keep the diff small, and don't add abstractions the change doesn't need.
- Read the code, or the docs page, before you change it.
- Write the test first when you fix a bug, and name it after what it proves.
- A change to the database is a new migration in `packages/db/migrations`, never an edit to an old one.
- A docs page is an `.mdx` file in `contents/docs`. Add new pages to `apps/web/src/navs/index.ts`. When you move a page, say so in the pull request, and we add the redirect.
- The code is MIT, except the WordPress plugin, which is GPL: [LICENSE](LICENSE) says which is which.
- The company features (billing, the ad and revenue sources and others) aren't in this repository, so a pull request can't change them.
- Write the way [STYLEGUIDE.md](STYLEGUIDE.md) says. [AGENTS.md](AGENTS.md) has the same ground rules in short, for coding agents.

## Before you open a pull request

```bash
pnpm typecheck
pnpm test
pnpm test:integration
```

For a docs change, also run `pnpm --filter @nextanalytica/web build` and open the pages you changed. For `services/ingest`, run `go test ./...` in that folder.

## Commits and pull requests

- A commit message starts with the area and says what changed for a person: `Edge: refuse bodies over 64 KB before reading them`.
- A pull request says what was wrong, what it changes and how you tested it. The template asks for those three.
- Never commit a real key, token, password or customer data, in code, tests or examples.

## Security

Please report security issues privately, as [SECURITY.md](SECURITY.md) describes, not in an issue.
