// marble-arena/tests/health.mjs — a STANDING CI health-gate over every SHIPPED preset. The diag harness (diag.html) + the
// full-scope sweep established the mechanical-soundness invariants: across thousands of frames the table has ZERO clip events
// (no marble tunnels into a solid prop or wall) and ZERO escapes (no marble gets past the containment backstop). This suite
// codifies that so a future geometry/physics/layout change can't silently reintroduce a tunnel or a leak — it runs a deterministic
// scripted attack on each preset and asserts the invariants hold. `node tests/health.mjs`.
//
// Scope note: it asserts the HARD invariants (clip==0, escape==0 — these must always hold). It REPORTS stuck/stall (which vary by
// preset and are a tuning axis, not a correctness invariant) without failing, so the gate stays meaningful and non-flaky.

import { makeSim } from "../engine/sim.mjs";
import { makeProbe } from "../engine/probe.mjs";
import { headToHead, randomMatch } from "../engine/presets.mjs";

function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// a deterministic scripted attack: every open seat flicks an available marble at the next seat's goal with seeded spread + power.
function runHealth(cfg, seed, frames) {
  const sim = makeSim(cfg, { seed });
  const probe = makeProbe(sim.arena, sim.cfg);
  const rng = mulberry32(seed >>> 0);
  const N = sim.arena.N;
  for (let f = 0; f < frames; f++) {
    for (let s = 0; s < N; s++) {
      if (sim.isClosed && sim.isClosed(s)) continue;
      if (!sim.canFlick(s)) continue;
      const mine = sim.marbles.filter((m) => m.owner === s && (m.state === 0 || (m.state === 1 && m.settled)));
      if (!mine.length) continue;
      const m = mine[(f + s) % mine.length];
      const tgt = sim.arena.seats[(s + 1) % N].goalCenter;
      let dx = tgt.x - m.x, dy = tgt.y - m.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
      const spread = (rng() - 0.5) * 1.2, ca = Math.cos(spread), sa = Math.sin(spread);
      const pw = 16 + rng() * 10;   // mix of mid + hard shots (hard shots are the tunneling stress-test)
      sim.flick(s, m.id, (dx * ca - dy * sa) * pw, (dx * sa + dy * ca) * pw);
    }
    const evs = sim.step(16.7);
    probe.observe(sim.marbles, evs, 16.7);
  }
  return probe.report();
}

if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tests/health.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const FRAMES = 1500;

  // the shipped presets, exactly as the game builds them (game.html / presets.mjs)
  const PRESETS = [
    ["head-to-head (tent, default)", () => headToHead(), 7],
    ["head-to-head + flippers", () => headToHead({ flippers: true }), 7],
    ["head-to-head (flip symmetry)", () => headToHead({ symmetry: "flip" }), 7],
    ["head-to-head + gates", () => headToHead({ gates: true }), 7],
    ["head-to-head flip + gates", () => headToHead({ symmetry: "flip", gates: true }), 7],
    ["random 2P", () => randomMatch({ N: 2, seed: 1234, paddle: true }), 1234],
    ["random 4P", () => randomMatch({ N: 4, seed: 1234, paddle: true }), 1234],
    ["random 8P (arenaScale)", () => randomMatch({ N: 8, seed: 1234, paddle: true }), 1234],
  ];

  for (const [name, mk, seed] of PRESETS) {
    const r = runHealth(mk(), seed, FRAMES);
    const h = r.health;
    // HARD invariants — these must hold on every preset (no tunneling, no containment leak).
    const clean = ok(h.clipEvents === 0, name + ": ZERO clip events (no prop/wall tunneling), got " + h.clipEvents + (r.flags.length ? " — " + r.flags.join("; ") : ""));
    const noleak = ok(h.oobEscaped === 0, name + ": ZERO escapes past the containment backstop, got " + h.oobEscaped + " (maxR " + h.oobEscapeMaxR.toFixed(1) + ")");
    // report the tuning axes (not asserted): stuck + stall, so a regression is VISIBLE in the log even when it doesn't fail the gate.
    if (clean && noleak) console.log("  ✓ " + name + " — clip 0, escape 0 | stuckU " + h.stuckUnrecovered + ", stall " + (100 * r.stall.perLiveTick).toFixed(1) + "%, caps " + (r.hits ? "" : "") + "oobTol " + h.oobTolerated);
  }

  // DETERMINISM: the same preset + seed yields the same health report (no hidden Math.random on the sim path).
  { const a = runHealth(headToHead(), 7, 600).health, b = runHealth(headToHead(), 7, 600).health;
    ok(a.clipEvents === b.clipEvents && a.oobEscaped === b.oobEscaped && a.oobTolerated === b.oobTolerated && a.stuckEpisodes === b.stuckEpisodes, "health-gate is DETERMINISTIC (same preset+seed → identical health report)"); }

  if (fails) { console.log("health.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("health.mjs self-test PASSED — every shipped preset holds the mechanical-soundness invariants (0 clip events, 0 containment escapes) under a 1500-frame scripted attack; deterministic.");
}
