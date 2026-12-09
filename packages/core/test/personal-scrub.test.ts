import { describe, expect, it } from "vitest";
import { growth, SLOW_MS } from "../../../vitest.shared";
import { personalScrub, placeholderIn } from "../src/personal-scrub";

/** JSON as ASCII-only serialisers write it (Python's ensure_ascii, Go's escaping): every non-ASCII character as \uXXXX. */
const asciiJson = (v: unknown) => JSON.stringify(v).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * Personal data out of what a model reads from tools: an email or a phone number in a connector's or an
 * MCP server's answer, a search query or a campaign name never reaches the model. Metrics never turn into `[phone]`:
 * when in doubt, the text is left alone.
 */
describe("personalScrub", () => {
  it("takes out email addresses, as the tracker's scrub writes them", () => {
    expect(personalScrub("Submitted by jane.doe+news@example.co.uk on the form")).toBe("Submitted by [email] on the form");
    expect(personalScrub("/thanks?to=jane%40example.com")).toBe("/thanks?to=[email]");
    expect(personalScrub("a@b.io, c_d@e-f.org")).toBe("[email], [email]");
  });

  it("takes out international numbers: a + right before a digit", () => {
    for (const p of ["+380 50 123 45 67", "+380501234567", "+442071838750", "+44 20 7946 0958", "+1 (415) 555-0132", "+1 (555) 123-4567", "+49-30-1234567", "+33 1.23.45.67.89", "+1 555 0100"]) {
      expect(personalScrub(`Call ${p} today`), p).toBe("Call [phone] today");
    }
    expect(personalScrub("tel:+380501234567")).toBe("tel:[phone]");
    // Dots among an international number's separators: the + rule decides, the decimal guard never vetoes it.
    for (const p of ["+33 1.23 45 67 89", "+49 30.1234 5678", "+7 495 123.45 67"]) expect(personalScrub(`Call ${p} today`), p).toBe("Call [phone] today");
  });

  it("a phone followed by a separate decimal: the phone goes, the decimal stays", () => {
    expect(personalScrub("415-555-0132 12.5")).toBe("[phone] 12.5");
    expect(personalScrub("call 415-555-0132 12.50 13.75")).toBe("call [phone] 12.50 13.75");
  });

  it("a signed decimal is a measure, not a phone", () => {
    for (const t of ["+13.4%", "+2.5x", "+0.5 points", "change +13.4% and +2.5x, +0.5 points"]) expect(personalScrub(t), t).toBe(t);
  });

  it("takes out ten or more digits written with phone punctuation: an area code in brackets, or groups joined by dashes or dots", () => {
    for (const p of ["(415) 555-0132", "415-555-0132", "(050) 123-45-67", "050-123-4567", "050 123-45-67", "555.123.4567", "050.123.45.67", "1-800-555-0132", "01.23.45.67.89", "050-12-34-567"]) {
      expect(personalScrub(`phone ${p}.`), p).toBe("phone [phone].");
    }
  });

  it("leaves numbers that only look like phones: space-separated runs, one unbroken run, versions, operators, ISBNs and SKUs", () => {
    const kept = [
      "Chrome 130.0.6723.92",
      "1200 1300 1400 visits",
      "ids 123456 789012",
      "order 1001 1002 1003",
      "rank 1 2 3 4 5 6 7 8 9 10",
      "x + 1013904223",
      "seed * 1664525 + 1013904223",
      "delta + 12 345 678",
      "+12 345 678",
      "ISBN 978-3-16-148410-0",
      "ISBN 978-0-306-40615-7",
      "sku 4006381-333931",
      '{"id":"0123456789"}',
      "050 123 45 67",
      "0501234567",
      // Space-separated decimals: coordinates, prices, a list of values.
      "50.4501 30.5234",
      "lat/lng 50.4501 30.5234",
      '{"coords":"50.4501 30.5234"}',
      "prices 12.50 13.75 14.20",
      "12.34 56.78 90.12",
      "lat 51.5 lon -0.1",
      // Years, ranges and versions joined by dashes or dots.
      "pages 2024-2025-2026",
      "range 1000-2000-3000",
      "Edge 130.10.2849.68",
      "130.10.2849.68",
      "10.0.19045.3803",
      "v 10.20.30.40.50",
    ];
    for (const t of kept) expect(personalScrub(t), t).toBe(t);
  });

  it("leaves every line of Review Focus 4 as it was", () => {
    for (const t of ["2026-11-08", "06:30", "+13.4%", "1 200 visits", "€49.00"]) expect(personalScrub(t), t).toBe(t);
  });

  it("leaves dates, times, decimals, percentages, prices, counts, versions, addresses and ids", () => {
    const kept = [
      "2026-11-08T06:30:00.000Z",
      "2026-11-08 06:30",
      "2026-11-01 2026-11-08",
      "from 2026-11-01 to 2026-11-08, 06:30 to 18:45",
      "01.11.2026 08.11.2026",
      "1,234,567 impressions",
      "1 234 567 890 impressions",
      "1.234.567.890 views",
      "1234567.89",
      "12345678.9%",
      "-12.5% week on week, +4.2 points",
      "€1 234 567.00",
      "$1234567890",
      "1234567890 EUR",
      "version 10.0.19045.3803",
      "v1.2.3",
      "192.168.100.200",
      "10.0.0.1",
      "sr_1730000000000",
      "1730000000",
      "1730000000000",
      "order-1234567890",
      "/orders/1234567890",
      "550e8400-e29b-41d4-a716-446655440000",
      "how-to-grow-2025",
      "12 clicks, 340 impressions, 4.1% CTR, position 8.2",
    ];
    for (const t of kept) expect(personalScrub(t), t).toBe(t);
  });

  it("keeps ASCII-escaped JSON valid, with its numbers, and finds what sits right after an escape", () => {
    const data = { t: "Дохід 1 234 567 грн", v: "Візитів 123 456 за місяць", r: "Revenue — 1 234 567", html: '<a href="mailto:jane@x.com">jane@x.com</a>', c: "Контакт jane@x.com", p: "—+380 50 123 45 67", q: "Тел(415) 555-0132" };
    const text = asciiJson(data);
    expect(text).toContain("\\u0414");
    const out = personalScrub(text);
    expect(out).not.toContain("\\u[");
    const back = JSON.parse(out) as typeof data;
    expect(back.t).toBe("Дохід 1 234 567 грн");
    expect(back.v).toBe("Візитів 123 456 за місяць");
    expect(back.r).toBe("Revenue — 1 234 567");
    expect(back.html).toBe('<a href="mailto:[email]">[email]</a>');
    expect(back.c).toBe("Контакт [email]");
    expect(back.p).toBe("—[phone]");
    expect(back.q).toBe("Тел[phone]");
  });

  it("finds a placeholder it wrote anywhere in a value, and nothing in ordinary brackets", () => {
    expect(placeholderIn({ a: [{ b: "write to [email] now" }] })).toBe("[email]");
    expect(placeholderIn(["x", { y: { z: "call [phone]" } }])).toBe("[phone]");
    for (const v of ["see [1]", "[name]", "[a link](https://example.com)", { list: ["[x]", 3, null] }]) expect(placeholderIn(v)).toBeUndefined();
  });

  // No stopwatch. A provider's 2,000,000 characters (before they are cut) come back whole, and the work grows
  // with the input, not its square: each hostile shape eight times longer costs about eight times as much (`growth`).
  it("reads a long answer in one pass (a provider's 2,000,000 characters, before they are cut)", () => {
    const shapes: ((n: number) => string)[] = [
      (n) => "x".repeat(n), (n) => "1".repeat(n), (n) => "a.".repeat(n / 2), (n) => "1.5 ".repeat(n / 4),
      (n) => `415-555-0132 ${"1.5 ".repeat(n / 4)}`, (n) => `${"x".repeat(n / 2)}@${"y".repeat(n / 2)}`,
    ];
    for (const make of shapes) {
      const big = make(2_000_000);
      const out = personalScrub(big);
      expect(out.length, big.slice(0, 20)).toBeLessThanOrEqual(big.length);
      expect(growth(make, personalScrub, 40_000), make(16)).toBeLessThan(3);
    }
    expect(personalScrub("x".repeat(2_000_000))).toBe("x".repeat(2_000_000));
    expect(personalScrub(`415-555-0132 ${"1.5 ".repeat(50_000)}`).startsWith("[phone] 1.5 ")).toBe(true);
  }, SLOW_MS);

  it("keeps JSON valid JSON", () => {
    const data = {
      rows: [
        { query: "contact jane@example.com", clicks: 3, ctr: 0.034, at: "2026-11-08T06:30:00.000Z" },
        { query: "call +380 50 123 45 67\n415-555-0132", impressions: 1200, change: "+13.4%" },
        { name: "line\n(050) 123-45-67\tand\tx@y.io", price: "€49.00", id: "sr_1730000000000", ts: 1730000000000 },
      ],
      total: 1234567890,
      share: 12345678.9,
    };
    for (const text of [JSON.stringify(data), JSON.stringify(data, null, 1), JSON.stringify(JSON.stringify(data))]) {
      const out = personalScrub(text);
      expect(() => JSON.parse(out)).not.toThrow();
      expect(out).not.toMatch(/jane@|x@y|123 45 67|123-45-67|555-0132/);
    }
    const back = JSON.parse(personalScrub(JSON.stringify(data)));
    expect(back.rows[0].query).toBe("contact [email]");
    expect(back.rows[1].query).toBe("call [phone]\n[phone]");
    expect(back.rows[2].name).toBe("line\n[phone]\tand\t[email]");
    expect(back.rows[2].price).toBe("€49.00");
    expect(back.total).toBe(1234567890);
    expect(back.share).toBe(12345678.9);
    expect(back.rows[2].ts).toBe(1730000000000);
  });
});
