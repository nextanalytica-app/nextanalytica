/**
 * The Real Experience Score (DATA-ARCHITECTURE §7.6, §7.17 speed block; BACKLOG E7.4): Web Vitals from real page views,
 * each scored on Lighthouse's log-normal curve between its p10 and median control points, then weighted the way
 * Lighthouse weights them. Real visits have no Total Blocking Time or Speed Index, so INP takes TBT's place and weight
 * and Speed Index is left out (the weights are scaled back to 100). TTFB is shown, not scored.
 *
 * Bands: Poor under 50, Needs improvement 50 to 90, Great over 90.
 */
type Vital = "fcp" | "lcp" | "inp" | "cls";
type Device = "desktop" | "mobile";

/** Lighthouse v10 weights without Speed Index: FCP 10, LCP 25, TBT→INP 30, CLS 25, out of 90. */
export const WEIGHTS: Record<Vital, number> = { fcp: 10 / 90, lcp: 25 / 90, inp: 30 / 90, cls: 25 / 90 };

/** Lighthouse's control points (p10 and median); INP takes the Core Web Vitals lines (good 200 ms, poor 500 ms). */
const CURVES: Record<Device, Record<Vital, { p10: number; median: number }>> = {
  mobile: { fcp: { p10: 1800, median: 3000 }, lcp: { p10: 2500, median: 4000 }, inp: { p10: 200, median: 500 }, cls: { p10: 0.1, median: 0.25 } },
  desktop: { fcp: { p10: 934, median: 1600 }, lcp: { p10: 1200, median: 2400 }, inp: { p10: 200, median: 500 }, cls: { p10: 0.1, median: 0.25 } },
};

/** erfc, to within 1.2e-7 (Numerical Recipes). */
function erfc(x: number): number {
  const z = Math.abs(x), t = 1 / (1 + z / 2);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807
    + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Lighthouse's `getLogNormalScore`: 0.9 at p10, 0.5 at the median. */
export function logNormalScore(value: number, p10: number, median: number): number {
  if (value <= 0) return 1;
  const INVERSE_ERFC_ONE_FIFTH = 0.9061938024368232;
  const standardized = Math.log(value / median) * INVERSE_ERFC_ONE_FIFTH / -Math.log(p10 / median);
  return Math.min(1, Math.max(0, erfc(standardized) / 2));
}

/** The score from 0 to 100 for one set of values; a vital with no samples is left out and the weights scaled back. */
export function experienceScore(v: Partial<Record<Vital, number | null>>, device: string): number | null {
  const curves = CURVES[device === "desktop" ? "desktop" : "mobile"];
  let sum = 0, w = 0;
  for (const k of Object.keys(WEIGHTS) as Vital[]) {
    const x = v[k];
    if (x === null || x === undefined || !Number.isFinite(x)) continue;
    sum += WEIGHTS[k] * logNormalScore(x, curves[k].p10, curves[k].median); w += WEIGHTS[k];
  }
  return w ? Math.round((sum / w) * 100) : null;
}

export const band = (score: number) => (score > 90 ? "Great" : score >= 50 ? "Needs improvement" : "Poor");
