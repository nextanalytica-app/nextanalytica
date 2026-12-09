#!/usr/bin/env bash
# The plugin in a real WordPress with WooCommerce and the WP Consent API (WordPress Playground, no Docker):
#   integrations/wordpress/e2e/run.sh            starts WordPress on port 9411, runs every check, stops it
#   BASE=http://staging.shop.localhost:9411 integrations/wordpress/e2e/run.sh --no-server   against one already running
# Outgoing requests to nextanalytica are recorded by e2e/na-e2e.php, never sent. Prints "ok …" per check.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=staging.shop.localhost PORT=9411
B=${BASE:-http://$HOST:$PORT}
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT

if [[ "${1:-}" != "--no-server" ]]; then
  LOG=$(mktemp)
  npx -y @wp-playground/cli@latest server --port=$PORT --site-url="$B" --blueprint=e2e/blueprint.json \
    --mount="$PWD/nextanalytica:/wordpress/wp-content/plugins/nextanalytica" \
    --mount="$PWD/e2e/na-e2e.php:/wordpress/wp-content/mu-plugins/na-e2e.php" --login --workers=1 >"$LOG" 2>&1 &
  PID=$!
  trap 'kill $PID 2>/dev/null; rm -f "$JAR" "$LOG"' EXIT
  for _ in $(seq 1 300); do grep -q "Ready!" "$LOG" && break; kill -0 $PID 2>/dev/null || { cat "$LOG"; exit 1; }; sleep 1; done
fi

# a visitor (Playground logs the first request in; this cookie says that happened) and an admin (the jar)
visit() { curl -sf -b "playground_auto_login_already_happened=1" --resolve "$HOST:$PORT:127.0.0.1" "$@"; }
admin() { curl -sf -L -c "$JAR" -b "$JAR" --resolve "$HOST:$PORT:127.0.0.1" "$@"; }
step() { visit "$B/?na_e2e=$1&${2:-}"; }
# a field of a JSON answer: js <json> <expression on o>
js() { node -e 'const o=JSON.parse(process.argv[1]);const v=eval(process.argv[2]);process.stdout.write(typeof v=="string"?v:JSON.stringify(v))' "$1" "$2"; }
ok() { echo "ok $1"; }
check() { if [[ "$2" == "$3" ]]; then ok "$1"; else echo "failed: $1: expected [$3], got [$2]" >&2; exit 1; fi; }
count() { grep -o "$1" <<<"$2" | wc -l | tr -d ' '; }

# the first requests after boot redirect once (Playground's login, WooCommerce's first run): let them, as admin and visitor
admin "$B/wp-admin/" >/dev/null || true
visit -o /dev/null "$B/" || true

KEY=na_SDTrxafpzeO58tk2
SK=nask_$(printf 'a%.0s' $(seq 1 24))
check "setup" "$(js "$(step setup)" o.key)" "$KEY"

# --- the tag
home=$(visit "$B/")
check "one t.js on the page" "$(count 'src="https://t.nextanalytica.app/t.js"' "$home")" 1
check "the key on t.js, async, no version" "$(count "<script data-project=\"$KEY\" async data-wp-strategy=\"async\" id=\"nextanalytica-js\" src=\"https://t.nextanalytica.app/t.js\">" "$home")" 1
check "counting without consent by default" "$(count 'data-cookieless' "$home")" 0
check "the stand-in before t.js" "$(count 'id="nextanalytica-js-before"' "$home")" 1
check "the consent script with the WP Consent API" "$(count 'wp_listen_for_consent_change' "$home")" 1
step set "opt_nextanalytica_wait_for_consent=1" >/dev/null
check "waiting for consent" "$(count 'data-cookieless="off"' "$(visit "$B/")")" 1
step set "opt_nextanalytica_wait_for_consent=" >/dev/null

# --- an order on the order-received page, block theme and classic theme
for theme in twentytwentyfive storefront; do
  t=$(step theme "slug=$theme")
  o=$(step order)
  page=$(visit "$(js "$o" o.url)")
  check "$theme: the order call once" "$(count "n.order({\"ref\":\"$(js "$o" o.number)\",\"value\":49.9,\"currency\":\"EUR\"})" "$page")" 1
  check "$theme: no beacon without a server key" "$(count 'undelivered' "$page")" 0
  check "$theme: reloading doesn't send it again" "$(count 'n.order(' "$(visit "$(js "$o" o.url)")")" 0
  check "$theme: a wrong order key shows nothing" "$(count 'n.order(' "$(visit "$(js "$o" o.url | sed 's/key=wc_order_/key=wc_order_x/')")")" 0
  [[ $theme == twentytwentyfive ]] && check "twentytwentyfive is a block theme" "$(js "$t" o.block)" true
done
step theme "slug=twentytwentyfive" >/dev/null

# --- the server key: an order paid later
step set "opt_nextanalytica_server_key=$SK&opt_nextanalytica_server_key_at=1" >/dev/null
o=$(step order "unpaid=1"); id=$(js "$o" o.id)
check "a cheque order waits" "$(js "$o" o.status)" on-hold
check "paid later: a check in 30 minutes" "$(js "$(step paid "id=$id")" o.scheduled)" true
r=$(step check "id=$id")
check "the server sends it" "$(js "$r" o.http.length)" 1
check "with the server key" "$(js "$r" o.http[0].auth)" "Bearer $SK"
check "as an order for a guest" "$(js "$r" 'o.http[0].body.events[0].type+" "+o.http[0].body.events[0].user_id')" "order wc_order_$(js "$o" o.number)"
check "marked sent" "$(js "$r" o.meta._nextanalytica_server_sent)" true
check "checked twice, sent once" "$(js "$(step check "id=$id")" o.http.length)" 1

o=$(step order "admin=1&unpaid=1"); id=$(js "$o" o.id)
check "an admin order isn't the server's" "$(js "$(step paid "id=$id")" o.scheduled)" false

# --- an order whose page found the tag blocked
step set "x=1" >/dev/null
o=$(step order); id=$(js "$o" o.id); okey=$(js "$o" o.key)
page=$(visit "$(js "$o" o.url)")
check "the beacon on the page" "$(count 'wp-json\\/nextanalytica\\/v1\\/undelivered' "$page")" 1
# the body built by printf: bash 3.2 (macOS) brace-expands a literal {"a":1,"b":2} argument into two words
body() { printf '{"order":%s,"key":"%s"}' "$1" "$2"; }
post() { curl -s -b "playground_auto_login_already_happened=1" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' --resolve "$HOST:$PORT:127.0.0.1" "$B/wp-json/nextanalytica/v1/undelivered" -d "$1"; }
check "a wrong key: 204" "$(post "$(body "$id" wc_order_nope)")" 204
check "a wrong key changes nothing" "$(js "$(step meta "id=$id")" o._nextanalytica_beacon)" false
check "the right key: 204" "$(post "$(body "$id" "$okey")")" 204
m=$(step meta "id=$id")
check "the beacon is taken once" "$(js "$m" o._nextanalytica_beacon)" true
check "the page's send is undone" "$(js "$m" o._nextanalytica_sent)" false
r=$(step send "id=$id&attempt=1")
check "a send now" "$(js "$r" o.scheduled)" true
check "the server sends it" "$(js "$r" o.http.length)" 1
check "a second beacon: 204" "$(post "$(body "$id" "$okey")")" 204
check "and nothing is sent again" "$(js "$(step send "id=$id&attempt=1")" o.http.length)" 1

# --- a failing send: 3 tries, then counted
step set "opt_na_e2e_status=500&opt_nextanalytica_failed_orders=0" >/dev/null
o=$(step order "unpaid=1"); id=$(js "$o" o.id)
step paid "id=$id" >/dev/null
step check "id=$id" >/dev/null
check "a second try" "$(js "$(step send "id=$id&attempt=2")" o.scheduled)" true
r=$(step send "id=$id&attempt=3")
check "after 3 tries, counted as not sent" "$(js "$r" o.failed)" 1
check "and not marked sent" "$(js "$r" o.meta._nextanalytica_server_sent)" false
step set "opt_na_e2e_status=202" >/dev/null

# --- waiting for consent, and the buyer hasn't agreed
step set "opt_nextanalytica_wait_for_consent=1&opt_na_e2e_consent_type=optin" >/dev/null
o=$(step order); id=$(js "$o" o.id)
check "no order call without a yes" "$(count 'n.order(' "$(visit "$(js "$o" o.url)")")" 0
check "skipped for good" "$(js "$(step meta "id=$id")" o._nextanalytica_skip)" true
check "the server doesn't send it either" "$(js "$(step check "id=$id")" o.http.length)" 0
o=$(step order); id=$(js "$o" o.id)
check "with a yes, the order call" "$(count 'n.order(' "$(visit -b 'wp_consent_statistics=allow' "$(js "$o" o.url)")")" 1
o=$(step order "unpaid=1"); id=$(js "$o" o.id)
visit -o /dev/null "$(js "$o" o.url)"
check "an unpaid order without a yes is skipped too" "$(js "$(step meta "id=$id")" o._nextanalytica_skip)" true
step paid "id=$id" >/dev/null
check "and the server doesn't send it once paid" "$(js "$(step check "id=$id")" o.http.length)" 0
step set "opt_nextanalytica_wait_for_consent=&opt_na_e2e_consent_type=" >/dev/null

# --- a language plugin puts languages on subdomains: still the live site
step set "opt_na_e2e_lang=de" >/dev/null
check "the tag on a language subdomain" "$(count 't.nextanalytica.app/t.js' "$(visit "$B/")")" 1
step set "opt_na_e2e_lang=" >/dev/null

# --- disconnected: nothing from the server either
step set "opt_nextanalytica_project_key=" >/dev/null
o=$(step order "unpaid=1"); id=$(js "$o" o.id)
check "no key, no server send" "$(js "$(step paid "id=$id")" o.scheduled)" false
step set "opt_nextanalytica_project_key=$KEY" >/dev/null
check "Disconnect removes the server key too" "$(js "$(step disconnect)" o.server_key)" ""
step set "opt_nextanalytica_project_key=$KEY&opt_nextanalytica_server_key=$SK" >/dev/null

# --- a staging copy at a subdomain of the connected host
step set "opt_nextanalytica_connected_host=shop.localhost" >/dev/null
check "no tag on a staging subdomain" "$(count 't.nextanalytica.app/t.js' "$(visit "$B/")")" 0
check "the admin notice" "$(count 'This is the live site' "$(admin "$B/wp-admin/")")" 1
step set "opt_nextanalytica_connected_host=other.example" >/dev/null
check "another host keeps the tag" "$(count 't.nextanalytica.app/t.js' "$(visit "$B/")")" 1
step set "opt_nextanalytica_connected_host=$HOST" >/dev/null

# --- the settings page and Connect's way back
s=$(admin "$B/wp-admin/options-general.php?page=nextanalytica")
check "connected on the settings page" "$(count "Connected to project <code>$KEY</code>" "$s")" 1
check "a forged way back is refused" "$(count "didn&#039;t come from this site" "$(admin "$B/wp-admin/options-general.php?page=nextanalytica&state=$(printf 'b%.0s' $(seq 1 43))&na_key=na_EvilEvilEvil12")")" 1
check "and the key stays" "$(count "Connected to project <code>$KEY</code>" "$(admin "$B/wp-admin/options-general.php?page=nextanalytica")")" 1
ST=$(printf 'c%.0s' $(seq 1 43))
step state "value=$ST" >/dev/null
check "the way back with its state saves the key" "$(count "Connected. The tag is on every public page." "$(admin "$B/wp-admin/options-general.php?page=nextanalytica&state=$ST&na_key=na_NewProjectKey12345")")" 1
check "the new key" "$(count "Connected to project <code>na_NewProjectKey12345</code>" "$(admin "$B/wp-admin/options-general.php?page=nextanalytica")")" 1
check "a state works once" "$(count "didn&#039;t come from this site" "$(admin "$B/wp-admin/options-general.php?page=nextanalytica&state=$ST&na_key=na_EvilEvilEvil12")")" 1

echo "all checks passed"
