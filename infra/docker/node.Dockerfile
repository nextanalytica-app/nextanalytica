# The App API, the MCP server, the worker and the migrate job: one image, a command each (infra/compose.prod.yaml); and
# the self-host's capture (infra/compose.selfhost.yaml), which serves the tracker's files built in the tracker stage.
# They run their TypeScript with tsx, as in development: one runtime, no separate build to drift from the tests.
#   docker build -f infra/docker/node.Dockerfile -t nextanalytica/node .
# The dependencies install from what pnpm reads alone (the manifests stage), so a commit that changes only code reuses
# the install and its layer; the code is copied after it.
FROM node:24.18.0-slim AS manifests
WORKDIR /src
COPY . .
# The open build (WITHOUT_EE) is stripped here, before the manifests are taken and anything installs; every later stage
# copies the tree from this stage, so ee/ can't come back.
ARG WITHOUT_EE=""
RUN if [ -n "$WITHOUT_EE" ]; then bash scripts/strip-ee.sh .; fi
# the root's package.json, lockfile, workspace file and patches, and every package's package.json, at their paths
RUN mkdir -p /out && cp -r package.json pnpm-lock.yaml pnpm-workspace.yaml patches /out/ && \
    find . -name package.json -not -path "*/node_modules/*" -not -path ./package.json -exec cp --parents {} /out/ \;

FROM node:24.18.0-slim AS deps
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@11.0.3 --activate
WORKDIR /app
COPY --from=manifests /out ./
RUN pnpm install --frozen-lockfile

# the tracker's files (packages/tracker/dist), which aren't in the checkout
FROM deps AS tracker
COPY --from=manifests /src /app
RUN pnpm --filter @nextanalytica/tracker build

FROM node:24.18.0-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=node:node /app /app
COPY --from=manifests --chown=node:node /src /app
COPY --from=tracker --chown=node:node /app/packages/tracker/dist /app/packages/tracker/dist
USER node
