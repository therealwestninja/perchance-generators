// marble-arena/engine/presets.mjs — ready-made match layouts. HEAD-TO-HEAD PINBALL (the owner's mode): 2 players only, the
// 2-player lozenge is a tall table with a DRAIN (goal) + flipper (paddle) at each short end; each player owns the half nearest
// them and the opponent is the mirrored upper half. Pinball furniture is placed in one half and MIRRORED across the midline so
// both players face an identical table. Pure (imports makeConfig); node-testable. See mines/pinball-elements.md.

import { makeConfig, LOZENGE_WIDTH_FRAC } from "./config.mjs";
import { makeObstacles } from "./procgen.mjs";

// mirror an obstacle list across the midline (y = 0) so the upper half matches the lower — symmetric, fair.
export function mirrorObstacles(obs) {
  const out = [];
  for (const o of obs || []) {
    out.push(o);
    const m = Object.assign({}, o);
    if (o.a && o.b) { m.a = { x: o.a.x, y: -o.a.y }; m.b = { x: o.b.x, y: -o.b.y }; }
    else { m.y = -o.y; }
    if (m.bankId != null) m.bankId = m.bankId + "^";   // namespace the mirrored bank so each half has its OWN drop-target bank
    out.push(m);
  }
  return out;
}

// the default head-to-head furniture, authored in the LOWER half (seat 0, y < 0) then mirrored up to seat 1.
// Left-right symmetric and SPACED so a marble fits between every pair of props (validated 0-overlap at lozengeWidthFrac
// 0.62/0.66, R=9/11): a back drop-target bank, a center pop bumper flanked by a saucer (L) + a tight magnet (R), two side
// pops, a spinner, and the lower funnel slings toward the flipper. All positions are fractions of R (table-width-independent),
// and nothing crosses the midline or sits in front of a goal mouth. (The old layout packed 13 props edge-to-edge with a huge
// R*0.17 magnet ring that swallowed its neighbours — fixed to a tight R*0.082 ring + strength 70 to keep the pull.)
export function headToHeadObstacles(radius) {
  const R = radius || 11;
  const lower = [
    // back 3-wide drop-target BANK (near the midline) → bankComplete combo
    { type: "target", x: -R * 0.172, y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    { type: "target", x: 0,          y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    { type: "target", x: R * 0.172,  y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    // center pop bumper, with a feature on each side: saucer LEFT, a tight-ring magnet RIGHT
    { type: "bumper", x: 0, y: -R * 0.42, r: R * 0.082, kick: 8 },
    { type: "saucer", x: -R * 0.40, y: -R * 0.42, r: R * 0.059, holdMs: 650, ejectSpeed: 16, points: 200 },  // capture-and-eject
    { type: "magnet", x:  R * 0.40, y: -R * 0.42, r: R * 0.082, strength: 70 },                              // tight save-magnet
    // side pop bumpers
    { type: "bumper", x: -R * 0.236, y: -R * 0.61, r: R * 0.069, kick: 7 },
    { type: "bumper", x:  R * 0.236, y: -R * 0.61, r: R * 0.069, kick: 7 },
    // spinner on the way down to the flipper
    { type: "spinner", x: 0, y: -R * 0.745, r: R * 0.053, boost: 3 },
    // lower funnel slings (flipper-side) — angle a drained ball back toward the center drain / flipper
    { type: "slingshot", a: { x: -R * 0.455, y: -R * 0.90 }, b: { x: -R * 0.20, y: -R * 0.81 }, kick: 9 },
    { type: "slingshot", a: { x:  R * 0.455, y: -R * 0.90 }, b: { x:  R * 0.20, y: -R * 0.81 }, kick: 9 },
  ];
  return mirrorObstacles(lower);
}

// a full head-to-head config. 2 players, paddle "flippers" + stun, mirrored pinball furniture.
export function headToHead(over) {
  const o = over || {};
  const R = o.radius || 11;
  const cfg = makeConfig(Object.assign({
    N: 2, radius: R, startStock: 6, paddle: true, paddleStun: true, timerMs: 180000,
    k_friction: 0.9,          // a touch slippier than default so the ball keeps pinging off the furniture
    // physics pass: a real pinball table wants english off the furniture, a touch of energy loss on hard hits, and balls that
    // actually park for re-flick. All moderate + overridable; the base FFA game stays on the plain billiard model.
    spin: 1, spinCurve: 0.8, restitutionCurve: 0.012, stopEps: 0.25, maxBallSpeed: 60,
    nudge: true,              // the table can be nudged to save a drain (over-nudge TILTS your defense)
  }, o));
  // obstacles: an explicit list, the hand-authored symmetric default, or "random" for a seeded procedural table.
  if (o.obstacles === "random") cfg.obstacles = makeObstacles(cfg, { seed: o.seed, total: o.obstacleCount });
  else cfg.obstacles = (o.obstacles != null) ? o.obstacles : headToHeadObstacles(R);
  return cfg;
}

// A match on ANY supported N with a SEEDED random-but-fair table (the replayability ask: the end user can't edit layouts,
// but each match gets a fresh symmetric, in-zone, non-overlapping furniture set from a seed). Pass `seed` for a reproducible
// table (same seed → same table); omit it for a time-based one. Works for 2 (mirror) and 4/6/8 (N-fold rotation).
export function randomMatch(over) {
  const o = over || {};
  const seed = (o.seed == null ? ((Date.now() >>> 0) ^ 0x9e3779b9) : o.seed) | 0;
  // a random table is pinball-flavoured too → the same moderate physics profile (overridable), default off only for plain FFA.
  const cfg = makeConfig(Object.assign({ N: 4, spin: 1, spinCurve: 0.8, restitutionCurve: 0.012, stopEps: 0.25, maxBallSpeed: 60, nudge: true }, o, { obstacles: null }));
  cfg.obstacles = makeObstacles(cfg, { seed, total: o.obstacleCount, kinds: o.kinds, minSepFrac: o.minSepFrac });
  cfg.seed = seed;   // surface the chosen seed so a host can broadcast it for netplay determinism
  return cfg;
}

// ── guarded self-test — `node engine/presets.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/presets.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // mirror: every obstacle gets a y-negated twin; circles mirror .y, segments mirror both endpoints
  const src = [{ type: "bumper", x: 1, y: -3, r: 1 }, { type: "slingshot", a: { x: 2, y: -8 }, b: { x: 4, y: -6 } }];
  const mir = mirrorObstacles(src);
  ok(mir.length === 4, "mirror doubles the obstacle count");
  ok(mir[1].type === "bumper" && mir[1].x === 1 && mir[1].y === 3, "circle mirrored across y=0");
  ok(mir[3].a.y === 8 && mir[3].b.y === 6 && mir[3].a.x === 2, "segment endpoints mirrored across y=0");
  // layout: fully symmetric — for every obstacle in the lower half there's a matching one in the upper half
  const obs = headToHeadObstacles(11);
  const lowerN = obs.filter((o) => (o.a ? (o.a.y + o.b.y) / 2 : o.y) < 0).length;
  const upperN = obs.filter((o) => (o.a ? (o.a.y + o.b.y) / 2 : o.y) > 0).length;
  ok(lowerN === upperN && lowerN > 0, "head-to-head furniture is symmetric (" + lowerN + " per half)");
  // config: 2 players, lozenge, paddle, furniture present
  const cfg = headToHead();
  ok(cfg.N === 2 && cfg.paddle === true && Array.isArray(cfg.obstacles) && cfg.obstacles.length > 0, "headToHead cfg: 2-player lozenge + paddle + furniture");
  ok(headToHead({ startStock: 3 }).startStock === 3, "headToHead honors overrides");
  // obstacles stay inside the lozenge bounds (|x| < hw, |y| < hh), clear of each other, the midline, and the goal mouths.
  // This is the STANDING GATE for "props don't overlap" — a new layout that crowds is caught here, not on screen.
  const R = 11, mr = 0.42, hw = R * LOZENGE_WIDTH_FRAC, hh = R, mouthHalf = (0.46 * (2 * hw)) / 2, GAP = mr * 1.6;
  const seg = (o) => !!(o.a && o.b), cxf = (o) => seg(o) ? (o.a.x + o.b.x) / 2 : o.x, cyf = (o) => seg(o) ? (o.a.y + o.b.y) / 2 : o.y, rf = (o) => seg(o) ? 0.15 : (o.r || 0);
  const ptSeg = (px, py, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1; let t = ((px - a.x) * dx + (py - a.y) * dy) / L2; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy)); };
  const segSeg = (A, B) => { let m = Infinity; for (let t = 0; t <= 1; t += 0.1) { const p = { x: A.a.x + (A.b.x - A.a.x) * t, y: A.a.y + (A.b.y - A.a.y) * t }; m = Math.min(m, ptSeg(p.x, p.y, B.a, B.b)); } return m; };
  const clearance = (o1, o2) => seg(o1) && seg(o2) ? segSeg(o1, o2) - rf(o1) - rf(o2) : seg(o1) ? ptSeg(o2.x, o2.y, o1.a, o1.b) - rf(o1) - rf(o2) : seg(o2) ? ptSeg(o1.x, o1.y, o2.a, o2.b) - rf(o1) - rf(o2) : Math.hypot(cxf(o1) - cxf(o2), cyf(o1) - cyf(o2)) - rf(o1) - rf(o2);
  let noOverlap = true; for (let i = 0; i < obs.length; i++) for (let j = i + 1; j < obs.length; j++) if (clearance(obs[i], obs[j]) < GAP) noOverlap = false;
  ok(noOverlap, "no two props overlap (a marble fits through every gap)");
  const inside = obs.every((o) => { const xs = seg(o) ? [o.a.x, o.b.x] : [o.x], ys = seg(o) ? [o.a.y, o.b.y] : [o.y], rr = rf(o); return xs.every((x) => Math.abs(x) + rr < hw - mr) && ys.every((y) => Math.abs(y) + rr < hh - mr); });
  ok(inside, "all furniture sits inside the lozenge bounds (clear of walls)");
  const midClear = obs.every((o) => Math.abs(cyf(o)) - rf(o) > 1.2);
  ok(midClear, "nothing crosses the midline into the opponent's half");
  const mouthClear = obs.every((o) => { const y = cyf(o), x = cxf(o), rr = rf(o); return !((hh - Math.abs(y)) < (rr + 1.4) && Math.abs(x) - rr < mouthHalf); });
  ok(mouthClear, "no prop sits in front of a goal mouth (the drain stays open)");

  // random tables: seeded determinism + the "random" head-to-head path + a 4-player random match
  const r1 = headToHead({ obstacles: "random", seed: 42 });
  const r2 = headToHead({ obstacles: "random", seed: 42 });
  ok(Array.isArray(r1.obstacles) && r1.obstacles.length > 0, "headToHead obstacles:'random' produces a table");
  ok(JSON.stringify(r1.obstacles) === JSON.stringify(r2.obstacles), "same seed → identical head-to-head table");
  const rm = randomMatch({ N: 6, seed: 7 });
  ok(rm.N === 6 && Array.isArray(rm.obstacles) && rm.obstacles.length > 0 && rm.seed === 7, "randomMatch: seeded 6-player table + surfaced seed");
  ok(JSON.stringify(randomMatch({ N: 6, seed: 7 }).obstacles) === JSON.stringify(rm.obstacles), "randomMatch deterministic by seed");

  if (fails) { console.log("presets.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("presets.mjs self-test PASSED — head-to-head: mirror helper, symmetric furniture, 2-player lozenge cfg, in-bounds.");
}
