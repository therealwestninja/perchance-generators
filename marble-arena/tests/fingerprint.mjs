// marble-arena/tests/fingerprint.mjs — the DETERMINISM REGRESSION GATE. Clones health.mjs's deterministic scripted
// attack but sha256s the FULL snapshot() stream (the hashed artifact replay + the in-process MP emulator compare) across
// every shipped preset. The combined hash is the byte-identical fingerprint of the whole sim: a behavior-preserving
// refactor (the consolidation campaign, a flatten, a rename) MUST reproduce it exactly; a moved hash means the sim moved.
// `node tests/fingerprint.mjs` prints per-preset + combined; `--json` for machine use; `--check` exits non-zero if the
// combined hash drifts from BASELINE below.
//
// BASELINE history:
//   514b4bd6…ad701 — git 6be59e7, pre-consolidation; held through W2 rng + W3 num + W4/W5 + closestOnSeg extract.
//   e3e5aeb0…1ec8  — 2026-11-19, the DETERMINISM RESET #1: Math.hypot → hyp (Math.sqrt(dx*dx+dy*dy)) across sim.mjs, so
//                    every distance is bit-exact with Rust. A deliberate hash move (the game stays mechanically identical —
//                    health gate 0-clip/0-escape); re-stamped here. Further resets (sin/cos/atan2/pow) will move it again.
import crypto from "crypto";
import { makeSim } from "../engine/sim.mjs";
import { headToHead, randomMatch } from "../engine/presets.mjs";

const BASELINE = "e3e5aeb0c5c80ba5ac0980b651e53841868edb053fa22bd6dd14c5c34a4d1ec8";

function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// identical driver to health.runHealth, accumulating a hash of every frame's snapshot(). (Keeps its OWN mulberry32 so the
// gate never depends on the engine/rng.mjs it is meant to vet.)
function fingerprint(cfg, seed, frames, h) {
  const sim = makeSim(cfg, { seed });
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
      const pw = 16 + rng() * 10;
      sim.flick(s, m.id, (dx * ca - dy * sa) * pw, (dx * sa + dy * ca) * pw);
    }
    sim.step(16.7);
    h.update(JSON.stringify(sim.snapshot()));
  }
}

const PRESETS = [
  ["head-to-head (tent)", () => headToHead(), 7],
  ["head-to-head + flippers", () => headToHead({ flippers: true }), 7],
  ["head-to-head (flip)", () => headToHead({ symmetry: "flip" }), 7],
  ["head-to-head + gates", () => headToHead({ gates: true }), 7],
  ["head-to-head flip+gates", () => headToHead({ symmetry: "flip", gates: true }), 7],
  ["random 2P", () => randomMatch({ N: 2, seed: 1234, paddle: true }), 1234],
  ["random 4P", () => randomMatch({ N: 4, seed: 1234, paddle: true }), 1234],
  ["random 8P", () => randomMatch({ N: 8, seed: 1234, paddle: true }), 1234],
];
const FRAMES = 1200;

const perPreset = {};
const all = crypto.createHash("sha256");
for (const [name, mk, seed] of PRESETS) {
  const h = crypto.createHash("sha256");
  fingerprint(mk(), seed, FRAMES, { update: (s) => { h.update(s); all.update(s); } });
  perPreset[name] = h.digest("hex").slice(0, 16);
}
const combined = all.digest("hex");

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ combined, perPreset, baseline: BASELINE, match: combined === BASELINE }, null, 2));
} else {
  for (const [k, v] of Object.entries(perPreset)) console.log("  " + v + "  " + k);
  console.log("\nCOMBINED FINGERPRINT: " + combined);
  if (process.argv.includes("--check")) {
    if (combined === BASELINE) console.log("✓ matches BASELINE — byte-identical.");
    else { console.log("✗ DRIFT from baseline " + BASELINE + " — the sim moved."); process.exit(1); }
  }
}
