/* roche-banner.js
   Draws the Research page banner on <canvas id="roche-banner">:
   contours of the Roche potential around a binary, with the critical
   lobes in amber. The mass ratio slowly changes and the contours drift.
   - Pauses when off screen
   - Shows a still picture if the visitor prefers reduced motion
   - Without JavaScript, the CSS background image is shown instead
*/
(function () {
  'use strict';

  var cv = document.getElementById('roche-banner');
  if (!cv || !cv.getContext) return;
  var ctx = cv.getContext('2d');

  /* ── Settings ─────────────────────────────────────────────── */
  var BLUE  = '120,165,240';
  var AMBER = '224,150,40';
  var Q_MEAN = 0.42, Q_SWING = 0.10, Q_SPEED = 0.16;  /* mass ratio */
  var LEVEL_STEP = 0.105;    /* contour spacing, in ln(-potential) */
  var DRIFT = 0.007;         /* contour drift speed */
  var TILT = -0.22;          /* rotation of the binary, radians */
  var NARROW = 960;          /* same breakpoint as styles.css */
  var FRAME_MS = 30;

  var TAU = Math.PI * 2;
  function rgba(c, a) { return 'rgba(' + c + ',' + a + ')'; }

  /* ── Physics ──────────────────────────────────────────────── */
  /* Units: separation = 1, G(M1+M2) = 1, centre of mass at the origin.
     Star 1 is at x = -m2, star 2 at x = +m1. */
  function phi(x, y, m1, m2) {
    var d1 = Math.sqrt((x + m2) * (x + m2) + y * y) + 1e-4;
    var d2 = Math.sqrt((x - m1) * (x - m1) + y * y) + 1e-4;
    return -m1 / d1 - m2 / d2 - 0.5 * (x * x + y * y);
  }

  /* L1 is the maximum of the potential between the two stars */
  function findL1(m1, m2) {
    var best = { x: 0, phi: -Infinity };
    for (var x = -m2 + 0.1; x < m1 - 0.1; x += 0.002) {
      var p = phi(x, 0, m1, m2);
      if (p > best.phi) best = { x: x, phi: p };
    }
    return best;
  }

  /* Outline of the Roche lobe around the star at sx */
  function lobe(sx, m1, m2, l1) {
    var pts = [], rmax = Math.abs(l1.x - sx);
    for (var i = 0; i <= 180; i++) {
      var th = i / 180 * TAU, cx = Math.cos(th), cy = Math.sin(th), lo = 0.01, hi = 0.01;
      while (hi < rmax && phi(sx + hi * cx, hi * cy, m1, m2) < l1.phi) { lo = hi; hi += 0.01; }
      for (var k = 0; k < 9; k++) {
        var mid = (lo + hi) / 2;
        if (phi(sx + mid * cx, mid * cy, m1, m2) < l1.phi) lo = mid; else hi = mid;
      }
      lo = Math.min(lo, rmax);
      pts.push([sx + lo * cx, lo * cy]);
    }
    return pts;
  }

  /* ── Drawing helpers ──────────────────────────────────────── */
  function disc(x, y, r, fill) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fillStyle = fill; ctx.fill();
  }
  function star(x, y, r, halo, body, light) {
    disc(x, y, r * 1.55, rgba(halo, 0.10));
    disc(x, y, r * 1.25, rgba(halo, 0.18));
    disc(x, y, r, body);
    disc(x - r * 0.16, y - r * 0.16, r * 0.68, light);
  }

  /* Contour lines by marching squares, all levels in one path */
  function contours(w, h, toOrbit, m1, m2, offset) {
    var st = Math.max(6, h / 85);
    var nx = Math.ceil(w / st) + 1, ny = Math.ceil(h / st) + 1;
    var F = new Float32Array(nx * ny), path = new Path2D(), i, j;
    for (j = 0; j < ny; j++) for (i = 0; i < nx; i++) {
      var o = toOrbit(i * st, j * st);
      F[j * nx + i] = Math.log(-phi(o[0], o[1], m1, m2));
    }
    for (j = 0; j < ny - 1; j++) for (i = 0; i < nx - 1; i++) {
      var a = F[j * nx + i], b = F[j * nx + i + 1];
      var c = F[(j + 1) * nx + i + 1], d = F[(j + 1) * nx + i];
      var mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      if (mx > 2.2) continue;                      /* hidden by the stars */
      var x = i * st, y = j * st;
      for (var L = Math.ceil((mn - offset) / LEVEL_STEP); L * LEVEL_STEP + offset < mx; L++) {
        var v = L * LEVEL_STEP + offset, p = [];
        if ((a < v) !== (b < v)) p.push(x + st * (v - a) / (b - a), y);
        if ((b < v) !== (c < v)) p.push(x + st, y + st * (v - b) / (c - b));
        if ((c < v) !== (d < v)) p.push(x + st * (v - d) / (c - d), y + st);
        if ((d < v) !== (a < v)) p.push(x, y + st * (v - a) / (d - a));
        for (var k = 0; k + 3 < p.length; k += 4) {
          path.moveTo(p[k], p[k + 1]); path.lineTo(p[k + 2], p[k + 3]);
        }
      }
    }
    return path;
  }

  /* ── One frame ────────────────────────────────────────────── */
  function draw(w, h, t) {
    var narrow = w <= NARROW;
    /* Beside the text on wide screens, below it on narrow ones */
    var S  = narrow ? Math.min(w * 0.42, 190) : Math.min(h * 0.50, w * 0.245);
    var cx = narrow ? w * 0.48 : w * 0.73;
    var cy = narrow ? h - 135 : h * 0.5;
    var cr = Math.cos(TILT), sr = Math.sin(TILT);
    function toScreen(p) {
      return [cx + S * (p[0] * cr - p[1] * sr), cy + S * (p[0] * sr + p[1] * cr)];
    }
    function toOrbit(x, y) {
      var X = (x - cx) / S, Y = (y - cy) / S;
      return [X * cr + Y * sr, -X * sr + Y * cr];
    }

    /* Black under the header, --bg-blue where the next section starts */
    var g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#000000'); g.addColorStop(0.45, '#060f1d'); g.addColorStop(1, '#0c1a2f');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    var R = narrow ? S * 1.8 : h * 0.9;
    g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, 'rgba(12,60,140,0.5)'); g.addColorStop(1, 'rgba(12,60,140,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

    var q = Q_MEAN + Q_SWING * Math.sin(t * Q_SPEED);
    var m1 = 1 / (1 + q), m2 = q / (1 + q), l1 = findL1(m1, m2);

    g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w * 0.72, h));
    g.addColorStop(0, rgba(BLUE, 0.62)); g.addColorStop(0.4, rgba(BLUE, 0.36)); g.addColorStop(1, rgba(BLUE, 0.12));
    ctx.strokeStyle = g; ctx.lineWidth = 1;
    ctx.stroke(contours(w, h, toOrbit, m1, m2, (t * DRIFT) % LEVEL_STEP));

    [[-m2, AMBER, 0.20], [m1, BLUE, 0.10]].forEach(function (s) {
      ctx.beginPath();
      lobe(s[0], m1, m2, l1).forEach(function (p) { p = toScreen(p); ctx.lineTo(p[0], p[1]); });
      ctx.closePath();
      ctx.fillStyle = rgba(s[1], s[2]); ctx.fill();
      ctx.strokeStyle = rgba(AMBER, 0.95); ctx.lineWidth = 2; ctx.stroke();
    });
    var A = toScreen([-m2, 0]), B = toScreen([m1, 0]);
    star(A[0], A[1], S * 0.104, AMBER, '#cd8512', '#eeb04a');
    star(B[0], B[1], S * 0.052, BLUE, '#7fa8ee', '#c3d7ff');

    /* Quieten the lines behind the text */
    if (narrow) {
      g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(6,15,29,0.7)');
      g.addColorStop(Math.max(0, 1 - 330 / h), 'rgba(6,15,29,0.6)');
      g.addColorStop(Math.max(0, 1 - 230 / h), 'rgba(6,15,29,0)');
    } else {
      g = ctx.createLinearGradient(0, 0, w * 0.62, 0);
      g.addColorStop(0, 'rgba(6,15,29,0.72)'); g.addColorStop(0.55, 'rgba(6,15,29,0.55)'); g.addColorStop(1, 'rgba(6,15,29,0)');
    }
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  }

  /* ── Animation loop ───────────────────────────────────────── */
  var still = window.matchMedia('(prefers-reduced-motion: reduce)');
  var t = 8, last = 0, visible = false, raf = 0;

  function paint() {
    var d = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    var W = Math.round(w * d), H = Math.round(h * d);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    ctx.setTransform(d, 0, 0, d, 0, 0);
    draw(w, h, t);
  }
  function loop(now) {
    raf = 0;
    if (!visible || still.matches) return;
    if (now - last > FRAME_MS) {
      t += Math.min(0.1, (now - last) / 1000);
      last = now;
      paint();
    }
    raf = requestAnimationFrame(loop);
  }
  function start() {
    if (visible && !still.matches && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
  }

  paint();
  if ('ResizeObserver' in window) new ResizeObserver(paint).observe(cv);
  else window.addEventListener('resize', paint);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; start(); }).observe(cv);
  }
  if (still.addEventListener) still.addEventListener('change', start);
})();
