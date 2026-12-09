#!/usr/bin/env bash
# Unit tests of scripts/strip-ee.sh (CI runs it: .github/workflows/ci.yml). Each case builds a small directory with a
# lockfile and runs the script on it; nothing outside the scratch folder is touched.
#   bash scripts/strip-ee.test.sh
set -u
cd "$(dirname "$0")" || exit 1

failures=0
ok() { printf 'ok   %s\n' "$1"; }
no() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1: expected [$3], got [$2]"; fi; }
says() { if grep -qF -- "$1" "$OUT"; then ok "$2"; else no "$2: $(cat "$OUT")"; fi; } # the last run printed $1

T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
OUT=$T/out
run() { "$@" > "$OUT" 2>&1; }

# the lockfile's top, the importers other than ee, and what follows them
head_of() { printf 'lockfileVersion: %s\n\nimporters:\n\n  .:\n    devDependencies:\n      turbo:\n        specifier: ^2\n        version: 2.0.0\n\n  apps/api:\n    dependencies:\n      hono:\n        specifier: ^4\n        version: 4.0.0\n\n' "'9.0'"; }
ee_block() { printf '  ee:\n    dependencies:\n      zod:\n        specifier: ^3\n        version: 3.0.0\n\n'; }
core_block() { printf '  packages/core:\n    dependencies:\n      zod:\n        specifier: ^3\n        version: 3.0.0\n\n'; }
tail_of() { printf 'packages:\n\n  hono@4.0.0:\n    resolution: {integrity: sha512-made-up}\n\nsnapshots:\n\n  hono@4.0.0: {}\n'; }
# mk <dir>: ee between apps/api and packages/core; mk_last <dir>: ee the last importer. $T/want is the first without ee.
mk() {
  mkdir -p "$1/ee" "$1/apps/api"
  { head_of; ee_block; core_block; tail_of; } > "$1/pnpm-lock.yaml"
  printf '{"name":"@nextanalytica/ee"}\n' > "$1/ee/package.json"
  printf '{"name":"@nextanalytica/api"}\n' > "$1/apps/api/package.json"
}
mk_last() {
  mkdir -p "$1/ee" "$1/apps/api"
  { head_of; core_block; ee_block; tail_of; } > "$1/pnpm-lock.yaml"
  printf '{"name":"@nextanalytica/ee"}\n' > "$1/ee/package.json"
  printf '{"name":"@nextanalytica/api"}\n' > "$1/apps/api/package.json"
}
{ head_of; core_block; tail_of; } > "$T/want"

mk "$T/a"; run bash ./strip-ee.sh "$T/a"
expect "removes ee/ and only its importer block" "$?:$([ -e "$T/a/ee" ] && echo ee):$(diff "$T/a/pnpm-lock.yaml" "$T/want" > /dev/null && echo same)" "0::same"
says "strip-ee: removed ee/ and its lockfile importer from $T/a" "it says what it did"
run bash ./strip-ee.sh "$T/a"
expect "a second run has nothing to remove and changes nothing" "$?:$(diff "$T/a/pnpm-lock.yaml" "$T/want" > /dev/null && echo same)" "0:same"
says "nothing to remove" "it says so"
mk_last "$T/b"; run bash ./strip-ee.sh "$T/b" # ee is the last importer, right before packages:
expect "the last importer is removed whole, packages: stays" "$?:$(grep -c '^packages:$' "$T/b/pnpm-lock.yaml"):$(grep -c '^  ee:$' "$T/b/pnpm-lock.yaml")" "0:1:0"
mk "$T/c"; cp "$T/want" "$T/c/pnpm-lock.yaml"; run bash ./strip-ee.sh "$T/c"
expect "ee/ with no importer block is refused, and ee/ stays" "$?:$([ -d "$T/c/ee" ] && echo ee)" "1:ee"
says "the lockfile has no ee importer block: its format changed" "it names the reason"
mk "$T/d"; printf '{"dependencies":{"@nextanalytica/ee":"workspace:*"}}\n' > "$T/d/apps/api/package.json"; run bash ./strip-ee.sh "$T/d"
expect "a package that still links ee/ is refused" "$?" 1
says "something still links ee/" "it names the reason"
mk "$T/e"; mkdir -p "$T/e/node_modules/x"; cp "$T/d/apps/api/package.json" "$T/e/node_modules/x/package.json"; run bash ./strip-ee.sh "$T/e"
expect "an installed package's manifest is not read" "$?" 0
run bash ./strip-ee.sh; expect "no directory: usage" "$?" 2
says "usage: scripts/strip-ee.sh <dir>" "it prints the usage"
mkdir "$T/empty-of-lockfile"; run bash ./strip-ee.sh "$T/empty-of-lockfile"; expect "a folder without a lockfile: usage" "$?" 2

if [ "$failures" = 0 ]; then echo "all passed"; else echo "$failures failed"; exit 1; fi
