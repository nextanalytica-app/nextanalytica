/**
 * The weekly email's words (owner decision 2026-11-30): one screen, plain language, in English or Ukrainian, money
 * in the project's currency, as plain text and as HTML built from the same lines. Numbers are formatted here, not by
 * the platform's locale data, so an email reads the same on every server.
 */
import { SURVEY_CHOICES } from "@nextanalytica/data";
import { SURVEY_STRINGS } from "@nextanalytica/tracker/survey-strings";
import { whatChanged, type Change, type Num, type WeekFacts } from "./facts.ts";

export type Lang = "en" | "uk";
export interface RenderOptions {
  lang: Lang;
  /** The project's domain, else its name. */
  label: string;
  /** ISO 4217: the project's reporting currency. */
  currency: string;
  /** The project in the web app, its Agent window (the email's switch and language) and this member's unsubscribe link. */
  projectUrl: string;
  settingsUrl: string;
  unsubscribeUrl: string;
}
export interface WeeklyEmail { subject: string; text: string; html: string }

const DOCS_AGENT = "https://nextanalytica.app/docs/model-context-protocol";
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const UK_MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const UK_CHANNELS: Record<string, string> = {
  "Paid search": "Платний пошук", "Paid social": "Платні соцмережі", "AI assistants": "AI-асистенти", "Organic search": "Органічний пошук",
  "Organic social": "Соцмережі", Email: "Email", Referral: "Переходи з сайтів", Display: "Медійна реклама", Affiliates: "Партнери", Direct: "Прямі заходи", Other: "Інше",
};
const SYMBOLS: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", UAH: "₴", PLN: "zł", CHF: "CHF" };
const NBSP = " ";

/** Each language's words. `n` is a formatted number; plurals pick by the count. */
const WORDS = {
  en: {
    subject: (l: string, r: string) => `${l}: your week, ${r}`,
    title: (l: string) => `Your week on ${l}`,
    sub: (r: string, y: string) => `${r}, ${y}, against the week before`,
    visitors: "Visitors", visits: "Visits", top: "Top channels", ai: "AI", money: "Money", changed: "What changed",
    visitsOf: (n: string, k: number) => `${n} ${k === 1 ? "visit" : "visits"}`,
    aiVisits: "AI assistants", crawlers: "AI crawlers", notCounted: "not counted yet",
    fetches: (n: string, k: number) => `${n} ${k === 1 ? "fetch" : "fetches"}`,
    revenue: "Revenue", ads: "Ads", spent: (m: string) => `${m} spent`, per: (m: string, what: string) => `${m} per ${what}`,
    best: "Best", worst: "Weakest", early: "Too early to judge", orders: (n: string, k: number) => `${n} ${k === 1 ? "order" : "orders"}`,
    onOrders: (n: string, k: number) => ` on ${n} ${k === 1 ? "order" : "orders"}`,
    none: "none the week before", was: (n: string) => `${n} the week before`, same: "no change",
    noVisit: "not tied to a visit", heard: "Asked after a conversion how they heard of you",
    rose: (what: string, p: string, _many: boolean) => `${what} rose ${p}`, fell: (what: string, p: string, _many: boolean) => `${what} fell ${p}`,
    from: (n: string) => `from ${n}`, fromNone: "none the week before",
    visitsFrom: (c: string) => `Visits from ${c}`,
    quiet: "No big changes from the week before.",
    open: (l: string) => `Open ${l}`,
    ask: (l: string) => `Ask your agent: "How did ${l} do last week, and what should I do next?"`,
    noAgent: "No agent yet? Connect one",
    why: (l: string) => `You get this because the weekly email is on for you on ${l}.`,
    off: "Turn it off", change: "Change the language or turn it back on in Agent",
  },
  uk: {
    subject: (l: string, r: string) => `${l}: ваш тиждень, ${r}`,
    title: (l: string) => `Ваш тиждень на ${l}`,
    sub: (r: string, y: string) => `${r} ${y}, порівняно з попереднім тижнем`,
    visitors: "Відвідувачі", visits: "Візити", top: "Головні канали", ai: "AI", money: "Гроші", changed: "Що змінилося",
    visitsOf: (n: string, k: number) => `${n} ${ukPlural(k, "візит", "візити", "візитів")}`,
    aiVisits: "AI-асистенти", crawlers: "AI-краулери", notCounted: "ще не рахуються",
    fetches: (n: string, k: number) => `${n} ${ukPlural(k, "запит", "запити", "запитів")}`,
    revenue: "Дохід", ads: "Реклама", spent: (m: string) => `витрачено ${m}`, per: (m: string, what: string) => `${m} за ${what}`,
    best: "Найкраща", worst: "Найслабша", early: "Зарано судити", orders: (n: string, k: number) => `${n} ${ukPlural(k, "замовлення", "замовлення", "замовлень")}`,
    onOrders: (n: string, _k: number) => `, замовлень: ${n}`,
    none: "тижнем раніше жодного", was: (n: string) => `тижнем раніше ${n}`, same: "без змін",
    noVisit: "без візиту", heard: "Після конверсії на питання «Як ви про нас дізналися?» відповіли",
    rose: (what: string, p: string, many: boolean) => `${what} ${many ? "зросли" : "зріс"} на ${p}`, fell: (what: string, p: string, many: boolean) => `${what} ${many ? "знизилися" : "знизився"} на ${p}`,
    from: (n: string) => `тижнем раніше ${n}`, fromNone: "тижнем раніше жодного",
    visitsFrom: (c: string) => `Візити з каналу «${c}»`,
    quiet: "Без великих змін порівняно з попереднім тижнем.",
    open: (l: string) => `Відкрити ${l}`,
    ask: (l: string) => `Запитайте свого агента: «Як минув тиждень на ${l} і що робити далі?»`,
    noAgent: "Ще не підключили агента? Як це зробити",
    why: (l: string) => `Ви отримуєте цей лист, бо щотижневий лист про ${l} для вас увімкнено.`,
    off: "Вимкнути", change: "Мову і підписку можна змінити у вікні Agent",
  },
};

function ukPlural(k: number, one: string, few: string, many: string) {
  const r = new Intl.PluralRules("uk").select(k);
  return r === "one" ? one : r === "few" ? few : r === "many" ? many : few;
}

/** 1,234.5 in English, 1 234,5 in Ukrainian; `digits` after the point at most. */
function number(n: number, lang: Lang, digits = 0) {
  const neg = n < 0, [int, frac] = Math.abs(n).toFixed(digits).split(".");
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, lang === "en" ? "," : NBSP);
  const tail = frac && /[1-9]/.test(frac) ? (lang === "en" ? "." : ",") + frac.replace(/0+$/, "") : "";
  return `${neg ? "−" : ""}${grouped}${tail}`;
}
/** Money: whole units from 100 up, cents under it. €1,234 and 1,234 PLN in English; 1 234 € in Ukrainian. */
function money(n: number, currency: string, lang: Lang) {
  const s = number(n, lang, Math.abs(n) >= 100 ? 0 : 2), sym = SYMBOLS[currency];
  if (lang === "en") return sym && sym.length === 1 ? `${n < 0 ? "−" : ""}${sym}${s.replace(/^−/, "")}` : `${s} ${sym ?? currency}`;
  return `${s}${NBSP}${sym ?? currency}`;
}
const percent = (v: number, p: number, lang: Lang) => `${number(Math.round(Math.abs((v - p) / p) * 100), lang)}%`;

/** A number's change against the week before, in brackets: a percentage from 10 up, else the number then; none, none. */
function change(x: Num, lang: Lang, fmt: (n: number) => string = n => number(n, lang)) {
  const w = WORDS[lang];
  if (x.previous === null) return "";
  if (x.previous === 0) return x.value ? ` (${w.none})` : "";
  if (x.previous < 10) return ` (${w.was(fmt(x.previous))})`;
  const d = Math.round(((x.value - x.previous) / x.previous) * 100);
  return ` (${d === 0 ? w.same : `${d > 0 ? "+" : "−"}${number(Math.abs(d), lang)}%`})`;
}

function range(from: string, to: string, lang: Lang) {
  const [, fm, fd] = from.split("-").map(Number) as [number, number, number], [, tm, td] = to.split("-").map(Number) as [number, number, number];
  if (lang === "en") return fm === tm ? `${EN_MONTHS[fm - 1]} ${fd}–${td}` : `${EN_MONTHS[fm - 1]} ${fd}–${EN_MONTHS[tm - 1]} ${td}`;
  return fm === tm ? `${fd}–${td} ${UK_MONTHS[tm - 1]}` : `${fd} ${UK_MONTHS[fm - 1]} – ${td} ${UK_MONTHS[tm - 1]}`;
}

/** One line of the email, and lines under it. */
interface Line { text: string; under?: string[] }
interface Section { heading: string; lines: Line[] }

function changeLine(c: Change, o: RenderOptions, channel: (s: string) => string): string {
  const w = WORDS[o.lang], m = (n: number) => money(n, o.currency, o.lang), n = (x: number) => number(x, o.lang);
  // visits are many ("Візити зросли"), revenue one ("Дохід зріс"); a conversion's own name has no grammar we know, so its line has no verb
  const moved = (what: string, fmt: (x: number) => string, many: boolean) =>
    `${(c.value >= c.previous ? w.rose : w.fell)(what, percent(c.value, c.previous, o.lang), many)}: ${fmt(c.value)}, ${w.from(fmt(c.previous))}.`;
  switch (c.kind) {
    case "revenue": return moved(w.revenue, m, false);
    case "visits": return moved(w.visits, n, true);
    case "conversion": return c.previous ? `${c.name}: ${n(c.value)}, ${w.from(n(c.previous))}${change({ value: c.value, previous: c.previous }, o.lang)}.` : `${c.name}: ${n(c.value)}, ${w.fromNone}.`;
    case "channel": return c.previous ? moved(w.visitsFrom(channel(c.name!)), n, true) : `${w.visitsFrom(channel(c.name!))}: ${n(c.value)}, ${w.fromNone}.`;
  }
}

export function renderWeekly(f: WeekFacts, o: RenderOptions): WeeklyEmail {
  const w = WORDS[o.lang], n = (x: number) => number(x, o.lang), m = (x: number) => money(x, o.currency, o.lang);
  const channel = (s: string) => (!s ? w.noVisit : o.lang === "uk" ? UK_CHANNELS[s] ?? s : s);
  const r = range(f.week.from, f.week.to, o.lang);
  const stats = [{ label: w.visitors, value: n(f.visitors.value), change: change(f.visitors, o.lang).trim() }, { label: w.visits, value: n(f.visits.value), change: change(f.visits, o.lang).trim() }];
  const sections: Section[] = [];
  if (f.channels.length) sections.push({ heading: w.top, lines: f.channels.map(c => ({ text: `${channel(c.name)}: ${w.visitsOf(n(c.visits.value), c.visits.value)}${change(c.visits, o.lang)}` })) });
  sections.push({ heading: w.ai, lines: [
    { text: `${w.aiVisits}: ${w.visitsOf(n(f.ai.visits.value), f.ai.visits.value)}${change(f.ai.visits, o.lang)}` },
    { text: `${w.crawlers}: ${f.ai.crawls ? `${w.fetches(n(f.ai.crawls.value), f.ai.crawls.value)}${change(f.ai.crawls, o.lang)}` : w.notCounted}` },
  ] });
  const money_: Line[] = [
    ...f.conversions.map(c => ({ text: `${c.label}: ${n(c.count.value)}${change(c.count, o.lang)}${c.byChannel.length ? `. ${c.byChannel.map(x => `${channel(x.name)} ${n(x.count)}`).join(", ")}` : ""}` })),
    ...(f.revenue ? [{ text: `${w.revenue}: ${m(f.revenue.total.value)}${change(f.revenue.total, o.lang, m)}${f.revenue.byChannel.length ? `. ${f.revenue.byChannel.map(x => `${channel(x.name)} ${m(x.amount)}`).join(", ")}` : ""}` }] : []),
  ];
  if (f.ads) {
    const a = f.ads, sold = (x: { orders: number }) => w.onOrders(n(x.orders), x.orders);
    money_.push({
      text: `${w.ads}: ${w.spent(m(a.spend))}${a.roas !== null ? `, ROAS ${number(a.roas, o.lang, 1)}` : ""}${a.costPer?.value != null ? `, ${w.per(m(a.costPer.value), a.costPer.label)}` : ""}`,
      under: [
        ...(a.best ? [`${w.best}: ${a.best.name}, ROAS ${number(a.best.roas!, o.lang, 1)}${sold(a.best)}`] : []),
        ...(a.worst ? [`${w.worst}: ${a.worst.name}, ROAS ${number(a.worst.roas!, o.lang, 1)}${sold(a.worst)}`] : []),
        ...(a.early.length ? [`${w.early}: ${a.early.map(x => `${x.name} (${w.orders(n(x.orders), x.orders)})`).join(", ")}`] : []),
      ],
    });
  }
  if (f.heard.length) {
    const labels = SURVEY_STRINGS[o.lang]!.c;
    money_.push({ text: `${w.heard}: ${f.heard.map(h => `${labels[SURVEY_CHOICES.indexOf(h.answer as never)] ?? h.answer} ${n(h.people)}`).join(", ")}` });
  }
  if (money_.length) sections.push({ heading: w.money, lines: money_ });
  const changes = whatChanged(f);
  sections.push({ heading: w.changed, lines: changes.length ? changes.map(c => ({ text: changeLine(c, o, channel) })) : [{ text: w.quiet }] });

  const subject = w.subject(o.label, r);
  const title = w.title(o.label), sub = w.sub(r, f.week.to.slice(0, 4));
  const text = [
    title, sub, "",
    ...stats.map(s => `${s.label}: ${s.value}${s.change ? ` ${s.change}` : ""}`), "",
    ...sections.flatMap(s => [s.heading, ...s.lines.flatMap(l => [`- ${l.text}`, ...(l.under ?? []).map(u => `  ${u}`)]), ""]),
    `${w.open(o.label)}: ${o.projectUrl}`,
    w.ask(o.label),
    `${w.noAgent}: ${DOCS_AGENT}`, "",
    w.why(o.label),
    `${w.off}: ${o.unsubscribeUrl}`,
    `${w.change}: ${o.settingsUrl}`,
  ].join("\n") + "\n";
  return { subject, text, html: html({ lang: o.lang, title, sub, stats, sections, o, w }) };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const INK = "#1d1d1b", MUTED = "#6b6b66", LINE = "#e6e4dd", BG = "#f6f5f1", FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function html(x: { lang: Lang; title: string; sub: string; stats: { label: string; value: string; change: string }[]; sections: Section[]; o: RenderOptions; w: (typeof WORDS)[Lang] }) {
  const { o, w } = x;
  const link = (href: string, label: string) => `<a href="${esc(href)}" style="color:${INK};">${esc(label)}</a>`;
  const stat = (s: (typeof x.stats)[number]) => `<td width="50%" style="padding:12px 16px;border:1px solid ${LINE};border-radius:8px;">` +
    `<div style="font-size:13px;color:${MUTED};">${esc(s.label)}</div><div style="font-size:24px;font-weight:600;color:${INK};">${esc(s.value)}</div>` +
    `<div style="font-size:13px;color:${MUTED};">${esc(s.change.replace(/^\(|\)$/g, ""))}</div></td>`;
  const section = (s: Section) => `<tr><td style="padding:20px 0 4px;font-size:13px;font-weight:600;color:${MUTED};text-transform:uppercase;letter-spacing:.04em;">${esc(s.heading)}</td></tr>` +
    s.lines.map(l => `<tr><td style="padding:4px 0;font-size:15px;line-height:1.45;color:${INK};">${esc(l.text)}` +
      (l.under?.length ? l.under.map(u => `<div style="padding-left:14px;font-size:14px;color:${MUTED};">${esc(u)}</div>`).join("") : "") + `</td></tr>`).join("");
  return `<!doctype html>
<html lang="${x.lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(x.title)}</title></head>
<body style="margin:0;padding:0;background:${BG};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;font-family:${FONT};">
<tr><td style="padding:28px 28px 8px;">
<div style="font-size:20px;font-weight:600;color:${INK};">${esc(x.title)}</div>
<div style="font-size:14px;color:${MUTED};padding-top:4px;">${esc(x.sub)}</div>
</td></tr>
<tr><td style="padding:12px 28px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="8" style="border-collapse:separate;"><tr>${x.stats.map(stat).join("")}</tr></table></td></tr>
<tr><td style="padding:0 28px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${x.sections.map(section).join("")}</table></td></tr>
<tr><td style="padding:24px 28px 8px;"><a href="${esc(o.projectUrl)}" style="display:inline-block;padding:10px 18px;background:${INK};color:#ffffff;border-radius:8px;font-size:15px;text-decoration:none;">${esc(w.open(o.label))}</a></td></tr>
<tr><td style="padding:8px 28px 0;font-size:14px;line-height:1.45;color:${INK};">${esc(w.ask(o.label))}</td></tr>
<tr><td style="padding:4px 28px 24px;font-size:14px;color:${MUTED};">${link(DOCS_AGENT, w.noAgent)}</td></tr>
<tr><td style="padding:16px 28px 28px;border-top:1px solid ${LINE};font-size:12px;line-height:1.5;color:${MUTED};">${esc(w.why(o.label))} ${link(o.unsubscribeUrl, w.off)}. ${link(o.settingsUrl, w.change)}.</td></tr>
</table>
</td></tr></table>
</body>
</html>
`;
}
