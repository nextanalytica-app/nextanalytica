/**
 * A ClickHouse client for one project's reads (BACKLOG E4.4, E13.6): every query, command and insert it sends names
 * the project in the `X-NA-Project` header, which the `na_reader` row policy matches (packages/db clickhouse-access.ts).
 * With the full user the header changes nothing; with the reader it is the only project the request can see, and no
 * SQL can change it. The old `SQL_na_project` setting goes along too, for a database whose policies still match it.
 */
import type { ClickHouseClient } from "@clickhouse/client";

export const PROJECT_SETTING = "SQL_na_project";
export const PROJECT_HEADER = "X-NA-Project";

export function scopeClient(ch: ClickHouseClient, projectId: string): ClickHouseClient {
  if (!/^[\w-]{1,64}$/.test(projectId)) throw new Error(`not a project id: ${String(projectId).slice(0, 40)}`);
  type O = { clickhouse_settings?: Record<string, unknown>; http_headers?: Record<string, string> } | undefined;
  const own = (h: Record<string, string> | undefined) => Object.fromEntries(Object.entries(h ?? {}).filter(([k]) => k.toLowerCase() !== PROJECT_HEADER.toLowerCase()));
  const add = (o: O) => ({ ...o, clickhouse_settings: { ...o?.clickhouse_settings, [PROJECT_SETTING]: projectId }, http_headers: { ...own(o?.http_headers), [PROJECT_HEADER]: projectId } });
  return new Proxy(ch, {
    get(target, prop, receiver) {
      if (prop === "query" || prop === "command" || prop === "insert" || prop === "exec")
        return (o: never) => (target[prop as "query"] as (x: unknown) => unknown).call(target, add(o));
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
