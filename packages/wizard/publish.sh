#!/usr/bin/env bash
# Release @nextanalytica/wizard: copies the package to the public nextanalytica-app/nextanalytica-wizard, checks it
# builds and passes there on its own, pushes, then runs that repository's ci.yml with publish, which publishes to npm
# through npm's Trusted Publishing (no npm login here). Run from a merged main, after raising "version" in package.json.
#   packages/wizard/publish.sh
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
v=$(node -p 'require("./package.json").version')
npm view "@nextanalytica/wizard@$v" version >/dev/null 2>&1 && { echo "@nextanalytica/wizard@$v is already on npm: raise the version" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q https://github.com/nextanalytica-app/nextanalytica-wizard.git "$tmp/repo"
cd "$tmp/repo"
rm -rf src test
cp -R "$here/src" "$here/test" "$here/README.md" .
# package.json as here, plus what the public copy adds: its LICENSE file, its own repository and issues links, and the
# keywords it already had
node -e '
const fs = require("fs");
const m = JSON.parse(fs.readFileSync(process.argv[1] + "/package.json")), p = JSON.parse(fs.readFileSync("package.json"));
fs.writeFileSync("package.json", JSON.stringify({ ...m,
  keywords: [...new Set([...(p.keywords ?? []), ...(m.keywords ?? [])])].sort(),
  files: [...new Set([...m.files, "LICENSE"])],
  repository: { type: "git", url: "git+https://github.com/nextanalytica-app/nextanalytica-wizard.git" },
  bugs: { url: "https://github.com/nextanalytica-app/nextanalytica-wizard/issues" },
}, null, 2) + "\n");' "$here"
npm install --no-audit --no-fund >/dev/null
npx tsc -p tsconfig.json
npm run build >/dev/null
npx vitest run >/dev/null
git add -A
git commit -q -m "nextanalytica.app wizard $v"
git push -q origin HEAD:main
gh workflow run ci.yml -R nextanalytica-app/nextanalytica-wizard --ref main -f publish=true
echo "publishing $v: https://github.com/nextanalytica-app/nextanalytica-wizard/actions (on npm within a few minutes)"
