# The front door: the web app's static files and the routes to the API, the MCP server and Kafka's REST proxy.
# The dependencies install from what pnpm reads alone (as in node.Dockerfile), so a commit that changes only code reuses
# the install; the code is copied after it, then built. Every workspace installs, not only the web app's: ee/'s web part
# (the Plan section, read by the web app's glob) needs its own dependencies.
FROM node:24.18.0-slim AS manifests
WORKDIR /src
COPY . .
# The open build (WITHOUT_EE) is stripped here, before the manifests are taken and anything installs; every later stage
# copies the tree from this stage, so ee/ can't come back. The one exception is the final stage's Caddyfile, a single
# file from the context that is no code of ee/.
ARG WITHOUT_EE=""
RUN if [ -n "$WITHOUT_EE" ]; then bash scripts/strip-ee.sh .; fi
RUN mkdir -p /out && cp -r package.json pnpm-lock.yaml pnpm-workspace.yaml patches /out/ && \
    find . -name package.json -not -path "*/node_modules/*" -not -path ./package.json -exec cp --parents {} /out/ \;

FROM node:24.18.0-slim AS web
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@11.0.3 --activate
WORKDIR /app
COPY --from=manifests /out ./
RUN pnpm install --frozen-lockfile
COPY --from=manifests /src ./
RUN pnpm --filter @nextanalytica/web build

FROM caddy:2.10.2
# production's front door; the self-host passes its own (infra/compose.selfhost.yaml), as production's isn't public
ARG CADDYFILE=infra/docker/Caddyfile.prod
COPY ${CADDYFILE} /etc/caddy/Caddyfile
COPY --from=web /app/apps/web/dist /srv/web
