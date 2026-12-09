#!/usr/bin/env bash
# Proves the product runs without ee/ (billing, under its own license): copies the tree, deletes ee/ and its importer
# from the copy's lockfile, then installs, typechecks, runs the unit tests and builds what is left. Never touches the
# working tree. Run from anywhere in the repository; CI runs it (the without-ee job).
#   1. copies the tracked and unignored files (uncommitted changes count; no node_modules, dist or .turbo)
#   2. runs scripts/strip-ee.sh on the copy: deletes ee/ and the lockfile's `  ee:` importer, and fails if anything
#      still links ee/
#   3. pnpm install --frozen-lockfile, then turbo's typecheck, test and build, uncached
#   4. fails if the build still holds anything the ABSENT list names (scripts/ee-absent.sh); before ee/ is deleted, fails if a line of
#      that list matches nothing in ee/src (a tree that never had ee/, the public repository's, skips that and step 2 removes nothing)
#   5. fails unless the API's loader finds no ee/, and refuses BILLING_ENFORCE=on and EE_REQUIRED=on without it
# The copy is removed when every check passes, and kept (its path printed) when one fails.
set -euo pipefail
cd "$(dirname "$0")/.." || exit 1

tmpdir=${TMPDIR:-/tmp}
tmp=$(mktemp -d "${tmpdir%/}/nextanalytica-without-ee.XXXXXX")
passed=0
finish() {
  if [ "$passed" = 1 ]; then rm -rf "$tmp"; else echo "without-ee: the copy is at $tmp" >&2; fi
}
trap finish EXIT

step() { printf '\n== %s\n' "$1"; }
fail() { echo "without-ee: $1" >&2; exit 1; }

# ---- ABSENT from the open build: scripts/ee-absent.sh, read here before the copy is made ---------------------------
# shellcheck source=scripts/ee-absent.sh
. "$(pwd)/scripts/ee-absent.sh"

step "copy the tree to $tmp/tree"
mkdir "$tmp/tree"
# a tracked file deleted in the working tree is left out (tar would fail on it)
git ls-files -z -co --exclude-standard | while IFS= read -r -d '' f; do
  if [ -e "$f" ] || [ -L "$f" ]; then printf '%s\0' "$f"; fi
done | tar --null -T - -cf - | tar -xf - -C "$tmp/tree"
cd "$tmp/tree" || exit 1

step "the absence checks name things that are in ee/"
if [ -d ee ]; then
  for line in "${ABSENT[@]}"; do
    what=${line%%::*}
    rest=${line#*::}
    re=${rest#*::}
    grep -rqE -- "$re" ee/src || fail "the absence check for $what matches nothing in ee/src: it checks nothing"
  done
else
  # the public repository: the open build, which never had ee/. The list was checked against ee/ where ee/ is.
  echo "no ee/ in this tree: it is the open build already"
fi

step "delete ee/"
bash scripts/strip-ee.sh . || fail "ee/ couldn't be stripped from the copy"

step "install, typecheck, unit tests, build"
pnpm install --frozen-lockfile --prefer-offline
# one turbo run for each, as CI's check job does: all three at once starve the tests that start a process (a 5 s
# timeout in packages/mcp-bridge failed on a CI runner that way)
pnpm exec turbo run typecheck --force
pnpm exec turbo run test --force
pnpm exec turbo run build --force

step "absent from the open build"
for line in "${ABSENT[@]}"; do
  what=${line%%::*}
  rest=${line#*::}
  path=${rest%%::*}
  re=${rest#*::}
  [ -e "$path" ] || fail "$path isn't there, so the absence of $what can't be checked"
  if found=$(grep -rlE -- "$re" "$path"); then
    printf '%s\n' "$found" >&2
    fail "the open build still has $what"
  fi
done

step "the API's loader without ee/"
# --input-type=module: tsx evaluates -e as CommonJS otherwise, which has no top-level await
probe='const m = await import("@nextanalytica/platform/ee"); if (await m.loadEe("api") !== null) process.exit(3)'
(cd apps/api && BILLING_ENFORCE=off node_modules/.bin/tsx --input-type=module -e "$probe") || fail "the API's loader didn't answer null without ee/"
if err=$(cd apps/api && BILLING_ENFORCE=on node_modules/.bin/tsx --input-type=module -e "$probe" 2>&1 > /dev/null); then
  fail "the API's loader accepted BILLING_ENFORCE=on without ee/"
fi
case "$err" in
  *"BILLING_ENFORCE=on needs ee/"*) ;;
  *) printf '%s\n' "$err" >&2; fail "the API's loader refused BILLING_ENFORCE=on, but not with \"BILLING_ENFORCE=on needs ee/\"" ;;
esac
if err=$(cd apps/api && EE_REQUIRED=on node_modules/.bin/tsx --input-type=module -e "$probe" 2>&1 > /dev/null); then
  fail "the API's loader accepted EE_REQUIRED=on without ee/"
fi
case "$err" in
  *"EE_REQUIRED=on needs ee/"*) ;;
  *) printf '%s\n' "$err" >&2; fail "the API's loader refused EE_REQUIRED=on, but not with \"EE_REQUIRED=on needs ee/\"" ;;
esac

passed=1
echo
echo "without ee/: install, typecheck, unit tests and build passed; ${#ABSENT[@]} absence check(s) passed; BILLING_ENFORCE=on and EE_REQUIRED=on refused"
