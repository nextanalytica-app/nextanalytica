# ClickHouse with the `backups` disk (infra/clickhouse/backups.xml), so BACKUP can write to the host's backup folder.
FROM clickhouse/clickhouse-server:25.8
COPY infra/clickhouse/backups.xml /etc/clickhouse-server/config.d/backups.xml
# only the logs we read by hand, 7 days; trace, text and metric logs off (infra/clickhouse/system-logs.xml)
COPY infra/clickhouse/system-logs.xml /etc/clickhouse-server/config.d/system-logs.xml
# a 2 GiB cap and small caches, inside its container's 2.5 GB (infra/clickhouse/memory.xml)
COPY infra/clickhouse/memory.xml /etc/clickhouse-server/config.d/memory.xml
# a one-node cluster: Keeper inside, cluster `na`, replicas under each table's uuid, users in Keeper (infra/clickhouse/cluster.xml)
COPY infra/clickhouse/cluster.xml /etc/clickhouse-server/config.d/cluster.xml
