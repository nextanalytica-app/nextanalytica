/**
 * Which senders have sent AI crawler hits lately (the raw `events` rows of type `crawl`, not the daily rollup, so a hit
 * from a minute ago counts): what `check_setup` and the dashboard's note say about where crawler data comes from.
 */
import type { ClickHouseClient } from "@clickhouse/client";

/** How far back a sender counts as seen. */
export const CRAWL_SENDER_DAYS = 7;

export async function crawlSenders(ch: ClickHouseClient, projectId: string, now: Date = new Date()): Promise<{ sender: string; hits_7d: number; last_at: string }[]> {
  const since = now.getTime() - CRAWL_SENDER_DAYS * 86_400_000;
  const rows = (await (await ch.query({
    // the days bound the read to the sorting key (a project's day can start a day before UTC's); crawl rows are session 0
    query: `SELECT bot_sender AS sender, count() AS hits, toUnixTimestamp64Milli(max(ts)) AS last_ms FROM events
      WHERE project_id = {p:String} AND day >= {sinceDay:Date} AND session_id = 0 AND type = 'crawl'
        AND ts >= fromUnixTimestamp64Milli({since:Int64}) AND ts <= fromUnixTimestamp64Milli({until:Int64})
      GROUP BY bot_sender ORDER BY hits DESC, sender`,
    query_params: { p: projectId, since, sinceDay: new Date(since - 86_400_000).toISOString().slice(0, 10), until: now.getTime() },
    format: "JSONEachRow",
  })).json()) as { sender: string; hits: string; last_ms: string }[];
  return rows.map(r => ({ sender: r.sender, hits_7d: Number(r.hits), last_at: new Date(Number(r.last_ms)).toISOString() }));
}
