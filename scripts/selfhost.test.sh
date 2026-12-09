#!/usr/bin/env bash
# Unit tests of scripts/selfhost.sh (CI runs it: .github/workflows/ci.yml). Its functions are sourced; what reaches
# outside (docker, curl, git, the port probe, sleep) is replaced by functions that record their calls, so nothing starts
# and no network is used. openssl is the real one; the settings go to a scratch NA_ENV_FILE.
#   bash scripts/selfhost.test.sh
set -u
cd "$(dirname "$0")" || exit 1
# the script reads these when sourced: the caller's own (a trial's exports) would change what it names
unset NA_PROJECT NA_ENV_FILE NA_DOMAIN NA_EMAIL NA_HTTP_PORT NA_HTTPS_PORT NA_IMAGE_PREFIX
# shellcheck source=selfhost.sh
source ./selfhost.sh
set +e

failures=0
ok() { printf 'ok   %s\n' "$1"; }
no() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1: expected [$3], got [$2]"; fi; }
says() { if grep -qF -- "$1" "$OUT"; then ok "$2"; else no "$2: $(cat "$OUT")"; fi; } # the last run printed $1

T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
CALLS=$T/calls OUT=$T/out
NA_ENV_FILE=$T/infra/selfhost.env
COMPOSE=../infra/compose.selfhost.yaml
# made-up values the stubs hand out; none is a real key's shape
SERVER_KEY=made-up-server-key-1 AGENT_KEY=made-up-agent-key-1

# the real port probe, kept before the stub below replaces it
eval "real_$(declare -f port_free)"
mkdir -p "$T/empty" # a PATH with nothing on it

# --- the outside world
# a LogMailer line, as the API writes it (the text's line break escaped by JSON)
mail() { printf '{"level":"info","msg":"mail","to":"%s","subject":"Your nextanalytica sign-in link","text":"Sign in to nextanalytica: %s/api/signin/link?t=nal_%s\\nThe link works once, for 15 minutes."}' "$1" "${3:-https://example.com}" "$2"; }
docker() {
  { printf '%s ' "$@" | tr '\n' ' '; echo; } >> "$CALLS" # one line a call, the JavaScript's lines joined
  answer "$@"
}
# what Docker answers (the standalone docker-compose answers its compose calls the same way)
answer() {
  case "$*" in
    "info --format {{.MemTotal}}") echo "${MEM:-8589934592}" ;;
    "compose version") # the plugin, unless PLUGIN=no; COMPOSE_V names its version
      [ "${PLUGIN:-yes}" = yes ] || { echo "docker: unknown command: docker compose" >&2; return 1; }
      echo "Docker Compose version v${COMPOSE_V:-2.29.1}" ;;
    *" exec -T api node_modules/.bin/tsx scripts/selfhost-smoke.ts")
      [ "${BOOT:-ok}" = ok ] || { echo "selfhost-smoke: EDGE_ADMIN_URL and EDGE_ADMIN_TOKEN are needed" >&2; return 1; }
      printf 'project_id=p-1\npixel_key=na_madeup\nserver_key=%s\nagent_key=%s\n' "$SERVER_KEY" "$AGENT_KEY" ;;
    *" exec -T api node_modules/.bin/tsx --input-type=module -e "*) # the open-build probe: EE unset is the open build
      [ "${EE:-none}" != broken ] || { echo "tsx: not found" >&2; return 127; }
      printf '{"level":"info","msg":"ee","service":"api","loaded":%s}\n' "$([ "${EE:-none}" = none ] && echo false || echo true)" ;;
    *" exec -T api node -e "*) ;;
    *" logs "*) printf '%s\n' "${LOGS-$(mail owner@shop.io FIRST "$(val APP_ORIGIN)")}" ;; # unset: the installer's link
    *" exec -T clickhouse "*) echo "${STORED:-1}" ;;
    *" exec -T postgres pg_dumpall "*) echo "-- a dump" ;;
    "ps --filter label=com.docker.compose.project="*) printf '%s\n' "${OWN_PORTS:-}" ;; # the project's containers' ports
    *) ;;
  esac
}
curl() { # answers by URL; the event's echo for /mcp carries the id it was asked for
  local a url="" data="" prev="" h=""
  for a in "$@"; do
    case "$prev" in --data-binary) data=$a ;; -H) case "$a" in @*) h="$h $(cat "${a#@}")" ;; esac ;; esac
    case "$a" in https://*) url=$a ;; esac
    prev=$a
  done
  { printf 'curl '; for a in "$@"; do printf '%s ' "$a"; done; echo; } >> "$CALLS"
  echo "$h" >> "$T/headers"
  case "$url" in
    */t.js) # TAG=down: never answers; TAG_FAILS=n: the first n tries fail
      tries=$(($(cat "$T/tries" 2> /dev/null || echo 0) + 1)); echo "$tries" > "$T/tries"
      if [ "${TAG:-ok}" = ok ] && [ "$tries" -gt "${TAG_FAILS:-0}" ]; then printf 200; else echo "curl: (7) Failed to connect" >&2; printf 000; return 7; fi ;;
    */s) printf 202 ;;
    */mcp) a=${data#*\"id\":\"smoke-}; printf '{"result":{"content":[{"text":"selfhost_smoke_%s"}]}}' "${a%%\"*}" ;;
  esac
}
docker-compose() { # the standalone form, only where STANDALONE=yes
  [ "${STANDALONE:-no}" = yes ] || { echo "docker-compose: command not found" >&2; return 127; }
  { printf 'docker-compose '; printf '%s ' "$@" | tr '\n' ' '; echo; } >> "$CALLS"
  case "$*" in version) echo "${STANDALONE_OUT:-Docker Compose version 5.6.1}" ;; *) answer compose "$@" ;; esac
}
git() {
  echo "git $*" >> "$CALLS"
  case "$*" in *"diff --quiet"*)
    if [ "${GITERR:-0}" = 1 ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2; return 128; fi
    [ "${DIRTY:-0}" = 0 ] ;;
  esac
}
port_free() { case " ${BUSY:-} " in *" $1 "*) return 1 ;; esac; } # BUSY: the ports something answers on
sleep() { SECONDS=$((SECONDS + ${1:-1})); } # a fake clock: the waits' deadlines pass at once

reset() { : > "$CALLS"; : > "$T/headers"; rm -rf "$T/infra"; rm -f "$T/tries"; unset MEM BOOT EE LOGS STORED TAG TAG_FAILS DIRTY GITERR BUSY OWN_PORTS PLUGIN COMPOSE_V STANDALONE STANDALONE_OUT; COMPOSE_FORM=""; NA_DOMAIN=example.com NA_EMAIL=owner@shop.io NA_HTTP_PORT=80 NA_HTTPS_PORT=443; }
run() { (set -e; "$@") > "$OUT" 2>&1 < /dev/null; }
calls() { grep -c "$1" "$CALLS"; }
# a folder's entries on one line
names() { local f out=""; for f in "$1"/*; do out="$out ${f##*/}"; done; echo "${out# }"; }
val() { sed -n "s/^$1='\(.*\)'\$/\1/p" "$NA_ENV_FILE"; }
mode() { stat -c %a "$1" 2> /dev/null || stat -f %Lp "$1"; }

# --- the settings
reset; run write_env; rc=$?; first=$(cat "$OUT")
expect "write_env: the file has mode 600" "$rc:$(mode "$NA_ENV_FILE")" "0:600"
missing=""
# shellcheck disable=SC2013 # one name a line, no spaces in a name
for n in $(grep -oE '\$\{[A-Z0-9_]+:\?' "$COMPOSE" | sed 's/^..//; s/:?$//' | sort -u); do
  [ -n "$(val "$n")" ] || missing="$missing $n"
done
expect "every setting the compose file requires is set" "$missing" ""
expect "SECRETS_KEY decodes to 32 bytes" "$(val SECRETS_KEY | openssl base64 -d -A | wc -c | tr -d ' ')" 32
generated=$(for n in $GENERATED SECRETS_KEY; do val "$n"; done)
expect "the generated values all differ" "$(printf '%s\n' "$generated" | sort -u | grep -c .)" "$(printf '%s\n' "$generated" | grep -c .)"
expect "the passwords are hex (they go inside URLs)" "$(for n in $GENERATED; do val "$n"; done | grep -cvE '^[0-9a-f]{48}$')" 0
before=$(cat "$NA_ENV_FILE"); run write_env
expect "a second write_env leaves the file as it was" "$?:$(cat "$NA_ENV_FILE")" "0:$before"
says "Keeping $NA_ENV_FILE: it holds this install's passwords." "it says why it keeps it"
leaked=0; for v in $generated; do case "$first$(cat "$OUT")" in *"$v"*) leaked=$((leaked + 1)) ;; esac; done
expect "nothing either run printed holds a generated value" "$leaked" 0
expect "no file is left half written" "$(ls "$T/infra")" selfhost.env

# --- the addresses
expect "the app" "$(val APP_ORIGIN)" "https://example.com"
expect "the MCP server" "$(val MCP_ORIGIN)" "https://mcp.example.com"
expect "the tag host" "$(val TAG_HOST)" "t.example.com"
expect "the cookie's domain" "$(val COOKIE_DOMAIN)" ".example.com"
expect "only the installer may sign up" "$(val SIGNUP_EMAILS)" "owner@shop.io"
expect "mail goes to the log" "$(val MAILER)" "log"
expect "the default ports aren't written" "$(grep -c '_PORT=' "$NA_ENV_FILE")" 0
reset; NA_DOMAIN=selfhost.localhost NA_HTTP_PORT=18080 NA_HTTPS_PORT=18443; run write_env
expect "local mode: the app's address carries the port" "$(val APP_ORIGIN)" "https://selfhost.localhost:18443"
expect "local mode: the tag host too" "$(val TAG_HOST)" "t.selfhost.localhost:18443"
expect "local mode: the cookie's domain has no port" "$(val COOKIE_DOMAIN)" ".selfhost.localhost"
expect "local mode: the ports are written" "$(val NA_HTTP_PORT):$(val NA_HTTPS_PORT)" "18080:18443"

reset; NA_EMAIL=""; run write_env
expect "write_env refuses an empty address (SIGNUP_EMAILS would open sign-up to anyone)" "$?:$([ -f "$NA_ENV_FILE" ] && echo file)" "1:"
says "That doesn't look like an email address." "it says so"

# Docker Compose reads the file as written: every required setting resolves (a parse only, where Docker is here)
# with whichever form of Compose is here (the plugin, or the standalone docker-compose); none, skipped
parse=()
if command docker compose version > /dev/null 2>&1; then parse=(command docker compose)
elif [ -n "$(type -P docker-compose)" ]; then parse=(command docker-compose)
fi
if [ "${#parse[@]}" -gt 0 ]; then
  reset; run write_env
  "${parse[@]}" --env-file "$NA_ENV_FILE" -f "$COMPOSE" config -q > "$OUT" 2>&1
  expect "compose config takes the written file" "$?" 0
else
  echo "skip the compose parse: no Docker Compose here"
fi

# --- install
reset; run install_main
expect "install: builds, starts, signs in, smoke tests" "$?:$(calls ' build'):$(calls ' up -d --wait --wait-timeout 900'):$(calls 'selfhost-smoke.ts')" "0:1:1:1"
says "Point these three names at this server: example.com, mcp.example.com, t.example.com" "it names the DNS names"
says "Use A records only (no AAAA), and put no proxy or CDN in front of the server." "it says A records only, no proxy"
says "Keep a copy of SECRETS_KEY from $NA_ENV_FILE somewhere safe" "it says to keep SECRETS_KEY"
says "Step 6: the open build ok" "it ends with the smoke test"
reset; NA_DOMAIN=selfhost.localhost NA_HTTPS_PORT=18443; run install_main
expect "install in local mode: no DNS names" "$?:$(grep -c 'Point these' "$OUT")" "0:0"
expect "local mode: curl takes Caddy's own certificates" "$(grep -c -- ' -k ' "$CALLS")" 3
expect "local mode: curl goes to this server on the install's port" "$(grep -c -- '--resolve t.selfhost.localhost:18443:127.0.0.1' "$CALLS")" 3
reset; NA_IMAGE_PREFIX=ghcr.io/someone/nextanalytica run install_main
expect "install with another image prefix pulls, never builds" "$(calls ' pull'):$(calls ' build')" "1:0"

reset; BUSY=443; run install_main
expect "install refuses a busy port, before writing anything" "$?:$([ -f "$NA_ENV_FILE" ] && echo file)" "1:"
says "Port 443 is in use. Free it, or set NA_HTTPS_PORT." "it names the port and the setting"
reset; MEM=4294967296; run install_main
expect "install refuses a small server" "$?:$([ -f "$NA_ENV_FILE" ] && echo file)" "1:"
says "This server has 4.0 GB of memory for Docker; nextanalytica needs 8 GB." "it says how much it has and needs"
for e in "" "owner shop@x.io" "a,b@shop.io" "owner@localhost" "a@b@shop.io" "o'wner@shop.io"; do
  reset; NA_EMAIL=$e; run install_main
  expect "install refuses the address [$e] before writing anything" "$?|$([ -f "$NA_ENV_FILE" ] && echo file)|$(calls ' build')" "1||0"
done
says "That doesn't look like an email address." "it says so"
reset; NA_DOMAIN="https://example.com"; run install_main
expect "install refuses a domain that isn't one" "$?:$([ -f "$NA_ENV_FILE" ] && echo file)" "1:"

# --- smoke
reset; run write_env; : > "$CALLS"; run smoke_main
expect "smoke: six steps" "$?:$(grep -c '^Step [1-6]: .* ok$' "$OUT")" "0:6"
expect "the keys never reach a command line" "$(grep -cF -e "$SERVER_KEY" -e "$AGENT_KEY" "$CALLS")" 0
expect "they go to curl in header files" "$(grep -cF "Authorization: Bearer $SERVER_KEY" "$T/headers"):$(grep -cF "Authorization: Bearer $AGENT_KEY" "$T/headers")" "1:1"
expect "every request goes to this server" "$(grep '^curl' "$CALLS" | grep -vc -- '--resolve t.example.com:443:127.0.0.1')" 0
expect "outside local mode no curl skips the certificate check" "$(grep '^curl' "$CALLS" | grep -c -- ' -k ')" 0
expect "each try gives up after 5 s" "$(grep '^curl' "$CALLS" | grep -vc -- ' -m 5 ')" 0
expect "the count in ClickHouse names the event" "$(grep -c "exec -T clickhouse sh -c .* SELECT count() FROM nextanalytica.events WHERE project_id = 'p-1' AND name = 'selfhost_smoke_" "$CALLS")" 1

: > "$CALLS"; TAG=down; run smoke_main
expect "smoke stops at the tag" "$?:$(calls 'exec -T clickhouse')" "1:0"
says "Smoke test failed at step 2 (the tag)" "it names the step that failed"
says "Are the three DNS names set?" "outside local mode it asks about DNS"
TAG=ok BOOT=fail; run smoke_main
expect "smoke stops at the bootstrap" "$?" 1
says "Smoke test failed at step 1 (the bootstrap): selfhost-smoke: EDGE_ADMIN_URL and EDGE_ADMIN_TOKEN are needed" "with the bootstrap's own reason"
BOOT=ok STORED=0; run smoke_main
says "Smoke test failed at step 4 (stored)" "an event never stored stops at step 4"
unset STORED; : > "$CALLS"; run smoke_main
expect "the open build is asked of the API's own loader, in its container" "$?:$(calls 'exec -T api node_modules/.bin/tsx --input-type=module -e .*loadEe("api")')" "0:1"
EE=loaded; run smoke_main
expect "smoke stops at an image that carries ee/, after the five steps" "$?:$(grep -c '^Step [1-5]: .* ok$' "$OUT")" "1:5"
says "Smoke test failed at step 6 (the open build): this install's images carry ee/" "it names the step and the reason"
says "leave NA_IMAGE_PREFIX unset and run ./scripts/selfhost.sh upgrade" "and what to do"
EE=broken; run smoke_main
says "Smoke test failed at step 6 (the open build): tsx: not found" "a probe that can't run fails the step with its own reason"
unset EE

# --- signin
reset; run write_env; : > "$CALLS"
LOGS="$(mail a@x.io OLDone_1)
{\"level\":\"info\",\"msg\":\"starting\"}
$(mail a@x.io NEWtwo-2)
$(mail b@x.io OTHER3)"
run signin_main A@x.io
expect "signin prints the newest link for that address" "$?:$(cat "$OUT")" "0:Sign in at https://example.com/api/signin/link?t=nal_NEWtwo-2 (it works once, for 15 minutes)."
expect "it asks the API from inside its container" "$(calls 'exec -T api node -e .* a@x.io')" 1
invite() { printf '{"level":"info","msg":"mail","to":"%s","subject":"Join shop.io on nextanalytica","text":"owner@shop.io invited you to the analytics of shop.io on nextanalytica, as a member.\\nJoin: %s/api/invites/accept?t=nai_%s\\nThe link signs you in and works for 7 days."}' "$1" "${3:-https://example.com}" "$2"; }
LOGS="$(invite m@x.io OLDinv_1)
$(invite m@x.io NEWinv-2)
$(invite n@x.io OTHERinv)
$(invite m@x.io FOREIGN https://evil.example)
$(mail m@x.io SIGNIN)"
run signin_main m@x.io
expect "an invited address: its newest invite link of this install after its sign-in link" "$?:$(cat "$OUT")" "0:Sign in at https://example.com/api/signin/link?t=nal_SIGNIN (it works once, for 15 minutes).
They were invited to a project: https://example.com/api/invites/accept?t=nai_NEWinv-2 joins it (it signs them in too)."
LOGS=""; run signin_main c@x.io
expect "no link for that address: exit 1" "$?" 1
says "No sign-in link for c@x.io in the log. Only addresses in SIGNUP_EMAILS and people a member invited can sign in." "it says who can sign in"

# --- upgrade
reset; run write_env; : > "$CALLS"; DIRTY=1; run upgrade_main
expect "upgrade refuses a checkout with local changes, before the dump" "$?:$(calls pg_dumpall):$(calls 'pull --ff-only')" "1:0:0"
says "This checkout has local changes; commit or stash them, then run upgrade again." "it says what to do"
DIRTY=0; : > "$CALLS"; run upgrade_main
expect "upgrade: dump, pull, build, up, smoke, in order" "$?:$(grep -oE 'pg_dumpall|pull --ff-only| build | up -d|selfhost-smoke' "$CALLS" | tr '\n' ';')" \
  "0:pg_dumpall;pull --ff-only; build ; up -d;selfhost-smoke;"
dump=$(ls "$T/infra/selfhost-backups"/pg-*.sql.gz)
expect "the dump is kept beside the settings, mode 600" "$(mode "$dump"):$(gzip -dc "$dump")" "600:-- a dump"

# --- fix round 1
# openssl missing or failing: nothing is written, not even half a file
reset
# shellcheck disable=SC2317 # called by the sourced script
openssl() { return 1; }
run write_env
expect "a failing openssl: exit 1, no settings file, no temp file" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Couldn't generate this install's passwords (openssl failed); nothing was written." "it says openssl failed"
reset
# shellcheck disable=SC2317 # called by the sourced script
openssl() { :; }
run write_env
expect "an openssl that prints nothing: exit 1, nothing written" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Couldn't generate this install's passwords (openssl failed); nothing was written." "it says so"
unset -f openssl
reset
# shellcheck disable=SC2123 # nothing on PATH, on purpose
PATH=$T/empty run install_main
expect "install without openssl: refused before anything" "$?|$(ls -A "$T/infra" 2> /dev/null)|$(calls 'compose -p')" "1||0"
says "Install openssl first." "it says to install openssl"

# a settings file missing a setting the compose file requires
reset; run write_env; grep -v '^TAG_HOST=' "$NA_ENV_FILE" > "$T/env.cut"; cat "$T/env.cut" > "$NA_ENV_FILE"; : > "$CALLS"
run install_main
expect "install with a settings file missing a setting: stops before compose" "$?:$(calls 'compose -p')" "1:0"
says "$NA_ENV_FILE is missing TAG_HOST. Fix it, or move the file away to start a new install (its passwords go with it)." "it names the setting"
: > "$CALLS"; run upgrade_main
expect "upgrade with it: stops before compose and the dump" "$?:$(calls 'compose -p')" "1:0"
says "$NA_ENV_FILE is missing TAG_HOST." "it names the setting"

# signin prints only this install's own link
reset; run write_env; : > "$CALLS"
LOGS="$(mail a@x.io OWN_1)
$(mail a@x.io x https://evil.example)
{\"level\":\"info\",\"msg\":\"mail\",\"to\":\"a@x.io\",\"subject\":\"Join shop.io on nextanalytica\",\"text\":\"Join: https://example.com/api/signin/link?t=nal_FROMNAME\"}"
run signin_main a@x.io
expect "a newer foreign link in the log: the install's own is printed" "$?:$(cat "$OUT")" "0:Sign in at https://example.com/api/signin/link?t=nal_OWN_1 (it works once, for 15 minutes)."
LOGS="$(mail a@x.io x https://evil.example)"; run signin_main a@x.io
expect "only a foreign link: none printed" "$?:$(grep -c evil "$OUT")" "1:0"

# ports are numbers from 1 to 65535, checked before anything is written
for p in 99999 0 8o4 ""; do
  reset; NA_HTTPS_PORT=$p; run install_main
  expect "install refuses NA_HTTPS_PORT [$p]" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
done
says "NA_HTTPS_PORT must be a port number." "it names the setting"
reset; NA_HTTP_PORT=-1; run install_main
expect "install refuses NA_HTTP_PORT -1" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "NA_HTTP_PORT must be a port number." "it names the setting"
reset; NA_HTTPS_PORT=70000; run write_env
expect "write_env refuses a bad port too" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"

# the waits end at their deadline, not after a count of tries
reset; run write_env; : > "$CALLS"; TAG_FAILS=2; run smoke_main
expect "step 2 waits for the tag: ok on the third try" "$?:$(grep -c '/t.js' "$CALLS")" "0:3"
says "Step 5: read by your agent ok" "and the smoke test goes on"
rm -f "$T/tries"; : > "$CALLS"; TAG=down; run smoke_main
expect "step 2 gives up after 60 s" "$?:$(grep -c '/t.js' "$CALLS")" "1:31"
says "Smoke test failed at step 2 (the tag)" "with the brief's message"
expect "a smoke run of its own gives no install hint" "$(grep -c 'Once the three names' "$OUT")" 0
TAG=ok STORED=0; : > "$CALLS"; run smoke_main
expect "step 4 gives up after 60 s" "$?:$(calls 'exec -T clickhouse')" "1:31"

# the ClickHouse password stays in the container's environment
reset; run write_env; : > "$CALLS"; run smoke_main
expect "clickhouse-client gets no user or password on its command line" "$(grep 'exec -T clickhouse' "$CALLS" | grep -c -e '--password' -e '--user')" 0
expect "it runs the count as the brief's sh -c" "$(grep -c "exec -T clickhouse sh -c clickhouse-client --connect_timeout 5 --receive_timeout 10 --query \"\$0\" SELECT count()" "$CALLS")" 1

# upgrade tells a git error from local changes
reset; run write_env; : > "$CALLS"; GITERR=1; run upgrade_main
expect "upgrade where git can't read the checkout: stops before the dump" "$?:$(calls pg_dumpall)" "1:0"
says "git couldn't read this checkout: fatal: not a git repository (or any of the parent directories): .git" "with git's own message"
expect "it doesn't call that local changes" "$(grep -c 'local changes' "$OUT")" 0

# the address checks are whitelists
for e in 'a\b@shop.io' 'o"wner@shop.io' 'a@x..io' 'a@-x.io' 'a@203.0.113.5' 'a@shop.io;b'; do
  reset; NA_EMAIL=$e; run install_main
  expect "install refuses the address [$e]" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
done
reset; NA_EMAIL=Owner@Shop.IO; run install_main
expect "an upper-case address is stored lower-case" "$?:$(val NA_EMAIL):$(val SIGNUP_EMAILS)" "0:owner@shop.io:owner@shop.io"
reset; NA_EMAIL=Owner@Shop.IO; run write_env
expect "write_env lower-cases it too" "$?:$(val SIGNUP_EMAILS)" "0:owner@shop.io"
reset; NA_DOMAIN=203.0.113.5; run install_main
expect "install refuses an IP address" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Use a domain name, not an IP address: certificates need one." "it says why"

# the compose call, the real Docker check, the real port probe
reset; run write_env; : > "$CALLS"; dc ps
expect "dc names the project, the settings and the compose file" "$(tail -n 1 "$CALLS")" \
  "compose -p nextanalytica-selfhost --env-file $NA_ENV_FILE -f $ROOT/infra/compose.selfhost.yaml ps "
# shellcheck disable=SC2123 # nothing on PATH, on purpose
(unset -f docker; PATH=$T/empty; need_docker) > "$OUT" 2>&1
expect "no docker on PATH: refused" "$?" 1
says "Install Docker first: https://docs.docker.com/engine/install/" "it says where to get it"
if (: < /dev/tcp/127.0.0.1/59999) 2> /dev/null; then
  echo "skip the real port probe: something answers on 59999"
else
  real_port_free 59999; expect "the real port probe finds a free port free" "$?" 0
fi

# install's smoke run stopping at the tag outside local mode: the last line says what to do next
reset; TAG=down; run install_main
expect "install, the tag not reachable yet: exit 1" "$?" 1
expect "its last line says to run smoke once DNS is set" "$(tail -n 1 "$OUT")" "Once the three names point here, run: ./scripts/selfhost.sh smoke"
reset; NA_DOMAIN=selfhost.localhost; TAG=down; run install_main
expect "in local mode, no DNS hint" "$?:$(grep -c 'Once the three names' "$OUT")" "1:0"

# --- fix round 2
# a port with a leading zero would land in the addresses as written (https://host:0443)
for p in 0443 0080 00001; do
  reset; NA_HTTPS_PORT=$p; run install_main
  expect "install refuses NA_HTTPS_PORT [$p]" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
  says "NA_HTTPS_PORT must be a port number." "it names the setting"
done
reset; NA_HTTP_PORT=0080; run write_env
expect "write_env refuses NA_HTTP_PORT 0080" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
for p in 443 80 18443 1 65535; do
  if valid_port "$p"; then ok "port $p is taken"; else no "port $p is taken"; fi
done

# a write that fails partway (a full disk): the lines after the secrets never land, and nothing is kept
reset
# shellcheck disable=SC2317,SC2059 # called by the sourced script, with its own format strings
printf() { case "$1" in *"='"*) return 1 ;; esac; builtin printf "$@"; } # every NAME='…' line after the secrets fails
run write_env; rc=$?
unset -f printf
expect "a write failing partway: exit 1, no settings file, no temp file" "$rc:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Couldn't write $NA_ENV_FILE (is the disk full?); nothing was kept." "it says nothing was kept"

# either form of Compose: the plugin first, else the standalone docker-compose
reset; run write_env; : > "$CALLS"; need_docker; dc ps
expect "the plugin: dc runs docker compose" "$COMPOSE_FORM:$(tail -n 1 "$CALLS")" \
  "plugin:compose -p nextanalytica-selfhost --env-file $NA_ENV_FILE -f $ROOT/infra/compose.selfhost.yaml ps "
reset; run write_env; : > "$CALLS"; PLUGIN=no STANDALONE=yes; need_docker; dc ps
expect "only the standalone: dc runs docker-compose, with the same project, settings and file" "$COMPOSE_FORM:$(tail -n 1 "$CALLS")" \
  "standalone:docker-compose -p nextanalytica-selfhost --env-file $NA_ENV_FILE -f $ROOT/infra/compose.selfhost.yaml ps "
reset; PLUGIN=no STANDALONE=yes; run install_main
expect "install with only the standalone form: every compose call goes through it" "$?:$(grep -c '^compose -p' "$CALLS"):$(grep -c '^docker-compose -p' "$CALLS")" "0:0:$(grep -c ' -p ' "$CALLS")"
reset; PLUGIN=no; run install_main
expect "neither form: refused" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Install Docker first: https://docs.docker.com/engine/install/" "with the install message"
reset; COMPOSE_V=2.0.1; run install_main
expect "a plugin older than 2.1.1: refused" "$?:$(ls -A "$T/infra" 2> /dev/null)" "1:"
says "Docker Compose 2.1.1 or later is needed (found 2.0.1)." "it names the version found"
reset; PLUGIN=no STANDALONE=yes STANDALONE_OUT="docker-compose version 1.29.2, build 5becea4c"; run install_main
expect "Compose v1: refused" "$?" 1
says "Docker Compose 2.1.1 or later is needed (found 1.29.2)." "it names the version found"
reset; COMPOSE_V=2.1.1; run need_docker
expect "2.1.1 itself is enough" "$?" 0
reset; COMPOSE_V=2.10.0; run need_docker
expect "2.10.0 is newer than 2.1.1 (compared as numbers)" "$?" 0

# --- final fix wave
# a re-run of install on a running stack: the ports are the settings file's, and the install's own Caddy holds them
reset; NA_DOMAIN=selfhost.localhost NA_HTTP_PORT=18480 NA_HTTPS_PORT=18443; run write_env; before=$(cat "$NA_ENV_FILE"); : > "$CALLS"
NA_HTTP_PORT=80 NA_HTTPS_PORT=443 BUSY="18480 18443"
OWN_PORTS="0.0.0.0:18480->80/tcp, [::]:18480->80/tcp, 0.0.0.0:18443->443/tcp, 0.0.0.0:18443->443/udp"
run install_main
expect "a re-run on the running stack: no port complaint, smoke runs" "$?:$(grep -c 'in use' "$OUT"):$(calls 'selfhost-smoke.ts')" "0:0:1"
expect "it keeps the settings file byte for byte" "$(cat "$NA_ENV_FILE")" "$before"
expect "it asks Docker about this project's containers only" "$(calls 'ps --filter label=com.docker.compose.project=nextanalytica-selfhost ')" 2
NA_HTTP_PORT=80 NA_HTTPS_PORT=443 BUSY="80 443" OWN_PORTS=""; : > "$CALLS"; run install_main
expect "a re-run checks the settings file's ports, not the environment's" "$?:$(grep -c 'in use' "$OUT")" "0:0"
BUSY="18443" OWN_PORTS=""; : > "$CALLS"; run install_main
expect "a re-run where something else holds a port: refused" "$?:$(calls ' build')" "1:0"
says "Port 18443 is in use. Free it, or set NA_HTTPS_PORT." "with today's message"
BUSY="18443" OWN_PORTS="0.0.0.0:28443->443/tcp, 0.0.0.0:118443->443/tcp"; run install_main
expect "the project's own containers on other ports don't excuse it" "$?" 1
says "Port 18443 is in use. Free it, or set NA_HTTPS_PORT." "with today's message"

# a settings file inside the checkout, other than infra/selfhost.env, would be copied into the images (COPY . /app)
REAL_ROOT=$ROOT; ROOT=$T/repo; mkdir -p "$T/repo/infra" "$T/repo/scripts" "$T/outside"; cp "$COMPOSE" "$T/repo/infra/"; ln -s "$T/repo" "$T/link"
clean_repo() { rm -rf "$T"/repo/selfhost* "$T"/repo/infra/selfhost* "$T/repo/infra/new" "$T/outside/link.env"; }
inside="Keep the settings file outside the repository folder, or at infra/selfhost.env: inside it, the next build would copy its passwords into the images."
for f in "$T/repo/selfhost.env" "$T/repo/infra/../selfhost.env" "$T/repo/infra/new/../../selfhost.env" "$T/link/selfhost.env" "$T/repo/infra/selfhost.env.copy"; do
  reset; clean_repo; NA_ENV_FILE=$f; run install_main
  expect "install refuses the settings file [${f#"$T"/}] before anything" "$?|$(find "$T/repo" -name 'selfhost.env*' | wc -l | tr -d ' ')|$(calls 'compose -p')" "1|0|0"
  says "$inside" "it says where to keep it"
done
reset; clean_repo; ROOT=$T/link; NA_ENV_FILE=$T/repo/selfhost.env; run install_main
expect "a checkout reached through a link: refused all the same" "$?|$(calls 'compose -p')" "1|0"
reset; clean_repo; ROOT=$T/repo; ln -s "$T/repo/selfhost.env" "$T/outside/link.env"; NA_ENV_FILE=$T/outside/link.env; run install_main
expect "a link outside that points inside: refused" "$?|$(find "$T/repo" -name 'selfhost.env*' | wc -l | tr -d ' ')" "1|0"
reset; clean_repo; NA_ENV_FILE=$T/outside/na.env; run write_env; cp "$NA_ENV_FILE" "$T/repo/selfhost.env"; NA_ENV_FILE=$T/repo/selfhost.env; : > "$CALLS"
run upgrade_main
expect "upgrade refuses it too, before the dump" "$?|$(calls pg_dumpall)|$(names "$T/repo")" "1|0|infra scripts selfhost.env"
for f in "$T/repo/infra/selfhost.env" "$T/link/infra/selfhost.env" "$T/outside/na.env"; do
  reset; clean_repo; rm -f "$T/outside/na.env"; NA_ENV_FILE=$f; run install_main
  expect "install takes the settings file [${f#"$T"/}]" "$?|$(calls 'selfhost-smoke.ts')" "0|1"
done
# a relative path is from the checkout: the script as it runs there
cp "$REAL_ROOT/scripts/selfhost.sh" "$T/repo/scripts/"
for f in selfhost.env ./infra/../selfhost.env; do
  reset; clean_repo
  (
    NA_ENV_FILE=$f
    # shellcheck disable=SC1091 # the copy clean_repo made
    source "$T/repo/scripts/selfhost.sh"
    port_free() { :; }
    install_main
  ) > "$OUT" 2>&1 < /dev/null
  expect "install refuses the relative settings file [$f]" "$?|$(find "$T/repo" -name 'selfhost.env*' | wc -l | tr -d ' ')" "1|0"
done
reset; clean_repo
(
  NA_ENV_FILE=infra/selfhost.env
  # shellcheck disable=SC1091 # the copy clean_repo made
  source "$T/repo/scripts/selfhost.sh"
  port_free() { :; }
  install_main
) > "$OUT" 2>&1 < /dev/null
expect "the default as a relative path works as today" "$?|$(names "$T/repo/infra")" "0|compose.selfhost.yaml selfhost.env"
ROOT=$REAL_ROOT; NA_ENV_FILE=$T/infra/selfhost.env

# --- the command line
run main; expect "no command: usage" "$?" 1
run main signin; expect "signin without an address: usage" "$?" 1

if [ "$failures" = 0 ]; then echo "all passed"; else echo "$failures failed"; exit 1; fi
