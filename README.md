<p align="center">
  <img alt="nextanalytica" src="apps/web/public/favicon.svg" width="64">
</p>

<h1 align="center">nextanalytica</h1>

<p align="center">
  <a href="https://nextanalytica.app/docs">Docs</a> - <a href="https://nextanalytica.app/docs/getting-started/quickstart">Quickstart</a> - <a href="SECURITY.md">Security</a>
</p>

## Web analytics your agent reads

nextanalytica is web analytics with no dashboard to learn: you add one tag to your site and your agent (Claude, Cursor,
Codex or any MCP client) reads the numbers over MCP, with your own sign-in. You ask it what changed, where people drop
off and what to fix.

This is its source code. The hosted product and its docs are at [nextanalytica.app/docs](https://nextanalytica.app/docs).

## What's in this repository

A pnpm monorepo:

| Path | What |
|---|---|
| `apps/web` | the web app and the public site with its docs |
| `apps/api` | the App API the web app talks to |
| `apps/mcp` | the MCP server, with OAuth for agents |
| `apps/edge` | the Cloudflare Worker that serves the tag and collects its events |
| `apps/worker` | scheduled jobs: rollups, source syncs, retention, emails |
| `services/ingest` | the Go service that moves events into ClickHouse |
| `packages/` | shared code: the tag, the data core, auth, the database and its migrations |
| `integrations/` | the Shopify app and the WordPress plugin |
| `contents/docs` | the docs, one Markdown page per address |
| `infra/` | Docker Compose for the local stack, and the images' Dockerfiles |

How the parts fit together is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

You need Node 24 (see `.nvmrc`), pnpm and Docker. Go is only needed for `services/ingest`.

```bash
pnpm install
pnpm stack:up
pnpm --filter @nextanalytica/db migrate
```

`pnpm stack:up` starts Postgres and ClickHouse from `infra/compose.yaml`, with development-only passwords. Then run the
App API and the web app, each in its own terminal:

```bash
cd apps/api && PUBLIC_URL=http://localhost:5173 pnpm dev
```

```bash
pnpm --filter @nextanalytica/web dev
```

Open http://localhost:5173. There is no mail locally: the sign-in link is printed in the App API's console.

## Tests

```bash
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` runs the unit tests. `pnpm test:integration` runs the ones that need the local stack, with Redpanda and the
object store too: start it as CI does, with `docker compose -f infra/compose.yaml --profile kafka --profile objects up -d --wait`.

## License

Everything in this repository is under the MIT license in [LICENSE](LICENSE), with one exception: the WordPress plugin
in `integrations/wordpress/nextanalytica/` is under the GPL, version 2 or later, as WordPress plugins are.

The company features, such as billing, the ad and revenue sources and scheduled skills, aren't in this repository: they
run in the cloud. This code installs, builds and runs without them, and `scripts/without-ee.sh` checks that the build
holds none of them.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Found a security issue? Please don't open an issue: see
[SECURITY.md](SECURITY.md).
