#!/usr/bin/env bash
# Release @nextanalytica/mcp-analytics (packages/mcp-analytics): builds the public tree from this package's own files,
# checks it installs, typechecks, builds and passes on its own, copies it to the public nextanalytica-app/nextanalytica-mcp-analytics,
# pushes, then runs that repository's ci.yml with publish, which publishes to npm through npm's Trusted Publishing (no npm
# login here). Run from a merged main, after raising "version" in package.json.
#   packages/mcp-analytics/publish.sh            release
#   packages/mcp-analytics/publish.sh --dry-run  build and test the public tree in a temporary folder, push and publish nothing
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
dry=false
case "${1:-}" in
  "") ;;
  --dry-run) dry=true ;;
  *) echo "usage: publish.sh [--dry-run]" >&2; exit 2 ;;
esac
v=$(node -p 'require("./package.json").version')
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tree=$tmp/tree
mkdir "$tree"
cp -R src test examples README.md LICENSE "$tree"
# package.json as here, plus what the public copy adds: its repository and issues links and keywords, and the exports npm
# serves (the built files; in this repository they point at the source)
node -e '
const fs = require("fs");
const m = JSON.parse(fs.readFileSync(process.argv[1] + "/package.json"));
fs.writeFileSync(process.argv[2] + "/package.json", JSON.stringify({ ...m,
  exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  keywords: ["mcp", "model-context-protocol", "analytics", "observability", "nextanalytica"],
  files: [...new Set([...m.files, "LICENSE"])],
  repository: { type: "git", url: "git+https://github.com/nextanalytica-app/nextanalytica-mcp-analytics.git" },
  bugs: { url: "https://github.com/nextanalytica-app/nextanalytica-mcp-analytics/issues" },
}, null, 2) + "\n");
// The tsconfig files extend the monorepo base, which the public tree does not have: write them with the base merged in.
const base = JSON.parse(fs.readFileSync(process.argv[1] + "/../../tsconfig.base.json"));
for (const f of ["tsconfig.json", "tsconfig.build.json"]) {
  const own = JSON.parse(fs.readFileSync(process.argv[1] + "/" + f));
  const { extends: _, ...rest } = own;
  fs.writeFileSync(process.argv[2] + "/" + f, JSON.stringify({ ...rest, compilerOptions: { ...base.compilerOptions, ...own.compilerOptions } }, null, 2) + "\n");
}' "$here" "$tree"
cp vitest.config.ts "$tree"
(
  cd "$tree"
  pnpm install --ignore-workspace
  pnpm exec tsc -p tsconfig.json
  pnpm run build
  pnpm exec vitest run
  pnpm pack --dry-run
)
if $dry; then
  echo "dry run: built and tested $tree, nothing pushed or published"
  exit 0
fi
npm view "@nextanalytica/mcp-analytics@$v" version >/dev/null 2>&1 && { echo "@nextanalytica/mcp-analytics@$v is already on npm: raise the version" >&2; exit 1; }
git clone -q https://github.com/nextanalytica-app/nextanalytica-mcp-analytics.git "$tmp/repo"
cd "$tmp/repo"
rm -rf src test examples
cp -R "$tree"/src "$tree"/test "$tree"/examples "$tree"/README.md "$tree"/LICENSE "$tree"/package.json "$tree"/tsconfig.json "$tree"/tsconfig.build.json "$tree"/vitest.config.ts .
git add -A
git commit -q -m "nextanalytica.app MCP analytics $v"
git push -q origin HEAD:main
gh workflow run ci.yml -R nextanalytica-app/nextanalytica-mcp-analytics --ref main -f publish=true
echo "publishing $v: https://github.com/nextanalytica-app/nextanalytica-mcp-analytics/actions (on npm within a few minutes)"
