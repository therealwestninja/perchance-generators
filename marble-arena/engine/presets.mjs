// marble-arena/engine/presets.mjs — ready-made match layouts. HEAD-TO-HEAD PINBALL (the owner's mode): 2 players only, the
// 2-player lozenge is a tall table with a DRAIN (goal) + flipper (paddle) at each short end; each player owns the half nearest
// them and the opponent is the mirrored upper half. Pinball furniture is placed in one half and MIRRORED across the midline so
// both players face an identical table. Pure (imports makeConfig); node-testable. See mines/pinball-elements.md.

import { makeConfig } from "./config.mjs";
import { makeObstacles } from "./procgen.mjs";

// mirror an obstacle list across the midline (y = 0) so the upper half matches the lower — symmetric, fair.
export function mirrorObstacles(obs) {
  const out = [];
  for (const o of obs || []) {
    out.push(o);
    const m = Object.assign({}, o);
    if (o.a && o.b) { m.a = { x: o.a.x, y: -o.a.y }; m.b = { x: o.b.x, y: -o.b.y }; }
    else { m.y = -o.y; }
    out.push(m);
  }
  return out;
}

// the default head-to-head furniture, authored in the LOWER half (seat 0, y < 0) then mirrored up to seat 1.
export function headToHeadObstacles(radius) {
  const R = radius || 11, hw = R * 0.62;   // lozenge half-width (matches geometry.mjs N===2)
  const lower = [
    { type: "bumper", x: 0, y: -R * 0.28, r: R * 0.09, kick: 8 },                 // center pop bumper
    { type: "bumper", x: -R * 0.26, y: -R * 0.42, r: R * 0.075, kick: 7 },
    { type: "bumper", x: R * 0.26, y: -R * 0.42, r: R * 0.075, kick: 7 },
    { type: "spinner", x: 0, y: -R * 0.58, r: R * 0.07, boost: 3 },                // spinner on the way down
    { type: "target", x: -R * 0.16, y: -R * 0.16, r: R * 0.05, drop: true },       // a small drop-target bank near the midline
    { type: "target", x: 0, y: -R * 0.16, r: R * 0.05, drop: true },
    { type: "target", x: R * 0.16, y: -R * 0.16, r: R * 0.05, drop: true },
    { type: "slingshot", a: { x: -hw * 0.62, y: -R * 0.78 }, b: { x: -hw * 0.22, y: -R * 0.66 }, kick: 9 }, // flipper-side slings
    { type: "slingshot", a: { x: hw * 0.62, y: -R * 0.78 }, b: { x: hw * 0.22, y: -R * 0.66 }, kick: 9 },
    { type: "post", x: -hw * 0.75, y: -R * 0.5, r: R * 0.045 },                    // guide posts
    { type: "post", x: hw * 0.75, y: -R * 0.5, r: R * 0.045 },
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
  const cfg = makeConfig(Object.assign({ N: 4, spin: 1, spinCurve: 0.8, restitutionCurve: 0.012, stopEps: 0.25, maxBallSpeed: 60 }, o, { obstacles: null }));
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
  // obstacles stay inside the lozenge bounds (|x| < hw, |y| < hh)
  const R = 11, hw = R * 0.62, hh = R;
  const inside = obs.every((o) => { const xs = o.a ? [o.a.x, o.b.x] : [o.x]; const ys = o.a ? [o.a.y, o.b.y] : [o.y]; return xs.every((x) => Math.abs(x) < hw) && ys.every((y) => Math.abs(y) < hh); });
  ok(inside, "all furniture sits inside the lozenge bounds");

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
