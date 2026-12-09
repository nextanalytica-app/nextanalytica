/**
 * The post-conversion survey's answers (spec 2026-11-30-conversion-survey), get_dashboard's `heard_from` block: what
 * people said when the tag asked "How did you hear about us?" right after they converted, with the conversions and
 * revenue of the visits that answered, beside the channel we attributed to those same visits. The self-reported source
 * of conversions, not of traffic.
 *
 * Each answer is the visit's last `heard_from` (asked twice in one visit, before a yes, counts once). An answer from
 * the survey has its `choice`; one from the site's own form has none, and is `ai` when the edge read an assistant in it
 * (`heard_ai`), else `other`. A visit's conversions are counted as `r_conversions_daily` counts them (each conversion
 * key a visit met, once) and its revenue is its orders in the project's currency, as `ai_chain`'s levels; a channel is
 * the visit's own (`events.channel`). People are by person (`person_id`, merged), else `distinct_id`, else the visit;
 * erased people are left out. Browser visits only: the site's server events make no visit. Weighted by `sample_rate`.
 *
 * Joined at query time on raw rows of the period, like the chain, with the chain's time limit per query.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { SURVEY_STRINGS } from "@nextanalytica/tracker/survey-strings";
import { CHAIN_SECONDS } from "./chain.ts";
import { withFx } from "./compile.ts";
import { actorEvents, ERASED, ZERO } from "./people.ts";
import { conversionCondition, type ConversionDef } from "./rollup.ts";
import { checkPeriod, type ProjectContext, type SpecInput } from "./spec.ts";

/** The survey's choices, in its order; `answer` in a row is one of these. */
export const SURVEY_CHOICES = ["google", "ai", "meta", "video", "friend", "other"] as const;
export type SurveyChoice = (typeof SURVEY_CHOICES)[number];
export type SurveyRow = {
  answer: SurveyChoice; label: string; people: number; conversions: number; revenue: number;
  /** The channels we attributed to the visits that gave this answer, the most converting first (3 at most). */
  channels: { channel: string; conversions: number; visits: number }[];
};
export type SurveyAnswers = {
  rows: SurveyRow[];
  /** What people typed for Other (or in the site's own form), lower case, the most said first (10 at most). */
  other_answers: { text: string; count: number }[];
  /** All the period's conversions, and those whose visit answered: how much of the conversions the answers cover. */
  conversions: number; answered_conversions: number;
  currency: string;
  note: string;
  money_note?: string;
};

export const SURVEY_NOTE = "What people said when asked \"How did you hear about us?\" right after a conversion: the self-reported source of conversions, not of traffic. Each row's conversions and revenue are the answering visits'; channels are what we attributed to those same visits, so read them side by side. answered_conversions of conversions had an answer.";
const LABEL = Object.fromEntries(SURVEY_CHOICES.map((c, i) => [c, SURVEY_STRINGS.en!.c[i]!])) as Record<SurveyChoice, string>;
const TEXTS = 10, CHANNELS = 3;

/** The period's answers. `defs` are the project's conversion definitions (Postgres `conversion_def`). */
export async function surveyAnswers(ch: ClickHouseClient, ctx: ProjectContext, periodIn: SpecInput["period"], defs: ConversionDef[]): Promise<SurveyAnswers> {
  const period = checkPeriod(periodIn as never, ctx);
  const currency = (ctx.currency ?? "EUR").toUpperCase();
  const params: Record<string, unknown> = { project: ctx.projectId, from: period.from, to: period.to, pcur: currency, choices: [...SURVEY_CHOICES] };
  const conds = defs.filter(d => ctx.conversions.includes(d.key)).map((d, i) => conversionCondition(d, i, params));
  const conv = conds.length ? conds.map(c => `toUInt64(countIf(${c}) > 0)`).join(" + ") : "toUInt64(0)";
  const heard = "type = 'custom' AND name = 'heard_from'";
  const base = "project_id = {project:String} AND day BETWEEN {from:Date} AND {to:Date} AND is_bot = 0";
  // the browser visits of the period that answered (only those: the period's other visits are never grouped here):
  // weight, conversions, money, channel, person and last answer
  const visits = `
    SELECT session_id, max(sample_rate) AS w, ${conv} AS conv, max(channel) AS channel,
      sumIf(toFloat64(value_micros) * sample_rate * __fx, type = 'order') AS money, countIf(type = 'order' AND __fx = 0 AND value_micros != 0) AS nofx,
      groupUniqArrayIf(distinct_id, distinct_id != '') AS ids,
      multiIf(max(actor) != ${ZERO}, toString(max(actor)), notEmpty(ids), concat('d:', arraySort(ids)[1]), concat('s:', toString(session_id))) AS who,
      argMaxIf(props['choice'], ts, ${heard}) AS choice, argMaxIf(props['answer'], ts, ${heard}) AS text, argMaxIf(props['heard_ai'], ts, ${heard}) AS ai,
      multiIf(choice IN {choices:Array(String)}, choice, ai != '', 'ai', 'other') AS a
    FROM ${withFx(`SELECT *, {pcur:String} AS __pc FROM (${actorEvents(`AND e.is_bot = 0 AND e.type NOT IN ('identify', 'group', 'set')
      AND e.session_id IN (SELECT session_id FROM events WHERE ${base} AND ${heard})`)})`)}
    GROUP BY session_id HAVING countIf(${heard}) > 0`;
  const q = async <T>(query: string) => (await (await ch.query({ query, query_params: params, format: "JSONEachRow", clickhouse_settings: { max_execution_time: CHAIN_SECONDS } })).json()) as T[];
  // one after another, to keep the dashboard's peak memory low; nothing answered, nothing more to read
  const byAnswer = await q<{ a: SurveyChoice; people: number; conversions: number; micros: number; nofx: string }>(`
    SELECT a, sum(pw) AS people, sum(pconv) AS conversions, sum(pmoney) AS micros, sum(pnofx) AS nofx FROM (
      SELECT a, who, max(w) AS pw, sum(w * conv) AS pconv, sum(money) AS pmoney, sum(nofx) AS pnofx FROM (${visits}) GROUP BY a, who
    ) GROUP BY a`);
  if (!byAnswer.length) return { rows: [], other_answers: [], conversions: 0, answered_conversions: 0, currency, note: SURVEY_NOTE };
  const byChannel = await q<{ a: SurveyChoice; channel: string; conversions: number; visits: number }>(`
    SELECT a, channel, sum(w * conv) AS conversions, sum(w) AS visits FROM (${visits}) GROUP BY a, channel`);
  const texts = await q<{ said: string; count: number }>(`
    SELECT lower(trimBoth(text)) AS said, sum(w) AS count FROM (${visits})
    WHERE a = 'other' AND said NOT IN ('', 'other') GROUP BY said ORDER BY count DESC, said LIMIT ${TEXTS}`);
  // every browser visit's conversions, as the rollups count them: how much the answers cover
  const [all] = await q<{ conversions: number }>(`SELECT sum(w * conv) AS conversions FROM (
    SELECT session_id, max(sample_rate) AS w, ${conv} AS conv FROM events WHERE ${base} AND type NOT IN ('identify', 'group', 'set') AND person_id NOT IN ${ERASED} GROUP BY session_id)`);
  const money = (micros: number) => Math.round((Number(micros) || 0) / 10_000) / 100;
  const rows: SurveyRow[] = byAnswer.map(r => ({
    answer: r.a, label: LABEL[r.a], people: Number(r.people), conversions: Number(r.conversions), revenue: money(r.micros),
    channels: byChannel.filter(c => c.a === r.a).map(c => ({ channel: c.channel, conversions: Number(c.conversions), visits: Number(c.visits) }))
      .sort((x, y) => y.conversions - x.conversions || y.visits - x.visits || x.channel.localeCompare(y.channel)).slice(0, CHANNELS),
  })).sort((x, y) => y.conversions - x.conversions || y.revenue - x.revenue || y.people - x.people || SURVEY_CHOICES.indexOf(x.answer) - SURVEY_CHOICES.indexOf(y.answer));
  const nofx = byAnswer.reduce((n, r) => n + Number(r.nofx), 0);
  return {
    rows,
    other_answers: texts.map(t => ({ text: t.said, count: Number(t.count) })),
    conversions: Number(all?.conversions ?? 0), answered_conversions: byAnswer.reduce((n, r) => n + Number(r.conversions), 0),
    currency,
    note: SURVEY_NOTE,
    ...(nofx ? { money_note: `${nofx === 1 ? "1 amount had no exchange rate for its day and is" : `${nofx} amounts had no exchange rate for their day and are`} left out of the money.` } : {}),
  };
}
