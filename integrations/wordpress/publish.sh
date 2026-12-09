#!/usr/bin/env bash
# Release the WordPress plugin: copies it to the public nextanalytica-app/wordpress-plugin and tags v<version> there,
# which builds the GitHub release (and ships to wordpress.org once its SVN secrets are set). Run from a merged main.
#   integrations/wordpress/publish.sh 1.1.0
set -euo pipefail
cd "$(dirname "$0")"
here=$PWD
v="${1:?give the version, as in the Stable tag of readme.txt}"
grep -q "^Stable tag: $v\$" nextanalytica/readme.txt || { echo "readme.txt's Stable tag isn't $v" >&2; exit 1; }
grep -q "^ \* Version: *$v\$" nextanalytica/nextanalytica.php || { echo "the plugin header's Version isn't $v" >&2; exit 1; }
php tests/core-test.php
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q https://github.com/nextanalytica-app/wordpress-plugin.git "$tmp/repo"
cd "$tmp/repo"
git rev-parse -q --verify "refs/tags/v$v" >/dev/null && { echo "v$v is already released" >&2; exit 1; }
rm -rf nextanalytica assets
cp -R "$here/nextanalytica" "$here/assets" .
cp -R "$here/public/." .
git add -A
git commit -q -m "nextanalytica $v" || true
git tag "v$v"
git push -q origin HEAD:main "v$v"
echo "pushed v$v: https://github.com/nextanalytica-app/wordpress-plugin/actions"
