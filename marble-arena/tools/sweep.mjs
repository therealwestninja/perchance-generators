// marble-arena/tools/sweep.mjs — FULL-SCOPE table sweep. Drives the sim across a matrix of center-geometries, layouts,
// symmetry modes and gate options, measures with engine/probe.mjs, and prints comparison tables + a stuck-stress test.
//   node tools/sweep.mjs            (all sweeps)
//   node tools/sweep.mjs geometry   (just the center-geometry sweep)  |  layout  |  stuck
// This is a DEV TOOL (not bundled). The key question it answers: is the center DOME starving center play, and does a flatter
// center geometry warm the center WITHOUT breaking the capture flow (balls must still reach the rim goals to score)?

import { makeSim } from "../engine/sim.mjs";
import { headToHead, randomMatch } from "../engine/presets.mjs";
import { makeProbe } from "../engine/probe.mjs";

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
  const r = probe.report();
  const mag = r.props.filter((p) => p.type === "magnet").reduce((a, p) => a + p.count, 0);
  const sling = r.props.filter((p) => p.type === "slingshot").reduce((a, p) => a + p.count, 0);
  return {
    center: r.occupancy.centerPct, rim: r.occupancy.rimPct, ccells: r.occupancy.centerCellsSeen + "/" + r.occupancy.centerCells,
    p50: r.speed.p50, p90: r.speed.p90, captures: r.hits.capture || 0, bank: r.hits.bankComplete || 0,
    clips: r.health.clipEvents, escaped: r.health.oobEscaped, stuckUn: r.health.stuckUnrecovered, stuckEp: r.health.stuckEpisodes,
    mag, sling, flags: r.flags.length,
  };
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
