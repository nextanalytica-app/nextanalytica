/**
 * Above the landing's heading on a phone: the desktop's live-visits field, told for a screen with no pointer. Visits
 * sit as small grey dots, some near and some far back (smaller, fainter), each swaying a little around its place.
 * About every 3 seconds a network forms around a quiet point, as a sentence: hairlines grow out from the point one
 * after another, nearest first; each visit becomes a thin ring as its line reaches it; last, the top one says who it
 * is, in monospace, above the network. Then the network lets go, a short pause, and the next one forms somewhere else,
 * never where the last two were, a little sooner or later each time. Everything stays inside the band. White behind,
 * the colour only in the lines. Drawn on a canvas at 30 frames a second, paused off screen, one still frame for less
 * motion.
 */
import { useEffect, useRef } from "react";
import { VISITS } from "../lib/field.js";

/** The same field on every visit: a small seeded random (mulberry32). */
function seeded(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INK = "29,29,31", HI = "52,120,246"; // the desktop field's grey and blue
/** Where the networks form, in shares of the band, a little heavier on the left, by the text. */
const SPOTS: [number, number][] = [[0.3, 0.62], [0.68, 0.6], [0.44, 0.66], [0.78, 0.62], [0.22, 0.6], [0.58, 0.64]];
/** The timing, in ms: one line after another, each growing, then its ring; the exit, and the pause before the next. */
const STAGGER = 60, GROW = 420, POP = 240, EXIT = 320, GAP = 160;

/** A visit; own is the network it belongs to, or -1 for a loose one that never joins. */
interface Dot { hx: number; hy: number; z: number; who: string; ph: number; own: number }
/** One network on screen: where, since when, for how long, its visits in the order they join, and who is named. */
interface Cycle { spot: number; t0: number; hold: number; members: Dot[]; named: Dot; ago: number }

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const outCubic = (x: number) => 1 - (1 - x) ** 3;
const outBack = (x: number) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2; // a small overshoot, for the ring's click

export function HeroWeb() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const c = ref.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const rnd = seeded(11);
    const keep = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    // a network's visits keep to the lower part of the band, so its caption has room above it
    const dot = (hx: number, hy: number, own: number): Dot => ({ hx: keep(hx, 0.05, 0.95), hy: keep(hy, own < 0 ? 0.14 : 0.36, 0.86), z: rnd(),
      who: VISITS[Math.floor(rnd() * VISITS.length)]!, ph: rnd() * 6.283, own });
    const dots: Dot[] = [
      ...SPOTS.flatMap(([sx, sy], own) => {
        const n = 5 + Math.floor(rnd() * 2);
        return Array.from({ length: n }, (_, i) => {
          const a = (i / n) * 6.283 + rnd() * 0.8, r = 30 + rnd() * 58;
          return dot(sx + (Math.cos(a) * r) / 390, sy + (Math.sin(a) * r * 0.5) / 150, own);
        });
      }),
      ...Array.from({ length: 6 }, () => dot(rnd(), rnd(), -1)),
    ];
    const mono = getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || "ui-monospace, Menlo, monospace";
    let w = 0, h = 0, raf = 0, on = true, drawn = 0, recent: number[] = [];
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const size = () => {
      const b = c.getBoundingClientRect(); w = b.width; h = b.height;
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    /** A spot's point now: it breathes a little around its place; nothing is drawn at it. */
    const focus = (i: number, t: number) => ({ x: w * (SPOTS[i]![0] + 0.015 * Math.sin(t * 0.0007 + i)), y: h * (SPOTS[i]![1] + 0.04 * Math.sin(t * 0.0009 + i * 2)) });
    /** A visit now: it sways a little around its place, the near ones more. */
    const at = (d: Dot, t: number) => ({ x: w * (d.hx + (0.006 + 0.01 * (1 - d.z)) * Math.sin(t * 0.00045 + d.ph)),
      y: h * (d.hy + (0.015 + 0.02 * (1 - d.z)) * Math.cos(t * 0.00037 + d.ph * 1.3)) });

    /** The next network: not where the last two were, now and then one visit fewer, held 2.3 to 3 seconds. */
    const begin = (t: number, spot?: number): Cycle => {
      const free = SPOTS.map((_, i) => i).filter(i => !recent.includes(i));
      const s = spot ?? free[Math.floor(Math.random() * free.length)]!;
      recent = [s, ...recent].slice(0, 2);
      let members = dots.filter(d => d.own === s);
      if (members.length > 4 && Math.random() < 0.5) members.splice(Math.floor(Math.random() * members.length), 1);
      const [sx, sy] = SPOTS[s]!, far = (d: Dot) => Math.hypot((d.hx - sx) * 390, (d.hy - sy) * 150);
      members = members.sort((a, b) => far(a) - far(b)); // nearest first
      const named = members.reduce((a, b) => (b.hy < a.hy ? b : a));
      return { spot: s, t0: t, hold: 2300 + Math.random() * 700, members, named, ago: 3 + Math.floor(Math.random() * 40) };
    };
    let cyc = begin(0, 0);

    const draw = (t: number) => {
      if (t >= cyc.t0 + cyc.hold + EXIT + GAP) cyc = begin(t);
      ctx.clearRect(0, 0, w, h);
      const e = t - cyc.t0, out = e > cyc.hold ? clamp01((e - cyc.hold) / EXIT) : 0, stay = 1 - out * out * (3 - 2 * out);
      const F = focus(cyc.spot, t);
      for (const d of dots) {
        const p = at(d, t), r = 0.8 + (1 - d.z) * 1.2, base = 0.16 + (1 - d.z) * 0.38, i = cyc.members.indexOf(d);
        let ring = 0;
        if (i >= 0) {
          const gi = clamp01((e - i * STAGGER) / GROW), g = outCubic(gi);
          const pi = clamp01((e - i * STAGGER - GROW) / POP);
          ring = Math.min(1, pi * 2) * stay;
          if (gi > 0) {
            // the hairline grows from nothing at the point out to the visit
            const tip = { x: F.x + (p.x - F.x) * g, y: F.y + (p.y - F.y) * g }, a = 0.46 * (1 - d.z * 0.4) * stay;
            const gr = ctx.createLinearGradient(F.x, F.y, tip.x, tip.y);
            gr.addColorStop(0, `rgba(${HI},0)`); gr.addColorStop(1, `rgba(${HI},${a})`);
            ctx.strokeStyle = gr; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(F.x, F.y); ctx.lineTo(tip.x, tip.y); ctx.stroke();
            if (gi < 1) { ctx.fillStyle = `rgba(${HI},${0.75 * stay})`; ctx.beginPath(); ctx.arc(tip.x, tip.y, 1.4, 0, 6.283); ctx.fill(); }
            else if (!still) {
              // once it's there, a faint pulse runs out along it now and then
              const u = (t / 2600 + d.ph) % 1, u0 = Math.max(0, u - 0.32);
              const x1 = F.x + (p.x - F.x) * u0, y1 = F.y + (p.y - F.y) * u0, x2 = F.x + (p.x - F.x) * u, y2 = F.y + (p.y - F.y) * u;
              const q = ctx.createLinearGradient(x1, y1, x2, y2);
              q.addColorStop(0, `rgba(${HI},0)`); q.addColorStop(1, `rgba(${HI},${0.5 * stay * Math.min(1, pi * 2) * Math.sin(Math.PI * u) ** 2})`);
              ctx.strokeStyle = q; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            }
          }
          if (pi > 0) {
            // the visit becomes a ring with a small click as its line arrives
            ctx.strokeStyle = `rgba(${HI},${(0.45 + base) * ring})`; ctx.lineWidth = 1.1;
            ctx.beginPath(); ctx.arc(p.x, p.y, (r + 2.2) * (0.5 + 0.5 * outBack(pi)), 0, 6.283); ctx.stroke();
          }
        }
        if (ring < 1) { ctx.fillStyle = `rgba(${INK},${base * (1 - ring)})`; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.283); ctx.fill(); }
      }
      // last, the caption: after the last ring, rising a little as it comes; it leaves first
      const at0 = (cyc.members.length - 1) * STAGGER + GROW + POP * 0.6 + 80;
      const ca = outCubic(clamp01((e - at0) / 260)) * (e > cyc.hold ? 1 - clamp01((e - cyc.hold) / 200) : 1);
      if (ca > 0.01) caption(cyc, t, ca);
    };

    const caption = (cy: Cycle, t: number, a: number) => {
      const p = at(cy.named, t), txt = `${cy.named.who}, ${cy.ago + Math.floor(Math.max(0, t - cy.t0) / 1000)}s ago`;
      ctx.font = `11px ${mono}`;
      const tw = ctx.measureText(txt).width + 16, th = 22;
      const bx = Math.min(w - 10 - tw, Math.max(10, p.x - tw / 2));
      // above its ring if there is room, else below; never past the band's edges
      const by = (p.y - 12 - th >= 4 ? p.y - 12 - th : Math.min(h - th - 4, p.y + 12)) + (1 - a) * 4;
      ctx.save(); ctx.globalAlpha = a;
      ctx.shadowColor = "rgba(0,0,0,.12)"; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3;
      ctx.fillStyle = "rgba(255,255,255,.94)"; ctx.beginPath(); ctx.roundRect(bx, by, tw, th, 7); ctx.fill();
      ctx.shadowColor = "transparent"; ctx.strokeStyle = "rgba(0,0,0,.06)"; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = "rgba(29,29,31,.82)"; ctx.textBaseline = "middle"; ctx.fillText(txt, bx + 8, by + th / 2 + 0.5);
      ctx.restore();
    };

    // 30 frames a second is plenty for something this slow, and easier on a phone's battery
    const loop = (t: number) => { if (t - drawn >= 31) { drawn = t; draw(t); } if (on) raf = requestAnimationFrame(loop); };

    size();
    const now = performance.now();
    cyc = begin(now - 1600, 0); // the first frame already built: rings and a caption, not an empty band
    if (still) { draw(now); return; }
    const io = new IntersectionObserver(([e]) => {
      const vis = !!e?.isIntersecting;
      if (vis && !on) { on = true; raf = requestAnimationFrame(loop); } else if (!vis) { on = false; cancelAnimationFrame(raf); }
    });
    io.observe(c);
    const ro = new ResizeObserver(size); ro.observe(c);
    draw(now);
    raf = requestAnimationFrame(loop);
    return () => { on = false; cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); };
  }, []);

  return <canvas className="heroweb" ref={ref} aria-hidden="true" />;
}
