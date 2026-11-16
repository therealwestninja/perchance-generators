// marble-arena/engine/procgen.mjs — SEEDED procedural pinball furniture for replayability (the owner's ask: the end user
// can't edit table layouts, but a random-but-logical placement each match keeps it fresh). Pure, no DOM, node-testable.
//
// Three guarantees make a random table FAIR and PLAYABLE, and they're the self-test:
//   1. DETERMINISTIC — same seed → byte-identical layout (so a match is reproducible + net-syncable from one seed int).
//   2. SYMMETRIC      — the layout is invariant under the arena's own symmetry (N-fold rotation for an N-gon, midline
//                        mirror for the 2-player lozenge), so every seat faces the SAME table. No one gets an easier side.
//   3. IN-ZONE        — everything lands in the central play area, clear of goal mouths, capture bands, launch zones and
//                        paddle slide paths (those all live at the rim). Non-overlapping (min separation) and in-bounds.
//
// Output is the SAME obstacle shape the hand-authored presets emit ({type,x,y,r,kick|boost|drop} or slingshot {type,a,b,kick}),
// so sim.mjs + render.mjs consume a random table with zero changes.

import { buildArena } from "./geometry.mjs";
import { lozengeImages } from "./symmetry.mjs";

const TAU = Math.PI * 2;

// deterministic PRNG — mulberry32 (same family used across the game's seeded systems).
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rot = (p, c, s) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });

// Is a point inside the arena polygon (interior side of every edge), with an inward margin?
function insideArena(arena, x, y, margin) {
  const m = margin || 0;
  for (const e of arena.edges) {
    // interior side: outward·(p - mid) < -margin
    const d = e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y);
    if (d > -m) return false;
  }
  return true;
}

// Clearance from every seat's goal/launch (the rim furniture the player defends & flicks from).
function clearOfRim(arena, x, y, keep) {
  for (const s of arena.seats) {
    if (Math.hypot(x - s.goalCenter.x, y - s.goalCenter.y) < keep) return false;
    if (Math.hypot(x - s.launch.x, y - s.launch.y) < keep) return false;
  }
  return true;
}

// a kind chosen by which radial band the point is in — mirrors how a real table is laid out
// (bumpers cluster mid-inner; spinners/targets mid; slingshots guard the outer lanes).
function kindForBand(frac, rng, kinds) {
  const pick = (arr) => arr[Math.min(arr.length - 1, (rng() * arr.length) | 0)];
  const has = (k) => kinds.indexOf(k) >= 0;
  let pool;
  if (frac < 0.36) pool = ["bumper", "bumper", "spinner"];
  else if (frac < 0.54) pool = ["bumper", "post", "target", "spinner"];
  else pool = ["slingshot", "target", "post"];
  pool = pool.filter(has);
  if (!pool.length) pool = kinds.slice();
  return pick(pool);
}

// build a single obstacle object of `type` at (x,y), sized off R.
function makeOne(type, x, y, R, rng) {
  if (type === "slingshot") {
    // a short kicker segment, oriented TANGENTIALLY (perpendicular to the radial) so it deflects back toward center.
    const rad = Math.hypot(x, y) || 1e-6;
    const tx = -y / rad, ty = x / rad;                 // tangent unit
    const half = R * (0.07 + rng() * 0.04);
    return { type, a: { x: x - tx * half, y: y - ty * half }, b: { x: x + tx * half, y: y + ty * half }, kick: 8 + rng() * 2 };
  }
  const o = { type, x, y, r: R * (type === "post" ? 0.045 : type === "target" ? 0.05 : type === "spinner" ? 0.07 : 0.085) };
  if (type === "bumper") o.kick = 7 + rng() * 2;
  else if (type === "spinner") o.boost = 3;
  else if (type === "target") o.drop = true;
  return o;
}

// representative point of an obstacle (for min-separation tests).
const repOf = (o) => (o.a ? { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } : { x: o.x, y: o.y });

// emit the full symmetry orbit of one candidate obstacle.
function orbit(o, images) {
  const out = [];
  for (const im of images) {
    if (o.a) out.push(Object.assign({}, o, { a: im(o.a), b: im(o.b) }));
    else out.push(Object.assign({}, o, im(o)));
  }
  return out;
}

/**
 * makeObstacles(arenaOrCfg, opts) → obstacle[]
 *   opts: { seed=1, perDomain, total, minSepFrac=0.16, innerFrac=0.14, outerFrac=0.62,
 *           kinds=["bumper","post","target","spinner","slingshot"], rimKeepFrac=0.34 }
 * Deterministic, symmetric, in-zone, non-overlapping. Safe to call with a cfg override or a built arena.
 */
export function makeObstacles(arenaOrCfg, opts) {
  const arena = (arenaOrCfg && arenaOrCfg.edges) ? arenaOrCfg : buildArena(arenaOrCfg);
  const o = opts || {};
  const R = arena.radius;
  const N = arena.N;
  const rng = mulberry32((o.seed == null ? 1 : o.seed) | 0);
  const kinds = o.kinds || ["bumper", "post", "target", "spinner", "slingshot"];
  const minSep = (o.minSepFrac == null ? 0.16 : o.minSepFrac) * R;
  const innerR = (o.innerFrac == null ? 0.14 : o.innerFrac) * R;
  const outerR = (o.outerFrac == null ? 0.62 : o.outerFrac) * R;
  const rimKeep = (o.rimKeepFrac == null ? 0.34 : o.rimKeepFrac) * R;
  const margin = R * 0.06;

  // symmetry images: functions that map a point to each symmetric copy.
  // N-gon → N-fold rotation; lozenge (N=2) → identity + midline (y) mirror. The candidate is authored in a
  // FUNDAMENTAL DOMAIN (one rotational wedge, or the lower half) so the orbit tiles the whole arena without gaps.
  let images, domainAngle0, domainAngle1, authorLowerHalf = false;
  if (N === 2) {
    images = lozengeImages(o.symmetry === "flip" ? "flip" : "mirror");   // identity + (y-mirror | 180° flip) copy
    authorLowerHalf = true;                 // author in y<0, mirror/flip up
  } else {
    images = [];
    for (let k = 0; k < N; k++) { const a = (k * TAU) / N, c = Math.cos(a), s = Math.sin(a); images.push((p) => rot(p, c, s)); }
    domainAngle0 = -Math.PI / N; domainAngle1 = Math.PI / N;   // one wedge centered on +X
  }

  const placed = [];          // all emitted obstacles (full orbits)
  const placedPts = [];       // their representative points (for separation)
  const perDomain = o.perDomain != null ? o.perDomain
    : Math.max(1, Math.round((o.total != null ? o.total : (N === 2 ? 7 : 9)) / images.length));

  const tooClose = (pt, extra) => {
    for (const q of placedPts) if (Math.hypot(pt.x - q.x, pt.y - q.y) < minSep) return true;
    for (const q of extra || []) if (Math.hypot(pt.x - q.x, pt.y - q.y) < minSep) return true;
    return false;
  };

  let made = 0, attempts = 0, maxAttempts = perDomain * 60;
  while (made < perDomain && attempts++ < maxAttempts) {
    // sample a candidate point in the fundamental domain
    const frac = Math.sqrt(rng());                       // sqrt → area-uniform radius
    const rad = innerR + frac * (outerR - innerR);
    let ang;
    if (N === 2) ang = 0;                                // unused; we build (x,y) in lower half directly
    else ang = domainAngle0 + rng() * (domainAngle1 - domainAngle0);
    let x, y;
    if (N === 2) {
      // lower-half candidate inside the lozenge bounds (read the real width knob, not a hardcoded fraction)
      const hw = R * (arena.cfg?.lozengeWidthFrac ?? 0.66);
      x = (rng() * 2 - 1) * hw * 0.82;
      y = -(innerR + frac * (outerR - innerR));
    } else { x = Math.cos(ang) * rad; y = Math.sin(ang) * rad; }

    // zone checks
    if (!insideArena(arena, x, y, margin)) continue;
    if (!clearOfRim(arena, x, y, rimKeep)) continue;

    const type = kindForBand(rad / R, rng, kinds);
    const cand = makeOne(type, x, y, R, rng);
    const pt = repOf(cand);

    // the candidate's own orbit must be mutually non-overlapping and each copy in-bounds + clear
    const copies = orbit(cand, images);
    const copyPts = copies.map(repOf);
    let bad = false;
    for (let i = 0; i < copyPts.length; i++) {
      const cp = copyPts[i];
      if (!insideArena(arena, cp.x, cp.y, margin) || !clearOfRim(arena, cp.x, cp.y, rimKeep)) { bad = true; break; }
      // against already-placed
      if (tooClose(cp, copyPts.slice(0, i))) { bad = true; break; }
    }
    if (bad) continue;

    for (let i = 0; i < copies.length; i++) { placed.push(copies[i]); placedPts.push(copyPts[i]); }
    made++;
  }

  return placed;
}

// ── guarded self-test — `node engine/procgen.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/procgen.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // helper: does set B contain a point matching p (within eps)?
  const hasMatch = (pts, p, eps) => pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= (eps || 1e-6));

  for (const N of [2, 4, 6, 8]) {
    const arena = buildArena({ N, radius: 10, paddle: N === 2 });
    const A = makeObstacles(arena, { seed: 12345 });
    const B = makeObstacles(arena, { seed: 12345 });
    const C = makeObstacles(arena, { seed: 99 });

    // 1. DETERMINISM — same seed, byte-identical
    ok(JSON.stringify(A) === JSON.stringify(B), `N=${N}: same seed → identical layout`);
    ok(A.length > 0, `N=${N}: produced obstacles (${A.length})`);
    ok(JSON.stringify(A) !== JSON.stringify(C), `N=${N}: different seed → different layout`);

    // 2. IN-ZONE — every obstacle inside the arena + clear of the rim (goals/launch)
    for (const o of A) {
      const p = o.a ? { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } : { x: o.x, y: o.y };
      ok(insideArena(arena, p.x, p.y, 0), `N=${N}: ${o.type} inside arena`);
      ok(clearOfRim(arena, p.x, p.y, 10 * 0.30), `N=${N}: ${o.type} clear of goals/launch`);
    }

    // 3. SYMMETRY — the layout maps onto itself under the arena's symmetry
    const pts = A.map((o) => (o.a ? { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } : { x: o.x, y: o.y }));
    if (N === 2) {
      // midline mirror: every obstacle has a y-negated twin
      let sym = true; for (const p of pts) if (!hasMatch(pts, { x: p.x, y: -p.y }, 1e-6)) sym = false;
      ok(sym, `N=${N}: layout is midline-mirror symmetric (fair)`);
    } else {
      // N-fold rotation: rotating the whole set by TAU/N gives the same set
      const a = TAU / N, c = Math.cos(a), s = Math.sin(a);
      let sym = true; for (const p of pts) if (!hasMatch(pts, { x: p.x * c - p.y * s, y: p.x * s + p.y * c }, 1e-6)) sym = false;
      ok(sym, `N=${N}: layout is ${N}-fold rotationally symmetric (fair)`);
    }

    // 4. NON-OVERLAP — min separation respected between all representative points
    const minSep = 0.16 * 10;
    let overlap = false;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++)
      if (Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) < minSep - 1e-6) overlap = true;
    ok(!overlap, `N=${N}: no two obstacles closer than min separation`);

    // 5. SHAPE — obstacles match the consumed contract (type + geometry fields)
    ok(A.every((o) => o.a ? (o.a && o.b) : (typeof o.x === "number" && typeof o.y === "number" && typeof o.r === "number")),
      `N=${N}: obstacle shape matches render/sim contract`);
  }

  // density knob
  const dense = makeObstacles({ N: 6, radius: 10 }, { seed: 7, total: 18 });
  const sparse = makeObstacles({ N: 6, radius: 10 }, { seed: 7, total: 6 });
  ok(dense.length > sparse.length, "total knob scales obstacle count");

  // junk-safe
  let threw = false; try { makeObstacles({ N: 4 }); makeObstacles(buildArena({ N: 8 })); } catch (_e) { threw = true; }
  ok(!threw, "makeObstacles junk-safe (cfg or arena)");

  if (fails) { console.log("procgen.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("procgen.mjs self-test PASSED — deterministic + symmetric (N-fold / mirror) + in-zone + non-overlapping random tables.");
}
