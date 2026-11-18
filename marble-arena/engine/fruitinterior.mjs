// marble-arena/engine/fruitinterior.mjs — the ORGANIC STRAWBERRY INTERIOR: a tessellated INNER SHELL that sits just beneath the
// destructible scutoid skin (scutoidskin.mjs), so when cells are dented or holed the viewer sees THROUGH to flesh. Design-only,
// reconstructed from a Blender procedural-fruit study: a pale pith core blending out to red rind flesh, a grainy Voronoi-ish
// per-cell variation so it reads as many little flesh cells (not a smooth gradient), and a golden-angle (Vogel/sunflower) ring of
// dark embedded seeds (achenes). It returns geometry DATA only — a NON-INDEXED flat triangle soup + one rgb per vertex — so the
// host builds the THREE mesh and places it a hair inside the skin; this module imports no renderer.
//
// WRAPS THE SAME SURFACE AS THE SKIN: supply `surface.at(u,v) -> {p:[x,y,z], up:[x,y,z]}` with u ALONG ∈[0,1], v ACROSS ∈[-1,1]
// and `up` the outward unit normal. We build an nU×nV quad grid, push each grid vertex INWARD along -up by `depth` so the shell
// nests just inside the skin, and colour it the strawberry way. Two triangles per quad, flat [x,y,z,…] soup, rgb per vertex.
//
// Rotate-45 on scutoidskin.mjs: the skin is the destructible OUTER crust over a surface; this is the organic INNER shell under it,
// built over the identical surface.at(u,v) contract with the same finite-guard / mulberry32 / fail-open house idiom.
//
// FROZEN CONTRACT:
//   buildFruitInterior(surface, opts?) -> { positions:number[], colors:number[] }
//     surface: { at(u,v)->{p:[x,y,z], up:[x,y,z]}, uWraps?:boolean }   (u ALONG ∈[0,1], v ACROSS ∈[-1,1]; up = outward unit normal)
//     opts: { nU=48, nV=14, depth=0.12, seed=7, seeds=40, seedRadius=0.03, coreColor=0xf2d9c8, fleshColor=0xd8463e,
//             seedColor=0x3a2a1a, grain=0.12, juice=0.06, uWraps }
//     positions: flat NON-INDEXED triangle soup [x,y,z,x,y,z,…]; colors: one rgb (3 floats 0..1) per vertex, same length.
//
// WINDING: handedness isn't known a priori, so we TEST — take the first valid quad's first triangle, compute its normal, and if
// it faces AWAY from the surface `up` at that corner we FLIP the whole shell (reverse every triangle). Result: the caps face
// OUTWARD, toward a viewer looking in through a hole/grout gap in the skin.
//
// PURE: no DOM, no THREE, no Date, no Math.random (mulberry32 only). Deterministic (same surface+opts => byte-identical arrays).
// CSP-safe. Fail-open: a null/degenerate surface, junk opts, or a surface returning NaN/junk from at() => a safe {positions:[],
// colors:[]} (or a valid partial — quads with any non-finite corner are skipped), NEVER a throw.

// ── finite guards (fail-open) ──
const _fin = (v) => typeof v === "number" && Number.isFinite(v);
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };            // coerce; non-finite -> default
const _pos = (v, d) => { const x = +v; return (Number.isFinite(x) && x > 0) ? x : d; }; // finite > 0 or default
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const _hex = (v, d) => { const h = (typeof v === "number" && Number.isFinite(v)) ? (v >>> 0) : (d >>> 0); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; };
const _okVec = (a) => Array.isArray(a) && a.length >= 3 && _fin(a[0]) && _fin(a[1]) && _fin(a[2]);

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

// ── buildFruitInterior(surface, opts?) -> { positions, colors } (DATA only) ──
export function buildFruitInterior(surface, opts = {}) {
  try {
    if (!surface || typeof surface.at !== "function") return { positions: [], colors: [] };
    const o = (opts && typeof opts === "object") ? opts : {};

    const MAX_U = 512, MAX_V = 128;   // FAIL-SAFE cap (mirrors scutoidskin): a huge nU/nV must not OOM/hang the host
    const nU = Math.min(MAX_U, Math.max(1, Math.round(_pos(o.nU, 48))));
    const nV = Math.min(MAX_V, Math.max(1, Math.round(_pos(o.nV, 14))));
    const depth = Math.max(0, _n(o.depth, 0.12));    // >= 0 so a negative depth can't build the shell OUTSIDE the skin
    const margin = _clamp(_n(o.margin, 0), 0, 0.49); // inset the v-domain so the shell tucks under the skin's own margin
    const vLo = -1 + margin, vSpan = 2 - 2 * margin;
    const seed = (_n(o.seed, 7) >>> 0) || 1;
    const seeds = Math.min(512, Math.max(0, Math.round(_n(o.seeds, 40))));   // cap seeds (seed-proximity is O(verts×seeds); a strawberry needs ~100, not thousands)
    const seedRadius = _pos(o.seedRadius, 0.03);
    const grain = _n(o.grain, 0.12);
    const juice = _clamp(_n(o.juice, 0.06), 0, 1);
    const core = _hex(o.coreColor, 0xf2d9c8);   // pale pith (|v|->0)
    const flesh = _hex(o.fleshColor, 0xd8463e); // red rind  (|v|->1)
    const seedCol = _hex(o.seedColor, 0x3a2a1a); // dark achene

    const GU = nU + 1, GV = nV + 1;

    // ── sample the grid, pushing each vertex INWARD along -up by depth; mark any NaN/junk sample invalid (fail-open partial). ──
    const pts = new Array(GU * GV);
    const good = new Array(GU * GV);
    for (let iu = 0; iu < GU; iu++) {
      const u = iu / nU;                         // u ALONG ∈ [0,1]
      for (let iv = 0; iv < GV; iv++) {
        const v = vLo + vSpan * iv / nV;         // v ACROSS ∈ [-1,1], inset by margin
        const idx = iu * GV + iv;
        const r = surface.at(u, v);
        if (!r || !_okVec(r.p) || !_okVec(r.up)) { good[idx] = false; pts[idx] = null; continue; }
        let ux = r.up[0], uy = r.up[1], uz = r.up[2];
        const len = Math.hypot(ux, uy, uz);
        if (len > 1e-12) { ux /= len; uy /= len; uz /= len; }          // defensive unit-normal
        const px = r.p[0] - ux * depth, py = r.p[1] - uy * depth, pz = r.p[2] - uz * depth;
        if (!_fin(px) || !_fin(py) || !_fin(pz)) { good[idx] = false; pts[idx] = null; continue; }
        good[idx] = true; pts[idx] = [px, py, pz];
      }
    }

    // ── seed ring: `seeds` achene points over the (u,v) domain by the GOLDEN ANGLE (Vogel sunflower spiral). seeds:0 => none. ──
    const GOLDEN = Math.PI * (3 - Math.sqrt(5));
    const seedPts = [];
    for (let k = 0; k < seeds; k++) {
      const rr = Math.sqrt((k + 0.5) / seeds);   // radius-param spreads across the domain
      const ang = k * GOLDEN;
      seedPts.push([0.5 + 0.5 * rr * Math.cos(ang), rr * Math.sin(ang)]); // u∈[0,1], v∈[-1,1]
    }

    // vertex colour: flesh gradient (lerp core->flesh in BYTE space by |v|) * per-quad grain brightness, darkened toward seedColor
    // near any achene, then a subtle juice sheen toward white.
    const vertColor = (u, v, gFac) => {
      const t = _clamp(Math.abs(v), 0, 1);
      let r = (core[0] + (flesh[0] - core[0]) * t) / 255;
      let g = (core[1] + (flesh[1] - core[1]) * t) / 255;
      let b = (core[2] + (flesh[2] - core[2]) * t) / 255;
      r *= gFac; g *= gFac; b *= gFac;                                  // grainy per-cell brightness
      let st = 0;                                                       // strongest nearby achene
      for (let s = 0; s < seedPts.length; s++) {
        const du = u - seedPts[s][0], dv = v - seedPts[s][1];
        const d = Math.hypot(du, dv);
        if (d < seedRadius) { const tt = 1 - d / seedRadius; if (tt > st) st = tt; }
      }
      if (st > 0) { r += (seedCol[0] / 255 - r) * st; g += (seedCol[1] / 255 - g) * st; b += (seedCol[2] / 255 - b) * st; }
      r += (1 - r) * juice; g += (1 - g) * juice; b += (1 - b) * juice; // wet sheen
      return [_clamp(r, 0, 1), _clamp(g, 0, 1), _clamp(b, 0, 1)];
    };

    // ── WINDING: find the first valid quad, test its first triangle normal vs surface up; flip the whole shell if it faces inward. ──
    let flip = false;
    findFlip: for (let iu = 0; iu < nU; iu++) {
      for (let iv = 0; iv < nV; iv++) {
        const i00 = iu * GV + iv, i10 = (iu + 1) * GV + iv, i11 = (iu + 1) * GV + (iv + 1);
        if (!(good[i00] && good[i10] && good[i11])) continue;
        const a = pts[i00], b = pts[i10], c = pts[i11];
        const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
        const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (!(Math.hypot(nx, ny, nz) > 1e-9)) continue;        // DEGENERATE quad (collinear/coincident — pole/dome seam): no winding info, skip it
        const rr = surface.at(iu / nU, vLo + vSpan * iv / nV);
        const up = (rr && _okVec(rr.up)) ? rr.up : [0, 1, 0];
        if (nx * up[0] + ny * up[1] + nz * up[2] < 0) flip = true;
        break findFlip;
      }
    }

    // ── emit: two triangles per valid quad, non-indexed, with the flip applied so caps face outward. ──
    const positions = [];
    const colors = [];
    const emitTri = (a, b, c, ca, cb, cc) => {
      if (flip) {
        positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
        colors.push(ca[0], ca[1], ca[2], cc[0], cc[1], cc[2], cb[0], cb[1], cb[2]);
      } else {
        positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        colors.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
      }
    };

    for (let iu = 0; iu < nU; iu++) {
      for (let iv = 0; iv < nV; iv++) {
        const i00 = iu * GV + iv, i10 = (iu + 1) * GV + iv, i11 = (iu + 1) * GV + (iv + 1), i01 = iu * GV + (iv + 1);
        if (!(good[i00] && good[i10] && good[i11] && good[i01])) continue;   // partial: skip a quad with any junk corner
        // per-quad grain: a seeded hash shared by all four corners -> the quad reads as one little flesh cell. grain:0 => no grain.
        const gFac = grain === 0 ? 1 : 1 + (mulberry32((seed ^ Math.imul(iu + 1, 0x9e3779b1) ^ Math.imul(iv + 1, 0x85ebca6b)) >>> 0)() - 0.5) * 2 * grain;
        const u0 = iu / nU, u1 = (iu + 1) / nU, v0 = vLo + vSpan * iv / nV, v1 = vLo + vSpan * (iv + 1) / nV;
        const c00 = vertColor(u0, v0, gFac), c10 = vertColor(u1, v0, gFac), c11 = vertColor(u1, v1, gFac), c01 = vertColor(u0, v1, gFac);
        emitTri(pts[i00], pts[i10], pts[i11], c00, c10, c11);
        emitTri(pts[i00], pts[i11], pts[i01], c00, c11, c01);
      }
    }

    return { positions, colors };
  } catch (_e) {
    return { positions: [], colors: [] };
  }
}

// ── guarded self-test — `node engine/fruitinterior.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/fruitinterior.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);
  const bright = (arr, i) => (arr[i] + arr[i + 1] + arr[i + 2]) / 3;

  // a FLAT strip surface: u -> x along (×40), v -> z across (×6), up = +y.
  const W = 6, DEPTH = 0.12;
  const strip = { at: (u, v) => ({ p: [u * 40, 0, v * W], up: [0, 1, 0] }), uWraps: true };

  // ════ GATE 1 — a valid non-indexed shell: positions>0, finite, one rgb per vertex, multiple-of-9 (whole triangles) ════
  const m = buildFruitInterior(strip, {});
  ok(m.positions.length > 0, "builds: positions.length > 0");
  ok(m.positions.every(Number.isFinite), "builds: all positions finite");
  ok(m.colors.length === m.positions.length, "builds: one rgb per vertex (colors.length == positions.length)");
  ok(m.positions.length % 9 === 0, "builds: positions is whole triangles (multiple of 9)");
  ok(m.colors.every((c) => c >= 0 && c <= 1), "builds: all colors in [0,1]");

  // ════ GATE 2 — the shell is BELOW the surface: every vertex y ≈ -depth (up = +y) ════
  let sy = 0, ny = 0; for (let i = 1; i < m.positions.length; i += 3) { sy += m.positions[i]; ny++; }
  ok(near(sy / ny, -DEPTH, 1e-9), `shell sits inside: mean y ${(sy / ny).toFixed(4)} ≈ -depth ${-DEPTH}`);

  // ════ GATE 3 — WINDING: the first cap triangle faces OUTWARD (normal·up ≥ 0; up = +y here) ════
  {
    const p = m.positions;
    const a = [p[0], p[1], p[2]], b = [p[3], p[4], p[5]], c = [p[6], p[7], p[8]];
    const nyn = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    ok(nyn >= 0, `winding: first cap triangle faces outward (+up), normal.y ${nyn.toFixed(2)} ≥ 0`);
  }

  // ════ GATE 4 — FLESH GRADIENT: a core vertex (|v|≈0) is PALER than a rind vertex (|v|≈1) ════
  const g0 = buildFruitInterior(strip, { grain: 0, seeds: 0 });
  let coreB = 0, coreN = 0, rindB = 0, rindN = 0;
  for (let i = 0; i < g0.positions.length; i += 3) {
    const v = g0.positions[i + 2] / W;                               // recover v from z on the flat strip
    const br = bright(g0.colors, i);
    if (Math.abs(v) < 0.1) { coreB += br; coreN++; } else if (Math.abs(v) > 0.9) { rindB += br; rindN++; }
  }
  ok(coreN > 0 && rindN > 0, "gradient: found core & rind vertices");
  ok(coreB / coreN > rindB / rindN + 0.05, `gradient: core (${(coreB / coreN).toFixed(3)}) PALER than rind (${(rindB / rindN).toFixed(3)})`);

  // ════ GATE 5 — ★ SEED RING NULL CONTROL: seeds:40 darkens SOME vertices toward seedColor; seeds:0 darkens NONE ════
  const noSeeds = buildFruitInterior(strip, { seeds: 0, grain: 0 });
  const withSeeds = buildFruitInterior(strip, { seeds: 40, grain: 0 });
  let fb = 0, fn = 0; for (let i = 0; i < noSeeds.colors.length; i += 3) { fb += bright(noSeeds.colors, i); fn++; }
  const fleshMean = fb / fn;
  const darkCount = (mesh) => { let c = 0; for (let i = 0; i < mesh.colors.length; i += 3) { if (bright(mesh.colors, i) < fleshMean * 0.6) c++; } return c; };
  const dWith = darkCount(withSeeds), dNone = darkCount(noSeeds);
  ok(dWith > 0, `★ seed ring: seeds:40 darkens ${dWith} vertices toward seedColor (> 0)`);
  ok(dNone === 0, `★ seed ring NULL CONTROL: seeds:0 darkens ${dNone} vertices (== 0)`);

  // ════ GATE 6 — GRAIN: grain:0 => a v-band is smooth (low variance); grain:0.3 => higher per-quad variance ════
  const gz = buildFruitInterior(strip, { grain: 0, seeds: 0 });
  const gh = buildFruitInterior(strip, { grain: 0.3, seeds: 0 });
  const vt = -1 + (2 * 3) / 14;                                       // a concrete grid-row v value (iv=3)
  const bandVar = (mesh) => {
    const xs = [];
    for (let i = 0; i < mesh.positions.length; i += 3) { const v = mesh.positions[i + 2] / W; if (Math.abs(v - vt) < 0.01) xs.push(bright(mesh.colors, i)); }
    if (!xs.length) return 0;
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    return xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
  };
  const vZero = bandVar(gz), vHigh = bandVar(gh);
  ok(vZero < 1e-12, `grain NULL CONTROL: grain:0 v-band is smooth (variance ${vZero.toExponential(1)} ≈ 0)`);
  ok(vHigh > vZero, `grain: grain:0.3 v-band variance ${vHigh.toExponential(2)} > grain:0 ${vZero.toExponential(1)}`);

  // ════ GATE 7 — DETERMINISM: same opts twice => byte-identical positions + colors ════
  const d1 = buildFruitInterior(strip, { seed: 9, seeds: 25, grain: 0.2 });
  const d2 = buildFruitInterior(strip, { seed: 9, seeds: 25, grain: 0.2 });
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  ok(same(d1.positions, d2.positions) && same(d1.colors, d2.colors), "determinism: same opts => identical arrays");

  // ════ GATE 8 — FAIL-OPEN: junk / NaN / degenerate surface => a safe, length-matched, finite result, never a throw ════
  let threw = false; const cases = [];
  try {
    cases.push(buildFruitInterior(null));
    cases.push(buildFruitInterior(undefined));
    cases.push(buildFruitInterior({}));
    cases.push(buildFruitInterior("nope"));
    cases.push(buildFruitInterior({ at: () => ({ p: [NaN, 0, 0], up: [0, 1, 0] }) }));
    cases.push(buildFruitInterior({ at: () => null }));
    cases.push(buildFruitInterior(strip, null));
    cases.push(buildFruitInterior(strip, "x"));
    cases.push(buildFruitInterior(strip, { nU: NaN, nV: -3, depth: NaN, seed: NaN, seeds: NaN, seedRadius: NaN, grain: NaN, juice: NaN }));
    cases.push(buildFruitInterior(strip, { coreColor: NaN, fleshColor: "red", seedColor: {} }));
  } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: junk surface/opts never throw");
  for (let i = 0; i < cases.length; i++) {
    const r = cases[i];
    ok(r && Array.isArray(r.positions) && Array.isArray(r.colors), "fail-open: returns {positions:[], colors:[]} shape #" + i);
    ok(r.colors.length === r.positions.length, "fail-open: lengths match #" + i);
    ok(r.positions.every(Number.isFinite) && r.colors.every(Number.isFinite), "fail-open: finite values #" + i);
  }
  ok(cases[0].positions.length === 0 && cases[2].positions.length === 0 && cases[4].positions.length === 0, "fail-open: no-surface / NaN-surface => empty");
  ok(cases[8].positions.length > 0, "fail-open: junk opts still build a valid shell on a good surface");

  // ════ factory-debug regressions: pole-seam winding (DEFECT 1), cell cap (DEFECT 4), depth clamp (DEFECT 3) ════
  {
    const Rr = 5, FLAT = { at: (u, v) => ({ p: [u * 40, 0, v * 6], up: [0, 1, 0] }), uWraps: true };
    const dome = { uWraps: true, at: (u, v) => { const az = -u * 2 * Math.PI, pol = ((v + 1) / 2) * (Math.PI / 2); const cp = Math.cos(pol), sp = Math.sin(pol), ca = Math.cos(az), sa = Math.sin(az); return { p: [Rr * cp * ca, Rr * sp, Rr * cp * sa], up: [cp * ca, sp, cp * sa] }; } };
    const dm = buildFruitInterior(dome, { nU: 24, nV: 12, depth: 0.2, seeds: 40 });
    let out = 0, tot = 0; const P = dm.positions;
    for (let i = 0; i + 9 <= P.length; i += 9) { const ax = P[i], ay = P[i + 1], az = P[i + 2], bx = P[i + 3], by = P[i + 4], bz = P[i + 5], cx = P[i + 6], cy = P[i + 7], cz = P[i + 8]; const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az; const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3, ml = Math.hypot(mx, my, mz) || 1; if (nx * mx / ml + ny * my / ml + nz * mz / ml > 0) out++; tot++; }
    ok(tot > 0 && out / tot > 0.8, "★ DEFECT 1 regression: pole-seam dome caps face OUTWARD (" + (100 * out / tot).toFixed(0) + "% > 80%) — degenerate first quad no longer poisons the flip");
    const t0 = Date.now(); const huge = buildFruitInterior(FLAT, { nU: 100000, nV: 100000, seeds: 50000 }); const dt = Date.now() - t0;
    ok(huge.positions.length <= 512 * 128 * 2 * 3 * 3 && dt < 4000, "★ DEFECT 4 regression: huge nU/nV/seeds capped (" + (huge.positions.length / 18) + " quads) in " + dt + "ms");
    const neg = buildFruitInterior(FLAT, { depth: -0.5 }); let my2 = 0, n2 = 0; for (let i = 1; i < neg.positions.length; i += 3) { my2 += neg.positions[i]; n2++; } my2 /= n2;
    ok(my2 >= -1e-9, "★ DEFECT 3 regression: depth<0 clamped to >=0 (mean y " + my2.toFixed(3) + ")");
  }

  if (fails) { console.log("fruitinterior.mjs self-test — " + fails + " FAIL(s)"); process.exit(1); }
  console.log("fruitinterior.mjs self-test PASSED — organic STRAWBERRY INTERIOR inner shell under the scutoid skin: an nU×nV non-indexed quad grid pushed depth inward along -up (mean y ≈ -depth), caps wound OUTWARD by a tested-and-flipped normal; pale-core→red-rind flesh gradient (core paler than rind), grainy per-quad Voronoi-ish cells (grain:0 smooth vs grain:0.3 varied), and a golden-angle achene seed ring proven vs null controls (seeds:40 darkens vertices, seeds:0 darkens none); deterministic, CSP-safe, fail-open.");
}
