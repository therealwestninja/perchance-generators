// marble-arena/tests/fingerprint.mjs — the DETERMINISM REGRESSION GATE. Clones health.mjs's deterministic scripted
// attack but sha256s the FULL snapshot() stream (the hashed artifact replay + the in-process MP emulator compare) across
// every shipped preset. The combined hash is the byte-identical fingerprint of the whole sim: a behavior-preserving
// refactor (the consolidation campaign, a flatten, a rename) MUST reproduce it exactly; a moved hash means the sim moved.
// `node tests/fingerprint.mjs` prints per-preset + combined; `--json` for machine use; `--check` exits non-zero if the
// combined hash drifts from BASELINE below.
//
// BASELINE (git 6be59e7, pre-consolidation; unchanged through W2 rng + W3 num):
//   514b4bd6ef04ebfefc678a2d2830bfb7c7b26bb13ebeb9dc213131ad5e4ad701
// NOTE: this is the gate for BYTE-IDENTICAL work. The eventual JS→Rust physics port is a DELIBERATE determinism reset —
// it will move this hash on purpose, and the baseline is re-stamped then (shared bit-exact transcendentals, new domain).
import crypto from "crypto";
import { makeSim } from "../engine/sim.mjs";
import { headToHead, randomMatch } from "../engine/presets.mjs";

const BASELINE = "514b4bd6ef04ebfefc678a2d2830bfb7c7b26bb13ebeb9dc213131ad5e4ad701";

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
