/**
 * Attribution (spec 2026-11-30-shopify-pixel "Attribution", plan 3): each revenue row credited to the visits before it,
 * as rows of their own, so the `revenue` metric and its dimensions read them like any revenue row.
 *
 * The buyer is everyone the order names, joined here at query time (never written): its device (`distinct_id`, the
 * cart's `__na`), its Shopify customer (`customer_ref`) and the devices and customers of other orders with the same
 * email hash; each of their people (`person_distinct_id`, the erased left out) and those people's visits, plus the
 * order's own visit (`session_id`). Only visits that started in the window before the order count.
 *
 * - `last_click`: the last visit that isn't Direct, else the last (Direct);
 * - `first_click`: the first visit;
 * - `linear`: every visit an equal share, in whole micros, the last taking the remainder, so the shares add up to the
 *   order exactly.
 * An order with no known visit is one row, `Unattributed`, never dropped: credited revenue never exceeds the revenue.
 */
import { AD_SOURCES } from "@nextanalytica/core/channels";
// people.ts's ERASED, here as text: importing people.ts from here (spec.ts imports this file) would be a cycle
const ERASED = "(SELECT toUUID(subject) FROM erasures WHERE project_id = {project:String} AND kind = 'person')";

export type Attribution = { model: "last_click" | "first_click" | "linear"; window_days: 1 | 7 | 14 | 28 | 90 };
export const ATTRIBUTION_DIMS = ["attributed_channel", "ad_source", "ad_campaign", "ad_account"] as const;

const quote = (s: string) => `'${s.replace(/[^A-Za-z0-9_.|()^$?-]/g, "")}'`;
/** adSourceOf (packages/core/src/channels.ts) in SQL: the click id's network, else the utm_source's, else "". */
export const adSourceSql = (click: string, utm: string) =>
  `multiIf(${AD_SOURCES.map(a => `${click} IN (${a.ids.map(quote).join(", ")}), ${quote(a.kind)}`).join(", ")}, ${AD_SOURCES.map(a => `match(lower(trimBoth(${utm})), ${quote(a.sources.source)}), ${quote(a.kind)}`).join(", ")}, '')`;

const COLS = "project_id, source, ref_id, at, day, kind, status, currency, product, session_id, distinct_id, landing_route, utm_source, utm_campaign, channel, customer_ref, email_hash, synced_at, retention_days";

/**
 * The FROM subquery: `src_revenue`'s columns, `amount_micros` as the credited share, and `attributed_channel`,
 * `ad_source`, `ad_campaign`, `ad_account` (ROAS's campaign join fills it, roas.ts), `attributed_session`, and the credited visit's
 * `ad_hint` (its utm_content) and `ad_gclid` (its first page view's gclid), '' when none.
 * Params: {project}, {from} and {to} (and {pfrom}, {pto} with `previous`), {sfrom} (the earliest order day less the
 * window) and {window}.
 *
 * The buyer's visits, never someone else's: the visits of the order's own device (`distinct_id`, the cart's `__na`)
 * and of the devices on other orders with the same email hash, read by device directly, so a second customer on a
 * shared laptop gets the laptop's visits and nothing of the first customer's other devices; plus every device of the
 * order's customer's person (`customer_ref`, and the customer ids of those email-hash orders). Erased people's visits
 * and persons are left out at each step. Only the buyers' events and visits are read.
 */
export function attributedFrom(a: Attribution, o: { previous?: boolean } = {}): string {
  const picked = a.model === "first_click" ? "[sorted[1]]"
    : a.model === "last_click" ? "if(length(arrayFilter(x -> x.3 != 'Direct', sorted)) > 0, [arrayFilter(x -> x.3 != 'Direct', sorted)[-1]], [sorted[-1]])"
      : "sorted";
  const shares = a.model === "linear"
    ? "arrayMap(i -> if(i = length(sorted), amount_micros - intDiv(amount_micros, length(sorted)) * (length(sorted) - 1), intDiv(amount_micros, length(sorted))), range(1, length(sorted) + 1))"
    : "[amount_micros]";
  const days = `day BETWEEN {from:Date} AND {to:Date}${o.previous ? " OR day BETWEEN {pfrom:Date} AND {pto:Date}" : ""}`;
  const both = (c: string) => `SELECT ref_id, source, ${c} AS id FROM o WHERE ${c} != ''
      UNION ALL SELECT o.ref_id, o.source, eh.${c} FROM o INNER JOIN eh ON eh.email_hash = o.email_hash WHERE o.email_hash != '' AND eh.${c} != ''`;
  return `(SELECT ${COLS.split(", ").map(c => `c.${c} AS ${c}`).join(", ")}, share AS amount_micros, p.3 AS attributed_channel, p.5 AS ad_source, p.4 AS ad_campaign, '' AS ad_account, p.2 AS attributed_session, p.6 AS ad_hint, p.7 AS ad_gclid
FROM (
  WITH
  o AS (SELECT ${COLS}, amount_micros FROM src_revenue FINAL WHERE project_id = {project:String} AND (${days})),
  eh AS (SELECT email_hash, distinct_id, customer_ref FROM src_revenue FINAL WHERE project_id = {project:String} AND email_hash IN (SELECT email_hash FROM o WHERE email_hash != '')),
  dev AS (SELECT DISTINCT ref_id, source, id FROM (${both("distinct_id")})),
  cus AS (SELECT DISTINCT ref_id, source, id FROM (${both("customer_ref")})),
  idp AS (SELECT distinct_id, argMax(person_id, version) AS person_id FROM person_distinct_id WHERE project_id = {project:String} GROUP BY distinct_id HAVING argMax(is_deleted, version) = 0),
  cp AS (SELECT DISTINCT cus.ref_id AS ref_id, cus.source AS source, idp.person_id AS person_id FROM cus INNER JOIN idp ON idp.distinct_id = cus.id WHERE idp.person_id NOT IN ${ERASED}),
  ids AS (SELECT ref_id, source, id FROM dev
    UNION ALL SELECT cp.ref_id AS ref_id, cp.source AS source, idp.distinct_id AS id FROM cp INNER JOIN idp ON idp.person_id = cp.person_id),
  ev AS (SELECT DISTINCT distinct_id, session_id FROM events WHERE project_id = {project:String} AND day BETWEEN {sfrom:Date} AND {to:Date} AND is_bot = 0
    AND distinct_id IN (SELECT id FROM ids) AND person_id NOT IN ${ERASED}),
  t AS (SELECT DISTINCT ref_id, source, session_id FROM (
    SELECT ids.ref_id AS ref_id, ids.source AS source, ev.session_id AS session_id FROM ids INNER JOIN ev ON ev.distinct_id = ids.id
    UNION ALL SELECT ref_id, source, session_id FROM o WHERE session_id != 0)),
  s AS (SELECT session_id, min(started_at) AS started_at, max(channel) AS channel, max(utm_source) AS utm_source, max(utm_campaign) AS utm_campaign, max(click_id_kind) AS click_id_kind, max(utm_content) AS utm_content
    FROM sessions WHERE project_id = {project:String} AND day BETWEEN {sfrom:Date} AND {to:Date} AND session_id IN (SELECT session_id FROM t)
    GROUP BY session_id HAVING max(person_id) NOT IN ${ERASED}),
  -- a visit's gclid lives only on its events (sessions keep the kind, not the value)
  g AS (SELECT session_id, any(click_id) AS gclid FROM events WHERE project_id = {project:String} AND day BETWEEN {sfrom:Date} AND {to:Date} AND click_id_kind = 'gclid' AND click_id != ''
    AND session_id IN (SELECT session_id FROM t) GROUP BY session_id),
  j AS (SELECT o.ref_id AS ref_id, o.source AS source,
      groupArray((toUnixTimestamp64Milli(s.started_at), s.session_id, toString(s.channel), toString(s.utm_campaign), ${adSourceSql("toString(s.click_id_kind)", "toString(s.utm_source)")}, toString(s.utm_content), toString(g.gclid))) AS touches
    FROM o INNER JOIN t ON t.ref_id = o.ref_id AND t.source = o.source INNER JOIN s ON s.session_id = t.session_id LEFT JOIN g ON g.session_id = s.session_id
    WHERE s.started_at <= o.at AND s.started_at >= o.at - toIntervalDay({window:UInt16})
    GROUP BY o.ref_id, o.source)
  -- a tie on the start time goes to the session id, so the same visit wins every time
  SELECT o.*, arraySort(x -> (x.1, x.2), j.touches) AS sorted,
    if(length(sorted) = 0, [(toInt64(0), toUInt64(0), 'Unattributed', '', '', '', '')], ${picked}) AS picked,
    if(length(sorted) = 0, [amount_micros], ${shares}) AS shares
  FROM o LEFT JOIN j ON j.ref_id = o.ref_id AND j.source = o.source
) AS c
ARRAY JOIN c.picked AS p, c.shares AS share)`;
}
