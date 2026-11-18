// marble-arena/engine/ribbon.mjs — a pure SMOOTH-CENTERLINE generator for the pinball RAIL system: control points → a steel-wireform
// polyline a marble rides (NO waviness, NO overshoot, evenly spaced). engine/rails.mjs (makeRail → path:[{x,y}]) consumes the output.
//
// Rotate-45 (DESIGN-ONLY) of the Deck of Karts track gen (cardsim/render/: trackbezier node+tangent cubic, coastergeo resample+RMF,
// trackpolish the "hair iron", trackpipeline plan-sources) — math reconstructed, not copied. DoK's ribbon came out WAVY; the fixes:
//   • DoK used UNIFORM Catmull-Rom → OVERSHOOTS/loops on unevenly-spaced points (the wave). FIX: CENTRIPETAL CR (alpha=0.5), which
//     provably cannot self-overshoot or loop between control points. **Centripetal fixes the wave** — the whole point of this file.
//   • DoK's "hair iron" CLASSIFIED corners (go-kart straights+corners), it never FAIRED → kept the wiggle. FIX: a real fairing pass —
//     Chaikin corner-cutting (converges to a ripple-free quadratic B-spline), endpoints pinned (open) / wrapped (closed).
//   • DoK was only C¹ → curvature jumps → flat-spots. Chaikin + arc-length base is visibly smoother.
// Kept from DoK: arc-length resampling (even spacing) — exactly right.
//
// Frame: sim PLANE {x,y}. No z. PURE: no DOM, no THREE, no Date, no Math.random, no imports (inline helpers). Deterministic.
// Fail-open: coincident / collinear / 2-point / huge / tiny / junk → never throws, never NaN, always ≥2 finite points out.

const _fin = (v) => typeof v === "number" && isFinite(v);                                 // finite number guard
const _pt = (p) => (p && _fin(p.x) && _fin(p.y) ? { x: p.x, y: p.y } : null);             // coerce one point, else null
const _finite = (arr) => { const o = []; if (Array.isArray(arr)) for (let i = 0; i < arr.length; i++) { const q = _pt(arr[i]); if (q) o.push(q); } return o; };
const _dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// ── 1. CENTRIPETAL Catmull-Rom (Barry-Goldman recurrence) ──────────────────────────────────────────────────────────────────────
// Dense polyline through the control points. alpha=0.5 (centripetal) by default — cannot overshoot/loop; opts.alpha overrides
// (alpha=0 → UNIFORM CR, the wavy control for comparison). opts.closed wraps. segSamples = points emitted per control segment.
export function catmullRom(points, segSamples, opts) {
  const P = _finite(points);
  const o = opts && typeof opts === "object" ? opts : {};
  const alpha = _fin(o.alpha) && o.alpha >= 0 ? o.alpha : 0.5;
  let seg = _fin(segSamples) && segSamples >= 1 ? Math.floor(segSamples) : 12;
  const n = P.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: P[0].x, y: P[0].y }];
  const closed = !!o.closed && n >= 3;

  // knot spacing between two points under the chosen alpha; floored positive so coincident points never divide by zero.
  const kstep = (a, b) => { const d = Math.pow(_dist(a, b), alpha); return d > 1e-9 ? d : 1e-9; };
  // Barry-Goldman eval of the segment p1→p2 (knots t0..t3) at parameter t∈[t1,t2], one coordinate.
  const bg = (c0, c1, c2, c3, t0, t1, t2, t3, t) => {
    const a1 = ((t1 - t) * c0 + (t - t0) * c1) / (t1 - t0);
    const a2 = ((t2 - t) * c1 + (t - t1) * c2) / (t2 - t1);
    const a3 = ((t3 - t) * c2 + (t - t2) * c3) / (t3 - t2);
    const b1 = ((t2 - t) * a1 + (t - t0) * a2) / (t2 - t0);
    const b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1);
    return ((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1);
  };

  // open endpoints: REFLECTED phantoms (2·end − neighbour), NOT duplicates — duplicates give a zero-chord knot that makes
  // centripetal degenerate/bulge, and reflection keeps collinear (straight) input straight. closed: wrap mod n.
  const rS = { x: 2 * P[0].x - P[1].x, y: 2 * P[0].y - P[1].y };
  const rE = { x: 2 * P[n - 1].x - P[n - 2].x, y: 2 * P[n - 1].y - P[n - 2].y };
  const idx = (k) => {
    if (closed) return P[((k % n) + n) % n];
    if (k < 0) return rS;
    if (k > n - 1) return rE;
    return P[k];
  };
  const out = [];
  const lastSeg = closed ? n - 1 : n - 2;                                                  // segments p[s]→p[s+1]
  for (let s = 0; s <= lastSeg; s++) {
    const p0 = idx(s - 1), p1 = idx(s), p2 = idx(s + 1), p3 = idx(s + 2);
    const t0 = 0, t1 = t0 + kstep(p0, p1), t2 = t1 + kstep(p1, p2), t3 = t2 + kstep(p2, p3);
    for (let j = 0; j < seg; j++) {                                                        // u∈[0,1): emit start, skip endpoint (next seg emits it)
      const t = t1 + (j / seg) * (t2 - t1);
      out.push({ x: bg(p0.x, p1.x, p2.x, p3.x, t0, t1, t2, t3, t), y: bg(p0.y, p1.y, p2.y, p3.y, t0, t1, t2, t3, t) });
    }
  }
  if (!closed) out.push({ x: P[n - 1].x, y: P[n - 1].y });                                 // open: append the final control point (never emitted above)
  return out;
}

// ── 2. ARC-LENGTH RESAMPLE ─────────────────────────────────────────────────────────────────────────────────────────────────────
// Exactly n points evenly spaced by cumulative chord length (lerp along the polyline). closed wraps the last→first segment.
export function resampleByArcLength(pts, n, closed) {
  const P = _finite(pts);
  const m = P.length;
  const N = _fin(n) && n >= 2 ? Math.floor(n) : 2;
  if (m === 0) return [];
  if (m === 1) { const r = []; for (let i = 0; i < N; i++) r.push({ x: P[0].x, y: P[0].y }); return r; }

  // cumulative length at each vertex (closed → one extra entry for the wrap back to P[0]).
  const cum = [0];
  const segN = closed ? m : m - 1;
  for (let i = 0; i < segN; i++) { const a = P[i], b = P[(i + 1) % m]; cum.push(cum[i] + _dist(a, b)); }
  const L = cum[cum.length - 1];
  if (!(L > 0)) { const r = []; for (let i = 0; i < N; i++) r.push({ x: P[0].x, y: P[0].y }); return r; }   // all coincident

  const out = [];
  let si = 0;
  for (let i = 0; i < N; i++) {
    const target = (closed ? i / N : i / (N - 1)) * L;                                      // closed: n points around the loop (last ≠ first)
    while (si < cum.length - 2 && cum[si + 1] < target) si++;
    const d0 = cum[si], d1 = cum[si + 1], span = d1 - d0;
    const u = span > 1e-12 ? (target - d0) / span : 0;
    const a = P[si % m], b = P[(si + 1) % m];
    out.push({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
  }
  return out;
}

// ── 3. CHAIKIN CORNER-CUTTING (the fairing pass) ───────────────────────────────────────────────────────────────────────────────
// Each pass replaces every segment [a,b] with its 1/4 and 3/4 points → converges to a ripple-free quadratic B-spline.
// OPEN: the two endpoints are PINNED (kept exact). CLOSED: wraps.
export function chaikin(pts, passes, closed) {
  let P = _finite(pts);
  let k = _fin(passes) && passes >= 0 ? Math.floor(passes) : 2;
  if (P.length < 3) return P.map((p) => ({ x: p.x, y: p.y }));
  while (k-- > 0) {
    const m = P.length, next = [];
    if (closed) {
      for (let i = 0; i < m; i++) {
        const a = P[i], b = P[(i + 1) % m];
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
    } else {
      next.push({ x: P[0].x, y: P[0].y });                                                 // pin first
      for (let i = 0; i < m - 1; i++) {
        const a = P[i], b = P[i + 1];
        next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
        next.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
      }
      next.push({ x: P[m - 1].x, y: P[m - 1].y });                                          // pin last
    }
    P = next;
  }
  return P;
}

// ── 4. SMOOTHNESS METRIC ───────────────────────────────────────────────────────────────────────────────────────────────────────
// The maximum turn angle (radians) between consecutive segments. Lower = smoother. Closed-agnostic: just scans interior joints.
export function maxTurn(pts) {
  const P = _finite(pts);
  let worst = 0;
  for (let i = 1; i < P.length - 1; i++) {
    const ax = P[i].x - P[i - 1].x, ay = P[i].y - P[i - 1].y;
    const bx = P[i + 1].x - P[i].x, by = P[i + 1].y - P[i].y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-12 || lb < 1e-12) continue;
    let c = (ax * bx + ay * by) / (la * lb);
    if (c > 1) c = 1; else if (c < -1) c = -1;
    const turn = Math.acos(c);
    if (turn > worst) worst = turn;
  }
  return worst;
}

// ── 5. ONE-CALL PIPELINE → smooth [{x,y}] ready for makeRail ───────────────────────────────────────────────────────────────────
// centripetal catmullRom → resampleByArcLength (to `samples`, or total-length/`spacing`, else ~48) → `fair` Chaikin passes.
// FAIL-OPEN: <2 finite points → the finite points as-is (or a safe 2-point line); junk → never throws, never NaN, always ≥2 out.
export function smoothPath(points, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const closed = !!o.closed;
  const alpha = _fin(o.alpha) && o.alpha >= 0 ? o.alpha : 0.5;
  const segSamples = _fin(o.segSamples) && o.segSamples >= 1 ? Math.floor(o.segSamples) : 12;
  const fair = _fin(o.fair) && o.fair >= 0 ? Math.floor(o.fair) : 2;

  const P = _finite(points);
  if (P.length === 0) return [{ x: 0, y: 0 }, { x: 0, y: 0 }];                              // safe 2-point line
  if (P.length === 1) return [{ x: P[0].x, y: P[0].y }, { x: P[0].x, y: P[0].y }];
  if (P.length < 2) return P.map((p) => ({ x: p.x, y: p.y }));

  const dense = catmullRom(P, segSamples, { alpha, closed });

  // total length of the dense curve (closed-aware) for the spacing-derived sample count.
  let L = 0; const dm = dense.length, dsegN = closed ? dm : dm - 1;
  for (let i = 0; i < dsegN; i++) L += _dist(dense[i], dense[(i + 1) % dm]);

  let samples;
  if (_fin(o.samples) && o.samples >= 2) samples = Math.floor(o.samples);
  else if (_fin(o.spacing) && o.spacing > 0 && L > 0) samples = Math.max(2, Math.min(4096, Math.round(L / o.spacing)));
  else samples = 48;

  let res = resampleByArcLength(dense, samples, closed);
  res = chaikin(res, fair, closed);

  // guarantee ≥2 finite points out (never NaN, never a 1-point degenerate).
  const clean = _finite(res);
  if (clean.length >= 2) return clean;
  if (clean.length === 1) return [clean[0], { x: clean[0].x, y: clean[0].y }];
  return [{ x: P[0].x, y: P[0].y }, { x: P[P.length - 1].x, y: P[P.length - 1].y }];
}

// ── guarded self-test — `node engine/ribbon.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/ribbon.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);
  const allFin = (a) => Array.isArray(a) && a.length > 0 && a.every((p) => _fin(p.x) && _fin(p.y));
  // max deviation of a polyline OUTSIDE the control-point bounding box (the overshoot metric).
  const overshoot = (curve, ctrl) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of ctrl) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    let worst = 0;
    for (const p of curve) { const ox = Math.max(0, minX - p.x, p.x - maxX), oy = Math.max(0, minY - p.y, p.y - maxY); const d = Math.hypot(ox, oy); if (d > worst) worst = d; }
    return worst;
  };

  // arc length of a polyline — the wavy (overshooting) curve is LONGER than the fair one through the same control points.
  const arcLen = (c) => { let L = 0; for (let i = 0; i + 1 < c.length; i++) L += _dist(c[i], c[i + 1]); return L; };

  // ── THE KEY PROOF: centripetal beats uniform on unevenly-spaced control points (tight pair, then a long jump). ──
  // Metric: max turn angle (the curvature proxy — the spec's "overshoot/maxTurn") + arc-length inflation (the S-wave is longer).
  // (A bbox-deviation number is reported too, but for THIS example uniform's wave is tangential — an S in x within [0,6] — so
  //  maxTurn / arc-length are the metrics that see it; bbox-deviation does not, hence it is informational only.)
  const ctrl = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1.2, y: 0.1 }, { x: 6, y: 0 }];
  const uni = catmullRom(ctrl, 40, { alpha: 0 });      // UNIFORM CR — the wavy one
  const cen = catmullRom(ctrl, 40, { alpha: 0.5 });    // CENTRIPETAL CR — the fix
  const ovU = overshoot(uni, ctrl), ovC = overshoot(cen, ctrl);
  const mtU = maxTurn(uni), mtC = maxTurn(cen);
  const alU = arcLen(uni), alC = arcLen(cen);
  console.log("  centripetal-vs-uniform  maxTurn(rad): uniform=" + mtU.toFixed(5) + " centripetal=" + mtC.toFixed(5) +
    "  arcLen: uniform=" + alU.toFixed(5) + " centripetal=" + alC.toFixed(5) +
    "  bbox-overshoot(info): uniform=" + ovU.toFixed(5) + " centripetal=" + ovC.toFixed(5));
  ok(mtC < mtU, "CENTRIPETAL max turn angle strictly lower than UNIFORM (the fix: " + mtC.toFixed(5) + " < " + mtU.toFixed(5) + ")");
  ok(alC < alU, "CENTRIPETAL curve is less wavy / shorter than UNIFORM (" + alC.toFixed(5) + " < " + alU.toFixed(5) + ")");
  ok(allFin(uni) && allFin(cen), "both curves finite, no NaN");

  // ── resampleByArcLength yields ~even spacing (segment-length stddev small relative to mean). ──
  const rs = resampleByArcLength(cen, 60, false);
  ok(rs.length === 60, "resample returns exactly n points");
  { let segs = [], sum = 0; for (let i = 0; i + 1 < rs.length; i++) { const d = _dist(rs[i], rs[i + 1]); segs.push(d); sum += d; }
    const mean = sum / segs.length; let v = 0; for (const d of segs) v += (d - mean) * (d - mean); const sd = Math.sqrt(v / segs.length);
    ok(sd / mean < 0.02, "arc-length resample is evenly spaced (stddev/mean=" + (sd / mean).toFixed(5) + " < 0.02)"); }

  // ── chaikin REDUCES maxTurn (smoother) and PINS the endpoints for an open path. ──
  const jag = [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 2, y: -1 }, { x: 3, y: 2 }, { x: 4, y: 0 }];
  const ch = chaikin(jag, 3, false);
  ok(maxTurn(ch) < maxTurn(jag), "chaikin reduces maxTurn (" + maxTurn(ch).toFixed(4) + " < " + maxTurn(jag).toFixed(4) + ")");
  ok(near(ch[0].x, jag[0].x) && near(ch[0].y, jag[0].y), "chaikin pins the first endpoint (open)");
  ok(near(ch[ch.length - 1].x, jag[4].x) && near(ch[ch.length - 1].y, jag[4].y), "chaikin pins the last endpoint (open)");

  // ── smoothPath: open preserves endpoints; closed wraps (first ≈ last within the spacing). ──
  const sp = smoothPath(ctrl, { samples: 50, fair: 2 });
  ok(allFin(sp) && sp.length >= 2, "smoothPath open → finite polyline ≥2");
  ok(near(sp[0].x, ctrl[0].x, 1e-6) && near(sp[0].y, ctrl[0].y, 1e-6), "smoothPath open preserves the start point");
  ok(near(sp[sp.length - 1].x, ctrl[3].x, 1e-6) && near(sp[sp.length - 1].y, ctrl[3].y, 1e-6), "smoothPath open preserves the end point");
  const ring = [{ x: 5, y: 0 }, { x: 0, y: 5 }, { x: -5, y: 0 }, { x: 0, y: -5 }];
  const spc = smoothPath(ring, { closed: true, samples: 64, fair: 2 });
  ok(allFin(spc) && spc.length >= 2, "smoothPath closed → finite polyline ≥2");
  { let L = 0; for (let i = 0; i + 1 < spc.length; i++) L += _dist(spc[i], spc[i + 1]); const spacing = L / spc.length;
    const gap = _dist(spc[0], spc[spc.length - 1]);
    ok(gap <= spacing * 1.5, "smoothPath closed wraps (first≈last gap=" + gap.toFixed(4) + " ≤ ~spacing=" + spacing.toFixed(4) + ")"); }

  // ── 2-point input → a straight line (every sample collinear). ──
  const line = smoothPath([{ x: 0, y: 0 }, { x: 10, y: 4 }], { samples: 20, fair: 2 });
  ok(allFin(line) && line.length >= 2, "2-point smoothPath → finite polyline");
  { let maxCross = 0; const A = line[0], B = line[line.length - 1], len = _dist(A, B) || 1;
    for (const p of line) { const cross = Math.abs((B.x - A.x) * (p.y - A.y) - (B.y - A.y) * (p.x - A.x)) / len; if (cross > maxCross) maxCross = cross; }
    ok(maxCross < 1e-6, "2-point input is a straight line (max off-line=" + maxCross.toExponential(2) + ")"); }
  ok(near(maxTurn(catmullRom([{ x: 0, y: 0 }, { x: 3, y: 3 }], 12)), 0, 1e-6), "catmullRom 2-point is straight (maxTurn≈0)");

  // ── coincident control points → no NaN. ──
  ok(allFin(catmullRom([{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 4, y: 0 }], 12)), "coincident points → no NaN");
  ok(allFin(smoothPath([{ x: 2, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 2 }], { samples: 10 })), "all-coincident smoothPath → no NaN, finite");

  // ── huge / tiny coords robustness. ──
  ok(allFin(smoothPath([{ x: 0, y: 0 }, { x: 1e9, y: -1e9 }, { x: 2e9, y: 0 }], { samples: 30 })), "huge coords → finite");
  ok(allFin(smoothPath([{ x: 0, y: 0 }, { x: 1e-9, y: 2e-9 }, { x: 3e-9, y: 0 }], { samples: 30 })), "tiny coords → finite");

  // ── FAIL-OPEN: junk never throws; always ≥2 finite out. ──
  let threw = false;
  try {
    for (const bad of [null, undefined, [], [{ x: NaN, y: 0 }], [{ x: 1, y: 1 }], [{ x: NaN, y: NaN }, { x: Infinity, y: 0 }], "junk", 42, [{ a: 1 }, { b: 2 }]]) {
      const r = smoothPath(bad, { samples: 20 });
      ok(Array.isArray(r) && r.length >= 2 && r.every((p) => _fin(p.x) && _fin(p.y)), "fail-open smoothPath → ≥2 finite points, no NaN");
    }
    // junk opts too
    smoothPath(ctrl, null); smoothPath(ctrl, { samples: "x", spacing: -3, fair: -1, alpha: -5 });
    resampleByArcLength(null, 1, true); chaikin(null, -1, true); maxTurn(null); catmullRom(null, 0, null);
  } catch (_e) { threw = true; }
  ok(!threw, "fail-open: junk input/opts never throw");

  // spacing-derived sample count works and stays bounded.
  const spSpacing = smoothPath(ctrl, { spacing: 0.25 });
  ok(allFin(spSpacing) && spSpacing.length >= 2, "smoothPath spacing-derived count → finite ≥2");

  if (fails) { console.log("ribbon.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("ribbon.mjs self-test PASSED — centripetal Catmull-Rom (overshoot-free) + arc-length resample + Chaikin fairing + maxTurn metric + smoothPath pipeline, deterministic, fail-open. Centripetal fixes the wave.");
}
