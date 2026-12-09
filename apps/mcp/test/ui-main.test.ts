// @vitest-environment happy-dom
/**
 * The chart page's behavior (spec 2026-11-20 charts), with a fake host as the parent window: what it asks, what it
 * says about values it left out, and that it never takes focus the person moved elsewhere.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

type Msg = { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
type Spec = { dimensions?: string[]; limit?: number; filters?: { dimension: string; op?: string; value: string[] }[]; compare?: string };

// node's URL: the global one is happy-dom's here
const page = readFileSync(fileURLToPath(new NodeURL("../src/ui/page.html", import.meta.url)), "utf8");
// the page's own static body (no data in it), without the script marker
const body = page.slice(page.indexOf("<body>") + 6, page.indexOf("</body>")).replace("<!--script-->", "");
const settle = () => new Promise(r => setTimeout(r, 30));
const days = Array.from({ length: 28 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
const period = { from: days[0], to: days[27] };
const devices = ["Mobile", "Desktop", "Tablet"];
const answer = (rows: unknown[], more = false) => JSON.stringify({ period, rows, totals: {}, more, notes: [] });

/**
 * Loads main.ts against a fake host that hands it `args` and `result` (an answer's text, an error, or a cancel), and
 * answers `query` with `onQuery`.
 */
type Result = string | { error: string } | "cancelled";
/** A tool the view called through the host: its name and arguments. */
type Call = { name: string; arguments: Record<string, unknown> };
async function start(args: Record<string, unknown>, result: Result, onQuery: (spec: Spec, call: Call) => string | { error: string }, hostContext: Record<string, unknown> = { theme: "light" }) {
  vi.resetModules();
  document.body.innerHTML = body;
  const sent: Msg[] = [], asked: Spec[] = [], calls: Call[] = [];
  const from = (data: unknown) => window.dispatchEvent(Object.assign(new Event("message"), { data, source: parent }));
  const parent = {
    postMessage: (m: Msg) => {
      sent.push(m);
      setTimeout(() => {
        if (m.method === "ui/initialize") from({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostContext } });
        if (m.method === "ui/notifications/initialized") {
          from({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: args } });
          if (result === "cancelled") from({ jsonrpc: "2.0", method: "ui/notifications/tool-cancelled", params: { reason: "The person stopped it" } });
          else if (typeof result === "string") from({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: result }] } });
          else from({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: result.error }], isError: true } });
        }
        if (m.method === "tools/call") {
          const call = m.params as Call, spec = (call.arguments as { spec: Spec }).spec;
          calls.push(call);
          if (spec) asked.push(spec);
          const out = onQuery(spec, call);
          from({ jsonrpc: "2.0", id: m.id, result: typeof out === "string" ? { content: [{ type: "text", text: out }] } : { content: [{ type: "text", text: out.error }], isError: true } });
        }
      });
    },
  };
  Object.defineProperty(window, "parent", { value: parent, configurable: true });
  await import("../src/ui/main.ts");
  for (let i = 0; i < 5; i++) await settle();
  return { sent, asked, calls, from, q: (k: string) => document.querySelector<HTMLElement>(`[data-k="${k}"]`)! };
}

/** By day and device over 28 days: the agent's answer was cut; the view asks the top devices, then the series. */
const byDevice = (topMore: boolean) => (spec: Spec) => {
  if (spec.limit === 5) return answer(devices.map((d, i) => ({ dims: { device: d }, values: { visits: { value: 300 - i * 100 } } })), topMore);
  const keep = spec.filters?.find(f => f.op === "in")?.value ?? [];
  return answer(days.flatMap(day => keep.map(d => ({ dims: { day, device: d }, values: { visits: { value: 10 } } }))));
};
const deviceArgs = { project: "p", spec: { metrics: ["visits"], dimensions: ["day", "device"], period: "last_28_days" } };
const cut = answer([{ dims: { day: days[0], device: "Mobile" }, values: { visits: { value: 1 } } }], true);

afterEach(() => { vi.restoreAllMocks(); });

describe("the chart page", () => {
  it("names the values it left out to fit 50 rows", async () => {
    const { asked } = await start(deviceArgs, cut, byDevice(false));
    expect(asked.map(s => s.dimensions)).toEqual([["device"], ["day", "device"]]);
    expect(asked[1]!.filters).toContainEqual({ dimension: "device", op: "in", value: ["Mobile"] });
    expect(document.getElementById("chart")!.textContent).toContain("2 more values left out.");
  });

  it("says there are more besides when the top values were cut too", async () => {
    await start(deviceArgs, cut, byDevice(true));
    expect(document.getElementById("chart")!.textContent).toContain("2 values left out, and more.");
  });

  const sizes = (sent: Msg[]) => sent.filter(m => m.method === "ui/notifications/size-changed").map(m => m.params!.height);
  const nothingDrawn = () => {
    expect(document.getElementById("chart")!.childNodes).toHaveLength(0);
    expect(document.getElementById("controls")!.childNodes).toHaveLength(0);
    expect(document.getElementById("footer")!.childNodes).toHaveLength(0);
  };

  it("an error answer draws nothing and asks for almost no height", async () => {
    const { sent, asked } = await start(deviceArgs, { error: "No such project." }, () => "");
    expect(sizes(sent).at(-1)).toBe(1);
    expect(asked).toEqual([]);
    nothingDrawn();
  });

  it("a cancelled call draws nothing and asks for almost no height", async () => {
    const { sent, asked } = await start(deviceArgs, "cancelled", () => "");
    expect(sizes(sent)).toEqual([1]);
    expect(asked).toEqual([]);
    nothingDrawn();
  });

  const bars = answer(devices.map(d => ({ dims: { device: d }, values: { visits: { value: 5 } } })));
  const barArgs = { project: "p", spec: { metrics: ["visits"], dimensions: ["device"], period: "last_7_days" } };
  const funnelAnswer = JSON.stringify({ kind: "funnel", period, steps: [{ step: "page /", people: 10, from_first: 1, from_previous: 1 }, { step: "conversion demo", people: 4, from_first: 0.4, from_previous: 0.4 }] });
  const retentionAnswer = JSON.stringify({ kind: "retention", unit: "week", period, cohorts: [{ cohort: "2026-10-05", people: 5, retained: [1, 0.4, 0.2] }] });
  const controls = () => document.getElementById("controls")!;
  /** Opens the type menu and picks one. */
  const pick = (q: (k: string) => HTMLElement, label: string) => { q("type").focus(); q("type").click(); q(label).focus(); q(label).click(); };

  describe("the card", () => {
    it("has the title and the period in one row, and two controls: the type menu and Options", async () => {
      await start(barArgs, bars, () => bars);
      const title = document.getElementById("title")!, sub = document.getElementById("sub")!;
      expect(title.textContent).toBe("visits");
      expect(sub.textContent).toContain("2026");
      expect(title.parentElement).toBe(sub.parentElement);
      expect(controls().querySelectorAll("button")).toHaveLength(2);
      expect(controls().querySelectorAll("select")).toHaveLength(0);
      expect([...controls().querySelectorAll("button")].map(b => b.dataset.k)).toEqual(["type", "Options"]);
    });

    const menu = async (args: Record<string, unknown>, text: string) => {
      const { q } = await start(args, text, () => text);
      expect(q("type").getAttribute("aria-expanded")).toBe("false");
      q("type").click();
      expect(q("type").getAttribute("aria-expanded")).toBe("true");
      return [...controls().querySelectorAll(".menu button")].map(b => b.textContent);
    };
    it("the type menu lists Bar, Line and Table for trends", async () => {
      expect(await menu(barArgs, bars)).toEqual(["Bar", "Line", "Table"]);
      expect(document.querySelector<HTMLElement>('[data-k="type"]')!.textContent).toContain("Bar");
    });
    it("the type menu lists Bar and Table for a funnel", async () => {
      expect(await menu({ project: "p", spec: { kind: "funnel", steps: [] } }, funnelAnswer)).toEqual(["Bar", "Table"]);
      expect(document.getElementById("title")!.textContent).toBe("Funnel");
    });
    it("the type menu lists Grid and Table for retention", async () => {
      expect(await menu({ project: "p", spec: { kind: "retention" } }, retentionAnswer)).toEqual(["Grid", "Table"]);
      expect(document.getElementById("title")!.textContent).toBe("Retention");
    });

    it("picking a type closes the menu, redraws and leaves focus on the menu button", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      pick(q, "Table");
      expect(controls().querySelector(".menu")).toBeNull();
      expect(document.querySelectorAll("#chart table")).toHaveLength(1);
      expect(q("type").textContent).toContain("Table");
      expect((document.activeElement as HTMLElement).dataset.k).toBe("type");
    });

    const keys = () => [...controls().querySelectorAll<HTMLElement>(".pop [data-k]")].map(e => e.dataset.k);
    it("Options opens a panel with Period, Compare and Breakdown, and Metric when there are several", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      expect(controls().querySelector(".pop")).toBeNull();
      q("Options").click();
      expect(q("Options").getAttribute("aria-expanded")).toBe("true");
      expect(keys()).toEqual(["Period", "Compare", "Breakdown"]);
      const two = answer(devices.map(d => ({ dims: { device: d }, values: { visits: { value: 5 }, pageviews: { value: 9 } } })));
      const r = await start({ project: "p", spec: { ...barArgs.spec, metrics: ["visits", "pageviews"] } }, two, () => two);
      r.q("Options").click();
      expect(keys()).toEqual(["Period", "Compare", "Breakdown", "Metric"]);
    });

    it("Options for a funnel has Period and Breakdown; for retention, Period", async () => {
      let r = await start({ project: "p", spec: { kind: "funnel", steps: [] } }, funnelAnswer, () => funnelAnswer);
      r.q("Options").click();
      expect(keys()).toEqual(["Period", "Breakdown"]);
      r = await start({ project: "p", spec: { kind: "retention" } }, retentionAnswer, () => retentionAnswer);
      r.q("Options").click();
      expect(keys()).toEqual(["Period"]);
    });

    it("the panel closes on Escape and gives focus back to Options", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      q("Options").focus(); q("Options").click();
      expect(controls().contains(document.activeElement)).toBe(true);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(controls().querySelector(".pop")).toBeNull();
      expect((document.activeElement as HTMLElement).dataset.k).toBe("Options");
      expect(q("Options").getAttribute("aria-expanded")).toBe("false");
    });

    it("the panel closes on a click outside it and gives focus back to Options", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      q("Options").focus(); q("Options").click();
      q("Period").click();
      expect(controls().querySelector(".pop")).not.toBeNull();
      document.getElementById("chart")!.click();
      expect(controls().querySelector(".pop")).toBeNull();
      expect((document.activeElement as HTMLElement).dataset.k).toBe("Options");
    });

    it("a menu closes when focus leaves it for another control, and focus stays where it went", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      q("Options").focus(); q("Options").click();
      const out = (from: HTMLElement, to: HTMLElement) => { from.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to })); to.focus(); };
      // inside the panel: stays open
      out(q("Period"), q("Compare"));
      await settle();
      expect(controls().querySelector(".pop")).not.toBeNull();
      // out to the type menu's button: closes
      out(q("Compare"), q("type"));
      await settle();
      expect(controls().querySelector(".pop")).toBeNull();
      expect(q("Options").getAttribute("aria-expanded")).toBe("false");
      expect((document.activeElement as HTMLElement).dataset.k).toBe("type");
      // the type menu too
      q("type").click();
      out(q("Bar"), q("Options"));
      await settle();
      expect(controls().querySelector(".menu")).toBeNull();
      expect((document.activeElement as HTMLElement).dataset.k).toBe("Options");
    });

    it("switches still go through the host's query call", async () => {
      const { q, asked } = await start(barArgs, bars, () => bars);
      q("Options").click(); q("Compare").click();
      for (let i = 0; i < 3; i++) await settle();
      // compare is on unless the agent said "none": the click turns it off
      expect(asked.at(-1)!.compare).toBe("none");
      expect(q("Compare").getAttribute("aria-pressed")).toBe("false");
    });

    it("the footer: a full-screen button only when the host offers it, and the name", async () => {
      await start(barArgs, bars, () => bars);
      const footer = () => document.getElementById("footer")!;
      expect(footer().textContent).toContain("nextanalytica");
      expect(footer().querySelector("button")).toBeNull();
      await start(barArgs, bars, () => bars, { theme: "dark", availableDisplayModes: ["inline", "fullscreen"] });
      expect(footer().querySelector("button")!.getAttribute("aria-label")).toBe("Full screen");
      expect(controls().querySelectorAll("button")).toHaveLength(2);
    });
  });

  describe("telling the agent", () => {
    const ctxMsgs = (sent: Msg[]) => sent.filter(m => m.method === "ui/update-model-context").map(m => (m.params as { content: { text: string }[] }).content[0]!.text);

    it("says nothing for the first picture, and once after a period switch, with the new view", async () => {
      const { q, sent } = await start(barArgs, bars, () => bars);
      expect(ctxMsgs(sent)).toEqual([]);
      q("Options").click();
      const sel = q("Period") as HTMLSelectElement;
      sel.value = "last_28_days"; sel.dispatchEvent(new Event("change"));
      for (let i = 0; i < 3; i++) await settle();
      const t = ctxMsgs(sent);
      expect(t).toHaveLength(1);
      expect(t[0]).toContain("last 28 days");
      expect(t[0]).toContain("visits");
    });

    it("a type switch says it too; a failed switch says nothing", async () => {
      const { q, sent } = await start(barArgs, bars, () => bars);
      pick(q, "Table");
      expect(ctxMsgs(sent)).toHaveLength(1);
      expect(ctxMsgs(sent)[0]).toContain("table");
      const bad = await start(barArgs, bars, () => ({ error: "No" }));
      bad.q("Options").click(); bad.q("Compare").click();
      for (let i = 0; i < 3; i++) await settle();
      expect(ctxMsgs(bad.sent)).toEqual([]);
    });

    it("Refresh in dev_report sends the report's description", async () => {
      const sig = { text: "ReferenceError: total is not defined at /src/cart.ts:12:5", count: 1, last_seen: new Date().toISOString() };
      const dev = JSON.stringify({ pages: [{ host: "localhost", path: "/", errors: [sig], requests: [], statuses: [], vitals: [] }], next_step: "Fix." });
      const { q, sent } = await start({ project: "p", host: "localhost" }, dev, () => dev);
      expect(ctxMsgs(sent)).toEqual([]);
      q("Refresh").click();
      for (let i = 0; i < 3; i++) await settle();
      expect(ctxMsgs(sent)).toHaveLength(1);
      expect(ctxMsgs(sent)[0]).toContain("ReferenceError");
    });
  });

  describe("error cards", () => {
    const sig = (text: string, min: number, count = 1) => ({ text, count, last_seen: new Date(Date.now() - min * 60_000).toISOString() });
    const dev = (errors: ReturnType<typeof sig>[]) => JSON.stringify({
      pages: [{ host: "localhost", path: "/checkout", errors, requests: [sig("POST /api/checkout → 500", 1, 3)], statuses: [], vitals: [] }],
      next_step: "Fix the errors and failed requests first, then call dev_report again after reloading the pages.",
    });
    const one = dev([sig("Uncaught TypeError: Cannot read properties of undefined (reading 'plan') at /src/checkout.tsx:142:23", 2, 3)]);
    const two = dev([sig("ReferenceError: total is not defined at /src/cart.ts:12:5", 0), sig("Uncaught TypeError: Cannot read properties of undefined (reading 'plan') at /src/checkout.tsx:142:23", 2, 3)]);
    const devArgs = { project: "p", host: "localhost", since_minutes: 30 };
    const cards = () => document.querySelectorAll("#chart .ecard");

    it("a dev_report answer draws its cards under its own header, with a Refresh button", async () => {
      await start(devArgs, one, () => one);
      expect(cards()).toHaveLength(1);
      expect(document.getElementById("title")!.textContent).toBe("On localhost, last 30 min");
      expect([...controls().querySelectorAll("button")].map(b => b.textContent)).toEqual(["Refresh"]);
      expect(document.getElementById("chart")!.textContent).toContain("POST /api/checkout → 500 ×3");
      expect(document.getElementById("footer")!.textContent).toContain("nextanalytica");
    });

    it("Refresh calls dev_report again with the same arguments and redraws", async () => {
      const { q, calls } = await start(devArgs, one, () => two);
      q("Refresh").click();
      for (let i = 0; i < 3; i++) await settle();
      expect(calls).toEqual([{ name: "dev_report", arguments: devArgs }]);
      expect(cards()).toHaveLength(2);
      expect(cards()[0]!.querySelector(".badge")!.textContent).toBe("ReferenceError");
    });

    it("a failed refresh keeps the cards and says why", async () => {
      const { q } = await start(devArgs, one, () => ({ error: "You can't read this project." }));
      q("Refresh").click();
      for (let i = 0; i < 3; i++) await settle();
      expect(cards()).toHaveLength(1);
      expect(document.getElementById("status")!.textContent).toBe("You can't read this project.");
    });

    it("a check_release answer draws its cards and the verdict, with nothing to switch", async () => {
      const rel = JSON.stringify({ release: "3f9c2ab", against: "a1b2c3d", verdict: "regressions",
        new_errors: [{ hash: "1", text: "TypeError: x is undefined (/assets/index.js:1:2840)", count: 14, sessions: 9 }],
        rising_errors: [], new_requests: [], new_statuses: [], slower_routes: [], conversions: [], samples: { page_views: 400, visits: 300 },
        next_step: "Fix what's listed (1 new error), then deploy and call check_release again." });
      const { calls } = await start({ project: "p" }, rel, () => rel);
      expect(cards()).toHaveLength(1);
      expect(document.getElementById("title")!.textContent).toBe("3f9c2ab against a1b2c3d");
      expect(document.getElementById("sub")!.textContent).toBe("Regressions");
      expect(controls().querySelectorAll("button")).toHaveLength(0);
      expect(calls).toEqual([]);
    });
  });

  describe("focus", () => {
    it("stays on the control the person used, across a redraw and a call", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      pick(q, "Table");
      expect((document.activeElement as HTMLElement).dataset.k).toBe("type");
      q("Options").focus(); q("Options").click();
      q("Compare").focus(); q("Compare").click();
      for (let i = 0; i < 3; i++) await settle();
      expect((document.activeElement as HTMLElement).dataset.k).toBe("Compare");
    });

    it("is not taken back once the person left the controls", async () => {
      const { q, from } = await start(barArgs, bars, () => bars);
      pick(q, "Table");
      (document.activeElement as HTMLElement).blur();
      from({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "dark" } });
      expect(document.activeElement).toBe(document.body);
    });

    it("is not taken back while the frame does not have focus (the person is typing in the chat)", async () => {
      const { q, from } = await start(barArgs, bars, () => bars);
      pick(q, "Table");
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      from({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "dark" } });
      expect((document.activeElement as HTMLElement | null)?.dataset?.k).toBeUndefined();
    });
  });

  describe("menus and expansion", () => {
    it("the type list is plain buttons with aria-pressed, not a menu", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      q("type").click();
      expect(controls().querySelector("[role=menu], [role=menuitemradio], [aria-haspopup=menu]")).toBeNull();
      const items = [...controls().querySelectorAll<HTMLElement>(".menu button")];
      expect(items.map(b => b.textContent)).toEqual(["Bar", "Line", "Table"]);
      expect(items.map(b => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    });

    it("the type list and Options close when focus leaves the frame (window blur)", async () => {
      const { q } = await start(barArgs, bars, () => bars);
      q("type").click();
      window.dispatchEvent(new Event("blur"));
      await settle();
      expect(controls().querySelector(".pop")).toBeNull();
      q("Options").click();
      expect(controls().querySelector(".pop")).not.toBeNull();
      window.dispatchEvent(new Event("blur"));
      await settle();
      expect(controls().querySelector(".pop")).toBeNull();
    });

    it("\"N more\" stays expanded after Refresh redraws the report", async () => {
      const sig = (i: number) => ({ text: `Error: e${i}`, count: 1, last_seen: new Date(Date.now() - (i + 1) * 60_000).toISOString() });
      const dev = JSON.stringify({ pages: [{ host: "localhost", path: "/", errors: Array.from({ length: 7 }, (_, i) => sig(i)), requests: [], statuses: [], vitals: [] }], next_step: "Fix." });
      const { q } = await start({ project: "p", host: "localhost" }, dev, () => dev);
      q("more").click();
      expect(document.querySelectorAll("#chart .ecard")).toHaveLength(7);
      q("Refresh").click();
      for (let i = 0; i < 3; i++) await settle();
      expect(document.querySelectorAll("#chart .ecard")).toHaveLength(7);
    });
  });
});
