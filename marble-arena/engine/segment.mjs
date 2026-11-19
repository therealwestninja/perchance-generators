// marble-arena/engine/segment.mjs — closestOnSeg: the point→segment projection, the collision primitive the sim uses to
// resolve a marble against every wall / paddle / rail / obstacle edge. Extracted from sim.mjs VERBATIM (byte-identical: the
// determinism fingerprint must not move). PURE ARITHMETIC — only +,-,*,/ and a clamp, NO transcendentals (no hypot/trig) —
// so it is the first clean target for the JS→Rust port: IEEE-754 correctly-rounded ops agree bit-for-bit across V8 and Rust,
// it RETURNS its result (no in-place mutation, so rust-anything's return-diff sees everything), and it takes/returns plain
// numbers (no class identity across the napi boundary). Returns {x,y,t}: the closest point on segment a→b to (px,py), and the
// clamped parameter t∈[0,1]. Degenerate (zero-length) segment → L2 falls open to 1e-9 so t is finite (→ the a endpoint).
export function closestOnSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay; const L2 = dx * dx + dy * dy || 1e-9;
  let t = ((px - ax) * dx + (py - ay) * dy) / L2; if (t < 0) t = 0; else if (t > 1) t = 1;
  return { x: ax + dx * t, y: ay + dy * t, t };
}

// Shared 2D distance for the DETERMINISM RESET. `Math.sqrt(dx*dx + dy*dy)` computes the SAME bits as Rust's
// `(dx*dx + dy*dy).sqrt()` (sqrt, * and + are all IEEE-754 correctly-rounded), so the sim ports bit-exact — unlike
// `Math.hypot`, whose own correctly-rounded implementation diverges from Rust's `f64::hypot` at the last ULP. Arena-scale
// values never overflow dx*dx+dy*dy, so the naive form is safe here. Replacing Math.hypot with this MOVES the determinism
// baseline ON PURPOSE (the accepted reset) — the fingerprint is re-stamped, the game stays mechanically identical.
export function hyp(dx, dy) { return Math.sqrt(dx * dx + dy * dy); }

if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/segment.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b) => Math.abs(a - b) < 1e-12;
  // midpoint projection
  let r = closestOnSeg(5, 5, 0, 0, 10, 0); ok(near(r.x, 5) && near(r.y, 0) && near(r.t, 0.5), "foot of perpendicular at the midpoint");
  // clamp before a
  r = closestOnSeg(-3, 2, 0, 0, 10, 0); ok(r.t === 0 && near(r.x, 0) && near(r.y, 0), "t clamps to 0 before the start");
  // clamp past b
  r = closestOnSeg(13, 2, 0, 0, 10, 0); ok(r.t === 1 && near(r.x, 10) && near(r.y, 0), "t clamps to 1 past the end");
  // degenerate (zero-length) segment → finite, at a
  r = closestOnSeg(4, 4, 2, 2, 2, 2); ok(Number.isFinite(r.t) && near(r.x, 2) && near(r.y, 2), "zero-length segment → finite t, the a endpoint");
  // diagonal segment
  r = closestOnSeg(0, 2, 0, 0, 2, 2); ok(near(r.t, 0.5) && near(r.x, 1) && near(r.y, 1), "diagonal: projects to the midpoint");
  if (fails) { console.log("segment.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("segment.mjs self-test PASSED — closestOnSeg projects+clamps onto a segment, pure arithmetic, degenerate-safe.");
}
