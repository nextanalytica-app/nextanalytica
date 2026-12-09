// Taken from the prototype as is (prototype/field.js). On the dark Your projects page it runs calm: dots only, no captions.
// One element for the landing: a quiet field of live visits behind the headline.
// Each dot is a visit happening now. Near the pointer, dots reach for it with hairlines,
// and the closest one says who it is, in monospace. (After Shopify Editions Fall '26, kept light.)
const VISITS = [
  '/pricing, from Google, iPhone', '/, from LinkedIn ads, Mac', '/demo, direct, Windows', '/blog/agents, from ChatGPT, Mac',
  '/pricing, from Bing, Android', '/features, from Google ads, iPhone', '/docs/install, from GitHub, Linux', '/, from Perplexity, iPad',
  '/demo, from a newsletter, Mac', '/compare, from Google, Windows', '/careers, direct, iPhone', '/pricing, from Meta ads, Android',
];
// the hover's timing, in ms, quicker than the phone's, as it answers a pointer: one line after another, each growing,
// then its ring; and how long a network takes to let go (the next one doesn't wait for it)
const STAGGER = 35, GROW = 260, POP = 180, EXIT = 260;
const REACH = 150, MOVE = 110; // how far the pointer gathers visits; how far it moves before the network lets go
const clamp01 = x => Math.min(1, Math.max(0, x)), outCubic = x => 1 - (1 - x) ** 3;
const outBack = x => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2; // a small overshoot, for the ring's click
function startField(canvas) {
  if (!canvas || canvas.dataset.on) return; canvas.dataset.on = 1;
  const ctx = canvas.getContext('2d'), dpr = Math.min(2, window.devicePixelRatio || 1);
  const box = canvas.closest('.intro') || canvas.parentElement, tip = box.querySelector('.field-tip'), host = canvas.closest('.card') || box;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // the same field on the black home, inverted: light grey dots, grey lines instead of blue
  const dark = document.body.classList.contains('home-dark'), INK = dark ? '255,255,255' : '29,29,31', HI = dark ? '190,190,196' : '52,120,246';
  let W = 0, H = 0, dots = [], P = null, net = null, fading = [];
  const size = () => { W = canvas.clientWidth; H = canvas.clientHeight; canvas.width = W * dpr; canvas.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size(); addEventListener('resize', size);
  const add = (fresh) => dots.push({ x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - .5) * .12, vy: (Math.random() - .5) * .08,
    r: .8 + Math.random() * 1.1, a: fresh ? 0 : .25 + Math.random() * .5, who: VISITS[Math.floor(Math.random() * VISITS.length)], ago: 1 + Math.floor(Math.random() * 40), born: performance.now() });
  for (let i = 0; i < 130; i++) add(false);
  host.addEventListener('pointermove', e => { const r = canvas.getBoundingClientRect(); P = { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) }; });
  host.addEventListener('pointerleave', () => { P = null; tip.classList.remove('on'); });
  // On the black home it is calmer, after Shopify Editions Fall '26: no new dots, no lines, no captions.
  // Each dot hangs on a damped spring at its own place. A moving pointer pushes dots out of its way
  // (within 265px, harder the faster it moves, carried a little along its path); a still pointer does nothing.
  const calm = dark; canvas._dots = dots; // handy for checking in the console
  let PV = { x: 0, y: 0 }, lastP = null, lastT = 0, prev = performance.now();
  if (calm) {
    dots.forEach(d => { d.hx = d.x; d.hy = d.y; d.px = 0; d.py = 0; d.a = .12 + Math.random() * .4; });
    host.addEventListener('pointermove', e => {
      const now = performance.now(), r = canvas.getBoundingClientRect(), p = { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
      if (lastP) { const dt = Math.max(.008, (now - lastT) / 1000); PV = { x: (p.x - lastP.x) / dt, y: (p.y - lastP.y) / dt }; }
      lastP = p; lastT = now;
    });
    host.addEventListener('pointerleave', () => { lastP = null; PV = { x: 0, y: 0 }; });
  }
  function calmFrame(now) {
    const dt = Math.min(.05, (now - prev) / 1000); prev = now;
    if (now - lastT > 30) { const f = Math.exp(-dt / .04); PV.x *= f; PV.y *= f; } // the push fades fast once the pointer stops
    const sp = Math.hypot(PV.x, PV.y), push = P && sp > 24 && !reduce;
    const M = Math.min(sp, 1800), ux = sp ? PV.x / sp : 0, uy = sp ? PV.y / sp : 0;
    const w = 2 * Math.PI * .55, z = .55; // spring: about half a swing per second, settles without much wobble
    for (const d of dots) {
      if (!reduce) { d.hx += d.vx; d.hy += d.vy; }
      // off one edge, back in at the other: the dot moves with its home, so the spring never drags it across
      const wx = d.hx < -10 ? W + 20 : d.hx > W + 10 ? -(W + 20) : 0, wy = d.hy < -10 ? H + 20 : d.hy > H + 10 ? -(H + 20) : 0;
      if (wx || wy) { d.hx += wx; d.x += wx; d.hy += wy; d.y += wy; }
      let ax = w * w * (d.hx - d.x) - 2 * z * w * d.px, ay = w * w * (d.hy - d.y) - 2 * z * w * d.py;
      let glow = 0;
      if (P) {
        const tx = d.x - P.x, ty = d.y - P.y, S = Math.hypot(tx, ty);
        if (S < 265) glow = (1 - S / 265) ** 2;
        if (push && S > 24 && S < 265) {
          const L = 1 - (S - 24) / 241, ahead = (tx * ux + ty * uy) / S, k = L * L * 2 * (1 - .6 * Math.max(0, ahead));
          ax += (tx / S * M + ux * M * 1.45) * k * 2.2; ay += (ty / S * M + uy * M * 1.45) * k * 2.2;
        }
      }
      d.px += ax * dt; d.py += ay * dt; d.x += d.px * dt; d.y += d.py * dt;
      ctx.fillStyle = `rgba(${INK},${Math.min(.9, d.a + glow * .35)})`;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
    }
  }
  /** Draw one visit of a network: its line growing from the pointer, then its ring; returns how much of a ring it is. */
  function member(d, n, i, now) {
    const e = reduce ? 1e6 : now - n.t0, o = n.out ? (reduce ? 1 : Math.min(1, (now - n.out) / EXIT)) : 0, stay = 1 - o * o * (3 - 2 * o);
    const O = { x: n.ox, y: n.oy }, gi = clamp01((e - i * STAGGER) / GROW), g = outCubic(gi), pi = clamp01((e - i * STAGGER - GROW) / POP);
    const k = Math.max(.35, 1 - Math.hypot(d.x - O.x, d.y - O.y) / (REACH * 1.2)), ring = Math.min(1, pi * 2) * stay;
    if (gi > 0) {
      // the hairline grows from nothing at the pointer out to the visit, a small blue head at its tip
      const tx = O.x + (d.x - O.x) * g, ty = O.y + (d.y - O.y) * g, lg = ctx.createLinearGradient(O.x, O.y, tx, ty);
      lg.addColorStop(0, `rgba(${HI},0)`); lg.addColorStop(1, `rgba(${HI},${.4 * k * stay})`);
      ctx.strokeStyle = lg; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(O.x, O.y); ctx.lineTo(tx, ty); ctx.stroke();
      if (gi < 1) { ctx.fillStyle = `rgba(${HI},${.75 * stay})`; ctx.beginPath(); ctx.arc(tx, ty, 1.4, 0, Math.PI * 2); ctx.fill(); }
      else if (!reduce) {
        // once it's there, a faint pulse travels slowly along it, from the visit to the pointer (after Shopify Editions Fall '26)
        d.ph = d.ph ?? Math.random();
        const u = (now / 4800 + d.ph) % 1, u0 = Math.max(0, u - .32); // slow, with a long soft tail
        const x1 = d.x + (O.x - d.x) * u0, y1 = d.y + (O.y - d.y) * u0, x2 = d.x + (O.x - d.x) * u, y2 = d.y + (O.y - d.y) * u;
        const pg = ctx.createLinearGradient(x1, y1, x2, y2);
        pg.addColorStop(0, `rgba(${HI},0)`); pg.addColorStop(1, `rgba(${HI},${k * .55 * ring * Math.sin(Math.PI * u) ** 2})`);
        ctx.strokeStyle = pg; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
    }
    // the visit becomes an outlined ring, like Shopify's, with a small click as its line arrives
    if (pi > 0) {
      ctx.strokeStyle = `rgba(${HI},${Math.min(1, d.a + k * .7) * ring})`; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(d.x, d.y, (d.r + 2.2) * (.5 + .5 * outBack(pi)), 0, Math.PI * 2); ctx.stroke();
    }
    return ring;
  }
  function frame(now) {
    if (!canvas.isConnected) return;
    ctx.clearRect(0, 0, W, H);
    if (calm) { calmFrame(now); requestAnimationFrame(frame); return; }
    // a new visit arrives now and then; the oldest fade out, so the count stays calm
    if (Math.random() < .04) { add(true); if (dots.length > 150) dots.shift(); }
    // the text is a quiet zone: dots behind it never light up, no line crosses it, and a pointer over it wakes nothing
    const Z = textZone(), inZ = (x, y) => x > Z.l && x < Z.r && y > Z.t && y < Z.b;
    const crosses = (x1, y1, x2, y2) => [.25, .5, .75].some(t => inZ(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t));
    const Pq = P && !inZ(P.x, P.y) ? P : null;
    // The pointer gathers a network, as the phone's hero does (ui/HeroWeb.tsx), only quicker: hairlines grow from the
    // visits nearest it one after another, each visit becomes a ring as its line arrives, and last one of them says who
    // it is. When the pointer moves on (or leaves, or goes over the text) that network lets go where it was and the
    // next one starts forming at once, where the pointer is now.
    if (net && (!Pq || Math.hypot(Pq.x - net.ax, Pq.y - net.ay) > MOVE)) { net.out = now; fading.push(net); net = null; }
    fading = fading.filter(n => now - n.out < EXIT);
    if (!net && Pq) {
      const near = dots.filter(d => !inZ(d.x, d.y) && Math.hypot(d.x - Pq.x, d.y - Pq.y) < REACH && !crosses(d.x, d.y, Pq.x, Pq.y))
        .sort((a, b) => Math.hypot(a.x - Pq.x, a.y - Pq.y) - Math.hypot(b.x - Pq.x, b.y - Pq.y)).slice(0, 7);
      if (near.length) net = { t0: now, ax: Pq.x, ay: Pq.y, ox: Pq.x, oy: Pq.y, members: near, out: 0, named: null };
    }
    // the lines start at the pointer while the network holds, and stay where they were once it lets go
    if (net) { net.ox = Pq.x; net.oy = Pq.y; }
    for (const d of dots) {
      if (!reduce) { d.x += d.vx; d.y += d.vy; }
      if (d.x < -10) d.x = W + 10; if (d.x > W + 10) d.x = -10; if (d.y < -10) d.y = H + 10; if (d.y > H + 10) d.y = -10;
      const target = .25 + (d.r - .8) * .35; d.a += (target - d.a) * .02;
      // a visit in the forming network is drawn by it; one only in a network letting go fades out with that one
      let n = null, i = net ? net.members.indexOf(d) : -1;
      if (i >= 0) n = net; else for (const f of fading) { i = f.members.indexOf(d); if (i >= 0) { n = f; break; } }
      const ring = n ? member(d, n, i, now) : 0;
      if (ring < 1) { ctx.fillStyle = `rgba(${INK},${d.a * (1 - ring)})`; ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill(); }
    }
    const e = net ? (reduce ? 1e6 : now - net.t0) : 0;
    // last, the caption, on the nearest visit it fits beside; it leaves first
    let shown = false;
    if (net && e > (net.members.length - 1) * STAGGER + GROW + POP * .6) {
      if (net.named && net.members.includes(net.named)) shown = placeTip(net.named);
      if (!shown) {
        net.named = [...net.members].sort((a, b) => Math.hypot(a.x - Pq.x, a.y - Pq.y) - Math.hypot(b.x - Pq.x, b.y - Pq.y)).find(d => placeTip(d)) ?? null;
        shown = !!net.named;
      }
    }
    tip.classList.toggle('on', shown);
    requestAnimationFrame(frame);
  }
  // what the text is: the hero's own blocks, not the field itself, and nothing hidden (a hidden block, such as the
  // phone's hero web on a desktop, measures 0x0 at the page's corner and would make the whole left side 'text')
  const textRects = () => [...box.children].filter(el => !el.matches('.field-wrap, .field-tip') && el.getClientRects().length)
    .map(el => el.getBoundingClientRect());
  function textZone() {
    const r = canvas.getBoundingClientRect(), k = r.width / W, pad = 18;
    const z = textRects()
      .reduce((a, q) => ({ l: Math.min(a.l, q.left), t: Math.min(a.t, q.top), r: Math.max(a.r, q.right), b: Math.max(a.b, q.bottom) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
    return { l: (z.l - r.left) / k - pad, t: (z.t - r.top) / k - pad, r: (z.r - r.left) / k + pad, b: (z.b - r.top) / k + pad };
  }
  // The text column is a safe zone: a caption never covers the headline, the copy or the button.
  // It hangs on the outer side of its dot; if that doesn't fit, above or below; if nothing fits, it stays hidden.
  function placeTip(near) {
    const r = canvas.getBoundingClientRect(), b = box.getBoundingClientRect(), k = r.width / W;
    const toBox = (x, y) => ({ x: (r.left - b.left) / k + x, y: (r.top - b.top) / k + y });
    const zone = textRects()
      .reduce((z, q) => ({ l: Math.min(z.l, q.left), t: Math.min(z.t, q.top), r: Math.max(z.r, q.right), b: Math.max(z.b, q.bottom) }), { l: 1e9, t: 1e9, r: -1e9, b: -1e9 });
    const Z = { l: (zone.l - b.left) / k - 16, t: (zone.t - b.top) / k - 12, r: (zone.r - b.left) / k + 16, b: (zone.b - b.top) / k + 12 };
    const vis = host.getBoundingClientRect(), vl = Math.max(vis.left, 0), vr = Math.min(vis.right, innerWidth);
    const V = { l: (vl - b.left) / k + 12, r: (vr - b.left) / k - 12 };
    const p = toBox(near.x, near.y);
    if (p.x > Z.l && p.x < Z.r && p.y > Z.t && p.y < Z.b) return false; // a dot behind the text: no caption
    const txt = `${near.who}, ${near.ago + Math.floor((performance.now() - near.born) / 1000)}s ago`;
    if (tip.textContent !== txt) tip.textContent = txt;
    const w = tip.offsetWidth, h = tip.offsetHeight, outLeft = p.x < (Z.l + Z.r) / 2;
    // the caption never sits on the pointer either: it hangs on the side of the dot that faces away from it
    const ptr = P ? toBox(P.x, P.y) : { x: -1e9, y: -1e9 }, awayX = p.x >= ptr.x, awayY = p.y >= ptr.y;
    const tries = [
      { x: awayX ? p.x + 12 : p.x - w - 12, y: p.y - h / 2 },               // beside the dot, away from the pointer
      { x: p.x - w / 2, y: awayY ? p.y + 14 : p.y - h - 14 },               // above or below, away from the pointer
      { x: outLeft ? p.x - w - 12 : p.x + 12, y: p.y - h / 2 },             // beside the dot, away from the text
      { x: p.x - w / 2, y: p.y - h - 14 },                                   // above
      { x: p.x - w / 2, y: p.y + 14 },                                       // below
    ];
    const hits = c => c.x < Z.r && c.x + w > Z.l && c.y < Z.b && c.y + h > Z.t;
    const fits = c => c.x >= V.l && c.x + w <= V.r;
    const onPointer = c => ptr.x > c.x - 18 && ptr.x < c.x + w + 18 && ptr.y > c.y - 18 && ptr.y < c.y + h + 18;
    const pick = tries.find(c => fits(c) && !hits(c) && !onPointer(c));
    if (!pick) return false;
    tip.style.transform = `translate(${pick.x}px, ${pick.y}px)`;
    // last guard, in real screen pixels: if it still touches the text, keep it hidden
    const q = tip.getBoundingClientRect(), pad = 8;
    if (q.left < zone.r + pad && q.right > zone.l - pad && q.top < zone.b + pad && q.bottom > zone.t - pad) return false;
    return true;
  }
  requestAnimationFrame(frame);
}
export { startField, VISITS };
