// marble-arena/engine/skinbacking.mjs — a solid INNER SHELL just beneath a destructible "scutoid skin". The skin (scutoidskin.mjs)
// wraps an object in cells with GROUT gaps between them, and cells can be dented or holed; through those seams and holes the dark
// background shows as black voids. This module builds a tessellated backing shell — a grid of quads a short `depth` beneath the same
// surface — painted in the material's INTERIOR colour, so every grout line and every hole reads as FILLED material (a foil/copper/
// steel interior), never black. It is the generic "seam fill + interior backing" twin of scutoidskin: same surface.at(u,v) contract,
// same fail-open / no-NaN idiom, but one unbroken sheet instead of cells. It returns geometry DATA only — a NON-INDEXED flat triangle
// soup + one rgb per vertex — so the HOST builds the THREE mesh and places it just beneath the skin; this module imports no renderer.
//
// Rotate-45 on scutoidskin.mjs: scutoidskin carves the surface INTO cells (Voronoi tissue with grout + holes); here we reuse the same
// (u,v)→world substrate at a depth OFFSET to lay ONE continuous interior sheet behind those cells — the negative space the skin leaves.
//
// FROZEN CONTRACT:
//   buildSkinBacking(surface, opts?) -> { positions:number[], colors:number[] }
//     surface: { at(u,v)->{p:[x,y,z], up:[x,y,z]}, uWraps?:boolean }   — u ALONG ∈[0,1], v ACROSS ∈[-1,1]; up = outward unit normal
//     positions: flat non-indexed triangle soup — nU×nV quads, two tris each, pushed INWARD along -up by `depth`
//     colors:    one rgb (3 floats 0..1) per vertex — `color` with a small seeded per-QUAD brightness variation (±variation)
//   opts: { nU=40, nV=10, depth=0.1, color=0x555b63, variation=0.1, seed=7, uWraps }
//
// WINDING: the shell is wound so its triangles face OUTWARD (along +up, toward a viewer looking INWARD through a hole/grout gap). The
// handedness of a quad's default winding depends on how the surface parametrizes (u,v), which is unknown a priori, so we test the FIRST
// valid quad's first-triangle normal against that quad's surface `up` and FLIP THE WHOLE SHELL once if it faces away (dot < 0). One
// decision governs every quad (a surface's handedness is uniform), matching "flip the whole shell if needed".
//
// Coordinate convention: the surface owns 3D; this module walks (u,v) ∈ [0,1]×[-1,1] in parameter space. PURE: no DOM, no THREE, no
// Date, no Math.random (mulberry32 only). Deterministic (same surface+opts => byte-identical data). CSP-safe. Fail-open: junk / NaN /
// a degenerate surface => a safe { positions:[], colors:[] } (or a valid partial that simply skips bad quads), never a throw, never NaN.

// ── finite guards (fail-open) ──
const _fin = (v) => typeof v === "number" && Number.isFinite(v);
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };            // coerce; non-finite -> default
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ── deterministic PRNG (ported verbatim — no Math.random) ──
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── buildSkinBacking(surface, opts?) -> { positions, colors } (DATA only) ──
export function buildSkinBacking(surface, opts = {}) {
  try {
    if (!surface || typeof surface.at !== "function") return { positions: [], colors: [] };
    const o = (opts && typeof opts === "object") ? opts : {};

    const MAX_U = 512, MAX_V = 128;   // FAIL-SAFE cap: a huge nU/nV must not OOM/hang the host (mirrors scutoidskin's cap)
    const nU = Math.min(MAX_U, Math.max(1, Math.round(_n(o.nU, 40))));
    const nV = Math.min(MAX_V, Math.max(1, Math.round(_n(o.nV, 10))));
    const depth = Math.max(0, _n(o.depth, 0.1));    // clamp >= 0 so a negative depth can't build the shell on the WRONG side (outside the skin)
    const margin = _clamp(_n(o.margin, 0), 0, 0.49); // inset the v-domain so the shell tucks under the skin's own margin (no overhang rim)
    const variation = Math.max(0, _n(o.variation, 0.1));
    const seed = (_n(o.seed, 7) >>> 0) || 1;
    const rng = mulberry32(seed);

    // interior colour: hex -> rgb 0..1 (every vertex starts here, then a per-quad brightness scales it).
    const hex = (_n(o.color, 0x555b63) >>> 0) & 0xffffff;
    const baseR = ((hex >> 16) & 0xff) / 255;
    const baseG = ((hex >> 8) & 0xff) / 255;
    const baseB = (hex & 0xff) / 255;

    const positions = [];
    const colors = [];

    // a valid, inward-pushed grid point: surface.at(u,v).p displaced by `depth` along -up. null if the sample is junk/NaN (fail-open).
    const okVec = (a) => Array.isArray(a) && a.length >= 3 && _fin(a[0]) && _fin(a[1]) && _fin(a[2]);
    const at = (u, v) => {
      const r = surface.at(u, v);
      if (!r || !okVec(r.p) || !okVec(r.up)) return null;
      const p = r.p, up = r.up;
      const q = [p[0] - up[0] * depth, p[1] - up[1] * depth, p[2] - up[2] * depth];
      return (_fin(q[0]) && _fin(q[1]) && _fin(q[2])) ? { q, up } : null;
    };

    // WINDING decided once, from the first valid quad's first-triangle normal vs its surface `up` (handedness unknown a priori).
    let flip = null;
    const decideFlip = (p00, p10, p11, up) => {
      // normal of the default-wound first triangle (p00, p10, p11) = (p10-p00) × (p11-p00)
      const ux = p10[0] - p00[0], uy = p10[1] - p00[1], uz = p10[2] - p00[2];
      const wx = p11[0] - p00[0], wy = p11[1] - p00[1], wz = p11[2] - p00[2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const mag = Math.hypot(nx, ny, nz);
      if (!(mag > 1e-9)) return null;                          // DEGENERATE quad (collinear/coincident — e.g. a pole/dome seam): no winding info, skip it
      const dot = (nx * up[0] + ny * up[1] + nz * up[2]) / mag; // want the shell to face +up (outward, toward the viewer)
      return dot < 0;                                          // faces away -> flip the whole shell
    };

    const pushV = (p, r, g, b) => { positions.push(p[0], p[1], p[2]); colors.push(r, g, b); };

    const du = 1 / nU;
    const vLo = -1 + margin, vHi = 1 - margin;                 // v ∈ [-1,1] inset by margin (tuck under the skin)
    const dv = (vHi - vLo) / nV;
    for (let iu = 0; iu < nU; iu++) {
      const u0 = iu * du, u1 = (iu + 1) * du;
      for (let iv = 0; iv < nV; iv++) {
        const v0 = vLo + iv * dv, v1 = vLo + (iv + 1) * dv;
        const s00 = at(u0, v0), s10 = at(u1, v0), s01 = at(u0, v1), s11 = at(u1, v1);
        // one rng draw per quad — keeps the per-quad brightness deterministic and the stream stable even when a quad is skipped.
        const bright = 1 + (rng() * 2 - 1) * variation;        // ±variation around 1; variation 0 => exactly 1 (the null control)
        if (!s00 || !s10 || !s01 || !s11) continue;            // skip a quad with any bad corner (valid partial, never NaN)

        const p00 = s00.q, p10 = s10.q, p01 = s01.q, p11 = s11.q;
        if (flip === null) { const d = decideFlip(p00, p10, p11, s00.up); if (d !== null) flip = d; }   // decide on the first NON-degenerate quad

        const r = _clamp(baseR * bright, 0, 1);
        const g = _clamp(baseG * bright, 0, 1);
        const b = _clamp(baseB * bright, 0, 1);

        if (!flip) {
          // tri 1: p00, p10, p11   tri 2: p00, p11, p01
          pushV(p00, r, g, b); pushV(p10, r, g, b); pushV(p11, r, g, b);
          pushV(p00, r, g, b); pushV(p11, r, g, b); pushV(p01, r, g, b);
        } else {
          // reversed winding (faces the other way)
          pushV(p00, r, g, b); pushV(p11, r, g, b); pushV(p10, r, g, b);
          pushV(p00, r, g, b); pushV(p01, r, g, b); pushV(p11, r, g, b);
        }
      }
    }

    return { positions, colors };
  } catch (_e) {
    return { positions: [], colors: [] };
  }
}

// ── guarded self-test — `node engine/skinbacking.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/skinbacking.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const hashNums = (arr) => { let h = 0x811c9dc5 >>> 0; for (let i = 0; i < arr.length; i++) { const s = (Math.round(arr[i] * 1e9) / 1e9).toString(); for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; } h ^= 44; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
  const variance = (xs) => { if (xs.length < 2) return 0; let m = 0; for (const x of xs) m += x; m /= xs.length; let s = 0; for (const x of xs) s += (x - m) * (x - m); return s / xs.length; };

  // a FLAT strip manifold: u -> x along, v -> z across (half-width 6), up = +y.
  const flat = { at: (u, v) => ({ p: [u * 40, 0, v * 6], up: [0, 1, 0] }), uWraps: true };

  // ════ GATE 1 — a flat strip builds a finite, well-formed shell ════
  const bk = buildSkinBacking(flat);
  ok(bk.positions.length > 0, `builds geometry (positions.length=${bk.positions.length})`);
  ok(bk.positions.length === 40 * 10 * 2 * 3 * 3, `default nU=40×nV=10 => ${40 * 10 * 2 * 3 * 3} position floats (got ${bk.positions.length})`);
  ok(bk.positions.every(Number.isFinite), "all positions finite");
  ok(bk.colors.length === bk.positions.length, `one rgb per vertex (colors ${bk.colors.length} == positions ${bk.positions.length})`);
  ok(bk.colors.every((c) => c >= 0 && c <= 1), "all colour channels in [0,1]");

  // ════ GATE 2 — the shell sits BELOW the surface by `depth` (flat strip up=+y => mean y ≈ -depth) ════
  const meanY = (mesh) => { let s = 0, n = 0; for (let i = 1; i < mesh.positions.length; i += 3) { s += mesh.positions[i]; n++; } return n ? s / n : NaN; };
  ok(Math.abs(meanY(bk) - (-0.1)) < 1e-9, `default depth 0.1 => mean vertex y ${meanY(bk).toFixed(4)} ≈ -0.1`);
  const deep = buildSkinBacking(flat, { depth: 0.5 });
  ok(Math.abs(meanY(deep) - (-0.5)) < 1e-9, `depth 0.5 => mean vertex y ${meanY(deep).toFixed(4)} ≈ -0.5 (offset scales)`);

  // ════ GATE 3 — base colour: 0xff0000 => red-dominant mean vertex colour (r ≫ g,b) ════
  const meanRGB = (mesh) => { let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < mesh.colors.length; i += 3) { r += mesh.colors[i]; g += mesh.colors[i + 1]; b += mesh.colors[i + 2]; n++; } return n ? [r / n, g / n, b / n] : [0, 0, 0]; };
  const red = buildSkinBacking(flat, { color: 0xff0000 });
  const [rr, rg, rb] = meanRGB(red);
  ok(rr > 0.5 && rr > rg * 20 && rr > rb * 20, `color 0xff0000 => mean colour red-dominant (r=${rr.toFixed(3)} ≫ g=${rg.toFixed(3)}, b=${rb.toFixed(3)})`);
  const [dr, dg, db] = meanRGB(bk);
  ok(dr > 0.25 && dg > 0.25 && db > 0.25 && Math.abs(dr - 0x55 / 255) < 0.05, `default color 0x555b63 => greyish mean (${dr.toFixed(3)},${dg.toFixed(3)},${db.toFixed(3)})`);

  // ════ GATE 4 — ★ VARIATION null control: variation:0 => flat colour (zero variance); variation:0.3 => measurable variance ════
  // per-quad brightness proxy = each quad's first-vertex r channel (quad = 18 floats = 6 verts × 3).
  const quadBrights = (mesh) => { const xs = []; for (let i = 0; i < mesh.colors.length; i += 18) xs.push(mesh.colors[i]); return xs; };
  const flatCol = buildSkinBacking(flat, { variation: 0 });
  const varCol = buildSkinBacking(flat, { variation: 0.3 });
  // (a) within a quad, variation:0 => all 6 vertices identical; and across the WHOLE mesh every vertex is the exact same colour.
  const firstR = flatCol.colors[0], firstG = flatCol.colors[1], firstB = flatCol.colors[2];
  let allSame = true;
  for (let i = 0; i < flatCol.colors.length; i += 3) { if (flatCol.colors[i] !== firstR || flatCol.colors[i + 1] !== firstG || flatCol.colors[i + 2] !== firstB) { allSame = false; break; } }
  ok(allSame, "★ variation:0 null control => EVERY vertex is the exact same colour (zero per-quad variance)");
  ok(variance(quadBrights(flatCol)) < 1e-24, `★ variation:0 => zero across-quad brightness variance (${variance(quadBrights(flatCol))}) — float-mean noise only`);
  // (b) variation:0.3 => quads differ measurably; but within any single quad the 6 vertices still share one brightness.
  ok(variance(quadBrights(varCol)) > 1e-6, `★ variation:0.3 => measurable across-quad brightness variance (${variance(quadBrights(varCol)).toFixed(6)})`);
  let within = true;
  for (let i = 0; i < varCol.colors.length; i += 18) { for (let k = 3; k < 18; k += 3) { if (varCol.colors[i] !== varCol.colors[i + k]) { within = false; break; } } if (!within) break; }
  ok(within, "variation:0.3 => within a quad all 6 vertices share one brightness (per-QUAD, not per-vertex)");

  // ════ GATE 5 — WINDING faces outward (+up): first triangle's normal dots > 0 with the surface up ════
  {
    const P = bk.positions;
    const a = [P[0], P[1], P[2]], b = [P[3], P[4], P[5]], c = [P[6], P[7], P[8]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    ok(ny > 0, `★ winding faces outward: first-triangle normal y ${ny.toFixed(3)} > 0 (toward a viewer looking in through a hole)`);
    // a surface parametrized with the OPPOSITE handedness must flip and ALSO end up facing +up (same visible result).
    const flipped = { at: (u, v) => ({ p: [v * 6, 0, u * 40], up: [0, 1, 0] }), uWraps: true };   // u/v swapped => other handedness
    const fb = buildSkinBacking(flipped);
    const q = fb.positions;
    const a2 = [q[0], q[1], q[2]], b2 = [q[3], q[4], q[5]], c2 = [q[6], q[7], q[8]];
    const ux2 = b2[0] - a2[0], uy2 = b2[1] - a2[1], uz2 = b2[2] - a2[2];
    const wx2 = c2[0] - a2[0], wy2 = c2[1] - a2[1], wz2 = c2[2] - a2[2];
    const ny2 = uz2 * wx2 - ux2 * wz2;
    ok(ny2 > 0, `★ winding null control: an opposite-handed surface still faces +up (normal y ${ny2.toFixed(3)} > 0) — the flip triggers`);
  }

  // ════ GATE 6 — DETERMINISM: same opts twice => byte-identical positions + colors ════
  const again = buildSkinBacking(flat, { color: 0xff0000, variation: 0.3, seed: 7 });
  const once = buildSkinBacking(flat, { color: 0xff0000, variation: 0.3, seed: 7 });
  ok(hashNums(again.positions) === hashNums(once.positions) && hashNums(again.colors) === hashNums(once.colors), "determinism: same opts => identical positions + colors");
  const seedB = buildSkinBacking(flat, { color: 0xff0000, variation: 0.3, seed: 99 });
  ok(hashNums(seedB.colors) !== hashNums(once.colors), "seed changes the brightness pattern (the variation is actually seeded)");

  // ════ GATE 7 — FAIL-OPEN: junk / NaN / degenerate => a safe { positions,colors } with matching finite lengths, never a throw ════
  let threw = false;
  try {
    buildSkinBacking(null); buildSkinBacking(undefined); buildSkinBacking({}); buildSkinBacking("nope"); buildSkinBacking(42);
    buildSkinBacking(flat, null); buildSkinBacking(flat, "x"); buildSkinBacking(flat, { nU: NaN, nV: -3, depth: NaN, variation: NaN, seed: NaN, color: NaN });
    buildSkinBacking({ at: () => ({ p: [NaN, NaN, NaN], up: [0, 1, 0] }) });
    buildSkinBacking({ at: () => null });
    buildSkinBacking({ at: () => ({ p: [0, 0, 0], up: [NaN, NaN, NaN] }) });
    buildSkinBacking({ at: () => { throw new Error("boom"); } });
  } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: junk surface / junk opts / NaN sample / throwing surface never throw");
  const safe = (mesh) => Array.isArray(mesh.positions) && Array.isArray(mesh.colors) && mesh.colors.length === mesh.positions.length && mesh.positions.every(Number.isFinite) && mesh.colors.every(Number.isFinite);
  ok(safe(buildSkinBacking(null)), "fail-open: null surface => safe empty { positions,colors }");
  ok(safe(buildSkinBacking({ at: () => ({ p: [NaN, 0, 0], up: [0, 1, 0] }) })), "fail-open: a NaN-returning surface never leaks NaN (safe, finite)");
  ok(buildSkinBacking(null).positions.length === 0, "fail-open: no-surface build is empty");
  // a PARTIALLY-bad surface (NaN only on the far half) => a valid PARTIAL shell: the good quads still build, finite, matched lengths.
  const half = { at: (u, v) => ({ p: u < 0.5 ? [u * 40, 0, v * 6] : [NaN, NaN, NaN], up: [0, 1, 0] }), uWraps: true };
  const partial = buildSkinBacking(half);
  ok(safe(partial) && partial.positions.length > 0 && partial.positions.length < bk.positions.length, `fail-open: a half-NaN surface yields a VALID PARTIAL shell (${partial.positions.length} < ${bk.positions.length} floats), not empty, not NaN`);

  // ════ GATE 8 — nU/nV actually tessellate (quad count scales) ════
  const coarse = buildSkinBacking(flat, { nU: 4, nV: 2 });
  ok(coarse.positions.length === 4 * 2 * 2 * 3 * 3, `nU=4×nV=2 => ${4 * 2 * 2 * 3 * 3} floats (got ${coarse.positions.length})`);

  // ════ GATE 9 — factory-debug regressions: pole-seam winding (DEFECT 1), cell cap (DEFECT 4), depth clamp (DEFECT 3), margin inset ════
  {
    const Rr = 5;   // a POLE-SEAM dome: u=azimuth (NEGATIVE handedness => a naive no-flip faces INWARD), v=-1 is the pole (first quad collapses to zero area)
    const dome = { uWraps: true, at: (u, v) => { const az = -u * 2 * Math.PI, pol = ((v + 1) / 2) * (Math.PI / 2); const cp = Math.cos(pol), sp = Math.sin(pol), ca = Math.cos(az), sa = Math.sin(az); return { p: [Rr * cp * ca, Rr * sp, Rr * cp * sa], up: [cp * ca, sp, cp * sa] }; } };
    const dm = buildSkinBacking(dome, { nU: 24, nV: 12, depth: 0.2 });
    let out = 0, tot = 0; const P = dm.positions;
    for (let i = 0; i + 9 <= P.length; i += 9) { const ax = P[i], ay = P[i + 1], az = P[i + 2], bx = P[i + 3], by = P[i + 4], bz = P[i + 5], cx = P[i + 6], cy = P[i + 7], cz = P[i + 8]; const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az; const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3, ml = Math.hypot(mx, my, mz) || 1; if (nx * mx / ml + ny * my / ml + nz * mz / ml > 0) out++; tot++; }
    ok(tot > 0 && out / tot > 0.8, `★ DEFECT 1 regression: pole-seam dome caps face OUTWARD (${(100 * out / tot).toFixed(0)}% > 80%) — the degenerate first quad no longer poisons the winding flip`);
    const t0 = Date.now(); const huge = buildSkinBacking(flat, { nU: 100000, nV: 100000 }); const dt = Date.now() - t0;
    ok(huge.positions.length <= 512 * 128 * 2 * 3 * 3 && dt < 3000, `★ DEFECT 4 regression: huge nU/nV capped (${huge.positions.length / 18} quads <= ${512 * 128}) in ${dt}ms`);
    const neg = buildSkinBacking(flat, { depth: -0.5 }); let my2 = 0, n2 = 0; for (let i = 1; i < neg.positions.length; i += 3) { my2 += neg.positions[i]; n2++; } my2 /= n2;
    ok(my2 >= -1e-9, `★ DEFECT 3 regression: depth<0 clamped to >=0 (mean y ${my2.toFixed(3)}, not built OUTSIDE the skin)`);
    const marg = buildSkinBacking(flat, { margin: 0.1 }); let maxZ = 0; for (let i = 2; i < marg.positions.length; i += 3) maxZ = Math.max(maxZ, Math.abs(marg.positions[i]));
    ok(maxZ < 6 - 1e-6, `★ margin insets the v-domain (max |z| ${maxZ.toFixed(2)} < 6 = the un-inset half-width — the shell tucks under the skin)`);
  }

  if (fails) { console.log("skinbacking.mjs self-test — " + fails + " FAIL(s)"); process.exit(1); }
  console.log("skinbacking.mjs self-test PASSED — a solid INNER SHELL beneath the scutoid skin: an nU×nV quad grid pushed INWARD along -up by `depth`, painted in the material interior colour so grout seams + holes read as FILLED material not black; proven vs null controls — depth offset puts the sheet at mean y ≈ -depth, variation:0 => every vertex the exact same colour (zero across-quad variance) while variation:0.3 => measurable per-quad brightness variance, winding faces OUTWARD (+up) and an opposite-handed surface flips to the same visible facing; deterministic (seeded per-quad brightness), one rgb per vertex, fail-open on junk/NaN/throwing surfaces (empty or valid-partial, never a throw, never NaN).");
}
