#!/usr/bin/env bash
# Removes ee/ (billing, under its own license) and its importer from the lockfile, in a plain directory holding the
# repository's files: no git, no pnpm; bash, awk, grep, mv and rm are enough. The open build and scripts/without-ee.sh
# both use it. The lockfile is read and rewritten first and ee/ deleted after. "The lockfile has no ee importer block"
# refuses before anything is touched; "something still links ee/" is checked after the lockfile was rewritten and ee/
# removed, so that refusal leaves neither in place.
#   bash scripts/strip-ee.sh <dir>
# Exit 0: stripped, or nothing to strip. Exit 1: the lockfile's format changed, or something still links ee/.
# Exit 2: usage.
set -euo pipefail

dir=${1:-}
if [ $# -ne 1 ] || [ ! -d "$dir" ] || [ ! -f "$dir/pnpm-lock.yaml" ]; then
  echo "usage: scripts/strip-ee.sh <dir>" >&2
  exit 2
fi

new=$dir/pnpm-lock.yaml.strip-ee
trap 'rm -f "$new"' EXIT
# the `  ee:` block under importers: from that line to the one before the next line indented by two spaces or none
found=1
awk '
  $0 == "importers:" { importers = 1; print; next }
  importers && /^[^ ]/ { importers = 0 }
  importers && $0 == "  ee:" { skip = 1; found = 1; next }
  skip && /^([^ ]|  [^ ])/ { skip = 0 }
  !skip { print }
  END { if (!found) exit 3 }
' "$dir/pnpm-lock.yaml" > "$new" || found=0

if [ "$found" = 0 ]; then
  if [ -d "$dir/ee" ]; then
    echo "strip-ee: the lockfile has no ee importer block: its format changed" >&2
    exit 1
  fi
  echo "strip-ee: no ee/ in $dir: nothing to remove"
  exit 0
fi

mv "$new" "$dir/pnpm-lock.yaml"
rm -rf "$dir/ee"

links='link:.*\bee\b|@nextanalytica/ee'
if grep -qE "$links" "$dir/pnpm-lock.yaml" || grep -rlE --include=package.json --exclude-dir=node_modules "$links" "$dir" > /dev/null; then
  echo "strip-ee: something still links ee/" >&2
  exit 1
fi
echo "strip-ee: removed ee/ and its lockfile importer from $dir"
