// marble-arena/engine/symmetry.mjs — the arena's SYMMETRY OPERATORS, one source of truth for "duplicate a half-table fairly".
// Pure, no imports, node-testable. Used by presets (head-to-head furniture) and procgen (random lozenge tables).
//
// The 2-player lozenge authors furniture in the LOWER half (y<0) and copies it to the upper half so both players face the
// SAME table. There are two fair ways to do that, and they differ for DIRECTIONAL props (a one-way gate, an angled eject):
//   • "mirror"  — reflect across the midline y=0  (x,y)→(x,−y).   Chirally-opposite halves (a left-hander faces a right-hander).
//   • "flip"    — rotate 180° about the center     (x,y)→(−x,−y).  Same-chirality halves (the classic rotationally-symmetric table).
// Both are symmetric + fair; "flip" is what most 2-player shared tables actually use, and it's the ONLY one that carries a
// one-way GATE's direction across correctly (see below). We offer both for layout variety / replayability.
//
// Directional-field transforms (derived + proven against sensors.mjs in the self-test):
//   gate.pass  — a gate passes a marble when sign(v·n) === pass, n = right-hand normal (dy,−dx)/|ab|. Under a REFLECTION
//                v·n flips sign, so a mirrored gate must NEGATE pass to keep the same physical one-way direction; under a
//                proper 180° ROTATION v·n is preserved, so pass is UNCHANGED. (This is why the old y-mirror broke gates.)
//   saucer.ejectAngle — a direction angle θ from +x. mirror: θ→−θ.  flip: θ→θ+π.  (Absent → eject toward center, which is
//                computed from the already-transformed position, so nothing to do.)

const TAU = Math.PI * 2;

// Reflect ONE obstacle across the midline y=0. Returns a NEW obstacle (deep-copies endpoints; never mutates the input).
export function reflectY(o) {
  const m = Object.assign({}, o);
  if (o.a && o.b) { m.a = { x: o.a.x, y: -o.a.y }; m.b = { x: o.b.x, y: -o.b.y }; }
  else { m.y = -o.y; }
  if (o.pass === 1 || o.pass === -1) m.pass = -o.pass;              // reflection flips the one-way side
  if (o.ejectAngle != null) m.ejectAngle = -o.ejectAngle;          // θ → −θ across the x-axis
  if (m.bankId != null) m.bankId = m.bankId + "^";                 // the copy gets its OWN drop-target bank
  return m;
}

// Rotate ONE obstacle 180° about the origin (point reflection). Returns a NEW obstacle.
export function flip180(o) {
  const m = Object.assign({}, o);
  if (o.a && o.b) { m.a = { x: -o.a.x, y: -o.a.y }; m.b = { x: -o.b.x, y: -o.b.y }; }
  else { m.x = -o.x; m.y = -o.y; }
  // gate.pass is PRESERVED under a proper rotation (v·n is preserved) — intentionally not touched.
  if (o.ejectAngle != null) m.ejectAngle = o.ejectAngle + Math.PI;  // θ → θ+π
  if (m.bankId != null) m.bankId = m.bankId + "^";
  return m;
}

// The copy operator for a given symmetry mode ("mirror" default | "flip").
export function copyOp(mode) { return mode === "flip" ? flip180 : reflectY; }

// A point-image map (for procgen, which replicates by representative point): identity + the half-copy for the lozenge.
export function lozengeImages(mode) {
  const copy = mode === "flip" ? (p) => ({ x: -p.x, y: -p.y }) : (p) => ({ x: p.x, y: -p.y });
  return [(p) => ({ x: p.x, y: p.y }), copy];
}

// Symmetrize a LOWER-half obstacle list into a full fair table: each obstacle followed by its symmetric copy (order preserved
// so the "mirror" path stays byte-identical to the old inline mirrorObstacles for non-directional furniture).
export function symmetrize(lower, mode) {
  const copy = copyOp(mode);
  const out = [];
  for (const o of lower || []) { out.push(o); out.push(copy(o)); }
  return out;
}

// ── guarded self-test — `node engine/symmetry.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/symmetry.mjs")) {
  const { sensorEffect } = await import("./sensors.mjs");
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);
  const cfg = { marbleRadius: 0.42 };
  const mk = (p) => Object.assign({ id: 1, owner: 0, x: 0, y: 0, vx: 0, vy: 0, state: "live" }, p);

  // ── geometry: circle + segment transforms ──
  const circ = { type: "bumper", x: 2, y: -3, r: 1 };
  ok(reflectY(circ).x === 2 && reflectY(circ).y === 3, "reflectY: circle y→−y, x kept");
  ok(flip180(circ).x === -2 && flip180(circ).y === 3, "flip180: circle (x,y)→(−x,−y)");
  const seg = { type: "slingshot", a: { x: 1, y: -2 }, b: { x: 3, y: -4 } };
  ok(reflectY(seg).a.y === 2 && reflectY(seg).b.y === 4 && reflectY(seg).a.x === 1, "reflectY: segment endpoints y-flipped");
  ok(flip180(seg).a.x === -1 && flip180(seg).b.y === 4, "flip180: segment endpoints point-reflected");
  // deep copy — the original is never mutated
  reflectY(seg); flip180(seg); ok(seg.a.y === -2 && seg.b.x === 3, "inputs are never mutated (deep copy)");

  // ── bankId namespacing ──
  ok(reflectY({ type: "target", x: 0, y: -1, bankId: "mid" }).bankId === "mid^", "reflectY namespaces bankId");
  ok(flip180({ type: "target", x: 0, y: -1, bankId: "mid" }).bankId === "mid^", "flip180 namespaces bankId");

  // ── "mirror" path stays byte-identical to the OLD inline mirror for non-directional furniture ──
  const lower = [{ type: "bumper", x: 0, y: -3, r: 1 }, { type: "slingshot", a: { x: 2, y: -8 }, b: { x: 4, y: -6 } }, { type: "target", x: 1, y: -2, bankId: "mid" }];
  const oldMirror = []; for (const o of lower) { oldMirror.push(o); const m = Object.assign({}, o); if (o.a && o.b) { m.a = { x: o.a.x, y: -o.a.y }; m.b = { x: o.b.x, y: -o.b.y }; } else m.y = -o.y; if (m.bankId != null) m.bankId = m.bankId + "^"; oldMirror.push(m); }
  ok(JSON.stringify(symmetrize(lower, "mirror")) === JSON.stringify(oldMirror), "symmetrize('mirror') == the old inline mirrorObstacles (byte-identical)");
  ok(symmetrize(lower, "flip").length === 6 && symmetrize(lower).length === 6, "symmetrize doubles the list (flip + default)");

  // ── PROVE one-wayness survives each transform, composed with the REAL sensorEffect ──
  // a gate on the x-axis; a marble moving −Y is BLOCKED (reflects), +Y PASSES (from the sensors.mjs contract).
  const gate = { type: "gate", a: { x: -1, y: 0 }, b: { x: 1, y: 0 }, pass: -1 };
  const baseBlock = sensorEffect(gate, mk({ x: 0, y: 0, vy: -5 }), cfg, 0.016, 0);  // blocked side
  const basePass = sensorEffect(gate, mk({ x: 0, y: 0, vy: 5 }), cfg, 0.016, 0);    // pass side
  ok(baseBlock.reflect === true && basePass.reflect === false, "base gate: −Y blocked, +Y passes");
  for (const [mode, tf, mapV] of [["mirror", reflectY, (v) => ({ vx: v.vx, vy: -v.vy })], ["flip", flip180, (v) => ({ vx: -v.vx, vy: -v.vy })]]) {
    const g2 = tf(gate);
    // the blocked marble, transformed the same way, must STILL be blocked on the copied gate (one-way direction carried over)
    const vB = mapV({ vx: 0, vy: -5 }), pB = tf({ x: 0, y: 0 });
    const b2 = sensorEffect(g2, mk({ x: pB.x, y: pB.y, vx: vB.vx, vy: vB.vy }), cfg, 0.016, 0);
    const vP = mapV({ vx: 0, vy: 5 }), pP = tf({ x: 0, y: 0 });
    const p2 = sensorEffect(g2, mk({ x: pP.x, y: pP.y, vx: vP.vx, vy: vP.vy }), cfg, 0.016, 0);
    ok(b2.reflect === true, mode + ": the blocked direction stays BLOCKED on the copied gate");
    ok(p2.reflect === false, mode + ": the pass direction stays OPEN on the copied gate");
  }
  // a NAIVE mirror (no pass-negation) would INVERT the gate — assert our reflectY differs from the naive copy on a gate
  const naive = Object.assign({}, gate, { a: { x: gate.a.x, y: -gate.a.y }, b: { x: gate.b.x, y: -gate.b.y } });
  ok(reflectY(gate).pass === 1 && naive.pass === -1, "reflectY NEGATES a gate's pass (the naive mirror did not → it broke gates)");

  // ── saucer ejectAngle transforms ──
  ok(near(reflectY({ type: "saucer", x: 1, y: -1, ejectAngle: 0.5 }).ejectAngle, -0.5), "reflectY: ejectAngle θ→−θ");
  ok(near(flip180({ type: "saucer", x: 1, y: -1, ejectAngle: 0.5 }).ejectAngle, 0.5 + Math.PI), "flip180: ejectAngle θ→θ+π");
  // point images for procgen
  const [id, cp] = lozengeImages("flip"); ok(id({ x: 2, y: -3 }).y === -3 && cp({ x: 2, y: -3 }).x === -2 && cp({ x: 2, y: -3 }).y === 3, "lozengeImages('flip') = identity + 180° point map");

  void TAU;
  if (fails) { console.log("symmetry.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("symmetry.mjs self-test PASSED — reflectY + flip180 (circle/segment/bankId/gate-pass/ejectAngle), symmetrize byte-identical mirror, one-wayness proven across BOTH transforms via sensorEffect.");
}
