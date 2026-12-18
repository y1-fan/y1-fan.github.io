/**
 * [INPUT]: #opening, #opening-scene canvas in index.html; theme token --ink; stellar spectrum --heat-1..--heat-7; prefers-reduced-motion
 * [OUTPUT]: the gyroscope opening animation (ribbon bands in theme ink sweeping around a core disc filled with a random spectral colour per page load) on themed paper, and a finish() hook that holds a minimum splash time, then fades the overlay away
 * [POS]: atlas boot splash; app.js calls window.ERIDANE_OPENING.finish() after boot or boot failure
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(() => {
  'use strict';

  const root = document.getElementById('opening');
  const canvas = document.getElementById('opening-scene');
  if (!root || !canvas) return;
  const ctx = canvas.getContext('2d');

  /* ============================================================
     Helpers
     ============================================================ */
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rgb = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
  const norm3 = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  // Rodrigues rotation of v around unit axis k
  const rotAround = (v, k, ang) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    const kv = cross(k, v);
    const kd = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
    const m = (1 - c) * kd;
    return [
      v[0] * c + kv[0] * s + k[0] * m,
      v[1] * c + kv[1] * s + k[1] * m,
      v[2] * c + kv[2] * s + k[2] * m
    ];
  };

  // Bands take the theme --ink; the core disc draws one random colour from the
  // seven-stop stellar spectrum (--heat-1..--heat-7, mirrored by HEAT in world-map.js).
  function readColor(name, fallback) {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
    if (!m) return fallback;
    let hex = m[1];
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    const n = parseInt(hex, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const SPECTRUM_FALLBACK = [
    [199, 67, 50], [232, 135, 69], [245, 199, 94], [244, 226, 178],
    [221, 235, 250], [145, 185, 242], [82, 137, 220]
  ];
  let INK = readColor('--ink', [236, 234, 227]);
  new MutationObserver(() => { INK = readColor('--ink', [236, 234, 227]); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const spectrum = SPECTRUM_FALLBACK.map((fallback, i) => readColor('--heat-' + (i + 1), fallback));
  const CORE = spectrum[Math.floor(Math.random() * spectrum.length)];

  /* ============================================================
     DOM & motion preference — the loop never stops, it only slows
     ============================================================ */
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = motionQuery.matches;
  let motionScale = reduceMotion ? 0.4 : 1;
  const onMotionChange = (e) => {
    reduceMotion = e.matches;
    motionScale = reduceMotion ? 0.4 : 1;
  };
  if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);

  /* ============================================================
     Camera — simple one-point perspective, measured in core radii
     ============================================================ */
  const CAM = 5.4;
  let W = 0, H = 0, DPR = 1;
  let cx = 0, cy = 0;
  let S0 = 100;    // core disc radius in pixels (= pixels per world unit at z = 0)

  /* ============================================================
     Gyroscope bands — wide black ribbons sweeping about diameters
     ============================================================ */
  // Every band pivots about one of its own diameters (the `axis` through
  // the core's centre) and sweeps around it like a scanner. `r` is the
  // centreline radius, `w` the radial thickness, `t` the broad ribbon
  // width (along the ring axis). `sweep0 / sweep / dir` drive the angle
  // about that diameter; `swirl*` lets the pivot diameter drift slowly.
  // Initial sweep and swirl angles are drawn per load so each launch starts
  // from a different arrangement of the ribbons.
  const randAngle = () => Math.random() * TAU;
  const ringDefs = [
    {
      // Distant colossus band — sweeps behind the core
      r: 3.20, w: 0.036, t: 0.36,
      axis: [0.92, 0.36, 0.16],
      swirlAxis: [0.2, 0.1, 1], swirl0: randAngle(), swirlRate: 0.02,
      sweep0: randAngle(), sweep: 0.082, dir: 1,
      N: 96
    },
    {
      // Inner band — pivots about a near-vertical diameter (meridian sweep)
      r: 1.24, w: 0.03, t: 0.17,
      axis: [0.14, 0.98, 0.10],
      swirlAxis: [0, 0, 1], swirl0: randAngle(), swirlRate: 0.03,
      sweep0: randAngle(), sweep: 0.62, dir: 1,
      N: 96
    },
    {
      // Gimbal band A — pivots about a near-horizontal diameter
      r: 1.60, w: 0.04, t: 0.26,
      axis: [0.985, 0.06, 0.15],
      swirlAxis: [1, 0.15, 0.1], swirl0: randAngle(), swirlRate: 0.026,
      sweep0: randAngle(), sweep: 0.40, dir: -1,
      N: 96
    },
    {
      // Gimbal band B — pivots about a diagonal diameter
      r: 2.04, w: 0.048, t: 0.36,
      axis: [0.62, 0.74, 0.26],
      swirlAxis: [0, 1, 0.2], swirl0: randAngle(), swirlRate: 0.022,
      sweep0: randAngle(), sweep: 0.27, dir: 1,
      N: 96
    },
    {
      // Outer colossus band — the giant ribbon crossing the frame
      r: 2.60, w: 0.06, t: 0.50,
      axis: [-0.56, 0.80, 0.21],
      swirlAxis: [0.1, 0.1, 1], swirl0: randAngle(), swirlRate: -0.02,
      sweep0: randAngle(), sweep: 0.155, dir: -1,
      N: 108
    }
  ];

  const rMin = Math.min(...ringDefs.map((d) => d.r));
  const rMax = Math.max(...ringDefs.map((d) => d.r));
  const INNER_ALPHA = 0.55; // innermost band; outermost stays fully opaque

  const rings = ringDefs.map((def) => {
    // Orthonormal triad for the band's body frame:
    //   A = pivot diameter (fixed to the ring, never leaves the ring plane)
    //   B = first radial direction, lying roughly in the screen plane
    //   C = A × B, the ring's normal at sweep angle 0
    const A0 = norm3(def.axis);
    let B0 = cross(A0, [0, 0, 1]);
    if (Math.hypot(B0[0], B0[1], B0[2]) < 0.05) B0 = cross(A0, [1, 0, 0]);
    B0 = norm3(B0);
    // Ink thickens steadily from the inner band to the outermost one.
    const u = (def.r - rMin) / (rMax - rMin);
    const alpha = INNER_ALPHA + (1 - INNER_ALPHA) * u;
    return { ...def, A0, B0, swirlAxis: norm3(def.swirlAxis), alpha };
  });

  function ringBasis(ring, t) {
    // The pivot diameter drifts slowly around its swirl axis.
    const psi = ring.swirl0 + ring.swirlRate * t;
    const A = rotAround(ring.A0, ring.swirlAxis, psi);
    const B = rotAround(ring.B0, ring.swirlAxis, psi);
    const C = cross(A, B);
    // Sweep angle about the pivot diameter A.
    const phi = ring.sweep0 + ring.dir * ring.sweep * t;
    const c = Math.cos(phi), s = Math.sin(phi);
    const v = [B[0] * c + C[0] * s, B[1] * c + C[1] * s, B[2] * c + C[2] * s];
    return { u: A, v, n: cross(A, v) };
  }

  /* ============================================================
     Geometry helpers
     ============================================================ */
  function hull2(pts) {
    // pts: [[x, y, ...], ...]
    const p = pts.map((q) => [q[0], q[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (let i = 0; i < p.length; i++) {
      const q = p[i];
      while (lower.length >= 2 && cr(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    const upper = [];
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (upper.length >= 2 && cr(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  /* ============================================================
     Build each band as two compound silhouettes for this frame:
       all   — the whole closed band, filled once so overlaps between its
               chunks never double up or leave cell seams
       front — only the near half (z >= 0), used to redraw the band on top
               of the core disc
     The band as a whole gets one constant ink opacity, so the z = 0 split
     never shows a tonal step.
     ============================================================ */
  function bandFrame(ring, t) {
    const B = ringBasis(ring, t);
    const u = B.u, v = B.v, n = B.n;
    const N = ring.N;
    const step = TAU / N;
    const rIn = ring.r - ring.w / 2;
    const rOut = ring.r + ring.w / 2;
    const ht = ring.t / 2;
    const pad = step * 0.06; // slight overlap between neighbours keeps the union seamless

    // Perspective projection: nearer points grow by CAM / (CAM - z)
    const P = (rad, ax, ang) => {
      const c = Math.cos(ang), s = Math.sin(ang);
      const ex = u[0] * c + v[0] * s, ey = u[1] * c + v[1] * s, ez = u[2] * c + v[2] * s;
      const x = ex * rad + n[0] * ax, y = ey * rad + n[1] * ax, z = ez * rad + n[2] * ax;
      const k = S0 * CAM / (CAM - z);
      return [cx + x * k, cy - y * k, z];
    };

    const addChunk = (path, i) => {
      const a0 = i * step - pad, a1 = (i + 1) * step + pad;
      const pts = [];
      for (const ang of [a0, a1]) {
        for (const rad of [rIn, rOut]) {
          for (const ax of [-ht, ht]) pts.push(P(rad, ax, ang));
        }
      }
      const h = hull2(pts);
      if (h.length < 3) return;
      path.moveTo(h[0][0], h[0][1]);
      for (let j = 1; j < h.length; j++) path.lineTo(h[j][0], h[j][1]);
      path.closePath();
    };

    const all = new Path2D();
    const front = new Path2D();
    let hasFront = false;
    for (let i = 0; i < N; i++) {
      const am = (i + 0.5) * step;
      const zc = u[2] * Math.cos(am) + v[2] * Math.sin(am);
      addChunk(all, i);
      if (zc >= 0) {
        addChunk(front, i);
        hasFront = true;
      }
    }

    return { r: ring.r, alpha: ring.alpha, all, front, hasFront };
  }

  /* ============================================================
     Canvas sizing
     ============================================================ */
  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    const aspect = W / H;
    const portrait = aspect < 0.8;
    cx = W * 0.5;
    cy = H * (portrait ? 0.445 : H < 560 ? 0.5 : 0.455);
    S0 = portrait
      ? clamp(Math.min(W * 0.14, H * 0.17), 28, 96)
      : clamp(Math.min(W * 0.12, H * 0.172), 28, 126);
  }

  /* ============================================================
     Frame render
     ============================================================ */
  function render(t) {
    ctx.clearRect(0, 0, W, H);

    const frames = [];
    for (let i = 0; i < rings.length; i++) frames.push(bandFrame(rings[i], t));

    // 1) Whole bands, largest sweeps first. Each ring is filled once with
    //    its own constant opacity (thin inner ink, solid outer ink).
    ctx.fillStyle = rgb(INK, 1);
    const ordered = frames.slice().sort((a, b) => b.r - a.r);
    for (let i = 0; i < ordered.length; i++) {
      ctx.globalAlpha = ordered[i].alpha;
      ctx.fill(ordered[i].all);
    }
    ctx.globalAlpha = 1;

    // 2) The core: one flat, solid spectral disc on the z = 0 plane
    ctx.fillStyle = rgb(CORE, 1);
    ctx.beginPath();
    ctx.arc(cx, cy, S0, 0, TAU);
    ctx.fill();

    // 3) Redraw only the near halves over the core disc. The clip is expanded
    //    by one device pixel so the disc's antialiased rim is fully covered
    //    where an opaque band crosses it, instead of showing through as a seam.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, S0 + 0.75 / DPR, 0, TAU);
    ctx.clip();
    ctx.fillStyle = rgb(INK, 1);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (!f.hasFront) continue;
      ctx.globalAlpha = f.alpha;
      ctx.fill(f.front);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /* ============================================================
     Main loop and splash lifecycle
     ============================================================ */
  const MIN_VISIBLE_MS = 1800;
  const startedAt = performance.now();
  let simTime = 0;
  let lastFrame = performance.now();
  let rafId = 0;
  let running = true;
  let finished = false;

  function frame(now) {
    if (!running) return;
    rafId = window.requestAnimationFrame(frame);

    const dt = clamp((now - lastFrame) / 1000, 0, 0.05);
    lastFrame = now;
    simTime += dt * motionScale;

    render(simTime);
  }

  // Called by app.js once boot completes (or fails); holds the animation for
  // the minimum splash time, then fades the overlay out and stops the loop.
  function finish() {
    if (finished) return;
    finished = true;
    const remaining = Math.max(0, MIN_VISIBLE_MS - (performance.now() - startedAt));
    window.setTimeout(() => {
      root.classList.add('is-leaving');
      window.setTimeout(() => {
        running = false;
        if (rafId) window.cancelAnimationFrame(rafId);
        if (root.parentNode) root.parentNode.removeChild(root);
      }, 620);
    }, remaining);
  }

  window.ERIDANE_OPENING = { finish };

  // Never let the splash cover the page forever if boot fails before finish().
  window.setTimeout(finish, 15000);

  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => window.setTimeout(resize, 120));

  resize();
  window.requestAnimationFrame((now) => {
    lastFrame = now;
    root.classList.add('is-ready');
    rafId = window.requestAnimationFrame(frame);
  });
})();
