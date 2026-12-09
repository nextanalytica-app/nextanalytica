#!/usr/bin/env bash
# nextanalytica on your own server (self-host design 2026-12-06), from a checkout of the repository on that server:
#
#   scripts/selfhost.sh install          # checks the server, writes the settings once, builds, starts, signs you in
#   scripts/selfhost.sh upgrade          # dumps Postgres, pulls this checkout forward, builds, restarts, smoke tests
#   scripts/selfhost.sh smoke            # an event sent, stored and read back by an agent key, and the open build checked; names the step that failed
#   scripts/selfhost.sh signin <email>   # a sign-in link for that address, and its invite to a project if one waits, read from the API's log (no mail provider)
#
# The stack is infra/compose.selfhost.yaml, run as one compose project. Its settings are written once to
# infra/selfhost.env (mode 600, never overwritten): generated passwords and keys, the domain and the installer's
# address. It sends nothing to us. A domain ending in .localhost is local mode: certificates from Caddy's own
# authority (curl -k), no DNS names to set.
#
# Settings, from the environment: NA_PROJECT (nextanalytica-selfhost), NA_ENV_FILE (infra/selfhost.env), and for a run
# without questions NA_DOMAIN, NA_EMAIL, NA_HTTP_PORT (80), NA_HTTPS_PORT (443). NA_IMAGE_PREFIX set to another name
# than nextanalytica-selfhost pulls the images instead of building them.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
NA_PROJECT=${NA_PROJECT:-nextanalytica-selfhost}
NA_ENV_FILE=${NA_ENV_FILE:-infra/selfhost.env}
case "$NA_ENV_FILE" in /*) ;; *) NA_ENV_FILE=$ROOT/$NA_ENV_FILE ;; esac
NA_DOMAIN=${NA_DOMAIN:-}
NA_EMAIL=${NA_EMAIL:-}
NA_HTTP_PORT=${NA_HTTP_PORT:-80}
NA_HTTPS_PORT=${NA_HTTPS_PORT:-443}
# the passwords and tokens write_env generates (hex: they go inside connection URLs), then SECRETS_KEY
GENERATED="PG_OWNER_PASSWORD PG_PASSWORD_APP_API PG_PASSWORD_CONNECTOR PG_PASSWORD_SCHEDULER PG_PASSWORD_SYNC
  PG_PASSWORD_RETENTION PG_PASSWORD_CAPTURE CH_OWNER_PASSWORD CH_PASSWORD_NA_AGENT CH_PASSWORD_NA_REPORT
  CH_PASSWORD_NA_INGEST CH_PASSWORD_NA_WORKER CH_PASSWORD_NA_MCP METRICS_TOKEN EDGE_VERIFY_TOKEN EDGE_ADMIN_TOKEN
  MCP_SERVICE_TOKEN"
DOMAIN_RE='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
LOCAL_PART_RE='^[a-z0-9._%+-]+$'
SMOKE_DIR=""
FROM_INSTALL=""
COMPOSE_FORM="" # plugin (docker compose) or standalone (docker-compose): need_docker finds it

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }
usage() { die "usage: scripts/selfhost.sh install | upgrade | smoke | signin <email>"; }
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
# the env file as people read it: relative to the checkout when it is inside it
env_name() { case "$NA_ENV_FILE" in "$ROOT"/*) printf '%s' "${NA_ENV_FILE#"$ROOT"/}" ;; *) printf '%s' "$NA_ENV_FILE" ;; esac; }
# one value of the env file, or of another file given second (each is NAME='value'), without sourcing it
env_get() { sed -n "s/^$1='\(.*\)'\$/\1/p" "${2:-$NA_ENV_FILE}" 2> /dev/null | tail -n 1; }
local_mode() { case "$1" in *.localhost) return 0 ;; esac; return 1; }
# a path with its links and .. resolved; the folders at its end need not exist yet (shell builtins, readlink aside)
real_path() {
  local p=$1 t dir base rest="" out="" c parts=()
  while [ -L "$p" ]; do t=$(readlink "$p") || break; case "$t" in /*) p=$t ;; *) p=${p%/*}/$t ;; esac; done
  dir=${p%/*} base=${p##*/}
  while [ -n "$dir" ] && [ ! -d "$dir" ]; do rest=${dir##*/}${rest:+/$rest}; dir=${dir%/*}; done
  dir=$(cd -P "${dir:-/}" && pwd -P)
  IFS=/ read -r -a parts <<< "$rest"
  for c in ${parts[@]+"${parts[@]}"}; do
    case "$c" in "" | .) ;; ..) if [ -n "$out" ]; then out=${out%/*}; else dir=${dir%/*}; fi ;; *) out=$out/$c ;; esac
  done
  [ "$dir" != / ] || dir=""
  printf '%s' "$dir$out/$base"
}
# a settings file in the checkout is sent to every build (COPY . /app) unless .dockerignore leaves it out, as it does
# infra/selfhost.env and the dumps beside it
need_env_outside() {
  local root file
  root=$(cd -P "$ROOT" && pwd -P) file=$(real_path "$NA_ENV_FILE")
  case "$file" in
    "$root/infra/selfhost.env") ;;
    "$root"/*) die "Keep the settings file outside the repository folder, or at infra/selfhost.env: inside it, the next build would copy its passwords into the images." ;;
  esac
}
dc() {
  local args=(-p "$NA_PROJECT" --env-file "$NA_ENV_FILE" -f "$ROOT/infra/compose.selfhost.yaml")
  [ -n "$COMPOSE_FORM" ] || need_docker
  if [ "$COMPOSE_FORM" = standalone ]; then docker-compose "${args[@]}" "$@"; else docker compose "${args[@]}" "$@"; fi
}

# the settings the compose file requires (each ${NAME:?…}): an env file without one of them can't start the stack
required_names() { grep -oE '\$\{[A-Z0-9_]+:\?' "$ROOT/infra/compose.selfhost.yaml" | sed 's/^..//; s/:?$//' | sort -u; }
# the first required setting a file (the env file, or the one given) lacks; none, false
missing_setting() {
  local n
  for n in $(required_names); do
    if [ -z "$(env_get "$n" "${1:-}")" ]; then printf '%s' "$n"; return 0; fi
  done
  return 1
}
need_complete_env() {
  local n
  if n=$(missing_setting); then die "$(env_name) is missing $n. Fix it, or move the file away to start a new install (its passwords go with it)."; fi
}

# --- the checks before anything is written (whitelists, on lower-case input)
# a last label of digits only: an IP address, which gets no certificate
ip_like() { case "${1##*.}" in "" | *[!0-9]*) return 1 ;; esac; }
valid_domain() { [[ "$1" =~ $DOMAIN_RE ]] && [ "${#1}" -le 253 ] && ! ip_like "$1"; }
check_domain() {
  if ip_like "$1"; then die "Use a domain name, not an IP address: certificates need one."; fi
  valid_domain "$1" || die "That doesn't look like a domain. Enter it like example.com."
}
# one @, a plain local part, a host the domain rule takes
valid_email() { [ "${1//[^@]/}" = "@" ] && [[ "${1%@*}" =~ $LOCAL_PART_RE ]] && valid_domain "${1#*@}"; }
valid_port() { case "$1" in "" | 0* | *[!0-9]*) return 1 ;; esac; [ "${#1}" -le 5 ] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
check_ports() {
  valid_port "$NA_HTTP_PORT" || die "NA_HTTP_PORT must be a port number."
  valid_port "$NA_HTTPS_PORT" || die "NA_HTTPS_PORT must be a port number."
}
# nothing answers on 127.0.0.1:<port>
port_free() { if (: < "/dev/tcp/127.0.0.1/$1") 2> /dev/null; then return 1; fi; }
# a container of this install's own project publishes <port> (its Caddy, on a re-run): not a conflict
own_port() { docker ps --filter "label=com.docker.compose.project=$NA_PROJECT" --format '{{.Ports}}' 2> /dev/null | grep -qE ":$1->"; }
# Docker, and Compose as the plugin (docker compose) or else the standalone docker-compose, 2.1.1 or later (up --wait)
need_docker() {
  local out ver major minor patch
  command -v docker > /dev/null || die "Install Docker first: https://docs.docker.com/engine/install/"
  if out=$(docker compose version 2> /dev/null); then COMPOSE_FORM=plugin
  elif out=$(docker-compose version 2> /dev/null); then COMPOSE_FORM=standalone
  else die "Install Docker first: https://docs.docker.com/engine/install/"
  fi
  # the first x.y.z in what it printed ("Docker Compose version v2.29.1", "docker-compose version 1.29.2, build …")
  ver="" major=0 minor=0 patch=0
  if [[ "$out" =~ ([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
    ver=${BASH_REMATCH[0]} major=${BASH_REMATCH[1]} minor=${BASH_REMATCH[2]} patch=${BASH_REMATCH[3]}
  fi
  if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && { [ "$minor" -lt 1 ] || { [ "$minor" -eq 1 ] && [ "$patch" -lt 1 ]; }; }; }; then
    die "Docker Compose 2.1.1 or later is needed (found ${ver:-an unknown version})."
  fi
}
need_openssl() { command -v openssl > /dev/null || die "Install openssl first."; }
# at least 7.5 GiB for Docker: an 8 GB server, less what its kernel keeps
need_memory() {
  local mem
  mem=$(docker info --format '{{.MemTotal}}' 2> /dev/null) || mem=0
  case "$mem" in "" | *[!0-9]*) mem=0 ;; esac
  if [ "$mem" -lt 8053063680 ]; then
    die "This server has $(awk -v b="$mem" 'BEGIN { printf "%.1f", b / 1073741824 }') GB of memory for Docker; nextanalytica needs 8 GB."
  fi
}

# --- the settings, written once: generated values never reach the screen, a log or a command line
gen_failed() { die "Couldn't generate this install's passwords (openssl failed); nothing was written."; }
write_env() {
  local suffix="" tmp n v secrets="" key
  if [ -f "$NA_ENV_FILE" ]; then say "Keeping $(env_name): it holds this install's passwords."; return 0; fi
  NA_EMAIL=$(lower "$NA_EMAIL") NA_DOMAIN=$(lower "$NA_DOMAIN") # as the API keeps them
  # empty, SIGNUP_EMAILS would let anyone on the internet make an account
  valid_email "$NA_EMAIL" || die "That doesn't look like an email address."
  check_domain "$NA_DOMAIN"
  check_ports
  [ "$NA_HTTPS_PORT" = 443 ] || suffix=":$NA_HTTPS_PORT"
  # every value made and checked before the file is begun: a failed openssl leaves nothing behind
  for n in $GENERATED; do
    v=$(openssl rand -hex 24 2> /dev/null) || gen_failed
    [[ "$v" =~ ^[0-9a-f]{48}$ ]] || gen_failed
    secrets="$secrets$n='$v'"$'\n'
  done
  key=$(openssl rand -base64 32 2> /dev/null) || gen_failed
  [[ "$key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || gen_failed # 32 bytes, base64
  mkdir -p "$(dirname "$NA_ENV_FILE")"
  tmp=$NA_ENV_FILE.new
  (
    umask 077
    {
      say "# nextanalytica on this server: written once by scripts/selfhost.sh install, never overwritten."
      say "# It holds this install's passwords and keys: keep it, and keep a copy of SECRETS_KEY somewhere safe."
      printf '%s' "$secrets"
      printf "SECRETS_KEY='%s'\n" "$key"
      printf "NA_DOMAIN='%s'\nNA_EMAIL='%s'\n" "$NA_DOMAIN" "$NA_EMAIL"
      printf "APP_ORIGIN='https://%s'\nMCP_ORIGIN='https://mcp.%s'\n" "$NA_DOMAIN$suffix" "$NA_DOMAIN$suffix"
      printf "TAG_HOST='t.%s'\nCOOKIE_DOMAIN='.%s'\n" "$NA_DOMAIN$suffix" "$NA_DOMAIN"
      printf "SIGNUP_EMAILS='%s'\nMAILER='log'\n" "$NA_EMAIL"
      [ "$NA_HTTP_PORT" = 80 ] || printf "NA_HTTP_PORT='%s'\n" "$NA_HTTP_PORT"
      [ "$NA_HTTPS_PORT" = 443 ] || printf "NA_HTTPS_PORT='%s'\n" "$NA_HTTPS_PORT"
    } > "$tmp"
  ) || { rm -f "$tmp"; die "Couldn't write $(env_name)."; }
  # the subshell's status is its last line's: a write failing partway (a full disk) shows only in what the file holds
  if missing_setting "$tmp" > /dev/null; then rm -f "$tmp"; die "Couldn't write $(env_name) (is the disk full?); nothing was kept."; fi
  chmod 600 "$tmp"
  mv "$tmp" "$NA_ENV_FILE"
  say "Wrote $(env_name)."
}

build_or_pull() {
  if [ "${NA_IMAGE_PREFIX:-nextanalytica-selfhost}" = nextanalytica-selfhost ]; then dc build; else dc pull; fi
}

install_main() {
  need_env_outside
  need_docker
  need_openssl
  need_memory
  if [ -f "$NA_ENV_FILE" ]; then # installed before: the domain, the address and the ports are the ones written then
    NA_DOMAIN=$(env_get NA_DOMAIN) NA_EMAIL=$(env_get NA_EMAIL)
    NA_HTTP_PORT=$(env_get NA_HTTP_PORT) NA_HTTPS_PORT=$(env_get NA_HTTPS_PORT)
    NA_HTTP_PORT=${NA_HTTP_PORT:-80} NA_HTTPS_PORT=${NA_HTTPS_PORT:-443}
  fi
  check_ports
  port_free "$NA_HTTP_PORT" || own_port "$NA_HTTP_PORT" || die "Port $NA_HTTP_PORT is in use. Free it, or set NA_HTTP_PORT."
  port_free "$NA_HTTPS_PORT" || own_port "$NA_HTTPS_PORT" || die "Port $NA_HTTPS_PORT is in use. Free it, or set NA_HTTPS_PORT."
  [ -n "$NA_DOMAIN" ] || read -r -p "Your domain (the app opens there, with mcp. and t. under it): " NA_DOMAIN || true
  NA_DOMAIN=$(lower "$NA_DOMAIN")
  check_domain "$NA_DOMAIN"
  [ -n "$NA_EMAIL" ] || read -r -p "Your email (the first account, and Let's Encrypt's notices): " NA_EMAIL || true
  NA_EMAIL=$(lower "$NA_EMAIL")
  valid_email "$NA_EMAIL" || die "That doesn't look like an email address."
  write_env
  need_complete_env
  build_or_pull
  dc up -d --wait --wait-timeout 900
  if ! local_mode "$NA_DOMAIN"; then
    say "Point these three names at this server: $NA_DOMAIN, mcp.$NA_DOMAIN, t.$NA_DOMAIN"
    say "Use A records only (no AAAA), and put no proxy or CDN in front of the server."
  fi
  say "Keep a copy of SECRETS_KEY from $(env_name) somewhere safe: it encrypts the credentials your sources store."
  signin_main "$NA_EMAIL"
  FROM_INSTALL=1
  smoke_main
}

# --- a sign-in link, asked of the API inside its container (before DNS and certificates) and read from its log
# shellcheck disable=SC2016 # JavaScript, run by node in the api container
SIGNIN_JS='fetch("http://127.0.0.1:8790/api/signin/email", { method: "POST",
  headers: { "content-type": "application/json", origin: new URL(process.env.PUBLIC_URL).origin },
  body: JSON.stringify({ email: process.argv[1] }) })
  .then(r => { if (!r.ok) console.error(`the API answered ${r.status}`); process.exit(r.ok ? 0 : 1); }, e => { console.error(e.message); process.exit(1); })'
signin_main() {
  local email since link app deadline
  email=$(lower "${1:-}")
  valid_email "$email" || die "That doesn't look like an email address."
  app=$(env_get APP_ORIGIN)
  [ -n "$app" ] || die "No settings in $(env_name): run scripts/selfhost.sh install first."
  since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  dc exec -T api node -e "$SIGNIN_JS" "$email" > /dev/null || die "The API didn't take the request (above). Is the stack up? docker compose -p $NA_PROJECT ps"
  deadline=$((SECONDS + 10))
  while :; do
    # a sign-in mail to that address, and in it a link to this install's own origin only
    link=$(dc logs --no-log-prefix --since "$since" api 2> /dev/null | grep -F '"msg":"mail"' | grep -F "\"to\":\"$email\"" |
      grep -F '"subject":"Your nextanalytica sign-in link"' | grep -oE "${app//./\\.}/api/signin/link\\?t=nal_[A-Za-z0-9_-]*" | tail -n 1) || link=""
    [ -z "$link" ] || break
    [ "$SECONDS" -lt "$deadline" ] || die "No sign-in link for $email in the log. Only addresses in SIGNUP_EMAILS and people a member invited can sign in."
    sleep 1
  done
  say "Sign in at $link (it works once, for 15 minutes)."
  # an invite to a project went to the log too (no mail provider): its link joins the project, which signing in doesn't
  link=$(dc logs --no-log-prefix api 2> /dev/null | grep -F '"msg":"mail"' | grep -F "\"to\":\"$email\"" |
    grep -oE "${app//./\\.}/api/invites/accept\\?t=nai_[A-Za-z0-9_-]*" | tail -n 1) || link=""
  [ -z "$link" ] || say "They were invited to a project: $link joins it (it signs them in too)."
}

# --- the smoke test: six steps against this server, whatever DNS says
# step 6 asks the API's own loader whether ee/ was loaded: a self-host runs the open build
# shellcheck disable=SC2016 # JavaScript, run by tsx in the api container
EE_JS='await (await import("@nextanalytica/platform/ee")).loadEe("api")'
# <step> <name> <reason> [a last line: what to do next]
fail_step() {
  printf '%s\n' "Smoke test failed at step $1 ($2): $3" >&2
  if [ -n "${4:-}" ]; then printf '%s\n' "$4" >&2; fi
  exit 1
}
smoke_main() {
  local domain port tag mcp out id server agent epoch code sql n deadline body reason hint=""
  local curl_opts
  domain=$(env_get NA_DOMAIN) port=$(env_get NA_HTTPS_PORT) tag=$(env_get TAG_HOST) mcp=$(env_get MCP_ORIGIN)
  [ -n "$domain" ] || die "No settings in $(env_name): run scripts/selfhost.sh install first."
  port=${port:-443}
  SMOKE_DIR=$(mktemp -d)
  trap 'rm -rf "$SMOKE_DIR"' EXIT
  curl_opts=(-sS -m 5 --resolve "$domain:$port:127.0.0.1" --resolve "mcp.$domain:$port:127.0.0.1" --resolve "t.$domain:$port:127.0.0.1")
  if local_mode "$domain"; then curl_opts+=(-k); fi

  # 1: the reserved project and its keys, from the API's container (its keys pushed to capture for real)
  out=$(dc exec -T api node_modules/.bin/tsx scripts/selfhost-smoke.ts 2> "$SMOKE_DIR/err") ||
    fail_step 1 "the bootstrap" "$(tail -n 1 "$SMOKE_DIR/err")"
  id=$(sed -n 's/^project_id=//p' <<< "$out") server=$(sed -n 's/^server_key=//p' <<< "$out") agent=$(sed -n 's/^agent_key=//p' <<< "$out")
  if [ -z "$id" ] || [ -z "$server" ] || [ -z "$agent" ]; then fail_step 1 "the bootstrap" "it printed no keys"; fi
  # the keys go to curl in header files, never as arguments
  (umask 077 && printf 'Authorization: Bearer %s\n' "$server" > "$SMOKE_DIR/server" && printf 'Authorization: Bearer %s\n' "$agent" > "$SMOKE_DIR/agent")
  say "Step 1: the bootstrap ok"

  # 2: the tag, within 60 s (on a first start Caddy is still getting its certificates)
  deadline=$((SECONDS + 60))
  while :; do
    code=$(curl "${curl_opts[@]}" -o /dev/null -w '%{http_code}' "https://$tag/t.js" 2> "$SMOKE_DIR/err") || true
    [ "$code" != 200 ] || break
    if [ "$SECONDS" -ge "$deadline" ]; then
      reason="https://$tag/t.js answered ${code:-nothing} $(tail -n 1 "$SMOKE_DIR/err")"
      if ! local_mode "$domain"; then
        reason="$reason. Are the three DNS names set? Caddy needs them to get certificates."
        [ -z "$FROM_INSTALL" ] || hint="Once the three names point here, run: ./scripts/selfhost.sh smoke"
      fi
      fail_step 2 "the tag" "$reason" "$hint"
    fi
    sleep 2
  done
  say "Step 2: the tag ok"

  # 3: an event, with the project's server key
  epoch=$(date +%s)
  code=$(curl "${curl_opts[@]}" -o /dev/null -w '%{http_code}' -H @"$SMOKE_DIR/server" -H 'content-type: application/json' \
    --data-binary "{\"events\":[{\"type\":\"custom\",\"user_id\":\"smoke-$epoch\",\"name\":\"selfhost_smoke_$epoch\"}]}" "https://$tag/s" 2> "$SMOKE_DIR/err") || true
  [ "$code" = 202 ] || fail_step 3 "an event" "https://$tag/s answered ${code:-nothing} $(tail -n 1 "$SMOKE_DIR/err")"
  say "Step 3: an event ok"

  # 4: stored in ClickHouse, within 60 s (each try bound by the client's own timeouts); clickhouse-client takes the owner's name and password from the container's
  # CLICKHOUSE_USER and CLICKHOUSE_PASSWORD, so neither is on a command line
  sql="SELECT count() FROM nextanalytica.events WHERE project_id = '$id' AND name = 'selfhost_smoke_$epoch'"
  deadline=$((SECONDS + 60))
  while :; do
    # shellcheck disable=SC2016 # $0 is the container's shell's
    n=$(dc exec -T clickhouse sh -c 'clickhouse-client --connect_timeout 5 --receive_timeout 10 --query "$0"' "$sql" 2> /dev/null) || n=0
    case "$n" in "" | *[!0-9]*) n=0 ;; esac
    [ "$n" -lt 1 ] || break
    [ "$SECONDS" -lt "$deadline" ] || fail_step 4 "stored" "the event wasn't in ClickHouse after 60 seconds: docker compose -p $NA_PROJECT logs capture ingest"
    sleep 2
  done
  say "Step 4: stored ok"

  # 5: read back over MCP with the read-only agent key, within 60 s
  deadline=$((SECONDS + 60))
  while :; do
    body=$(curl "${curl_opts[@]}" -H @"$SMOKE_DIR/agent" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
      --data-binary "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"get_person\",\"arguments\":{\"project\":\"$id\",\"id\":\"smoke-$epoch\"}}}" \
      "$mcp/mcp" 2> /dev/null) || body=""
    case "$body" in *"selfhost_smoke_$epoch"*) break ;; esac
    [ "$SECONDS" -lt "$deadline" ] || fail_step 5 "read by your agent" "$mcp/mcp didn't return the event after 60 seconds: docker compose -p $NA_PROJECT logs mcp"
    sleep 2
  done
  say "Step 5: read by your agent ok"

  # 6: the API's loader says ee/ is not loaded (the images were built without it)
  out=$(dc exec -T api node_modules/.bin/tsx --input-type=module -e "$EE_JS" 2> "$SMOKE_DIR/err") ||
    fail_step 6 "the open build" "$(tail -n 1 "$SMOKE_DIR/err")"
  case "$out" in
    *'"msg":"ee","service":"api","loaded":false'*) say "Step 6: the open build ok" ;;
    *) fail_step 6 "the open build" "this install's images carry ee/, which a self-host doesn't run (ee/LICENSE)" \
      "Build them from this checkout: leave NA_IMAGE_PREFIX unset and run ./scripts/selfhost.sh upgrade" ;;
  esac
}

# --- upgrade: a dump first, then this checkout moves forward and the stack follows (the migrations run first)
upgrade_main() {
  local dir dump err rc=0
  need_env_outside
  [ -f "$NA_ENV_FILE" ] || die "No settings in $(env_name): run scripts/selfhost.sh install first."
  need_complete_env
  # git diff --quiet: 1 is local changes; anything else is git failing
  err=$(git -C "$ROOT" diff --quiet HEAD -- 2>&1) || rc=$?
  case "$rc" in
    0) ;;
    1) die "This checkout has local changes; commit or stash them, then run upgrade again." ;;
    *) die "git couldn't read this checkout: $(printf '%s\n' "$err" | head -n 1)" ;;
  esac
  dir=$(dirname "$NA_ENV_FILE")/selfhost-backups
  mkdir -p "$dir"
  dump=$dir/pg-$(date -u +%Y%m%dT%H%M%SZ).sql.gz
  if ! (umask 077 && dc exec -T postgres pg_dumpall -U na | gzip > "$dump"); then
    rm -f "$dump"
    die "The Postgres dump failed, so nothing was changed."
  fi
  chmod 600 "$dump"
  say "Postgres dumped to $dump"
  git -C "$ROOT" pull --ff-only
  build_or_pull
  dc up -d --wait --wait-timeout 900
  smoke_main
}

main() {
  case "${1:-}" in
    install) [ $# -eq 1 ] || usage; install_main ;;
    upgrade) [ $# -eq 1 ] || usage; need_docker; upgrade_main ;;
    smoke) [ $# -eq 1 ] || usage; need_docker; smoke_main ;;
    signin) [ $# -eq 2 ] || usage; need_docker; signin_main "$2" ;;
    *) usage ;;
  esac
}

# one compound command, read whole before it runs: upgrade's git pull may change this file under it
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; exit $?; fi
