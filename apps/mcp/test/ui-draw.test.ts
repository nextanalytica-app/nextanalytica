// @vitest-environment happy-dom
/** The chart view's drawing (spec 2026-11-20 charts): a model in, SVG or a table out, data only ever as text. */
import { beforeEach, describe, expect, it } from "vitest";
import { draw, showPrevious, stepLabel, tooltipText, xLabelIndexes } from "../src/ui/draw.ts";
import type { Model } from "../src/ui/model.ts";

const period = { from: "2026-11-01", to: "2026-11-03" };
const x = ["2026-11-01", "2026-11-02", "2026-11-03"];
const series = (names: string[], previous = false): Model => ({
  kind: "series", metric: "visits", metrics: ["visits"], x, grain: "day", leftOut: 0, period,
  series: names.map((name, i) => ({ name, values: [i + 1, null, i + 3], ...(previous ? { previous: [1, 1, 1] } : {}) })),
});
const evil = "<img src=x onerror=alert(1)>";
let root: HTMLElement;
beforeEach(() => { document.body.replaceChildren(); root = document.createElement("div"); document.body.append(root); });

describe("draw", () => {
  it("a series as lines: one svg, one path per series, a legend with each name", () => {
    draw(root, series(["Search", "Direct"]), { type: "line", theme: "light" });
    expect(root.querySelectorAll("svg")).toHaveLength(1);
    expect(root.querySelectorAll("svg path.line")).toHaveLength(2);
    const legend = root.querySelector(".legend")!.textContent!;
    expect(legend).toContain("Search");
    expect(legend).toContain("Direct");
  });

  it("compare adds a faded dashed path for the previous period", () => {
    draw(root, series(["Search"], true), { type: "line", theme: "dark" });
    expect(root.querySelectorAll("svg path.line")).toHaveLength(1);
    expect(root.querySelectorAll("svg path.previous")).toHaveLength(1);
  });

  it("a series as bars: one group of bars per series, a hover tooltip with the date and the values", () => {
    draw(root, series(["Search", "Direct", "Email"]), { type: "bar", theme: "light" });
    expect(root.querySelectorAll("svg")).toHaveLength(1);
    const groups = root.querySelectorAll("svg g.series");
    expect(groups).toHaveLength(3);
    for (const g of groups) expect(g.querySelectorAll(".bar").length).toBeGreaterThan(0);
    const tip = root.querySelector<HTMLElement>(".tip")!;
    expect(tip.hidden).toBe(true);
    root.querySelectorAll("svg .hit")[2]!.dispatchEvent(new Event("mouseenter"));
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain("Nov 3");
    expect(tip.textContent).toContain("Email");
    expect(tip.textContent).toContain("5");
    root.querySelectorAll("svg .hit")[2]!.dispatchEvent(new Event("mouseleave"));
    expect(tip.hidden).toBe(true);
  });

  it("no y-axis numbers: three faint grid lines, and the only text is the x labels", () => {
    for (const type of ["bar", "line"] as const) {
      draw(root, series(["Search", "Direct"]), { type, theme: "light" });
      expect(root.querySelectorAll("svg line.grid")).toHaveLength(3);
      expect([...root.querySelectorAll("svg text")].map(t => t.textContent)).toEqual(["Nov 1", "Nov 2", "Nov 3"]);
    }
  });

  it("labels every point up to 8, else about five evenly spaced from the first to the last", () => {
    expect(xLabelIndexes(4)).toEqual([0, 1, 2, 3]);
    expect(xLabelIndexes(8)).toHaveLength(8);
    const many = xLabelIndexes(14);
    expect(many).toHaveLength(5);
    expect(many[0]).toBe(0);
    expect(many.at(-1)).toBe(13);
    expect(xLabelIndexes(1)).toEqual([0]);
    expect(xLabelIndexes(0)).toEqual([]);
    // the screenshot: four days, one of them was missing
    draw(root, { ...series(["a"]), x: ["2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"], series: [{ name: "a", values: [1, 2, 3, 4] }] } as Model, { type: "bar", theme: "light" });
    expect(root.textContent).toContain("Nov 19");
  });

  it("the previous period shows only when some previous value exists", () => {
    const none = { ...series(["Search", "Direct"]), series: [{ name: "Search", values: [1, 2, 3], previous: [null, null, null] }, { name: "Direct", values: [4, 5, 6], previous: [null, null, null] }] } as Model;
    expect(showPrevious(none)).toBe(false);
    expect(showPrevious(series(["Search"]))).toBe(false);
    expect(showPrevious(series(["Search"], true))).toBe(true);
    draw(root, none, { type: "bar", theme: "light" });
    expect(root.querySelector(".legend")!.textContent).not.toContain("Previous period");
    expect(root.querySelectorAll("svg .prev")).toHaveLength(0);
    draw(root, none, { type: "line", theme: "light" });
    expect(root.querySelectorAll("svg path.previous")).toHaveLength(0);
    draw(root, series(["Search"], true), { type: "bar", theme: "light" });
    expect(root.querySelector(".legend")!.textContent).toContain("Previous period");
  });

  it("the tooltip text: the date, then each series' value, and the previous one with compare", () => {
    const m = { ...series(["organic", "direct"]), series: [{ name: "organic", values: [20, 31, 40], previous: [10, 12, 14] }, { name: "direct", values: [5, 9, 7], previous: [3, 4, 5] }] } as Model;
    const t = tooltipText(m, 1);
    expect(t).toBe("Nov 2; organic 31 (prev 12); direct 9 (prev 4)");
    for (const v of ["organic", "31", "12", "direct", "9", "4"]) expect(t).toContain(v);
    expect(tooltipText(series(["organic"]), 0)).not.toContain("prev");
  });

  it("a monthly series is labeled by month and year, a daily one by day", () => {
    draw(root, { ...series(["a"]), grain: "month", x: ["2026-10-01", "2026-11-01", "2026-12-01"] } as Model, { type: "line", theme: "light" });
    expect(root.textContent).toContain("Nov 2026");
    expect(root.textContent).not.toContain("Nov 1");
    draw(root, { ...series(["a"]), grain: "month", x: ["2026-10-01", "2026-11-01", "2026-12-01"] } as Model, { type: "table", theme: "light" });
    expect(root.textContent).toContain("Oct 2026");
    draw(root, series(["a"]), { type: "line", theme: "light" });
    expect(root.textContent).toContain("Nov 1");
  });

  it("a series as a table: one row per x", () => {
    draw(root, series(["Search", "Direct"]), { type: "table", theme: "light" });
    expect(root.querySelectorAll("table")).toHaveLength(1);
    expect(root.querySelectorAll("table tbody tr")).toHaveLength(x.length);
    expect(root.querySelector("svg")).toBeNull();
  });

  it("says how many series were left out", () => {
    draw(root, { ...series(["a"]), leftOut: 3 } as Model, { type: "line", theme: "light" });
    expect(root.textContent).toContain("3 more values left out");
  });

  it("adds the values the view did not ask for to the count, and says when there are more beyond them", () => {
    draw(root, { ...series(["a"]), leftOut: 1 } as Model, { type: "line", theme: "light", leftOut: 2 });
    expect(root.textContent).toContain("3 more values left out.");
    draw(root, series(["a"]), { type: "bar", theme: "light", leftOut: 2, more: true });
    expect(root.textContent).toContain("2 values left out, and more.");
    draw(root, series(["a"]), { type: "table", theme: "light", more: true });
    expect(root.textContent).toContain("Only the largest values are shown; more are left out.");
  });

  it("data that looks like HTML is drawn as text, never as markup", () => {
    for (const type of ["line", "bar", "table"] as const) {
      draw(root, series([evil]), { type, theme: "light" });
      expect(root.textContent).toContain(evil);
      expect(root.querySelector("img")).toBeNull();
    }
    draw(root, { kind: "bars", metric: "visits", metrics: ["visits"], period, bars: [{ name: evil, value: 4, change: 0.5 }] }, { type: "bar", theme: "light" });
    expect(root.textContent).toContain(evil);
    expect(root.querySelector("img")).toBeNull();
  });

  it("a funnel: a track and a fill per step, the name, count and share under it, and the overall conversion", () => {
    const steps = [{ step: "page /", people: 10, from_first: 1, from_previous: 1 }, { step: "signup", people: 6, from_first: 0.6, from_previous: 0.6 }, { step: "conversion demo", people: 4, from_first: 0.4, from_previous: 0.667 }];
    draw(root, { kind: "funnel", steps, period }, { type: "bar", theme: "light" });
    const cols = root.querySelectorAll(".funnel .step");
    expect(cols).toHaveLength(3);
    cols.forEach((c, i) => {
      expect(c.querySelector(".track .fill")).not.toBeNull();
      expect(c.querySelector(".name")!.textContent).toBe(stepLabel(steps[i]!.step));
      expect(c.querySelector(".count")!.textContent).toBe(String(steps[i]!.people));
      expect(c.querySelector(".share")!.textContent).toContain(`${Math.round(steps[i]!.from_first * 100)}%`);
    });
    expect(root.querySelector(".overall")!.textContent).toBe("Overall conversion 40%, 4 of 10");
    cols[2]!.dispatchEvent(new Event("mouseenter"));
    expect(root.querySelector(".tip")!.textContent).toContain("67%");
  });

  it("names a funnel step plainly: the page path, the event or the conversion, without the engine's prefix", () => {
    expect(stepLabel("page /")).toBe("/");
    expect(stepLabel("page /pricing")).toBe("/pricing");
    expect(stepLabel("event signup")).toBe("signup");
    expect(stepLabel("conversion demo")).toBe("demo");
    expect(stepLabel("pageview")).toBe("pageview");
    const steps = [{ step: "page /", people: 10, from_first: 1, from_previous: 1 }, { step: "conversion demo", people: 4, from_first: 0.4, from_previous: 0.4 }];
    draw(root, { kind: "funnel", steps, period }, { type: "bar", theme: "light" });
    expect([...root.querySelectorAll(".step .name")].map(e => e.textContent)).toEqual(["/", "demo"]);
    draw(root, { kind: "funnel", steps, period }, { type: "table", theme: "light" });
    expect(root.textContent).not.toContain("conversion demo");
    draw(root, { kind: "funnel", breakdown: [{ value: "Mobile", steps }], period }, { type: "bar", theme: "light" });
    expect([...root.querySelectorAll(".names .name")].map(e => e.textContent)).toEqual(["/", "demo"]);
  });

  it("keeps the tooltip inside a narrow frame", () => {
    Object.defineProperty(root, "clientWidth", { value: 200, configurable: true });
    draw(root, series(["Search", "Direct"]), { type: "bar", theme: "light" });
    const tip = root.querySelector<HTMLElement>(".tip")!;
    Object.defineProperty(tip, "offsetWidth", { value: 180, configurable: true });
    const at = (x: number, i: number) => {
      const hit = root.querySelectorAll("svg .hit")[i]!;
      hit.getBoundingClientRect = () => ({ left: x - 10, width: 20, top: 10, right: x + 10, bottom: 100, height: 90, x: x - 10, y: 10, toJSON: () => ({}) });
      hit.dispatchEvent(new Event("mouseenter"));
      return parseFloat(tip.style.left);
    };
    // left half: to the right of the point, but not past the right edge
    expect(at(90, 0)).toBe(20);
    // right half: to the left of the point, but not past the left edge
    expect(at(160, 2)).toBe(0);
    expect(tip.style.right).toBe("");
  });

  it("no middle dot in anything the view writes", () => {
    const m = { ...series(["organic", "direct"]), series: [{ name: "organic", values: [1, 2, 3], previous: [1, 1, 1] }, { name: "direct", values: [1, 2, 3], previous: [1, 1, 1] }] } as Model;
    for (let i = 0; i < 3; i++) expect(tooltipText(m, i)).not.toContain("·");
    draw(root, { kind: "funnel", steps: [{ step: "a", people: 2, from_first: 1, from_previous: 1 }], period }, { type: "bar", theme: "light" });
    expect(root.textContent).not.toContain("·");
  });

  it("a funnel with a breakdown: one small funnel per value, at most five", () => {
    const steps = (n: number) => [{ step: "a", people: n, from_first: 1, from_previous: 1 }, { step: "b", people: n / 2, from_first: 0.5, from_previous: 0.5 }];
    const breakdown = ["Mobile", "Desktop", "Tablet", "TV", "Car", "Fridge"].map((value, i) => ({ value, steps: steps(10 * (i + 1)) }));
    draw(root, { kind: "funnel", breakdown, period }, { type: "bar", theme: "dark" });
    expect(root.querySelectorAll(".fgroup")).toHaveLength(5);
    expect(root.textContent).toContain("Mobile");
    expect(root.textContent).not.toContain("Fridge");
  });

  it("bars, totals, funnel and retention each draw something", () => {
    draw(root, { kind: "bars", metric: "visits", metrics: ["visits"], period, bars: [{ name: "Search", value: 4 }, { name: "Direct", value: 2 }] }, { type: "bar", theme: "light" });
    expect(root.querySelectorAll("svg rect.bar")).toHaveLength(2);
    draw(root, { kind: "totals", period, items: [{ metric: "visits", value: 1200, change: 0.25 }] }, { type: "bar", theme: "light" });
    expect(root.textContent).toContain("+25%");
    const steps = [{ step: "page /", people: 10, from_first: 1, from_previous: 1 }, { step: "conversion demo", people: 4, from_first: 0.4, from_previous: 0.4 }];
    draw(root, { kind: "funnel", steps, period }, { type: "bar", theme: "light" });
    expect(root.textContent).toContain("demo");
    expect(root.textContent).toContain("40%");
    draw(root, { kind: "retention", unit: "week", period, cohorts: [{ cohort: "2026-11-02", people: 5, retained: [1, 0.4, null] }] }, { type: "bar", theme: "light" });
    expect(root.querySelectorAll("table tbody tr")).toHaveLength(1);
  });

  it("none draws nothing", () => {
    draw(root, series(["a"]), { type: "line", theme: "light" });
    draw(root, { kind: "none", reason: "This answer has no chart yet." }, { type: "line", theme: "light" });
    expect(root.childNodes).toHaveLength(0);
  });

  it("the Previous period swatch looks like the faint bars in bar mode and a dashed ring in line mode", () => {
    draw(root, series(["Search"], true), { type: "bar", theme: "light" });
    expect(root.querySelector(".legend .sw.prev-key")!.classList.contains("bar")).toBe(true);
    draw(root, series(["Search"], true), { type: "line", theme: "light" });
    expect(root.querySelector(".legend .sw.prev-key")!.classList.contains("bar")).toBe(false);
  });
});
