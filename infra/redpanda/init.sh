#!/bin/sh
# Redpanda's cluster and topic settings, in code (docs/RUNBOOK.md "Redpanda"). The `redpanda-init` service runs it on
# every `up`; each step can run again and changes nothing the second time. Cluster settings live in Redpanda's volume,
# so one changed live by hand is put back here on the next `up`.
#
#   write_caching_default false   an event is acknowledged to the edge only once it is on disk (none lost in a crash)
#   auto_create_topics_enabled    off: a producer's typo is an error, not a new topic
#   events (3 partitions) and events-dlq (1), each kept 7 days (retention.ms): a ClickHouse restore replays what came
#   after the night's backup, which is at most a day old; a failed night or a weekend before anyone acts still fits
#
# One broker on one host, so every topic has one replica (replication factor 1): Redpanda's data is as safe as the disk.
set -eu
RPK_BROKERS=${RPK_BROKERS:-redpanda:9092}
RPK_ADMIN_HOSTS=${RPK_ADMIN_HOSTS:-redpanda:9644}
export RPK_BROKERS RPK_ADMIN_HOSTS
WEEK_MS=604800000

rpk cluster config set write_caching_default false
rpk cluster config set auto_create_topics_enabled false

topic() { # name partitions
  rpk topic describe "$1" > /dev/null 2>&1 || rpk topic create "$1" -p "$2" -r 1
  rpk topic alter-config "$1" --set retention.ms="$WEEK_MS" --set cleanup.policy=delete > /dev/null
}
topic events 3
topic events-dlq 1

echo "redpanda-init: write_caching_default=$(rpk cluster config get write_caching_default) auto_create_topics_enabled=$(rpk cluster config get auto_create_topics_enabled)"
for t in events events-dlq; do
  echo "redpanda-init: $t $(rpk topic describe "$t" -c | awk '$1 == "retention.ms" || $1 == "cleanup.policy" { printf "%s=%s ", $1, $2 }')"
done
