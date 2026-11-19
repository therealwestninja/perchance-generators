// marble-arena/engine/collide.mjs — resolveWalls: the containment-wall collision loop, extracted VERBATIM from sim.mjs's
// inner loop so it can be ported to Rust as a BATCH — one call resolves a marble against ALL wall segments with the scan
// loop kept in Rust (where a single napi crossing does real O(N) work, unlike a per-segment leaf). Pure given its inputs
// and mutation-free to the caller: it returns the new marble state + the bounce positions (the caller wraps them into the
// events it already emits). SEQUENTIAL and order-exact: each push-out moves the marble BEFORE the next segment is tested,
// exactly as the inline loop did — so a marble touching two walls in one step resolves identically. Uses hyp (the reset)
// → bit-exact across JS/Rust. restad (velocity-dependent restitution) and applyEnglish (spin friction) are inlined here so
// the whole resolution is one self-contained portable unit; no transcendentals (Math.abs is correctly-rounded).
//
// m: { x, y, vx, vy, spin }.  c: { radius, wallRest, restCurve, restMin, spin, spinGrip, spinMax }.
// walls: a FLAT array [a0x,a0y,b0x,b0y, a1x,a1y,b1x,b1y, …] (the caller selects which walls + their order).
// → { x, y, vx, vy, spin, bounces:[bx0,by0,bx1,by1,…] }.
import { closestOnSeg, hyp } from "./segment.mjs";

export function resolveWalls(m, c, walls) {
  let x = m.x, y = m.y, vx = m.vx, vy = m.vy, spin = m.spin;
  const bounces = [];
  const n = (walls.length / 4) | 0;
  for (let i = 0; i < n; i++) {
    const b = i * 4;
    const cp = closestOnSeg(x, y, walls[b], walls[b + 1], walls[b + 2], walls[b + 3]);
    const nx = x - cp.x, ny = y - cp.y;
    const dist = hyp(nx, ny);
    if (dist < c.radius && dist > 1e-9) {
      const ux = nx / dist, uy = ny / dist;
      const pen = c.radius - dist;
      x += ux * pen; y += uy * pen;                              // push out of the wall
      const vn = vx * ux + vy * uy;
      if (vn < 0) {
        // restad(c.wallRest, vn): velocity-dependent restitution, clamped to [restMin, wallRest].
        let e;
        if (!c.restCurve) e = c.wallRest;
        else { e = c.wallRest - c.restCurve * Math.abs(vn); e = e < c.restMin ? c.restMin : (e > c.wallRest ? c.wallRest : e); }
        const j = -(1 + e) * vn; vx += j * ux; vy += j * uy;     // reflect along the normal
        // applyEnglish(ux, uy): friction trades tangential slip with spin (reads the post-reflection velocity).
        if (c.spin) {
          const tx = -uy, ty = ux;
          const vt = vx * tx + vy * ty;
          const slip = vt - spin * c.radius;
          const dvt = c.spinGrip * slip;
          vx -= tx * dvt; vy -= ty * dvt;
          spin += dvt / c.radius;
          if (spin > c.spinMax) spin = c.spinMax; else if (spin < -c.spinMax) spin = -c.spinMax;
        }
        bounces.push(x, y);                                       // a bounce at the pushed-out position
      }
    }
  }
  return { x, y, vx, vy, spin, bounces };
}

if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/collide.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b) => Math.abs(a - b) < 1e-12;
  const C = { radius: 0.5, wallRest: 0.8, restCurve: 0, restMin: 0.2, spin: false, spinGrip: 0.3, spinMax: 20 };
  // no penetration (far from the wall) → unchanged, no bounce
  let r = resolveWalls({ x: 0, y: 5, vx: 0, vy: -1, spin: 0 }, C, [-10, 0, 10, 0]);
  ok(near(r.x, 0) && near(r.y, 5) && near(r.vx, 0) && near(r.vy, -1) && r.bounces.length === 0, "no penetration → unchanged, no bounce");
  // penetrating a floor wall at y=0, moving down → pushed up to the surface + vy reflects up
  r = resolveWalls({ x: 0, y: 0.3, vx: 0, vy: -2, spin: 0 }, C, [-10, 0, 10, 0]);
  ok(near(r.y, 0.5) && r.vy > 0 && near(r.vy, 2 * 0.8) && r.bounces.length === 2, "penetrating floor → pushed to radius, vy reflects ×restitution, 1 bounce");
  // moving AWAY while overlapping (vn >= 0) → pushed out but NO velocity change, NO bounce
  r = resolveWalls({ x: 0, y: 0.3, vx: 0, vy: 2, spin: 0 }, C, [-10, 0, 10, 0]);
  ok(near(r.y, 0.5) && near(r.vy, 2) && r.bounces.length === 0, "overlap but separating → pushed out, velocity unchanged, no bounce");
  // determinism: same inputs → identical result
  const a = JSON.stringify(resolveWalls({ x: 0.1, y: 0.2, vx: 1, vy: -3, spin: 2 }, { ...C, spin: true }, [-10, 0, 10, 0, 0, -10, 0, 10]));
  const bb = JSON.stringify(resolveWalls({ x: 0.1, y: 0.2, vx: 1, vy: -3, spin: 2 }, { ...C, spin: true }, [-10, 0, 10, 0, 0, -10, 0, 10]));
  ok(a === bb, "deterministic: identical inputs → identical output");
  if (fails) { console.log("collide.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("collide.mjs self-test PASSED — resolveWalls: sequential push-out + velocity-dependent reflection + spin english over a flat wall list, bit-exact (hyp), returns new state + bounces.");
}
