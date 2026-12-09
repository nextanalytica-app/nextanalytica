/**
 * The weekly email as it is sent (owner decision 2026-11-30): one screen, plain words, the project's currency, in
 * English or Ukrainian, as text and HTML. The snapshots are the sample project's email (src/weekly/sample.ts); open
 * the .html ones in a browser to see it.
 */
import { describe, expect, it } from "vitest";
import { gatherWeek, type WeekFacts } from "../src/weekly/facts.ts";
import { renderWeekly, type RenderOptions } from "../src/weekly/render.ts";
import { SAMPLE, sampleAsk, sampleHeard } from "../src/weekly/sample.ts";

const WEEK = { from: "2026-11-23", to: "2026-11-29" };
const facts = () => gatherWeek(sampleAsk, { week: WEEK, conversions: SAMPLE.conversions, revenue: true, ads: true, crawlers: true, heard: sampleHeard });
const opts = (lang: "en" | "uk"): RenderOptions => ({
  lang, label: SAMPLE.label, currency: SAMPLE.currency,
  projectUrl: `https://eu.nextanalytica.app/projects/${SAMPLE.id}`,
  settingsUrl: `https://eu.nextanalytica.app/projects/${SAMPLE.id}?w=agent`,
  unsubscribeUrl: `https://eu.nextanalytica.app/api/projects/${SAMPLE.id}/weekly-email/unsubscribe?m=0192f1a2-7c3e-7000-8000-00000000b001&t=1.sample`,
});

describe("the weekly email", () => {
  it("in English: the sample project's week", async () => {
    const m = renderWeekly(await facts(), opts("en"));
    expect(m.subject).toBe("northwind.example: your week, Nov 23–29");
    await expect(m.text).toMatchFileSnapshot("__snapshots__/weekly-en.txt");
    await expect(m.html).toMatchFileSnapshot("__snapshots__/weekly-en.html");
  });

  it("in Ukrainian: the same week", async () => {
    const m = renderWeekly(await facts(), opts("uk"));
    expect(m.subject).toBe("northwind.example: ваш тиждень, 23–29 листопада");
    await expect(m.text).toMatchFileSnapshot("__snapshots__/weekly-uk.txt");
    await expect(m.html).toMatchFileSnapshot("__snapshots__/weekly-uk.html");
  });

  it("says what isn't measured or is too early, and never calls a small sample good or bad", async () => {
    const f: WeekFacts = { ...(await facts()), ai: { visits: { value: 3, previous: 1 }, crawls: null },
      ads: { spend: 120, roas: 0.5, costPer: null, best: null, worst: null, early: [{ name: "Retargeting", spend: 120, roas: 0.5, orders: 1 }] } };
    const en = renderWeekly(f, opts("en")).text, uk = renderWeekly(f, opts("uk")).text;
    expect(en).toContain("AI crawlers: not counted yet");
    expect(en).toContain("Too early to judge: Retargeting (1 order)");
    expect(en).not.toContain("Best:");
    expect(uk).toContain("AI-краулери: ще не рахуються");
    expect(uk).toContain("Зарано судити: Retargeting (1 замовлення)");
  });

  it("how people said they heard of the site after a conversion, in the survey's own words", async () => {
    expect(renderWeekly(await facts(), opts("en")).text).toContain("- Asked after a conversion how they heard of you: Google search 6, ChatGPT or another AI assistant 4, A friend or colleague 2");
    expect(renderWeekly(await facts(), opts("uk")).text).toContain("- Після конверсії на питання «Як ви про нас дізналися?» відповіли: Пошук Google 6, ChatGPT чи інший ШІ-асистент 4, Від друга чи колеги 2");
    expect(renderWeekly({ ...(await facts()), heard: [] }, opts("en")).text).not.toContain("heard of you");
  });

  it("spells out a week across two months, and a change that is new", async () => {
    const f: WeekFacts = { ...(await facts()), week: { from: "2026-11-30", to: "2026-12-06" }, visits: { value: 80, previous: 0 } };
    expect(renderWeekly(f, opts("en")).subject).toBe("northwind.example: your week, Nov 30–Dec 6");
    expect(renderWeekly(f, opts("uk")).subject).toBe("northwind.example: ваш тиждень, 30 листопада – 6 грудня");
    expect(renderWeekly(f, opts("en")).text).toContain("Visits: 80 (none the week before)");
  });

  it("escapes what the project and its ad accounts named", async () => {
    const f = await facts();
    f.ads!.best = { name: `<img src=x onerror="alert(1)">`, spend: 1, roas: 9, orders: 4 };
    const { html } = renderWeekly(f, { ...opts("en"), label: "a&b.example" });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("a&amp;b.example");
  });
});
