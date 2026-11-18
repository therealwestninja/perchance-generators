// marble-arena/engine/railheight.mjs — the pure HEIGHT PROFILE for a pinball RAIL. A rail (rails.mjs) is a sim-plane {x,y}
// centerline a marble rides by ARC LENGTH `d` ∈ [0,length]; this module adds the Z dimension — a height above the floor along
// that same arc length, so a rail can CLIMB (a roller-coaster hill), DIP, or follow an authored profile. The renderer draws the
// tube at z and the riding marble follows it; we own the 1D math only (arc-length d → height z, and its climbing rate dz/dd).
//
// Rotate-45 on railfx.mjs: railfx turned the rail's scalar `speed` into a FIELD over the 1D arc-length domain; here we add a
// SECOND field over that same domain — height — with the identical fail-open / no-NaN idiom. `slopeAt` is dz/dd (a central
// finite difference), the climbing rate a future climb-booster gate reads.
//
// Units: `d` is ARC LENGTH (0 = entry, length = exit), same as rails.mjs / railfx.mjs. 1D only — no x/y. PURE: no DOM, no THREE,
// no Date, no Math.random, no imports. Deterministic. Fail-open: junk spec / non-finite length / malformed points → FLAT (at→0), never throws, never NaN.

const _fin = (v) => typeof v === "number" && isFinite(v);                                   // finite number guard
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ── makeRailHeight(spec, length) → the height accessor for one rail. ──
// spec = the height descriptor (may be null/undefined/junk). length = the rail's arc length.
// Supported spec.kind: "climb" (linear ramp from→to), "hill" (raised-cosine bump), "dip" (inverted hill), "profile" (Catmull-Rom over control points).
export function makeRailHeight(spec, length) {
  const L = _fin(length) && length > 0 ? length : 0;

  // FLAT: returned whenever spec/length is unusable, or the descriptor resolves to zero height. The base everything falls back to.
  const flat = { hasHeight: false, at: () => 0, slopeAt: () => 0, maxZ: 0 };
  if (!L) return flat;
  const s = spec && typeof spec === "object" ? spec : null;
  if (!s) return flat;

  let core = null;           // d (already clamped to [0,L]) → raw height z
  let extraD = [];           // critical arc-lengths to sample for maxZ (peaks / endpoints / control points)

  if (s.kind === "climb") {
    const to = _fin(s.to) ? s.to : 0;
    const from = _fin(s.from) ? s.from : 0;
    if (to === 0 && from === 0) return flat;
    core = (d) => from + (to - from) * (d / L);
    extraD = [0, L];
  } else if (s.kind === "hill" || s.kind === "dip") {
    const sign = s.kind === "dip" ? -1 : 1;
    const amp = s.kind === "dip" ? (_fin(s.depth) ? s.depth : 0) : (_fin(s.peak) ? s.peak : 0);
    const at = _fin(s.at) ? _clamp(s.at, 0, 1) : 0.5;
    const width = _fin(s.width) ? s.width : 0.6;
    if (amp === 0 || width <= 0) return flat;                 // no amplitude / zero-span bump → flat
    const c = at * L;                                         // bump center, in arc length
    const hw = (width * L) / 2;                               // bump half-span, in arc length (>0 here)
    // raised cosine: `amp` at the center, 0 at ±hw, 0 outside. Inverted (negative) for a dip.
    core = (d) => {
      const off = d - c;
      if (Math.abs(off) >= hw) return 0;
      return sign * amp * 0.5 * (1 + Math.cos((Math.PI * off) / hw));
    };
    extraD = [c, 0, L];
  } else if (s.kind === "profile") {
    const raw = Array.isArray(s.points) ? s.points : null;
    if (!raw) return flat;
    const pts = [];
    for (let i = 0; i < raw.length; i++) {
      const p = raw[i];
      if (p && _fin(p.t) && _fin(p.z)) pts.push({ t: _clamp(p.t, 0, 1), z: p.z });
    }
    if (!pts.length) return flat;                             // no finite control points → flat
    pts.sort((a, b) => a.t - b.t);
    // Catmull-Rom over t = d/length ∈ [0,1]: smooth, honors endpoints (u=0→p1, u=1→p2). 1 point → constant.
    const interp = (t) => {
      if (pts.length === 1) return pts[0].z;
      let i = 0;
      while (i < pts.length - 2 && t > pts[i + 1].t) i++;
      const p1 = pts[i], p2 = pts[i + 1];
      const span = p2.t - p1.t;
      const u = span > 1e-12 ? (t - p1.t) / span : 0;
      const z0 = (pts[i - 1] || p1).z, z1 = p1.z, z2 = p2.z, z3 = (pts[i + 2] || p2).z;
      const u2 = u * u, u3 = u2 * u;
      return 0.5 * ((2 * z1) + (-z0 + z2) * u + (2 * z0 - 5 * z1 + 4 * z2 - z3) * u2 + (-z0 + 3 * z1 - 3 * z2 + z3) * u3);
    };
    core = (d) => interp(_clamp(d / L, 0, 1));
    extraD = pts.map((p) => p.t * L);
  }

  if (!core) return flat;                                     // unknown kind → flat

  // at(d): clamp d to [0,length], evaluate the raw height, guard against a non-finite result.
  const at = (d) => {
    const dd = _clamp(_fin(d) ? d : 0, 0, L);
    const z = core(dd);
    return _fin(z) ? z : 0;
  };

  // slopeAt(d): dz/dd via a symmetric central finite difference (= climbing rate). Exact for the linear climb.
  const h = L * 1e-5;
  const slopeAt = (d) => {
    if (!_fin(d)) return 0;
    const dd = _clamp(d, 0, L);
    const sl = (at(dd + h) - at(dd - h)) / (2 * h);
    return _fin(sl) ? sl : 0;
  };

  // maxZ: max |z| over the rail — a fine grid plus the critical points so a peak off the grid is still caught.
  let mx = 0;
  const N = 128;
  const consider = (dd) => { const z = at(dd); const a = Math.abs(z); if (a > mx) mx = a; };
  for (let k = 0; k <= N; k++) consider((L * k) / N);
  for (let i = 0; i < extraD.length; i++) consider(extraD[i]);
  const maxZ = mx;

  if (!(maxZ > 1e-12)) return flat;                           // resolved flat (e.g. profile of all-zero points)
  return { hasHeight: true, at, slopeAt, maxZ };
}

// ── guarded self-test — `node engine/railheight.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/railheight.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // ── climb to:4 over length 10 — linear ramp, exact slope 0.4, maxZ 4 ──
  const climb = makeRailHeight({ kind: "climb", to: 4 }, 10);
  ok(climb.hasHeight === true, "climb hasHeight true");
  ok(near(climb.at(0), 0), "climb at(0) = 0");
  ok(near(climb.at(10), 4), "climb at(length) = 4");
  ok(near(climb.at(5), 2), "climb at(mid) = 2 (linear)");
  ok(near(climb.slopeAt(5), 0.4, 1e-6) && climb.slopeAt(5) > 0, "climb slope mid ≈ 0.4, climbing");
  ok(near(climb.maxZ, 4), "climb maxZ = 4");

  // ── a `from` offset is honored ──
  const climb2 = makeRailHeight({ kind: "climb", to: 5, from: 1 }, 10);
  ok(near(climb2.at(0), 1) && near(climb2.at(10), 5) && near(climb2.at(5), 3), "climb honors from offset");

  // ── hill peak:3 at 0.5 width 0.6 — 0 at ends, peak at center, crest slope ≈0, + before / − after ──
  const hill = makeRailHeight({ kind: "hill", peak: 3, at: 0.5, width: 0.6 }, 10);
  ok(hill.hasHeight === true, "hill hasHeight true");
  ok(near(hill.at(0), 0) && near(hill.at(10), 0), "hill at the ends = 0");
  ok(near(hill.at(5), 3, 1e-9), "hill at the center = peak 3");
  ok(near(hill.maxZ, 3, 1e-6), "hill maxZ ≈ 3");
  ok(Math.abs(hill.slopeAt(5)) < 1e-6, "hill crest slope ≈ 0");
  ok(hill.slopeAt(4) > 0, "hill slope positive before the peak");
  ok(hill.slopeAt(6) < 0, "hill slope negative after the peak");
  ok(near(hill.at(2), 0) && near(hill.at(8), 0), "hill is flat outside the bump (±3 of center = edges of width 0.6·10=6)");

  // ── dip is the exact negative of the hill ──
  const dip = makeRailHeight({ kind: "dip", depth: 3, at: 0.5, width: 0.6 }, 10);
  ok(near(dip.at(5), -3, 1e-9), "dip at center = -3");
  ok(near(dip.at(4), -hill.at(4)) && near(dip.at(6), -hill.at(6)), "dip is the negative of hill everywhere");

  // ── profile [{0,0},{0.5,2},{1,0}] — ends 0, mid ≈2, smooth ──
  const prof = makeRailHeight({ kind: "profile", points: [{ t: 0, z: 0 }, { t: 0.5, z: 2 }, { t: 1, z: 0 }] }, 10);
  ok(prof.hasHeight === true, "profile hasHeight true");
  ok(near(prof.at(0), 0) && near(prof.at(10), 0), "profile ends = 0");
  ok(near(prof.at(5), 2, 1e-9), "profile mid = 2 (control point honored)");
  ok(_fin(prof.at(2.5)) && _fin(prof.at(7.5)), "profile interior finite (smooth)");
  ok(prof.maxZ >= 2 - 1e-9, "profile maxZ ≥ 2");

  // ── unsorted / single-point profiles are robust ──
  const profU = makeRailHeight({ kind: "profile", points: [{ t: 1, z: 0 }, { t: 0, z: 0 }, { t: 0.5, z: 4 }] }, 8);
  ok(near(profU.at(0), 0) && near(profU.at(4), 4) && near(profU.at(8), 0), "profile sorts by t");
  const prof1 = makeRailHeight({ kind: "profile", points: [{ t: 0.5, z: 2 }] }, 10);
  ok(near(prof1.at(0), 2) && near(prof1.at(10), 2) && near(prof1.maxZ, 2), "1-point profile = constant height");

  // ── FLAT default: {} and undefined → at→0, hasHeight false ──
  for (const d of [makeRailHeight({}, 10), makeRailHeight(undefined, 10)]) {
    ok(d.hasHeight === false, "flat: hasHeight false");
    ok(d.at(0) === 0 && d.at(5) === 0 && d.at(10) === 0 && d.at(99) === 0, "flat: at(anything) = 0");
    ok(d.slopeAt(5) === 0 && d.maxZ === 0, "flat: slope 0, maxZ 0");
  }

  // ── FAIL-OPEN: junk spec / bad length / malformed points → flat, no throw, finite ──
  let threw = false;
  try {
    const bad = [
      makeRailHeight(null, 10),
      makeRailHeight({ kind: "bogus" }, 10),
      makeRailHeight({ kind: "climb", to: 4 }, NaN),
      makeRailHeight({ kind: "climb", to: 4 }, 0),
      makeRailHeight({ kind: "climb", to: 4 }, -5),
      makeRailHeight({ kind: "hill", peak: 3, width: 0 }, 10),
      makeRailHeight({ kind: "profile", points: [{ t: NaN, z: 1 }, { t: 0.5, z: NaN }] }, 10),
      makeRailHeight({ kind: "profile", points: "nope" }, 10),
      makeRailHeight(42, 10),
      makeRailHeight({ kind: "hill", peak: 2, at: 5, width: 3 }, 10),   // `at` and width out of range → no crash
    ];
    for (let i = 0; i < bad.length; i++) {
      const d = bad[i];
      ok(_fin(d.at(0)) && _fin(d.at(5)) && _fin(d.at(123)) && _fin(d.at(NaN)), "fail-open: at(d) finite #" + i);
      ok(_fin(d.slopeAt(5)) && _fin(d.maxZ), "fail-open: slope/maxZ finite #" + i);
    }
    // the clearly-degenerate ones are specifically FLAT
    ok(makeRailHeight(null, 10).hasHeight === false && makeRailHeight(null, 10).at(5) === 0, "fail-open: null spec flat");
    ok(makeRailHeight({ kind: "bogus" }, 10).hasHeight === false, "fail-open: bogus kind flat");
    ok(makeRailHeight({ kind: "climb", to: 4 }, NaN).at(5) === 0, "fail-open: NaN length flat");
    ok(makeRailHeight({ kind: "profile", points: [{ t: NaN, z: 1 }, { t: 0.5, z: NaN }] }, 10).hasHeight === false, "fail-open: NaN points flat");
  } catch (_e) { threw = true; }
  ok(!threw, "fail-open: junk inputs never throw");

  // ── d is clamped to [0,length] ──
  ok(near(climb.at(-100), 0) && near(climb.at(1000), 4), "at clamps d into [0,length]");

  if (fails) { console.log("railheight.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("railheight.mjs self-test PASSED — rail HEIGHT PROFILE over the 1D arc-length domain: at(d) (climb linear ramp / hill+dip raised-cosine bump / profile Catmull-Rom) + slopeAt(d) central-difference climbing rate + maxZ, deterministic, fail-open.");
}
