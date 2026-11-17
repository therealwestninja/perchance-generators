// marble-arena/tools/sweep.mjs — FULL-SCOPE table sweep. Drives the sim across a matrix of center-geometries, layouts,
// symmetry modes and gate options, measures with engine/probe.mjs, and prints comparison tables + a stuck-stress test.
//   node tools/sweep.mjs            (all sweeps)
//   node tools/sweep.mjs geometry   (just the center-geometry sweep)  |  layout  |  stuck
// This is a DEV TOOL (not bundled). The key question it answers: is the center DOME starving center play, and does a flatter
// center geometry warm the center WITHOUT breaking the capture flow (balls must still reach the rim goals to score)?

import { makeSim } from "../engine/sim.mjs";
import { makeConfig } from "../engine/config.mjs";
import { headToHead, randomMatch, arenaScale } from "../engine/presets.mjs";
import { makeObstacles } from "../engine/procgen.mjs";
import { makeProbe } from "../engine/probe.mjs";
import { makeBots, makeBot } from "../engine/bots.mjs";
import { resolveDifficulty } from "../engine/difficulty.mjs";

const DOME = { domeProfile: "flatbay", domeFlatFrac: 0.6 };   // the flatbay geometry every playable mode now uses

const FRAMES = 10000;

// drive a match: every seat flicks an available marble toward the opposite goal with spread (realistic attack); probe each tick.
function runMatch(cfg, frames = FRAMES, seed = 7) {
  const sim = makeSim(cfg, { seed });
  const probe = makeProbe(sim.arena, sim.cfg);
  const N = sim.arena.N;
  for (let f = 0; f < frames; f++) {
    for (let seat = 0; seat < N; seat++) {
      if (sim.isClosed && sim.isClosed(seat)) continue;
      if (!sim.canFlick(seat)) continue;
      const mine = sim.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled)));
      if (!mine.length) continue;
      const m = mine[(f * 7 + seat) % mine.length];
      const tgt = sim.arena.seats[(seat + 1) % N].goalCenter;
      let dx = tgt.x - m.x, dy = tgt.y - m.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
      const spread = ((f * 2654435761) % 1000 / 1000 - 0.5) * 1.3, ca = Math.cos(spread), sa = Math.sin(spread);
      const power = 17 + ((f * 40503) % 1000 / 1000) * 9;
      sim.flick(seat, m.id, (dx * ca - dy * sa) * power, (dx * sa + dy * ca) * power);
    }
    probe.observe(sim.marbles, sim.step(16.7), 16.7);
  }
  return metrics(probe.report());
}

// pull the comparison fields out of a probe report (shared by the scripted-attack and bot-driven match runners)
function metrics(r) {
  const mag = r.props.filter((p) => p.type === "magnet").reduce((a, p) => a + p.count, 0);
  const sling = r.props.filter((p) => p.type === "slingshot").reduce((a, p) => a + p.count, 0);
  return {
    center: r.occupancy.centerPct, rim: r.occupancy.rimPct, ccells: r.occupancy.centerCellsSeen + "/" + r.occupancy.centerCells,
    p50: r.speed.p50, p90: r.speed.p90, captures: r.hits.capture || 0, bank: r.hits.bankComplete || 0,
    clips: r.health.clipEvents, escaped: r.health.oobEscaped, stuckUn: r.health.stuckUnrecovered, stuckEp: r.health.stuckEpisodes,
    mag, sling, flags: r.flags.length,
    stallPlt: r.stall ? +(r.stall.perLiveTick * 100).toFixed(2) : 0,   // % of live-marble-ticks spent stalled (slow+unsettled)
    stallRim: r.stall ? +r.stall.rimPct.toFixed(1) : 0,                // of those stalls, what % are pinned on the rim (r>0.72R)
  };
}

// drive a match with REAL bots on every seat — they ATTACK (flick) and DEFEND (steer paddles / work flippers). This is the
// honest FFA read the scripted runMatch cannot give: runMatch parks every paddle dead-center (exactly where a tilt facet aims),
// so tilt is always maximally blocked. A moving goalie can only cover one spot → an undefended angle actually scores. Runs until
// a winner or `frames`, and reports who won + how many frames it took (ftw) alongside the usual occupancy/stall/capture metrics.
function runBotMatch(cfg, frames = FRAMES, seed = 7, botOpts = null) {
  const sim = makeSim(cfg, { seed });
  const ai = makeBots(sim, Object.assign({ seed, skill: 0.78 }, botOpts));   // botOpts.difficulty overrides the default skill
  const probe = makeProbe(sim.arena, sim.cfg);
  let f = 0;
  for (; f < frames && sim.winner == null; f++) {
    ai.tick(sim);
    probe.observe(sim.marbles, sim.step(16.7), 16.7);
  }
  const rep = probe.report();
  return Object.assign(metrics(rep), { winner: sim.winner == null ? "—" : "s" + sim.winner, ftw: f, hits: rep.hits });
}

const f2 = (n, w = 6) => (typeof n === "number" ? n.toFixed(2) : String(n)).padStart(w);
const s = (v, w) => String(v).padStart(w);
function table(rows, cols) {
  console.log(cols.map((c) => String(c.h).padStart(c.w)).join("  "));
  console.log(cols.map((c) => "-".repeat(c.w)).join("  "));
  for (const row of rows) console.log(cols.map((c) => String(typeof row[c.k] === "number" && !c.int ? row[c.k].toFixed(c.d == null ? 2 : c.d) : row[c.k]).padStart(c.w)).join("  "));
}
const COLS = [
  { h: "variant", k: "name", w: 26 }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 },
  { h: "ctrCells", k: "ccells", w: 9, int: true }, { h: "spd p50", k: "p50", w: 7 }, { h: "caps", k: "captures", w: 5, int: true },
  { h: "banks", k: "bank", w: 5, int: true }, { h: "mag", k: "mag", w: 5, int: true }, { h: "sling", k: "sling", w: 5, int: true },
  { h: "clip", k: "clips", w: 4, int: true }, { h: "esc", k: "escaped", w: 4, int: true }, { h: "stuckU", k: "stuckUn", w: 6, int: true },
];

const which = process.argv[2] || "all";

// ── SWEEP 1: CENTER GEOMETRY (the main hypothesis) — head-to-head flippers, vary the dome ──
if (which === "all" || which === "geometry") {
  console.log("\n### CENTER-GEOMETRY SWEEP — head-to-head + flippers, " + FRAMES + " frames ###");
  console.log("(hypothesis: the paraboloid dome starves the center; a flatter / flatbay center warms it — but captures must hold)\n");
  const variants = [
    ["paraboloid k=2.2 (CURRENT)", { k_dome: 2.2 }],
    ["paraboloid k=1.2", { k_dome: 1.2 }],
    ["paraboloid k=0.6", { k_dome: 0.6 }],
    ["flat floor k=0", { k_dome: 0 }],
    ["flatbay f=0.35 k=2.2", { domeProfile: "flatbay", domeFlatFrac: 0.35 }],
    ["flatbay f=0.50 k=2.2", { domeProfile: "flatbay", domeFlatFrac: 0.50 }],
    ["flatbay f=0.50 k=1.5", { domeProfile: "flatbay", domeFlatFrac: 0.50, k_dome: 1.5 }],
    ["flatbay f=0.65 k=2.2", { domeProfile: "flatbay", domeFlatFrac: 0.65 }],
  ];
  const rows = variants.map(([name, over]) => Object.assign({ name }, runMatch(headToHead(Object.assign({ flippers: true }, over)))));
  table(rows, COLS);
}

// ── SWEEP 2: LAYOUT × SYMMETRY × GATES (at the current geometry) ──
if (which === "all" || which === "layout") {
  console.log("\n### LAYOUT × SYMMETRY × GATES SWEEP — " + FRAMES + " frames (default dome) ###\n");
  const variants = [
    ["authored mirror", headToHead({ flippers: true })],
    ["authored flip", headToHead({ flippers: true, symmetry: "flip" })],
    ["authored mirror +gates", headToHead({ flippers: true, gates: true })],
    ["authored flip +gates", headToHead({ flippers: true, symmetry: "flip", gates: true })],
    ["random 2P mirror", randomMatch({ N: 2, seed: 1234, paddle: true })],
    ["random 2P flip", randomMatch({ N: 2, seed: 1234, paddle: true, symmetry: "flip" })],
    ["random 4P", randomMatch({ N: 4, seed: 1234, paddle: true })],
    ["random 6P", randomMatch({ N: 6, seed: 1234, paddle: true })],
  ];
  const rows = variants.map(([name, cfg]) => Object.assign({ name }, runMatch(cfg)));
  table(rows, COLS);
}

// ── SWEEP 3: STUCK STRESS / UNSTUCK — seed marbles at hard spots, measure recovery under each geometry ──
if (which === "all" || which === "stuck") {
  console.log("\n### STUCK-STRESS / UNSTUCK — marbles seeded at hard spots, 600 frames, does the geometry free them? ###\n");
  const geoms = [
    ["paraboloid k=2.2 (CURRENT)", { k_dome: 2.2 }],
    ["flat floor k=0", { k_dome: 0 }],
    ["flatbay f=0.50 k=2.2", { domeProfile: "flatbay", domeFlatFrac: 0.50 }],
  ];
  const srows = [];
  for (const [name, over] of geoms) {
    const cfg = headToHead(Object.assign({ flippers: true, gates: true }, over));
    const sim = makeSim(cfg, { seed: 3 });
    const R = cfg.radius, hw = R * cfg.lozengeWidthFrac, hh = R;
    // hard spots: 4 corners, dead center, mid-flank (near a gate)
    const spots = [[hw * 0.97, hh * 0.97], [-hw * 0.97, -hh * 0.97], [hw * 0.97, -hh * 0.97], [0, 0], [-hw * 0.52, -hh * 0.72], [hw * 0.52, hh * 0.72]];
    const ids = [];
    for (let i = 0; i < spots.length && i < sim.marbles.length; i++) { const m = sim.marbles[i]; m.state = 1; m.settled = false; m.x = spots[i][0]; m.y = spots[i][1]; m.vx = 0.05; m.vy = 0.05; ids.push(m.id); }
    let freed = 0; const start = ids.map((id) => { const m = sim.byId(id); return { id, x0: m.x, y0: m.y }; });
    for (let f = 0; f < 600; f++) sim.step(16.7);
    for (const st of start) { const m = sim.byId(st.id); const moved = Math.hypot(m.x - st.x0, m.y - st.y0); const okFree = m.settled || m.state !== 1 || moved > 1.0; if (okFree) freed++; }
    srows.push({ name, seeded: start.length, freed, stuck: start.length - freed });
  }
  table(srows, [{ h: "geometry", k: "name", w: 26 }, { h: "seeded", k: "seeded", w: 7, int: true }, { h: "freed/settled", k: "freed", w: 13, int: true }, { h: "still stuck", k: "stuck", w: 11, int: true }]);
  console.log("\n(freed = settled, captured, or moved >1 unit from its hard spot within 10s)");
}

// ── SWEEP 4: GAME MODES — the other playable modes (FFA local, dual-goal, closed-seat, pinball-paddle) under the flatbay dome ──
if (which === "all" || which === "modes") {
  console.log("\n### GAME-MODE SWEEP — " + FRAMES + " frames, flatbay dome ###\n");
  const base = { startStock: 7, timerMs: 180000, paddle: true, paddleStun: true };
  const ffa = (N, extra) => makeConfig(Object.assign({ N }, base, extra, DOME, arenaScale(N)));   // the real game-mode config (scaled)
  const variants = [
    ["FFA local 4P (vs bots)", ffa(4)],
    ["FFA local 6P", ffa(6)],
    ["FFA local 8P", ffa(8)],
    ["dual-goal (groups 0101)", ffa(4, { seatGroups: [0, 1, 0, 1] })],
    ["closed-seat (1 of 4 walled)", ffa(4, { closedSeats: [1] })],
    ["pinball paddle (no flippers)", headToHead()],
    ["pinball flippers", headToHead({ flippers: true })],
    ["random 4P + obstacles", (() => { const c = ffa(4); c.obstacles = makeObstacles(c, { seed: 55 }); return c; })()],
  ];
  const rows = variants.map(([name, cfg]) => Object.assign({ name }, runMatch(cfg)));
  table(rows, COLS);
}

// ── SWEEP 6: TILT FIELD — the faceted pyramid/tent vs the shipped flatbay(+gutter+unstick). The owner's design: each player's
//    wedge tilts downhill to its OWN goal, apex at center (2P tent → 4P pyramid → N cone). Question: does the persistent
//    faceted downhill kill open-space + rim stalls on its OWN (no reactive band-aids) while HOLDING captures? ──
if (which === "all" || which === "tilt") {
  console.log("\n### TILT-FIELD SWEEP — faceted pyramid vs the shipped flatbay, " + FRAMES + " frames ###");
  console.log("(stallP = % of live-ball-ticks stalled; stallRim = % of those stalls pinned on the rim. lower stall = better; caps must HOLD)\n");
  const TCOLS = [
    { h: "variant", k: "name", w: 30 }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 }, { h: "spd p50", k: "p50", w: 7 },
    { h: "caps", k: "captures", w: 5, int: true }, { h: "stallP", k: "stallPlt", w: 7 }, { h: "stallRim", k: "stallRim", w: 8 },
    { h: "clip", k: "clips", w: 4, int: true }, { h: "esc", k: "escaped", w: 4, int: true }, { h: "stuckU", k: "stuckUn", w: 6, int: true },
  ];
  // head-to-head (2P tent): shipped flatbay+unstick vs pure tilt vs tilt+gutter backstop
  console.log("-- head-to-head 2P (flippers) --");
  const h2h = [
    ["flatbay f=0.6 +unstick (SHIPPED)", headToHead({ flippers: true })],
    ["tilt k=2.2 (pure geometry)",       headToHead({ flippers: true, domeProfile: "tilt", k_dome: 2.2, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 })],
    ["tilt k=1.4 (gentler slope)",       headToHead({ flippers: true, domeProfile: "tilt", k_dome: 1.4, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 })],
    ["tilt k=3.2 (steeper slope)",       headToHead({ flippers: true, domeProfile: "tilt", k_dome: 3.2, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 })],
  ];
  table(h2h.map(([name, cfg]) => Object.assign({ name }, runMatch(cfg))), TCOLS);

  // the center-TENT hybrid (tiltOuterFlatFrac) + the tilt-WITH-backstops, head-to-head — the two ways to rescue pure tilt
  console.log("\n-- head-to-head 2P: rescue variants (center-tent hybrid, tilt + reactive backstops) --");
  const h2h2 = [
    ["flatbay f=0.6 +unstick (SHIPPED)", headToHead({ flippers: true })],
    ["tilt center-tent of=0.6",          headToHead({ flippers: true, domeProfile: "tilt", k_dome: 2.2, tiltOuterFlatFrac: 0.6, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 })],
    ["tilt center-tent of=0.6 +stopEps1",headToHead({ flippers: true, domeProfile: "tilt", k_dome: 2.2, tiltOuterFlatFrac: 0.6, unstickMs: 0, gutterSpeed: 0, stopEps: 1.0 })],
    ["tilt k=2.2 +gutter+unstick",       headToHead({ flippers: true, domeProfile: "tilt", k_dome: 2.2, unstickMs: 1600, gutterSpeed: 5, stopEps: 0.3 })],
  ];
  table(h2h2.map(([name, cfg]) => Object.assign({ name }, runMatch(cfg))), TCOLS);

  // FFA scaling: shipped flatbay+gutter+unstick vs pure tilt vs center-tent vs tilt+backstops, across the player-count range
  console.log("\n-- FFA / scaling: shipped flatbay+gut  vs  pure tilt  vs  center-tent  vs  tilt+backstops --");
  const rows = [];
  const mk = (N, over) => { const c = randomMatch({ N, seed: 1234, paddle: true }); return Object.assign(c, over); };
  for (const N of [4, 8, 16, 24]) {
    rows.push(Object.assign({ name: "N=" + N + " flatbay+gut (SHIPPED)" }, runMatch(mk(N, {}))));
    rows.push(Object.assign({ name: "N=" + N + " tilt pure" }, runMatch(mk(N, { domeProfile: "tilt", k_dome: 2.2, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 }))));
    rows.push(Object.assign({ name: "N=" + N + " tilt center-tent of.6" }, runMatch(mk(N, { domeProfile: "tilt", k_dome: 2.2, tiltOuterFlatFrac: 0.6, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 }))));
    rows.push(Object.assign({ name: "N=" + N + " tilt +gut+unstick" }, runMatch(mk(N, { domeProfile: "tilt", k_dome: 2.2, unstickMs: 1600, gutterSpeed: 5, stopEps: 0.3 }))));
  }
  table(rows, TCOLS);
}

// ── SWEEP 7: TILT UNDER *MOVING* DEFENSE — the deferred FFA revisit. SWEEP 6 judged tilt against STATIC goalies (runMatch parks
//    every paddle dead-center, right where a tilt facet aims → tilt always maximally blocked, piles up, stalls). This drives real
//    bots that ATTACK and DEFEND (steer the paddle to intercept). The hypothesis: a moving goalie can't be everywhere, so tilt's
//    constant toward-the-mouth pressure CONVERTS where the static sweep said it dies. Read caps↑, stall↓, and that it TERMINATES. ──
if (which === "all" || which === "botdef") {
  console.log("\n### TILT UNDER MOVING DEFENSE — all-bot FFA (bots attack AND steer their goalies), up to " + FRAMES + " frames ###");
  console.log("(vs SWEEP 6's static goalies. ftw = frames-to-winner (" + FRAMES + " = hit the cap, no winner). caps must stay healthy, stall must fall)\n");
  const BCOLS = [
    { h: "variant", k: "name", w: 30 }, { h: "winner", k: "winner", w: 7 }, { h: "ftw", k: "ftw", w: 6, int: true },
    { h: "caps", k: "captures", w: 5, int: true }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 },
    { h: "spd p50", k: "p50", w: 7 }, { h: "stallP", k: "stallPlt", w: 7 }, { h: "stallRim", k: "stallRim", w: 8 }, { h: "stuckU", k: "stuckUn", w: 6, int: true },
  ];
  const mk = (N, over) => { const c = randomMatch({ N, seed: 1234, paddle: true, timerMs: 180000 }); return Object.assign(c, over); };
  const rows = [];
  for (const N of [4, 6, 8]) {
    rows.push(Object.assign({ name: "N=" + N + " flatbay+gut (SHIPPED)" }, runBotMatch(mk(N, {}))));
    rows.push(Object.assign({ name: "N=" + N + " tilt pure" }, runBotMatch(mk(N, { domeProfile: "tilt", k_dome: 2.2, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 }))));
    rows.push(Object.assign({ name: "N=" + N + " tilt center-tent of.6" }, runBotMatch(mk(N, { domeProfile: "tilt", k_dome: 2.2, tiltOuterFlatFrac: 0.6, unstickMs: 0, gutterSpeed: 0, stopEps: 0.3 }))));
  }
  table(rows, BCOLS);
  console.log("\n(if tilt-pure now terminates with healthy caps + low stall, the FFA pyramid HOLDS vs real defense — the static sweep was the pessimist)");
}

// ── SWEEP 8: DIFFICULTY TELEMETRY — run the heat-map probe over HOMOGENEOUS all-bot matches at each tier (easy/normal/hard/ace).
//    Not a strength test (all seats same tier) — a FIELD-CHARACTER read: how bot skill reshapes WHERE balls live, how FAST, how
//    much they STALL, and the match PACE. This is diag.html's heat-map harness, headless + quantified, averaged over seeds. ──
if (which === "all" || which === "difficulty") {
  console.log("\n### DIFFICULTY TELEMETRY — homogeneous all-bot matches per tier, probe heat-map read (avg of 3 seeds) ###");
  console.log("(all seats = same tier; reads the FIELD each tier produces, not who wins. caps=pace, ftw=frames-to-winner, center/rim=where balls live, stallP=% ticks stalled)\n");
  const DCOLS = [
    { h: "config / tier", k: "name", w: 20 }, { h: "caps", k: "captures", w: 6 }, { h: "ftw", k: "ftw", w: 6 }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 },
    { h: "spd p50", k: "p50", w: 7 }, { h: "spd p90", k: "p90", w: 7 }, { h: "stallP", k: "stallPlt", w: 7 }, { h: "stallRim", k: "stallRim", w: 8 }, { h: "stuckU", k: "stuckUn", w: 6, int: true },
  ];
  const SEEDS = [7, 23, 101];
  const KEYS = ["captures", "ftw", "center", "rim", "p50", "p90", "stallPlt", "stallRim", "stuckUn"];
  const avg = (cfgFn, tier) => {
    const acc = {}; for (const k of KEYS) acc[k] = 0;
    for (const sd of SEEDS) { const r = runBotMatch(cfgFn(), FRAMES, sd, { difficulty: tier }); for (const k of KEYS) acc[k] += (+r[k] || 0); }
    for (const k of KEYS) acc[k] /= SEEDS.length;
    return acc;
  };
  const configs = [
    ["PADDLE 2P", () => headToHead({ paddleStun: true, nudge: true })],
    ["FLIPPER 2P", () => headToHead({ flippers: true, nudge: true })],
    ["FFA 4P", () => randomMatch({ N: 4, seed: 1234, paddle: true, paddleStun: true, nudge: true })],
  ];
  const rows = [];
  for (const [cname, cfgFn] of configs) {
    for (const tier of ["easy", "normal", "hard", "ace"]) rows.push(Object.assign({ name: cname + " " + tier }, avg(cfgFn, tier)));
    rows.push({ name: "", captures: "", ftw: "", center: "", rim: "", p50: "", p90: "", stallPlt: "", stallRim: "", stuckUn: "" });
  }
  table(rows, DCOLS);
  console.log("\n(center/rim/stall are per-tick RATES — length-independent. caps is a COUNT — read it with ftw, since stronger tiers may end the match sooner.)");
}

// ── SWEEP 9: BOT MECHANICS AUDIT — how each tier USES the play field: pinball furniture (bumpers/slingshots/spinners/targets),
//    drop-target BANKS, and GOALIE placement (deflection "saves" vs goals conceded). Furniture configs only. Reads the probe's
//    per-event hit tally. NOTE: bots aim a DIRECT shot at a target point (pickTarget→aimPoint→straight flick) — they do NOT plan
//    bank/rebound shots or seek/avoid furniture; all furniture engagement here is INCIDENTAL to direct aiming (see report notes). ──
if (which === "all" || which === "mechanics") {
  console.log("\n### BOT MECHANICS AUDIT — furniture + goalie use per tier (avg of 3 seeds) ###");
  console.log("(save% = deflections / (deflections + goals conceded) — the goalie's placement effectiveness. furniture hits are INCIDENTAL: bots aim direct, they don't plan banks.)\n");
  const MCOLS = [
    { h: "config / tier", k: "name", w: 22 }, { h: "bumper", k: "bumper", w: 7 }, { h: "sling", k: "slingshot", w: 6 }, { h: "spin", k: "spinner", w: 6 },
    { h: "target", k: "target", w: 7 }, { h: "bankC", k: "bankComplete", w: 6 }, { h: "saves", k: "saves", w: 6 }, { h: "stun", k: "stun", w: 5 }, { h: "conceded", k: "capture", w: 8 }, { h: "save%", k: "savePct", w: 6 },
  ];
  const HK = ["bumper", "slingshot", "spinner", "target", "bankComplete", "paddle", "flipper", "stun", "capture"];
  const auditAvg = (cfgFn, tier) => {
    const acc = {}; for (const k of HK) acc[k] = 0;
    for (const sd of [7, 23, 101]) { const h = runBotMatch(cfgFn(), FRAMES, sd, { difficulty: tier }).hits || {}; for (const k of HK) acc[k] += (+h[k] || 0); }
    for (const k of HK) acc[k] /= 3;
    const saves = acc.paddle + acc.flipper;
    return Object.assign(acc, { saves, savePct: saves + acc.capture > 0 ? +(100 * saves / (saves + acc.capture)).toFixed(1) : 0 });
  };
  const configs = [
    ["PINBALL 2P (paddle)", () => headToHead({ paddleStun: true, nudge: true })],
    ["FFA 4P + obstacles", () => { const c = randomMatch({ N: 4, seed: 1234, paddle: true, paddleStun: true, nudge: true }); c.obstacles = makeObstacles(c, { seed: 55 }); return c; }],
  ];
  for (const [cname, cfgFn] of configs) {
    console.log("-- " + cname + " --");
    const rows = ["easy", "normal", "hard", "ace"].map((tier) => Object.assign({ name: tier }, auditAvg(cfgFn, tier)));
    table(rows, MCOLS);
    console.log("");
  }
  console.log("(save% should RISE with tier if higher skill = better goalie placement. stun>0 only where a sliding paddle exists. bank-shot planning is ABSENT by design — a follow-up idea.)");
}

// ── SWEEP 10: GOALIE PLACEMENT (clean isolation) — the homogeneous audit's save% mixes offense+defense. This fires an IDENTICAL
//    scripted shot battery (same spread of lateral offsets + speeds) at ONE goal defended by a DEFEND-ONLY bot at each tier, so only
//    goalie skill varies. save% here is a clean read of placement. Run for the sliding paddle AND pivoting flippers. ──
if (which === "all" || which === "goalie") {
  console.log("\n### GOALIE PLACEMENT — identical scripted battery vs a defend-only bot per tier (clean isolation) ###");
  console.log("(save% = deflected / (deflected + conceded) against a FIXED attack; isolates goalie skill. should RISE monotonically with tier.)\n");
  const batterySeed = (tier, flippers, seed, shots = 200) => {
    const cfg = makeConfig({ N: 2, radius: 11, paddle: !flippers, flippers, paddleStun: true, startStock: shots + 4, flickCooldownMs: 0, timerMs: null });
    const sim = makeSim(cfg, { seed });
    const prof = Object.assign(resolveDifficulty(tier), { defendOnly: true });   // tier's DEFENSE knobs, never attacks
    const bot = makeBot(0, { seed, profile: prof });
    const s0 = sim.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter, tang = s0.edge.goal.dir;
    const mouthHalf = 0.5 * cfg.goalWidthFrac * s0.edge.length;
    let saved = 0, scored = 0;
    for (let i = 0; i < shots; i++) {
      const m = sim.marbles.find((x) => x.owner === 1 && x.state === 0);
      if (!m) break;
      const h = (i + seed * 101) >>> 0;
      const lat = ((h * 2654435761) % 1000 / 1000 - 0.5) * 2 * (mouthHalf * 0.92);   // spread across the mouth
      const sp = 14 + ((h * 40503) % 1000 / 1000) * 9;
      const startDist = 7 + ((h * 193) % 100 / 100) * 8;   // 7..15: varied range so the reaction-window lever engages (not point-blank)
      m.state = 1; m.settled = false;
      m.x = ctr.x - out.x * startDist + tang.x * lat * 0.3; m.y = ctr.y - out.y * startDist + tang.y * lat * 0.3;
      let dx = (ctr.x + tang.x * lat) - m.x, dy = (ctr.y + tang.y * lat) - m.y; const L = Math.hypot(dx, dy) || 1;
      m.vx = dx / L * sp; m.vy = dy / L * sp;
      let done = false;
      for (let f = 0; f < 120 && !done; f++) {
        bot.tick(sim);
        for (const e of sim.step(16.7)) {
          if ((e.type === "paddle" || e.type === "flipper") && e.seat === 0 && e.id === m.id) { saved++; done = true; }
          else if (e.type === "capture" && e.id === m.id && e.to === 0) { scored++; done = true; }
        }
      }
    }
    return { saved, scored };
  };
  const battery = (tier, flippers) => {
    let saved = 0, scored = 0;
    for (const sd of [5, 19, 44, 88]) { const r = batterySeed(tier, flippers, sd); saved += r.saved; scored += r.scored; }
    return { name: tier, faced: saved + scored, saved, conceded: scored, savePct: saved + scored > 0 ? +(100 * saved / (saved + scored)).toFixed(1) : 0 };
  };
  const GCOLS = [{ h: "tier", k: "name", w: 8 }, { h: "faced", k: "faced", w: 6, int: true }, { h: "saved", k: "saved", w: 6, int: true }, { h: "conceded", k: "conceded", w: 9, int: true }, { h: "save%", k: "savePct", w: 7 }];
  console.log("-- sliding PADDLE goalie --");
  table(["easy", "normal", "hard", "ace"].map((t) => battery(t, false)), GCOLS);
  console.log("\n-- pivoting FLIPPER goalie --");
  table(["easy", "normal", "hard", "ace"].map((t) => battery(t, true)), GCOLS);
}

// ── SWEEP 11: CHARACTER SHAKEDOWN — round-robin of every hidden personality vs every other (2P duels, governed), through the probe
//    bench. Cell[A][B] = A's win% as seat 0 vs B as seat 1 (the DIAGONAL A-vs-A shows the 2P seat-0 advantage baseline). capDiff is
//    the less seat-biased strength read. Surfaces which personalities beat which + an overall ranking. ──
if (which === "all" || which === "personas") {
  console.log("\n### CHARACTER SHAKEDOWN — round-robin 2P duels (row = seat0 char, col = seat1 char), avg of 6 seeds ###");
  console.log("(cell = seat0 WIN%; diagonal = the 2P seat-0 advantage baseline. compare [A][B] vs [B][A] for the true edge. governed + furniture + charge/stun all live)\n");
  const CHARS = ["mouse", "bunny", "bear", "rat", "cow"];
  const SEEDS = [11, 23, 37, 51, 67, 83];
  const duel = (A, B) => {
    let wins = 0, cd = 0;
    for (const sd of SEEDS) {
      const cfg = randomMatch({ N: 2, seed: 1234, paddle: true, paddleStun: true, nudge: true, timerMs: 90000 });
      cfg.obstacles = makeObstacles(cfg, { seed: 55 }); cfg.startStock = 6;
      const sim = makeSim(cfg, { seed: sd });
      const ai = makeBots(sim, { seed: sd, characterOf: (s) => (s === 0 ? A : B) });
      let c0 = 0, c1 = 0, f = 0; const cap = 60 * 90;
      while (sim.winner == null && f < cap) { ai.tick(sim); for (const e of sim.step(16.7)) if (e.type === "capture") { if (e.to === 0) c0++; else if (e.to === 1) c1++; } f++; }
      if (sim.winner === 0) wins++; cd += (c1 - c0);
    }
    return { win: wins / SEEDS.length, cd: cd / SEEDS.length };
  };
  const cells = {}, avgW = {}, avgCd = {};
  for (const A of CHARS) { cells[A] = {}; let sw = 0, sc = 0; for (const B of CHARS) { const r = duel(A, B); cells[A][B] = r; sw += r.win; sc += r.cd; } avgW[A] = sw / CHARS.length; avgCd[A] = sc / CHARS.length; }
  console.log("win%     ".padEnd(9) + CHARS.map((c) => c.slice(0, 6).padStart(7)).join("") + "    avg");
  for (const A of CHARS) console.log(A.padEnd(9) + CHARS.map((B) => (String(Math.round(cells[A][B].win * 100)) + "%").padStart(7)).join("") + "   " + (Math.round(avgW[A] * 100)) + "%");
  console.log("\ncapDiff  ".padEnd(9) + CHARS.map((c) => c.slice(0, 6).padStart(7)).join("") + "    avg");
  for (const A of CHARS) console.log(A.padEnd(9) + CHARS.map((B) => cells[A][B].cd.toFixed(1).padStart(7)).join("") + "   " + avgCd[A].toFixed(1));
  console.log("\nStrength ranking (avg capDiff as seat0 across all opponents — less seat-biased than win%):");
  for (const [c, v] of Object.entries(avgCd).sort((a, b) => b[1] - a[1])) console.log("  " + c.padEnd(8) + v.toFixed(2) + "   (win " + Math.round(avgW[c] * 100) + "%)");

  // per-character FIELD telemetry (homogeneous all-same-character matches, read through the probe heat-map bench)
  console.log("\n-- per-character FIELD telemetry (homogeneous, probe heat-map bench, FFA 4P) --");
  const PTC = [
    { h: "character", k: "name", w: 10 }, { h: "caps", k: "captures", w: 6 }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 },
    { h: "spd p50", k: "p50", w: 7 }, { h: "stallP", k: "stallPlt", w: 7 }, { h: "stun", k: "stun", w: 5 }, { h: "sling", k: "sling", w: 5 }, { h: "stuckU", k: "stuckUn", w: 6, int: true },
  ];
  const prows = CHARS.map((char) => {
    const acc = { captures: 0, center: 0, rim: 0, p50: 0, stallPlt: 0, stuckUn: 0, stun: 0, sling: 0 };
    for (const sd of [7, 23, 101]) {
      const cfg = randomMatch({ N: 4, seed: 1234, paddle: true, paddleStun: true, nudge: true });
      cfg.obstacles = makeObstacles(cfg, { seed: 55 });
      const r = runBotMatch(cfg, FRAMES, sd, { character: char });
      acc.captures += r.captures; acc.center += r.center; acc.rim += r.rim; acc.p50 += r.p50; acc.stallPlt += r.stallPlt; acc.stuckUn += r.stuckUn;
      acc.stun += (r.hits && r.hits.stun) || 0; acc.sling += (r.hits && r.hits.slingshot) || 0;
    }
    for (const k of Object.keys(acc)) acc[k] /= 3;
    return Object.assign({ name: char }, acc);
  });
  table(prows, PTC);
}

// ── SWEEP 12: CHARGE-FX SCALING — the charged stun shot vs ARENA SIZE. arenaScale(N) scales maxFlickPower + maxBallSpeed by f=R/10,
//    but paddleStunSpeed (30) + chargeBonusPower (12) are FIXED, and friction (k_friction/s) is distance-based (not scaled). So a
//    bigger arena breaks the charge two ways: (a) the charged shot decays below the fixed threshold over the longer travel → it stuns
//    only at point-blank range; (b) the now-larger NORMAL flick itself exceeds the fixed threshold → a normal shot STUNS (the "earned
//    charge" invariant inverts). This measures the effective stun RANGE + the normal-shot inversion, CURRENT (fixed) vs a PROPOSED fix
//    that scales the threshold + charge bonus by f (so launch 38f vs threshold 30f keeps its margin, and 30f stays above the flick 26f). ──
if (which === "all" || which === "chargefx") {
  console.log("\n### CHARGE-FX SCALING — charged-stun range + normal-shot inversion across arena sizes ###");
  console.log("(flick/charged/stunThr in sim-speed units; stunRange = farthest start-distance a CHARGED shot still stuns a center goalie;");
  console.log(" normStuns = does a NORMAL max flick stun at point-blank? MUST be 'no' — only a charge may stun. CURRENT breaks both as N grows.)\n");

  // fire ONE shot straight at a parked center goalie from start-distance d (sim units inside the goal line); measure the contact speed
  // and whether it stuns. The goalie is unsteered → parked at center; the shot is aimed dead-center so it always reaches the paddle.
  const fireAt = (cfg, d, power) => {
    const sim = makeSim(cfg, { seed: 7 });
    const s0 = sim.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter;
    const m = sim.marbles.find((x) => x.owner === 1 && x.state === 0) || sim.marbles.find((x) => x.owner !== 0 && x.state === 0);
    if (!m) return { stunned: false, contact: 0, reached: false };
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * d; m.y = ctr.y - out.y * d; m.vx = out.x * power; m.vy = out.y * power;
    let stunned = false, contact = 0, reached = false, prev = power;
    for (let f = 0; f < 300 && !reached; f++) {
      prev = Math.hypot(m.vx, m.vy);
      for (const e of sim.step(16.7)) {
        if (e.type === "stun" && e.seat === 0) { stunned = true; reached = true; contact = prev; }
        else if (e.type === "paddle" && e.seat === 0 && e.id === m.id) { reached = true; contact = prev; }
        else if (e.type === "capture" && e.id === m.id && e.to === 0) { reached = true; contact = prev; }
      }
    }
    return { stunned, contact, reached };
  };
  const charged = (cfg) => cfg.maxFlickPower + (cfg.chargeBonusPower || 0);
  const stunRange = (cfg) => {   // farthest d at which a CHARGED shot still stuns (scan outward, keep the last that stuns)
    let best = 0;
    for (const d of [2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 18, 20, 24, 28]) {
      if (d > cfg.radius * 1.8) break;
      if (fireAt(cfg, d, charged(cfg)).stunned) best = d;
    }
    return best;
  };
  const normStuns = (cfg) => fireAt(cfg, 3, cfg.maxFlickPower).stunned;   // a NORMAL max flick at point-blank — should NEVER stun

  const mk = (N, scaleFix) => {
    const sc = arenaScale(N), f = sc.radius / 10;
    const over = { N, paddle: true, paddleStun: true, flickCooldownMs: 0, timerMs: null, startStock: 6, radius: sc.radius, maxFlickPower: sc.maxFlickPower, maxBallSpeed: sc.maxBallSpeed };
    if (scaleFix) { over.paddleStunSpeed = 30 * f; over.chargeBonusPower = 12 * f; }   // the PROPOSED fix: scale threshold + bonus with the arena
    return makeConfig(over);
  };
  const rows = [];
  for (const N of [2, 4, 6, 8, 12]) {
    const cur = mk(N, false), fix = mk(N, true);
    const mkRow = (tag, cfg) => ({ name: "N=" + N + " R" + cfg.radius.toFixed(0) + " " + tag, flick: +cfg.maxFlickPower.toFixed(1), charged: +charged(cfg).toFixed(1), thr: +cfg.paddleStunSpeed.toFixed(1), stunR: stunRange(cfg), normStun: normStuns(cfg) ? "YES!" : "no", rangeFrac: +(stunRange(cfg) / cfg.radius).toFixed(2) });
    rows.push(mkRow("CURRENT", cur));
    rows.push(mkRow("scaled-fix", fix));
  }
  table(rows, [
    { h: "variant", k: "name", w: 24 }, { h: "flick", k: "flick", w: 6 }, { h: "charged", k: "charged", w: 8 }, { h: "stunThr", k: "thr", w: 8 },
    { h: "stunRange", k: "stunR", w: 10, int: true }, { h: "R-frac", k: "rangeFrac", w: 7 }, { h: "normStuns?", k: "normStun", w: 11 },
  ]);
  console.log("\n(GOAL: stunRange a healthy fraction of R at every size (R-frac steady), and normStuns = 'no' everywhere. CURRENT: stunRange stays ~fixed in");
  console.log(" absolute units so R-frac COLLAPSES as the arena grows, and normStuns flips to 'YES!' once the scaled flick passes the fixed threshold.)");
}

// ── SWEEP 5: PLAYER-COUNT SCALING — N=2..24, health + captures + a wall-clock PERF proxy (seeded random tables) ──
if (which === "all" || which === "scale") {
  console.log("\n### PLAYER-COUNT SCALING — random tables, " + FRAMES + " frames, flatbay ###");
  console.log("(8P is the owner's target for small quick games; ceiling 24P. watch stuck + ms/match for a perf wall)\n");
  const Ns = [2, 4, 6, 8, 12, 16, 24];
  const rows = [];
  for (const N of Ns) {
    const cfg = randomMatch({ N, seed: 1234, paddle: true });
    const marbles = N * (cfg.startStock || 7);
    const t0 = Date.now();
    const r = runMatch(cfg);
    const ms = Date.now() - t0;
    rows.push(Object.assign({ name: "N=" + N + " (" + marbles + "m)", R: +cfg.radius.toFixed(1), ms, msPerKf: +(ms / (FRAMES / 1000)).toFixed(2) }, r));
  }
  table(rows, [{ h: "variant", k: "name", w: 15 }, { h: "radius", k: "R", w: 6 }, { h: "center%", k: "center", w: 7 }, { h: "rim%", k: "rim", w: 6 }, { h: "spd p50", k: "p50", w: 7 },
    { h: "caps", k: "captures", w: 5, int: true }, { h: "clip", k: "clips", w: 4, int: true }, { h: "esc", k: "escaped", w: 4, int: true },
    { h: "stuckU", k: "stuckUn", w: 6, int: true }, { h: "ms/10k", k: "ms", w: 7, int: true }, { h: "ms/1kf", k: "msPerKf", w: 7 }]);
  console.log("\n(ms = wall-clock for a 10k-frame headless match; the real client runs ~1 frame/16.7ms, so ms/10k << 10000 means headroom)");
}
