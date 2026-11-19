// Flat-interface perf test: JS resolveWallsBatch vs the hand-written Rust zero-copy Float64Array resolveWallsBatch.
// (1) bit-exact verify, (2) honest bench of one-crossing-per-step Rust vs staying-in-JS on a realistic workload.
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const rust = require("./collide_rs.node");

// JS reference batch (kept here, in the DEV harness — NOT in the shipped engine/collide.mjs, per harness-out-of-ship).
// Same math as engine/collide.mjs resolveWalls, applied to every marble over flat arrays; the Rust port matches it bit-for-bit.
function jsBatch(marbles, cfg, walls, bounces) {
  const radius = cfg[0], wallRest = cfg[1], restCurve = cfg[2], restMin = cfg[3], spinOn = cfg[4] !== 0, spinGrip = cfg[5], spinMax = cfg[6];
  const nW = (walls.length / 4) | 0, nM = (marbles.length / 5) | 0, cap = (bounces.length / 3) | 0;
  let nb = 0;
  for (let mi = 0; mi < nM; mi++) {
    const o = mi * 5;
    let x = marbles[o], y = marbles[o + 1], vx = marbles[o + 2], vy = marbles[o + 3], spin = marbles[o + 4];
    for (let i = 0; i < nW; i++) {
      const b = i * 4;
      const ax = walls[b], ay = walls[b + 1], bx = walls[b + 2], by = walls[b + 3];
      const dx = bx - ax, dy = by - ay;
      const s = dx * dx + dy * dy, l2 = s || 1e-9;
      let t = ((x - ax) * dx + (y - ay) * dy) / l2; if (t < 0) t = 0; else if (t > 1) t = 1;
      const nx = x - (ax + dx * t), ny = y - (ay + dy * t);
      const dist = Math.sqrt(nx * nx + ny * ny);
      if (dist < radius && dist > 1e-9) {
        const ux = nx / dist, uy = ny / dist, pen = radius - dist;
        x += ux * pen; y += uy * pen;
        const vn = vx * ux + vy * uy;
        if (vn < 0) {
          let e; if (!restCurve) e = wallRest; else { e = wallRest - restCurve * Math.abs(vn); e = e < restMin ? restMin : (e > wallRest ? wallRest : e); }
          const j = -(1 + e) * vn; vx += j * ux; vy += j * uy;
          if (spinOn) {
            const tx = -uy, ty = ux, vt = vx * tx + vy * ty, slip = vt - spin * radius, dvt = spinGrip * slip;
            vx -= tx * dvt; vy -= ty * dvt; spin += dvt / radius;
            if (spin > spinMax) spin = spinMax; else if (spin < -spinMax) spin = -spinMax;
          }
          if (nb < cap) { bounces[nb * 3] = mi; bounces[nb * 3 + 1] = x; bounces[nb * 3 + 2] = y; nb++; }
        }
      }
    }
    marbles[o] = x; marbles[o + 1] = y; marbles[o + 2] = vx; marbles[o + 3] = vy; marbles[o + 4] = spin;
  }
  return nb;
}

// realistic arena: a 20-vertex ring → 20 wall segments; NM marbles placed just inside random walls (so many penetrate).
// NM is swept to find the crossover scale where the Rust napi crossing finally pays off (marble-arena runs 7–28 marbles).
const NV = 20, R = 6, NM = Number(process.argv[2] || 28);
const verts = [];
for (let k = 0; k < NV; k++) verts.push([Math.cos(k / NV * 2 * Math.PI) * R, Math.sin(k / NV * 2 * Math.PI) * R]);
const walls = new Float64Array(NV * 4);
for (let k = 0; k < NV; k++) { const a = verts[k], b = verts[(k + 1) % NV]; walls[k * 4] = a[0]; walls[k * 4 + 1] = a[1]; walls[k * 4 + 2] = b[0]; walls[k * 4 + 3] = b[1]; }
const cfg = new Float64Array([0.42, 0.8, 0.12, 0.3, 1, 0.35, 20]); // radius,wallRest,restCurve,restMin,spin,spinGrip,spinMax
// template marbles: just inside a wall midpoint, moving outward (penetrating) — the real per-frame case
const tmpl = new Float64Array(NM * 5);
let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (let i = 0; i < NM; i++) {
  const k = i % NV, a = verts[k], b = verts[(k + 1) % NV]; const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const f = 0.93 + rnd() * 0.05;
  tmpl[i * 5] = mx * f; tmpl[i * 5 + 1] = my * f; tmpl[i * 5 + 2] = mx * (0.3 + rnd()); tmpl[i * 5 + 3] = my * (0.3 + rnd()); tmpl[i * 5 + 4] = (rnd() - 0.5) * 4;
}
const cap = NM * 4;

// ---- (1) VERIFY bit-exact ----
const jsM = Float64Array.from(tmpl), jsB = new Float64Array(cap * 3);
const ruM = Float64Array.from(tmpl), ruB = new Float64Array(cap * 3);
const nbJs = jsBatch(jsM, cfg, walls, jsB);
const nbRu = rust.resolveWallsBatch(ruM, cfg, walls, ruB);
let exact = nbJs === nbRu;
for (let i = 0; i < jsM.length; i++) if (jsM[i] !== ruM[i]) exact = false;
for (let i = 0; i < nbJs * 3; i++) if (jsB[i] !== ruB[i]) exact = false;
console.log("VERIFY: " + (exact ? "BIT-EXACT ✓" : "MISMATCH ✗") + "  (nbJs=" + nbJs + " nbRu=" + nbRu + ", " + NM + " marbles × " + NV + " walls)");

// ---- (2) BENCH: time one batch step (reset marbles each iter, counted in both equally) ----
function timeIt(fn, label) {
  const M = new Float64Array(NM * 5), B = new Float64Array(cap * 3);
  for (let w = 0; w < 5000; w++) { M.set(tmpl); fn(M, cfg, walls, B); }           // warm up
  const t0 = process.hrtime.bigint(); let iters = 0;
  while (process.hrtime.bigint() - t0 < 1500000000n) { M.set(tmpl); fn(M, cfg, walls, B); iters++; }
  const ns = Number(process.hrtime.bigint() - t0) / iters;
  console.log("  " + label.padEnd(18) + ns.toFixed(0).padStart(6) + " ns/step   (" + iters.toLocaleString() + " steps)");
  return ns;
}
console.log("BENCH (one full collision step = all " + NM + " marbles vs " + NV + " walls):");
const jsNs = timeIt(jsBatch, "JS batch");
const ruNs = timeIt(rust.resolveWallsBatch, "Rust batch (napi)");
console.log("\nspeedup Rust/JS: " + (jsNs / ruNs).toFixed(2) + "x  " + (ruNs < jsNs ? "(Rust faster)" : "(JS faster — crossing overhead not amortized at this scale)"));
