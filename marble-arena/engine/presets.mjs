// marble-arena/engine/presets.mjs — ready-made match layouts. HEAD-TO-HEAD PINBALL (the owner's mode): 2 players only, the
// 2-player lozenge is a tall table with a DRAIN (goal) + flipper (paddle) at each short end; each player owns the half nearest
// them and the opponent is the mirrored upper half. Pinball furniture is placed in one half and MIRRORED across the midline so
// both players face an identical table. Pure (imports makeConfig); node-testable. See mines/pinball-elements.md.

import { makeConfig, clampN, LOZENGE_WIDTH_FRAC } from "./config.mjs";
import { makeObstacles } from "./procgen.mjs";
import { symmetrize } from "./symmetry.mjs";

// Copy a LOWER-half obstacle list to the upper half so both players face the same table. `mode` picks the symmetry:
//   "mirror" (default) — reflect across y=0 (chirally-opposite halves; byte-identical to the original inline mirror).
//   "flip"             — rotate 180° about center (same-chirality halves; the only mode that carries a one-way GATE correctly).
// Directional props (gate.pass, saucer.ejectAngle) are transformed correctly per mode — see engine/symmetry.mjs.
export function mirrorObstacles(obs, mode) {
  return symmetrize(obs, mode || "mirror");
}

// the default head-to-head furniture, authored in the LOWER half (seat 0, y < 0) then mirrored up to seat 1.
// Left-right symmetric and SPACED so a marble fits between every pair of props (validated 0-overlap at lozengeWidthFrac
// 0.62/0.66, R=9/11): a back drop-target bank, a center pop bumper flanked by a saucer (L) + a tight magnet (R), two side
// pops, a spinner, and the lower funnel slings toward the flipper. All positions are fractions of R (table-width-independent),
// and nothing crosses the midline or sits in front of a goal mouth. (The old layout packed 13 props edge-to-edge with a huge
// R*0.17 magnet ring that swallowed its neighbours — fixed to a tight ring. Magnet REACH-TUNED (probe-measured, 2026-11-17):
// hit-count is driven by RADIUS not strength, so r R*0.082→R*0.060 + strength 70→40 drops the magnet from ~3x every other prop
// (703 field-ticks) to in-line (~260), a subtle save-assist not a black hole; slings/bumpers/bank balance + 0 clip/escape hold.)
export function headToHeadObstacles(radius, mode, opts) {
  const R = radius || 11;
  const op = opts || {};
  const lower = [
    // back 3-wide drop-target BANK (near the midline) → bankComplete combo
    { type: "target", x: -R * 0.172, y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    { type: "target", x: 0,          y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    { type: "target", x: R * 0.172,  y: -R * 0.21, r: R * 0.044, drop: true, bankId: "mid", points: 50 },
    // center pop bumper, with a feature on each side: saucer LEFT, a tight-ring magnet RIGHT
    { type: "bumper", x: 0, y: -R * 0.42, r: R * 0.082, kick: 8 },
    { type: "saucer", x: -R * 0.40, y: -R * 0.42, r: R * 0.059, holdMs: 650, ejectSpeed: 16, points: 200 },  // capture-and-eject
    { type: "magnet", x:  R * 0.40, y: -R * 0.42, r: R * 0.060, strength: 40 },                              // tight save-magnet (reach-tuned: it's a subtle flank assist, not a dominant attractor)
    // side pop bumpers
    { type: "bumper", x: -R * 0.236, y: -R * 0.61, r: R * 0.069, kick: 7 },
    { type: "bumper", x:  R * 0.236, y: -R * 0.61, r: R * 0.069, kick: 7 },
    // spinner on the way down to the flipper
    { type: "spinner", x: 0, y: -R * 0.745, r: R * 0.053, boost: 3 },
    // lower funnel slings (flipper-side) — angle a drained ball back toward the center drain / flipper
    { type: "slingshot", a: { x: -R * 0.455, y: -R * 0.90 }, b: { x: -R * 0.20, y: -R * 0.81 }, kick: 9 },
    { type: "slingshot", a: { x:  R * 0.455, y: -R * 0.90 }, b: { x:  R * 0.20, y: -R * 0.81 }, kick: 9 },
  ];
  // opt-in one-way ESCAPE-VALVE GATES in the flank corners (sweep-reworked). pass=-1: a ball can LEAVE the dead wall-corner
  // freely, but the gate deflects it back toward play if it tries to enter — so the corner never POCKETS a ball (the original
  // pass=+1 did the opposite and trapped balls at the wall: rim-hug 76%, banks halved). As escape valves they beat NO gates
  // (rim 52 vs 55, banks 38 vs 23, center 3.6 vs 3.0). symmetry.mjs carries the pass side correctly into the upper half per mode.
  if (op.gates) lower.push(
    { type: "gate", a: { x: -R * 0.56, y: -R * 0.70 }, b: { x: -R * 0.44, y: -R * 0.80 }, pass: -1 },
    { type: "gate", a: { x:  R * 0.44, y: -R * 0.80 }, b: { x:  R * 0.56, y: -R * 0.70 }, pass: -1 },
  );
  return mirrorObstacles(lower, mode);
}

// a full head-to-head config. 2 players, paddle "flippers" + stun, mirrored pinball furniture.
export function headToHead(over) {
  const o = over || {};
  const R = o.radius || 11;
  const cfg = makeConfig(Object.assign({
    N: 2, radius: R, startStock: 6, paddle: true, paddleStun: true, timerMs: 180000,
    k_friction: 0.9,          // a touch slippier than default so the ball keeps pinging off the furniture
    // CENTER GEOMETRY (sweep-driven, tools/sweep.mjs → tilt): each player's half is a pinball table tilted downhill to its own
    // goal, the two halves meeting at a center ridge (the apex) — the owner's "2 tables folded into a tent" design. This is the
    // honest dome: a persistent faceted downhill so nothing stalls in open space, drained to the GOAL MOUTH (not a wall corner).
    // tiltOuterFlatFrac 0.6 flattens the outer third into a parkable bay so balls settle + are defended near the goals instead of
    // creeping into the mouth. vs the old flatbay: +18% captures, stall 6.9%→1.6%, rim-death 95%→27%, livelier (p50 1.28→1.65),
    // stuckU 0. (Override domeProfile:"flatbay" to revert.) FFA keeps flatbay+gutter — tilt loses the 4P pyramid to static defenders.
    domeProfile: "tilt", tiltOuterFlatFrac: 0.6,
    // physics pass: a real pinball table wants english off the furniture, a touch of energy loss on hard hits, and balls that
    // actually park for re-flick. All moderate + overridable; the base FFA game stays on the plain billiard model.
    spin: 1, spinCurve: 0.8, restitutionCurve: 0.012, stopEps: 0.25, maxBallSpeed: 60,
    nudge: true,              // the table can be nudged to save a drain (over-nudge TILTS your defense)
    unstickMs: 1600,          // reactive anti-stuck: a ball loitering >1.6s is nudged toward the nearest open goal (sweep-proven)
  }, o));
  // obstacles: an explicit list, the hand-authored symmetric default, or "random" for a seeded procedural table.
  // symmetry: "flip" (DEFAULT, 180° rotation) | "mirror" — both fair + deterministic. Flip is the default because it plays livelier
  // on this furniture (probe, governed hard ×4 seeds: banks +54% 30→46, captures +15%, center 3.0%→4.6%, invariants hold); flip
  // gives same-chirality halves + carries one-way gates correctly. Pass symmetry:"mirror" for the chirally-opposite (byte-identical) table.
  const mode = o.symmetry === "mirror" ? "mirror" : "flip";
  if (o.obstacles === "random") cfg.obstacles = makeObstacles(cfg, { seed: o.seed, total: o.obstacleCount, symmetry: mode });
  else cfg.obstacles = (o.obstacles != null) ? o.obstacles : headToHeadObstacles(R, mode, { gates: !!o.gates });
  cfg.symmetry = mode;
  return cfg;
}

// TIME-MIRROR demo (a rotate-45 of the optical time-reflection effect; see ../../../bc-mod/temporal-boundary-sim). A head-to-head
// tent table whose headline furniture is TIME-MIRRORS: a NEUTRAL one at centre both players can bank off, and one OWNED by each
// seat mid-field — reflect an incoming marble off YOUR mirror and it RETRACES its arrival path (not a normal bounce), recoloured to
// you, faster/slower by speedShift. With trackLastToucher on, if that reflected marble then scores, YOU get the credit (capture.by).
export function timeMirrorDemo(over) {
  const o = over || {};
  const R = o.radius || 11;
  const cfg = headToHead(Object.assign({ radius: R }, o, { obstacles: [], gates: false }));  // reuse the tent/paddle base
  const y = R * 0.42;
  cfg.obstacles = [
    { type: "timemirror", x: 0, y: 0, r: 1.1 },                                  // NEUTRAL central mirror (no owner → bounces, claims nothing)
    { type: "timemirror", x: 0, y: -y, r: 0.9, owner: 0, speedShift: 1.15 },     // seat 0's mirror — a blue-shifted retro-reflector
    { type: "timemirror", x: 0, y: y, r: 0.9, owner: 1, speedShift: 1.15 },      // seat 1's mirror
    { type: "bumper", x: -R * 0.34, y: 0, r: 0.8 }, { type: "bumper", x: R * 0.34, y: 0, r: 0.8 },  // a little liveliness
  ];
  cfg.trackLastToucher = true;    // the ownership ledger: capture events carry `by` = who last propelled the marble
  return cfg;
}

// Arena SCALE for a player count (sweep-proven, tools/sweep.mjs → scale): a fixed radius makes the per-seat goal MOUTH shrink
// as N grows (mouth = goalWidthFrac · 2R · sin(π/N)), so past ~6 players the mouths get too small to score — captures drop to
// ZERO at N=8 on R=10. Scale the radius to hold a playable mouth (~5.2 wide), and scale flick power + the speed clamp with it so
// a bigger table still plays lively (fixed flick power in a big arena = balls fall short + loiter). N≤~5 keeps the base R=10.
// Returns overrides to merge into a config. Perf holds (24P ≈ 0.9ms/headless-frame — plenty of client headroom).
export function arenaScale(N, over) {
  const o = over || {};
  const gwf = o.goalWidthFrac == null ? 0.46 : o.goalWidthFrac;
  const R = Math.max(o.radius || 10, 5.2 / (2 * gwf * Math.sin(Math.PI / Math.max(2, N))));
  const f = R / 10;
  // Everything speed-like scales with the arena so a bigger table plays the same. maxFlickPower + maxBallSpeed already did; the CHARGE
  // must too, or it breaks in big arenas: a FIXED paddleStunSpeed(30) falls below the scaled flick (a NORMAL shot then stuns — the
  // "earned charge" invariant inverts), and the charge's margin over the threshold drifts. Scaling BOTH the threshold and the charge
  // bonus by f keeps launch(38f) vs threshold(30f) proportional → the charged stun stays a ~0.65–0.70·R earned shot at EVERY size,
  // a normal shot never stuns, and friction (absolute) decays a proportionally-faster ball over a proportionally-longer arena the same
  // (SWEEP 12 `chargefx`). f=1 at small N (R=10) → the DEFAULTS (30 / 12) → byte-identical. (Base values mirror config DEFAULTS.)
  return { radius: R, maxFlickPower: 26 * f, maxBallSpeed: 60 * f, paddleStunSpeed: 30 * f, chargeBonusPower: 12 * f };
}

// A match on ANY supported N with a SEEDED random-but-fair table (the replayability ask: the end user can't edit layouts,
// but each match gets a fresh symmetric, in-zone, non-overlapping furniture set from a seed). Pass `seed` for a reproducible
// table (same seed → same table); omit it for a time-based one. Works for 2 (mirror) and 4/6/8 (N-fold rotation).
export function randomMatch(over) {
  const o = over || {};
  const seed = (o.seed == null ? ((Date.now() >>> 0) ^ 0x9e3779b9) : o.seed) | 0;
  // a random table is pinball-flavoured too → the same moderate physics profile (overridable), default off only for plain FFA.
  // FLAT CENTER BAY for every N (sweep-proven): the paraboloid dome crushes FFA too — random 4P under paraboloid loiters at
  // p50≈0.1 with 19 unrecovered-stuck + only 15 captures; flatbay f=0.6 → p50 1.2, 0 unrecovered, 51 captures (3.4×). The
  // "dome feeds the ring of goals" theory was wrong (FFA goals are on all sides, so the dome just slowed play to a crawl).
  // auto-scale the arena + flick power to the player count so the per-seat goal mouth stays playable (captures flow at 2..24).
  const scale = arenaScale(clampN(o.N == null ? 4 : o.N), o);
  // FFA anti-stall = a RIM GUTTER (proactive: near-pinned rim balls slide to the nearest open goal at a capped speed) + the
  // unstick BACKSTOP (reactive: anything still in limbo after 1.6s). Sweep-proven best balance (stalls ~0, captures UP, 0 stuck).
  const cfg = makeConfig(Object.assign({ N: 4, spin: 1, spinCurve: 0.8, restitutionCurve: 0.012, stopEps: 0.25, nudge: true, domeProfile: "flatbay", domeFlatFrac: 0.6, unstickMs: 1600, gutterSpeed: 5 }, scale, o, { obstacles: null }));
  const mode = o.symmetry === "flip" ? "flip" : "mirror";   // N=2 only (N-gon always uses N-fold rotation)
  cfg.obstacles = makeObstacles(cfg, { seed, total: o.obstacleCount, kinds: o.kinds, minSepFrac: o.minSepFrac, symmetry: mode });
  cfg.seed = seed;   // surface the chosen seed so a host can broadcast it for netplay determinism
  cfg.symmetry = mode;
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
  // one reusable layout gate, run over EVERY variant (mirror / flip / gates) so no mode can crowd unnoticed.
  const checkLayout = (list, tag) => {
    let noOverlap = true; for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (clearance(list[i], list[j]) < GAP) noOverlap = false;
    ok(noOverlap, tag + ": no two props overlap (a marble fits through every gap)");
    ok(list.every((o) => { const xs = seg(o) ? [o.a.x, o.b.x] : [o.x], ys = seg(o) ? [o.a.y, o.b.y] : [o.y], rr = rf(o); return xs.every((x) => Math.abs(x) + rr < hw - mr) && ys.every((y) => Math.abs(y) + rr < hh - mr); }), tag + ": inside the lozenge bounds (clear of walls)");
    ok(list.every((o) => Math.abs(cyf(o)) - rf(o) > 1.2), tag + ": nothing crosses the midline");
    ok(list.every((o) => { const y = cyf(o), x = cxf(o), rr = rf(o); return !((hh - Math.abs(y)) < (rr + 1.4) && Math.abs(x) - rr < mouthHalf); }), tag + ": no prop in front of a goal mouth");
  };
  checkLayout(obs, "mirror");
  checkLayout(headToHeadObstacles(11, "flip"), "flip");
  checkLayout(headToHeadObstacles(11, "mirror", { gates: true }), "mirror+gates");
  checkLayout(headToHeadObstacles(11, "flip", { gates: true }), "flip+gates");

  // flip symmetry: same prop count, cfg tags the mode, and a flip half is NOT the same as a mirror half for an off-axis prop
  const flipObs = headToHeadObstacles(11, "flip");
  ok(flipObs.length === obs.length, "flip produces the same number of props as mirror");
  ok(headToHead({ symmetry: "flip" }).symmetry === "flip" && headToHead().symmetry === "flip" && headToHead({ symmetry: "mirror" }).symmetry === "mirror", "headToHead DEFAULTS to flip, honors explicit mirror");
  // the saucer is at x=-R*0.40 in the lower half → mirror keeps it at x<0 up top, flip sends it to x>0 up top (genuinely different)
  const upMirrorSaucer = obs.find((o) => o.type === "saucer" && (o.y > 0));
  const upFlipSaucer = flipObs.find((o) => o.type === "saucer" && (o.y > 0));
  ok(upMirrorSaucer.x < 0 && upFlipSaucer.x > 0, "flip ≠ mirror: the upper-half saucer lands on the opposite side");
  // gates opt-in: present only when asked, carry a pass side, and the copied gate exists
  const withGates = headToHeadObstacles(11, "flip", { gates: true });
  ok(withGates.filter((o) => o.type === "gate").length === 4 && obs.filter((o) => o.type === "gate").length === 0, "gates are opt-in (4 when asked, 0 by default)");

  // random tables: seeded determinism + the "random" head-to-head path + a 4-player random match + the flip variant
  const rf1 = headToHead({ obstacles: "random", seed: 5, symmetry: "flip" });
  ok(Array.isArray(rf1.obstacles) && rf1.obstacles.length > 0 && rf1.symmetry === "flip", "random head-to-head honors symmetry:'flip'");
  ok(JSON.stringify(headToHead({ obstacles: "random", seed: 5, symmetry: "mirror" }).obstacles) !== JSON.stringify(rf1.obstacles), "a flip random table differs from the mirror one at the same seed");
  const r1 = headToHead({ obstacles: "random", seed: 42 });
  const r2 = headToHead({ obstacles: "random", seed: 42 });
  ok(Array.isArray(r1.obstacles) && r1.obstacles.length > 0, "headToHead obstacles:'random' produces a table");
  ok(JSON.stringify(r1.obstacles) === JSON.stringify(r2.obstacles), "same seed → identical head-to-head table");
  // arenaScale: holds a playable goal mouth as N grows (small N keeps R=10; flick power scales with R)
  ok(arenaScale(4).radius === 10 && arenaScale(2).radius === 10 && arenaScale(5).radius === 10, "arenaScale keeps R=10 for small N");
  const a8 = arenaScale(8); ok(a8.radius > 13 && a8.radius < 16 && a8.maxFlickPower > 26 && a8.maxBallSpeed > 60, "arenaScale grows R + flick power + speed clamp at N=8");
  ok(arenaScale(24).radius > 40 && arenaScale(24).radius > arenaScale(12).radius, "arenaScale keeps scaling up to 24 players");
  ok(arenaScale(8, { radius: 30 }).radius === 30, "arenaScale respects an explicit radius floor");
  // CHARGE scales with the arena: the stun threshold + charge bonus scale by f too, so a NORMAL flick never clears the threshold at any
  // size (only a charge does) and the charge keeps its margin. f=1 at small N → the DEFAULTS (30/12) exactly → byte-identical.
  ok(arenaScale(2).paddleStunSpeed === 30 && arenaScale(2).chargeBonusPower === 12, "arenaScale: small-N charge values = DEFAULTS (byte-identical)");
  { const a = arenaScale(8); ok(a.paddleStunSpeed > a.maxFlickPower && a.paddleStunSpeed > 30 && a.chargeBonusPower > 12, "arenaScale N=8: stun threshold scales ABOVE the scaled flick (a normal shot can't stun) + charge bonus grows"); }
  { const a = arenaScale(12), charged = a.maxFlickPower + a.chargeBonusPower; ok(charged > a.paddleStunSpeed * 1.2, "arenaScale N=12: a CHARGED shot keeps its proportional margin over the scaled threshold"); }
  // randomMatch auto-scales: an 8-player table is bigger than a 4-player one
  ok(randomMatch({ N: 8, seed: 1 }).radius > randomMatch({ N: 4, seed: 1 }).radius, "randomMatch auto-scales radius with N");
  const rm = randomMatch({ N: 6, seed: 7 });
  ok(rm.N === 6 && Array.isArray(rm.obstacles) && rm.obstacles.length > 0 && rm.seed === 7, "randomMatch: seeded 6-player table + surfaced seed");
  ok(JSON.stringify(randomMatch({ N: 6, seed: 7 }).obstacles) === JSON.stringify(rm.obstacles), "randomMatch deterministic by seed");

  if (fails) { console.log("presets.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("presets.mjs self-test PASSED — head-to-head: mirror helper, symmetric furniture, 2-player lozenge cfg, in-bounds.");
}
