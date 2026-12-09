// The landing's field: a few thousand points in three dimensions, seen through a lens focused on one plane. A point near
// that plane is a small sharp dot; one far in front or far behind is a little
// wider and softer, and the ink ones fade there so the lights carry the blur. Every point has a faint halo around its core. The whole cloud turns slowly and drifts toward the viewer. The pointer moves the camera a little, so
// near points slide past far ones, and as it moves it pushes the points around it out of its way, each by its own
// weight; they ease back once it rests. Scrolling the page flies through, and over the first screen of scroll the cloud
// opens: the points part to the left and right, the near ones furthest, and the lens blurs the off-focus ones more, so
// the middle clears for what the page shows next and the room reads deeper. WebGL2, one draw call, on a transparent
// canvas over the white page; where WebGL2 is missing nothing is drawn.
const COUNT = 5600, SPAN = 2.6, NEAR = 0.35, FOCUS = 1.3;
// mostly ink, and a few lights deep enough to hold on a grey page: blue, teal, warm
const TINTS = [[0.07, 0.08, 0.1], [0.1, 0.32, 0.96], [0, 0.52, 0.6], [0.96, 0.38, 0.1]];

const VERT = `#version 300 es
in vec3 aPos; in vec4 aSeed; // aSeed: size, opacity, twinkle phase, tint
uniform vec2 uRes, uCam, uPtr, uPush; uniform float uTime, uDolly, uDpr, uIntro, uEnergy, uPart;
out float vAlpha, vSoft; out vec3 vCol;
const vec3 TINT[4] = vec3[4](vec3(${TINTS[0]}), vec3(${TINTS[1]}), vec3(${TINTS[2]}), vec3(${TINTS[3]}));
void main() {
  float d = mod(aPos.z - uDolly, ${SPAN.toFixed(2)}) + ${NEAR.toFixed(2)};
  float a = uTime * 0.008, c = cos(a), s = sin(a);
  vec2 p = mat2(c, -s, s, c) * aPos.xy;
  vec2 ndc = p / d * vec2(uRes.y / uRes.x, 1.0) * 0.62 * (1.0 + 0.18 * uPart);
  float off = 1.0 / d - 1.0 / ${FOCUS.toFixed(2)}; // how far from the plane in focus, as the lens sees it
  ndc -= uCam * off * 0.3;
  // parting: sideways from the middle, a near point several times further than a far one
  ndc.x += ndc.x / (abs(ndc.x) + 0.12) * uPart * (0.22 + 0.5 * min(1.6, 1.0 / d));
  // the pointer's push: away from it and along its path, strongest beside it, lighter points further
  vec2 asp = vec2(uRes.x / uRes.y, 1.0), away = (ndc - uPtr) * asp;
  float reach = pow(1.0 - smoothstep(0.0, 0.5, length(away)), 2.0), light = (0.55 + aSeed.z * 0.9) * min(1.6, 0.9 / d);
  ndc += (normalize(away + 1e-5) * uEnergy * 0.09 / asp + uPush * 0.55) * reach * light;
  float blur = min(abs(off) * uRes.y * 0.005 * (1.0 + 0.9 * uPart), 3.5 * uDpr);
  float base = aSeed.x * uDpr / d * 1.5, size = base + blur;
  gl_Position = vec4(ndc, 0.0, 1.0);
  gl_PointSize = max(size, 1.0) * 3.0; // room for the halo
  // light spread over a wider disc is paler; points fade in at the far end and out as they pass the lens
  float edge = smoothstep(${NEAR.toFixed(2)}, ${(NEAR + 0.3).toFixed(2)}, d) * (1.0 - smoothstep(${(NEAR + SPAN - 0.5).toFixed(2)}, ${(NEAR + SPAN).toFixed(2)}, d));
  float twinkle = 0.82 + 0.18 * sin(uTime * (0.5 + aSeed.z * 0.2) + aSeed.z * 40.0);
  float reveal = smoothstep(aSeed.z * 0.11, aSeed.z * 0.11 + 0.3, uIntro);
  vAlpha = aSeed.y * max(pow(base / size, 0.8), 0.05) * min(1.0, size) * edge * twinkle * reveal;
  vAlpha *= mix(0.45, 1.0, smoothstep(0.2, 0.85, length(ndc * vec2(1.0, 0.7)))); // thinner in the middle, where the page is read
  vSoft = clamp(blur / size, 0.0, 1.0);
  vCol = TINT[int(aSeed.w)];
  if (aSeed.w < 0.5) vAlpha *= 1.0 - 0.7 * smoothstep(0.2, 0.7, vSoft); // ink out of focus is only grey: let the lights carry the blur
}`;
const FRAG = `#version 300 es
precision highp float;
in float vAlpha, vSoft; in vec3 vCol; out vec4 o;
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 6.0; // the disc is 1 wide, with room around it
  float disc = 1.0 - smoothstep(1.0 - mix(0.35, 0.95, vSoft), 1.0, length(q));
  float halo = exp(-dot(q, q) * 0.9) * 0.16 * (1.0 - smoothstep(2.2, 3.0, length(q)));
  float a = max(disc, halo) * vAlpha;
  o = vec4(vCol * a, a);
}`;

/** The same cloud on every visit: a small seeded random (mulberry32). */
function seeded(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function startDepth(canvas) {
  if (!canvas || canvas.dataset.on) return; canvas.dataset.on = 1;
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: true });
  if (!gl) return;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);
  // seven numbers a point: where it is (inside a disc wide enough that turning never shows an edge), then its seed
  const rnd = seeded(20261208), data = new Float32Array(COUNT * 7);
  for (let i = 0; i < COUNT; i++) {
    const r = Math.sqrt(rnd()) * 4.6, th = rnd() * Math.PI * 2, tint = rnd();
    data.set([r * Math.cos(th), r * Math.sin(th), rnd() * SPAN,
      0.7 + 2.6 * rnd() ** 6,                       // nearly all are small, a few large
      0.6 + 0.4 * rnd(), rnd(),
      tint < 0.68 ? 0 : tint < 0.86 ? 1 : tint < 0.93 ? 2 : 3], i * 7);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, 'aPos'), aSeed = gl.getAttribLocation(prog, 'aSeed');
  gl.enableVertexAttribArray(aPos); gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(aSeed); gl.vertexAttribPointer(aSeed, 4, gl.FLOAT, false, 28, 12);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
  const U = Object.fromEntries(['uRes', 'uCam', 'uPtr', 'uPush', 'uEnergy', 'uTime', 'uDolly', 'uDpr', 'uIntro', 'uPart'].map(n => [n, gl.getUniformLocation(prog, n)]));

  const dpr = Math.min(2, window.devicePixelRatio || 1), host = canvas.closest('.card') || canvas.parentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const size = () => { canvas.width = canvas.clientWidth * dpr; canvas.height = canvas.clientHeight * dpr; gl.viewport(0, 0, canvas.width, canvas.height); };
  size(); addEventListener('resize', size);
  // the pointer moves the camera, which follows it late and softly, and pushes what is near it: `push` is its recent
  // movement and `energy` how fast it has been going, both fading over about a second once it rests
  let aim = [0, 0], cam = [0, 0], ptr = [9, 9], last = null, push = [0, 0], energy = 0, part = 0, prev = performance.now();
  host.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    aim = [(e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2];
    const r = canvas.getBoundingClientRect(), p = [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2];
    if (last) { const dx = p[0] - last[0], dy = p[1] - last[1]; push = [push[0] + dx * 0.5, push[1] + dy * 0.5]; energy = Math.min(1, energy + Math.hypot(dx, dy) * 4); }
    ptr = last = p;
  });
  host.addEventListener('pointerleave', () => { aim = [0, 0]; last = null; });
  const t0 = performance.now();
  function frame(now) {
    if (!canvas.isConnected) return;
    const t = reduce ? 40 : (now - t0) / 1000;
    const dt = Math.min(0.05, (now - prev) / 1000), fade = Math.exp(-dt / 0.9); prev = now;
    cam = [cam[0] + (aim[0] - cam[0]) * 0.04, cam[1] + (aim[1] - cam[1]) * 0.04];
    push = [push[0] * fade, push[1] * fade]; energy *= fade;
    const m = Math.hypot(push[0], push[1]), k = m > 0.12 ? 0.12 / m : 1; // a long sweep pushes no harder than a short one
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.uRes, canvas.width, canvas.height); gl.uniform2f(U.uCam, cam[0], cam[1]); gl.uniform2f(U.uPtr, ptr[0], ptr[1]); gl.uniform2f(U.uPush, push[0] * k, push[1] * k); gl.uniform1f(U.uEnergy, energy);
    gl.uniform1f(U.uTime, t); gl.uniform1f(U.uDpr, dpr); gl.uniform1f(U.uIntro, reduce ? 9 : t / 1.6);
    // the parting follows the scroll late and softly, and is whole once most of a screen has gone by
    const aimPart = Math.min(1, host.scrollTop / (innerHeight * 0.85)), eased = aimPart * aimPart * (3 - 2 * aimPart);
    part = reduce ? eased : part + (eased - part) * 0.07;
    gl.uniform1f(U.uPart, part);
    gl.uniform1f(U.uDolly, t * 0.006 + host.scrollTop * 0.0006);
    gl.drawArrays(gl.POINTS, 0, COUNT);
    if (!reduce) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  if (reduce) host.addEventListener('scroll', () => requestAnimationFrame(frame), { passive: true });
}
