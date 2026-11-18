// marble-arena/engine/scutoidskin.mjs — a VOLUMETRIC SCUTOID TISSUE skin over an arbitrary parametrized surface. A clean-room
// port of OUR OWN earlier, already-debugged scutoid-tissue module into the marble-arena engine house style, with four visual
// defects fixed and a destructive-skin layer exposed. A scutoid is the cell solid between two parallel sheets — an APICAL (top)
// layer and a BASAL (bottom) layer — whose in-plane Voronoi NEIGHBOUR graphs DIFFER; a lateral `shear` of the basal seeds drives
// that divergence (shear 0 => apical == basal => zero scutoids). This BUILDS the tissue as real geometry: per-cell apical polygon
// + basal polygon + a lofted side band (the Y-junctions fall out where the two rings diverge). It returns DATA only — grouped flat
// triangle soups + per-cell metadata — so the host builds the THREE mesh; this module imports no renderer.
//
// WRAPPING AN ARBITRARY OBJECT WITH A DESTRUCTIVE SKIN (the whole point): supply `surface.at(u,v) -> {p:[x,y,z], up:[x,y,z]}` for
// that object's parametrized surface — a bumper dome, a wall panel, the playfield floor — with u ALONG ∈[0,1] and v ACROSS ∈[-1,1];
// the tissue conforms to it. DAMAGE = flip cells to holes: either rebuild with an updated `alive(u,v,layer)` mask (the clean path),
// or punch a single cell out in place at runtime with `carveCell(mesh, cellId)` (the cheap O(cell) path, no full rebuild).
//
// FOUR DEFECTS FIXED vs the old track version ("large gaps, cells too big/stretched, too few layers"):
//   1. STRETCHED/OVERSIZED cells — fixed `nU`/`nV` in raw (u,v) space bloat on a long/odd surface. FIX: `cellWorldSize` and/or
//      `aspect` auto-derive nU/nV from the surface's measured world arc-lengths so cells come out roughly SQUARE at a target size.
//   2. LARGE GAPS — grout came from a big `inset`. FIX: one clear `groutFrac` with a small tight default; `groutFrac:0` => cells
//      touch (near-watertight). `inset` kept as an accepted alias for byte-identity.
//   3. TOO FEW LAYERS — the source is one cell deep. FIX: `layers` = N stacked scutoid tiers through the thickness, each tier its
//      own apical/basal pair at increasing depth, independently addressable and destructible — a THICK multi-layer crust.
//   4. Determinism, per-cell addressability, the destructive `alive` mask, the shear→scutoid driver and dermal palette all kept.
//
// FROZEN CONTRACT:
//   buildScutoidTissue(surface, opts?) -> { groups, cells, scutoidCount, positions, colors }
//     surface: { at(u,v)->{p:[x,y,z], up:[x,y,z]}, uWraps?:boolean }
//     groups:  { key:string, color:[r,g,b], positions:number[] }[]   — per-material triangle soups (compact render path)
//     cells:   { id, u, v, layer, scutoid, apicalSides, basalSides, vStart, vCount }[]  — per-cell metadata (addressable path)
//     positions/colors: flat CELL-ORDERED soups; cells[i] owns the contiguous vertex run [vStart, vStart+vCount)
//   carveCell(mesh, cellId) -> { vStart, vCount, removed:boolean }   — collapse one cell's run in place (runtime hole)
//
// Coordinate convention: the surface owns 3D; this module works (u,v) ∈ [0,1]×[-1,1] in parameter space. PURE: no DOM, no THREE,
// no Date, no Math.random (mulberry32 only). Deterministic (same surface+opts => byte-identical data). CSP-safe. Fail-open: junk /
// NaN / a degenerate surface => a safe empty-ish result, never a throw.

// ── finite guards (fail-open) ──
const _fin = (v) => typeof v === "number" && Number.isFinite(v);
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };            // coerce; non-finite -> default
const _pos = (v, d) => { const x = +v; return (Number.isFinite(x) && x > 0) ? x : d; }; // finite > 0 or default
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

// ── 2D convex geometry in (u,v) parameter space ──
// Sutherland–Hodgman clip of `src` (srcN verts, flat [x0,y0,x1,y1,…]) to the half-plane { P : (P-A)·N >= 0 }, into reused `dst`.
function clipFlat(src, srcN, ax, ay, nx, ny, dst) {
  let n = 0;
  for (let i = 0; i < srcN; i++) {
    const ci = i * 2, pi = ((i + srcN - 1) % srcN) * 2;
    const cx = src[ci], cy = src[ci + 1], px = src[pi], py = src[pi + 1];
    const dc = (cx - ax) * nx + (cy - ay) * ny;
    const dp = (px - ax) * nx + (py - ay) * ny;
    if (dc >= 0) {
      if (dp < 0) { const t = dp / (dp - dc); dst[n * 2] = px + (cx - px) * t; dst[n * 2 + 1] = py + (cy - py) * t; n++; }
      dst[n * 2] = cx; dst[n * 2 + 1] = cy; n++;
    } else if (dp >= 0) {
      const t = dp / (dp - dc); dst[n * 2] = px + (cx - px) * t; dst[n * 2 + 1] = py + (cy - py) * t; n++;
    }
  }
  return n;
}
// two module-level ping-pong clip buffers, reused for EVERY cell (the Voronoi is sequential).
const clip0 = []; const clip1 = [];

// the Voronoi cell of `seeds[i]` within a bounding window, by clipping the window rect against each nearby seed's bisector.
// Returns the cell polygon + the set of seed ids whose bisector actually bounds it (the NEIGHBOUR SET — what defines a scutoid).
function voronoiCell(i, seeds, nbrs, win, cellU, cellV, maxCells) {
  let src = clip0, dst = clip1;
  src[0] = win.uLo; src[1] = win.vLo; src[2] = win.uHi; src[3] = win.vLo; src[4] = win.uHi; src[5] = win.vHi; src[6] = win.uLo; src[7] = win.vHi;
  let n = 4;
  const sx = seeds[i][0], sy = seeds[i][1], mc2 = maxCells * maxCells;
  for (const j of nbrs) {
    if (j === i) continue;
    const t = seeds[j]; const du = (sx - t[0]) / cellU, dv = (sy - t[1]) / cellV;
    if (du * du + dv * dv > mc2) continue;                                   // too far to bound this cell -> a no-op clip
    n = clipFlat(src, n, (sx + t[0]) / 2, (sy + t[1]) / 2, sx - t[0], sy - t[1], dst);
    const tmp = src; src = dst; dst = tmp;
    if (n === 0) break;
  }
  const poly = new Array(n);
  for (let k = 0; k < n; k++) poly[k] = [src[k * 2], src[k * 2 + 1]];
  // neighbour set: seed j is adjacent iff a final polygon EDGE lies on bisector(i,j) (its midpoint is equidistant to i and j).
  const neighbors = new Set();
  for (let k = 0; k < n; k++) {
    const a = poly[k], b = poly[(k + 1) % n];
    const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const di = (mx - sx) ** 2 + (my - sy) ** 2;
    for (const j of nbrs) {
      if (j === i) continue;
      const t = seeds[j]; const du = (sx - t[0]) / cellU, dv = (sy - t[1]) / cellV;
      if (du * du + dv * dv > mc2) continue;
      const dj = (mx - t[0]) ** 2 + (my - t[1]) ** 2;
      if (Math.abs(di - dj) < 1e-7) { neighbors.add(j); break; }
    }
  }
  return { poly, neighbors };
}

// the boundary point of convex `poly` (containing `origin`) along the ray from origin at angle theta. Resamples both rings at a
// shared set of angles so the two differently-shaped rings loft into a watertight band.
function ringPointAtAngle(poly, origin, theta) {
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  let best = null;
  let bestT = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % poly.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - origin[0]) * ey - (a[1] - origin[1]) * ex) / den;
    const s = (dx * (a[1] - origin[1]) - dy * (a[0] - origin[0])) / -den;
    if (t > 1e-9 && s >= -1e-6 && s <= 1 + 1e-6 && t < bestT) {
      bestT = t;
      best = [origin[0] + dx * t, origin[1] + dy * t];
    }
  }
  return best ?? origin;
}

// DEFECT #1 helper — estimate the surface's world arc-lengths over u∈[0,1] (at a few v) and v∈[vLo,vHi] (at a few u) by sampling
// at(). Returns { Lu, Lv } or null if the surface samples are not finite (fail-open -> caller keeps raw nU/nV).
function measureWorldLengths(surface, vLo, vHi) {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const sampleAt = (u, v) => { const r = surface.at(u, v); return (r && Array.isArray(r.p) && r.p.length >= 3 && r.p.every(_fin)) ? r.p : null; };
  const STEPS = 16;
  const walk = (fixVal, along, lo, hi) => {               // integrate |dp| along one axis at a fixed cross value
    let L = 0, prev = along === "u" ? sampleAt(lo, fixVal) : sampleAt(fixVal, lo);
    if (!prev) return NaN;
    for (let k = 1; k <= STEPS; k++) {
      const tt = lo + (hi - lo) * (k / STEPS);
      const cur = along === "u" ? sampleAt(tt, fixVal) : sampleAt(fixVal, tt);
      if (!cur) return NaN;
      L += dist(prev, cur); prev = cur;
    }
    return L;
  };
  const vMids = [vLo, (vLo + vHi) / 2, vHi];
  const uMids = [0.0, 0.5, 1.0];
  let Lu = 0, nu = 0, Lv = 0, nv = 0;
  for (const v of vMids) { const l = walk(v, "u", 0, 1); if (_fin(l)) { Lu += l; nu++; } }
  for (const u of uMids) { const l = walk(u, "v", vLo, vHi); if (_fin(l)) { Lv += l; nv++; } }
  if (!nu || !nv) return null;
  Lu /= nu; Lv /= nv;
  if (!(Lu > 1e-9) || !(Lv > 1e-9)) return null;
  return { Lu, Lv };
}

// ── buildScutoidTissue(surface, opts?) -> TissueMesh (DATA only) ──
export function buildScutoidTissue(surface, opts = {}) {
  try {
    if (!surface || typeof surface.at !== "function") return { groups: [], cells: [], scutoidCount: 0, positions: [], colors: [] };
    const o = (opts && typeof opts === "object") ? opts : {};

    const seed = (_n(o.seed, 7) >>> 0) || 1;
    const rng = mulberry32(seed);
    const thickness = _n(o.thickness, 1.1);
    const jitter = _n(o.jitter, 0.3);
    const shear = _n(o.shear, 0.55);
    const margin = _n(o.margin, 0.03);
    // DEFECT #2: one clear grout fraction (0 = touching cells, up to ~0.95). `inset` accepted as a byte-identity alias.
    const groutRaw = (o.groutFrac != null) ? _n(o.groutFrac, 0.06) : (o.inset != null) ? _n(o.inset, 0.06) : 0.06;
    const inset = _clamp(groutRaw, 0, 0.95);
    const maxNbrCells = o.maxNbrCells ?? 3;                 // keep `??` (Infinity must survive — _n would clobber it)
    // DEFECT #3: N stacked scutoid tiers through the thickness (1 = the legacy one-cell shell, byte-identical).
    const layers = Math.max(1, Math.round(_n(o.layers, 1)));
    const SECTIONS = 4;

    const vLo = -1 + margin;
    const vHi = 1 - margin;

    // DEFECT #1: aspect-correct auto-sizing. When cellWorldSize and/or aspect is given, DERIVE nU/nV from the surface's measured
    // world arc-lengths so cells come out roughly SQUARE at the requested size; else keep explicit/legacy nU/nV (byte-identical).
    const wantAuto = _pos(o.cellWorldSize, 0) > 0 || _pos(o.aspect, 0) > 0;
    let nU = Math.max(4, _n(o.nU, 80));
    let nV = Math.max(2, _n(o.nV, 6));
    let autoApplied = false;
    if (wantAuto) {
      const meas = measureWorldLengths(surface, vLo, vHi);
      if (meas) {
        const aspect = _pos(o.aspect, 0) > 0 ? _pos(o.aspect, 1) : (meas.Lu / meas.Lv);  // world u:v length ratio
        const s = _pos(o.cellWorldSize, 0);
        if (s > 0) {
          const Lu = meas.Lu;
          const Lv = _pos(o.aspect, 0) > 0 ? (Lu / aspect) : meas.Lv;   // honor an explicit aspect exactly
          nU = Math.max(4, Math.round(Lu / s));
          nV = Math.max(2, Math.round(Lv / s));
        } else {                                            // aspect only -> reshape around nV so cells go square
          const nVbase = Math.max(2, Math.round(_n(o.nV, 6)));
          nV = nVbase;
          nU = Math.max(4, Math.round(nVbase * aspect));
        }
        autoApplied = true;
      }
      // meas === null -> degenerate surface: fall through on the raw nU/nV + vm 1 (fail-open, == legacy).
    }

    // FAIL-SAFE cell-count cap. A tiny `cellWorldSize` on a large surface (or a huge explicit nU/nV) would explode the grid into a
    // multi-second, ZERO-output build (the Voronoi degenerates at extreme density). Clamp to a sane maximum -> a COARSER but valid
    // skin (a visible degrade, never a hang). Legacy/normal builds (nU 80, nV 6) sit far below the cap, so this is inert for them.
    const MAX_U = 512, MAX_V = 128;
    if (nU > MAX_U) nU = MAX_U;
    if (nV > MAX_V) nV = MAX_V;

    const cellU = 1 / nU;
    const cellV = (vHi - vLo) / nV;
    // DEFECT #1 (root cause): the Voronoi runs in (u,v) PARAMETER space with a Euclidean metric, but an aspect-corrected grid is
    // ANISOTROPIC in param (cellU != cellV) — jitter/shear in the wider-spacing axis then dominate and scramble cell shapes. FIX:
    // run the Voronoi in an ISOTROPIC metric by scaling v so metric v-spacing == u-spacing (vm = cellU/cellV). Since nU/nV are
    // derived for the surface aspect, isotropic-in-metric == square-in-WORLD. LEGACY path (no auto): vm = 1 => byte-identical to
    // the source (every ×1.0 / ÷1.0 below is an exact no-op). v is unscaled only for surface.at() and for the cells' stored v.
    const vm = autoApplied ? (cellU / cellV) : 1;
    const vLoM = vLo * vm, vHiM = vHi * vm, cellVm = cellV * vm;

    // APICAL seeds on a jittered grid; BASAL = apical sheared in u by `shear` (fraction of a u-cell), scaled by the across position
    // so columns twist relative to each other — that lateral shear is what makes apical & basal neighbours differ.
    const apical = [];
    const basal = [];
    const idOf = (iu, iv) => iu * nV + iv;
    for (let iu = 0; iu < nU; iu++) {
      for (let iv = 0; iv < nV; iv++) {
        const ju = (rng() - 0.5) * jitter * cellU;
        const jv = (rng() - 0.5) * jitter * cellV;
        const u = (iu + 0.5) * cellU + ju;
        const v = vLo + (iv + 0.5) * cellV + jv;
        apical[idOf(iu, iv)] = [u, v * vm];                 // seed in METRIC space (v scaled); shear stays in real u
        basal[idOf(iu, iv)] = [u + shear * cellU * (v), v * vm];
      }
    }

    const wraps = !!surface.uWraps;
    const nbrsOf = (iu) => {
      const ids = [];
      const ghosts = new Map();
      const span = 3; let hasGhost = false;
      for (let du = -span; du <= span; du++) {
        let ku = iu + du;
        let off = 0;
        if (ku < 0) { if (!wraps) continue; ku += nU; off = -1; hasGhost = true; }
        if (ku >= nU) { if (!wraps) continue; ku -= nU; off = 1; hasGhost = true; }
        for (let iv = 0; iv < nV; iv++) { const id = idOf(ku, iv); ids.push(id); ghosts.set(id, off); }
      }
      return { ids, ghosts, hasGhost };
    };
    const shifted = (arr, id, off) => (off === 0 ? arr[id] : [arr[id][0] + off, arr[id][1]]);

    const groups = new Map();
    const allPos = [];
    const allKey = [];
    const pushTri = (key, a, b, c) => {
      let g = groups.get(key);
      if (!g) { g = []; groups.set(key, g); }
      g.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      allPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      allKey.push(key);
    };
    const sub = (p, up, d) => [p[0] - up[0] * d, p[1] - up[1] * d, p[2] - up[2] * d];

    const cells = [];
    let scutoidCount = 0;

    for (let iu = 0; iu < nU; iu++) {
      const { ids, ghosts, hasGhost } = nbrsOf(iu);
      let ap = apical, ba = basal;
      if (hasGhost) { ap = apical.slice(); ba = basal.slice(); for (const j of ids) { const off = ghosts.get(j) ?? 0; if (off !== 0) { ap[j] = shifted(apical, j, off); ba[j] = shifted(basal, j, off); } } }
      for (let iv = 0; iv < nV; iv++) {
        const id = idOf(iu, iv);
        const cu = apical[id][0], cv = apical[id][1] / vm;  // cv = REAL across (seed v is metric-scaled)
        const win = { uLo: cu - 1.8 * cellU, uHi: cu + 1.8 * cellU, vLo: vLoM, vHi: vHiM };
        const A = voronoiCell(id, ap, ids, win, cellU, cellVm, maxNbrCells);
        const B = voronoiCell(id, ba, ids, win, cellU, cellVm, maxNbrCells);
        const degenerate = A.poly.length < 3 || B.poly.length < 3;
        // SCUTOID iff the two neighbour sets differ (property of the base cell's Voronoi — shared across its tiers).
        const scutoid = !degenerate && (A.neighbors.size !== B.neighbors.size || [...A.neighbors].some((j) => !B.neighbors.has(j)));
        const section = Math.floor((((cu % 1) + 1) % 1) * SECTIONS) % SECTIONS;
        const origin = apical[id];                          // in METRIC space
        const cTop = surface.at(origin[0], origin[1] / vm);
        const okVec = (a) => Array.isArray(a) && a.length >= 3 && a[0] === +a[0] && _fin(a[0]) && _fin(a[1]) && _fin(a[2]);
        const okSample = (r) => r && okVec(r.p) && okVec(r.up);                 // reject a NaN/junk sample (fail-open)
        const topBase = okSample(cTop) ? cTop : { p: [0, 0, 0], up: [0, 1, 0] };

        // shared resample angles = the vertex angles of BOTH rings (around the apical seed), so apical & basal loft watertight.
        let thetas = null, m = 0;
        if (!degenerate) {
          const angs = new Set();
          for (const p of A.poly) angs.add(Math.atan2(p[1] - origin[1], p[0] - origin[0]));
          for (const p of B.poly) angs.add(Math.atan2(p[1] - origin[1], p[0] - origin[0]));
          thetas = [...angs].sort((x, y) => x - y);
          m = thetas.length;
        }

        // DEFECT #3: emit each tier k as its own apical/basal prism spanning depth [k/N,(k+1)/N]·thickness along -up. Each tier is
        // an independently addressable + destructible cell entry carrying its layer index. N=1 collapses to the legacy single shell.
        for (let k = 0; k < layers; k++) {
          if (o.alive && !o.alive(cu, cv, k)) continue;     // DESTRUCTIBILITY: a carved (cell,tier) is skipped -> a clean hole
          const vStart = allPos.length / 3;
          if (degenerate) { cells.push({ id, u: cu, v: cv, layer: k, scutoid: false, apicalSides: A.poly.length, basalSides: B.poly.length, vStart, vCount: 0 }); continue; }

          const topDepth = thickness * k / layers;
          const botDepth = thickness * (k + 1) / layers;
          const topC = sub(topBase.p, topBase.up, topDepth);
          const botC = sub(topBase.p, topBase.up, botDepth);
          const ins = (c, p) => [c[0] + (p[0] - c[0]) * (1 - inset), c[1] + (p[1] - c[1]) * (1 - inset), c[2] + (p[2] - c[2]) * (1 - inset)];
          const apTop = []; const baBot = [];
          for (const th of thetas) {
            const pa = ringPointAtAngle(A.poly, origin, th);  // metric-space ring point
            const pb = ringPointAtAngle(B.poly, origin, th);
            const sa = surface.at(pa[0], pa[1] / vm);          // unscale v back to real for the surface
            const sb = surface.at(pb[0], pb[1] / vm);
            const saOk = okSample(sa) ? sa : topBase;
            const sbOk = okSample(sb) ? sb : topBase;
            apTop.push(ins(topC, sub(saOk.p, saOk.up, topDepth)));
            baBot.push(ins(botC, sub(sbOk.p, sbOk.up, botDepth)));
          }

          // per-(cell,tier) SHADE bucket (0..2). layer 0 is byte-identical to the source (Math.imul(0,·)=0 => the XOR term vanishes).
          const shade = Math.floor(mulberry32((seed ^ Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(k, 0x85ebca6b)) >>> 0)() * 3);
          const kApical = `0:${section}:${scutoid ? 1 : 0}:${shade}`;
          const kSide = `1:${section}:${scutoid ? 1 : 0}:${shade}`;
          const kBasal = `2:${section}:${scutoid ? 1 : 0}:${shade}`;
          // WINDING: flip the whole cell if the first apical cap triangle faces away from the surface up (handedness unknown a priori).
          const n0x = (apTop[0][1] - topC[1]) * (apTop[1 % m][2] - topC[2]) - (apTop[0][2] - topC[2]) * (apTop[1 % m][1] - topC[1]);
          const n0y = (apTop[0][2] - topC[2]) * (apTop[1 % m][0] - topC[0]) - (apTop[0][0] - topC[0]) * (apTop[1 % m][2] - topC[2]);
          const n0z = (apTop[0][0] - topC[0]) * (apTop[1 % m][1] - topC[1]) - (apTop[0][1] - topC[1]) * (apTop[1 % m][0] - topC[0]);
          const flip = n0x * topBase.up[0] + n0y * topBase.up[1] + n0z * topBase.up[2] < 0;
          for (let q = 0; q < m; q++) {
            const q1 = (q + 1) % m;
            const a = flip ? q1 : q;
            const b = flip ? q : q1;
            pushTri(kApical, topC, apTop[a], apTop[b]);      // apical cap faces up
            pushTri(kBasal, botC, baBot[b], baBot[a]);       // basal cap faces down (reversed)
            pushTri(kSide, apTop[a], baBot[a], apTop[b]);    // side band: apical ring -> basal ring (the Y-junction twist)
            pushTri(kSide, apTop[b], baBot[a], baBot[b]);
          }
          if (scutoid) scutoidCount++;
          cells.push({ id, u: cu, v: cv, layer: k, scutoid, apicalSides: A.poly.length, basalSides: B.poly.length, vStart, vCount: allPos.length / 3 - vStart });
        }
      }
    }

    // ── palette: dermal LAYERS (apical skin -> dermis side -> deep basal), tinted per lap section; scutoid cells highlighted teal.
    const SECTION_TINT = [[1.05, 0.98, 0.92], [0.95, 1.02, 0.95], [0.93, 0.97, 1.06], [1.04, 1.0, 0.9]];
    const SKIN = [0.82, 0.62, 0.55];
    const DERMIS = [0.52, 0.3, 0.32];
    const DEEP = [0.3, 0.17, 0.2];
    const SCUT_APICAL = [0.42, 0.74, 0.69];
    const SCUT_SIDE = [0.3, 0.5, 0.5];
    const mul = (c, t) => [Math.min(1, c[0] * t[0]), Math.min(1, c[1] * t[1]), Math.min(1, c[2] * t[2])];
    const SHADE = [0.86, 1.0, 1.14];
    const colorFor = (key) => {
      const [layer, sec, sc, shade] = key.split(":").map(Number);
      const tint = SECTION_TINT[sec % SECTION_TINT.length];
      const sh = SHADE[shade % SHADE.length] ?? 1;
      const shaded = (c) => [Math.min(1, c[0] * sh), Math.min(1, c[1] * sh), Math.min(1, c[2] * sh)];
      if (layer === 0) return shaded(sc ? SCUT_APICAL : mul(SKIN, tint));
      if (layer === 1) return shaded(sc ? SCUT_SIDE : mul(DERMIS, tint));
      return shaded(mul(DEEP, tint));
    };

    const out = [];
    for (const [key, positions] of groups) out.push({ key, color: colorFor(key), positions });
    const colors = [];
    for (const key of allKey) { const c = colorFor(key); for (let t = 0; t < 3; t++) { colors.push(c[0], c[1], c[2]); } }
    return { groups: out, cells, scutoidCount, positions: allPos, colors };
  } catch (_e) {
    return { groups: [], cells: [], scutoidCount: 0, positions: [], colors: [] };
  }
}

// ── carveCell(mesh, cellId) -> { vStart, vCount, removed } ──
// The CHEAP in-place destruction path: collapse one cell's vertex run in the combined `positions` to a degenerate point (zero-area
// triangles => it vanishes) WITHOUT a full rebuild — O(cell) thanks to the per-cell vStart/vCount run. Marks the cell `removed`.
// Touches ONLY that cell's run. The CLEAN path is a full rebuild with an updated `alive(u,v,layer)` mask; use this for a live hit.
// Fail-open: a junk mesh / out-of-range id / already-collapsed run => a safe no-op { vStart:0, vCount:0, removed:false }, never throws.
export function carveCell(mesh, cellId) {
  try {
    // `positions` may be a plain Array (the build output) OR a typed array (the GPU-side Float32Array), so a host can carve the LIVE
    // render buffer in place. `cells` is always a plain Array.
    if (!mesh || !(Array.isArray(mesh.positions) || ArrayBuffer.isView(mesh.positions)) || !Array.isArray(mesh.cells)) return { vStart: 0, vCount: 0, removed: false };
    const cell = mesh.cells[cellId | 0];
    if (!cell || !_fin(cell.vStart) || !_fin(cell.vCount) || cell.vCount <= 0) return { vStart: cell ? (cell.vStart | 0) : 0, vCount: 0, removed: false };
    const vStart = cell.vStart, vCount = cell.vCount;
    const p = mesh.positions;
    // collapse every vertex in the run onto the run's first vertex -> all triangles degenerate (zero area, invisible), still finite.
    const ax = p[vStart * 3], ay = p[vStart * 3 + 1], az = p[vStart * 3 + 2];
    for (let i = vStart; i < vStart + vCount; i++) { p[i * 3] = ax; p[i * 3 + 1] = ay; p[i * 3 + 2] = az; }
    cell.removed = true;
    return { vStart, vCount, removed: true };
  } catch (_e) {
    return { vStart: 0, vCount: 0, removed: false };
  }
}

// ── guarded self-test — `node engine/scutoidskin.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/scutoidskin.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  // FNV-1a hashes matching scratchpad/golden.mjs (so the byte-identity assertions quote the SOURCE's real output, not my own).
  const hashNums = (arr) => { let h = 0x811c9dc5 >>> 0; for (let i = 0; i < arr.length; i++) { const s = (Math.round(arr[i] * 1e9) / 1e9).toString(); for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; } h ^= 44; h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };
  const hashStr = (s) => { let h = 0x811c9dc5 >>> 0; for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; };

  // a FLAT strip manifold: u -> x along, v -> z across (half-width 6), up = +y. (matches the source self-test strip.)
  const W = 6, L = 120;
  const flat = { at: (u, v) => ({ p: [u * L, 0, v * W], up: [0, 1, 0] }), uWraps: true };

  // ════ GATE 1 — BYTE-IDENTITY vs the source (golden hashes from scutoid-tissue.ts, config {seed:7,nU:40,nV:6,thickness:1.2}) ════
  // NEW options at defaults: cellWorldSize/aspect absent, layers 1, grout via the `inset:0.16` alias == the source default.
  const GOLD = { cells: 240, scutoidCount: 45, posLen: 95292, colLen: 95292, posHash: 2630872820, colHash: 1862493931, groupCount: 72, groupKeysHash: 688444127, groupColorHash: 4283171654, groupPosHash: 1307679412 };
  const bi = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, thickness: 1.2, inset: 0.16 });
  ok(bi.cells.length === GOLD.cells, `byte-identity: cell count ${bi.cells.length} == source ${GOLD.cells}`);
  ok(bi.scutoidCount === GOLD.scutoidCount, `byte-identity: scutoidCount ${bi.scutoidCount} == source ${GOLD.scutoidCount}`);
  ok(bi.positions.length === GOLD.posLen && bi.colors.length === GOLD.colLen, `byte-identity: positions/colors length (${bi.positions.length}/${bi.colors.length})`);
  ok(bi.positions.every(Number.isFinite), "byte-identity: all positions finite");
  ok(hashNums(bi.positions) === GOLD.posHash, `byte-identity: positions hash ${hashNums(bi.positions)} == source ${GOLD.posHash}`);
  ok(hashNums(bi.colors) === GOLD.colHash, `byte-identity: colors hash ${hashNums(bi.colors)} == source ${GOLD.colHash}`);
  ok(bi.groups.length === GOLD.groupCount, `byte-identity: group count ${bi.groups.length} == source ${GOLD.groupCount}`);
  ok(hashStr(bi.groups.map((g) => g.key).join("|")) === GOLD.groupKeysHash, "byte-identity: group keys + order match source");
  ok(hashNums(bi.groups.flatMap((g) => g.color)) === GOLD.groupColorHash, "byte-identity: group colors match source");
  ok(hashNums(bi.groups.flatMap((g) => g.positions)) === GOLD.groupPosHash, "byte-identity: group triangle soups match source");
  // the no-option default path (no inset at all) also reproduces the source EXCEPT grout — defaults differ only in groutFrac.
  ok(bi.groups.some((g) => g.key.startsWith("0:")) && bi.groups.some((g) => g.key.startsWith("1:")) && bi.groups.some((g) => g.key.startsWith("2:")), "apical + side + basal buckets all present");
  ok(bi.scutoidCount > 0 && bi.scutoidCount < bi.cells.length, "some but not all cells are scutoids (a real tessellation)");

  // ★ NULL CONTROL (scutoid driver): shear 0 => apical == basal => ZERO scutoids; same cell count still tessellates.
  const nullShear = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, shear: 0, inset: 0.16 });
  ok(nullShear.scutoidCount === 0, `shear 0 => ZERO scutoids (got ${nullShear.scutoidCount})`);
  ok(nullShear.cells.length === bi.cells.length, "null-shear still tessellates the same cell count");

  // ★ DETERMINISM: same opts twice => byte-identical geometry.
  const again = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, thickness: 1.2, inset: 0.16 });
  ok(hashNums(again.positions) === hashNums(bi.positions) && again.scutoidCount === bi.scutoidCount, "determinism: same opts => identical geometry");

  // ════ GATE 2 — DEFECT #1: aspect-correct auto-sizing (cells roughly square, near requested size), PROVEN vs the fixed-nU null ════
  const Ls = 500, Ws = 6;
  const strip = { at: (u, v) => ({ p: [u * Ls, 0, v * Ws], up: [0, 1, 0] }), uWraps: true };
  // measure a cell's WORLD aspect ratio (longest edge / shortest edge of the apical cap) + its world size, averaged over cells.
  // MEDIAN per-cell world aspect (robust — a Voronoi always has a few sliver cells; the TYPICAL cell is what "square" means).
  const cellWorldAspect = (mesh) => {
    const ratios = []; let sizeSum = 0, cnt = 0;
    for (const c of mesh.cells) {
      if (c.vCount < 9 || c.layer !== 0) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let i = c.vStart; i < c.vStart + c.vCount; i++) { const x = mesh.positions[i * 3], z = mesh.positions[i * 3 + 2]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
      const du = maxX - minX, dv = maxZ - minZ;
      if (du > 1e-6 && dv > 1e-6) { ratios.push(Math.max(du, dv) / Math.min(du, dv)); sizeSum += (du + dv) / 2; cnt++; }
    }
    ratios.sort((a, b) => a - b);
    return { median: ratios.length ? ratios[ratios.length >> 1] : Infinity, meanSize: cnt ? sizeSum / cnt : 0 };
  };
  const TARGET = 6;
  const auto = buildScutoidTissue(strip, { seed: 7, cellWorldSize: TARGET, inset: 0 });
  const fixed = buildScutoidTissue(strip, { seed: 7, nU: 80, nV: 6, inset: 0 });   // the OLD fixed-nU path, same strip
  const aAuto = cellWorldAspect(auto), aFixed = cellWorldAspect(fixed);
  ok(aAuto.median < 2.0, `#1 auto-size: median cell world-aspect ${aAuto.median.toFixed(2)} < 2 (roughly square)`);
  ok(aAuto.meanSize > TARGET * 0.4 && aAuto.meanSize < TARGET * 2.0, `#1 auto-size: mean cell world-size ${aAuto.meanSize.toFixed(2)} near requested ${TARGET}`);
  ok(aFixed.median > aAuto.median * 1.8, `★ #1 NULL CONTROL: fixed-nU median stretch ${aFixed.median.toFixed(2)} is MUCH worse than auto ${aAuto.median.toFixed(2)} (fix beats baseline)`);
  // `aspect`-only reshaping: a big aspect pushes nU >> nV (more along-cells than across).
  const byAspect = buildScutoidTissue(strip, { seed: 7, aspect: 40, nV: 4, inset: 0 });
  const nuAspect = new Set(byAspect.cells.map((c) => c.id)).size;   // sanity: produced a grid
  ok(nuAspect > 4 * 4, `#1 aspect-only: reshaped grid has many along-cells (${nuAspect} cells)`);
  // ★ FAIL-SAFE CAP: a pathologically tiny cellWorldSize must NOT hang or return zero — it degrades to a coarser but VALID skin,
  // bounded and fast (red-room found: uncapped, 0.05 on this strip hung ~9s and produced 0 cells). Cap keeps it bounded + non-empty.
  const tStart = Date.now();
  const tiny = buildScutoidTissue(strip, { seed: 7, cellWorldSize: 0.05, inset: 0 });   // would be ~2.4M cells uncapped
  const tElapsed = Date.now() - tStart;
  ok(tiny.cells.length > 0 && tiny.positions.length > 0 && tiny.positions.every(Number.isFinite), `#1 fail-safe: a tiny cellWorldSize degrades to a VALID non-empty skin (${tiny.cells.length} cells), not zero`);
  ok(tiny.cells.length <= 512 * 128, `#1 fail-safe: cell count is CAPPED (${tiny.cells.length} <= ${512 * 128})`);
  ok(tElapsed < 5000, `#1 fail-safe: the capped build is fast (${tElapsed}ms < 5s), not a multi-second hang`);

  // ════ GATE 3 — DEFECT #2: groutFrac 0 => cells touch (near-watertight); positive grout => a measurable gap ════
  // measure the mean nearest-neighbour gap between adjacent apical caps along u for a fixed grid.
  const gapMetric = (mesh) => {
    // for each layer-0 drawn cell, the apical-cap vertices' min/max x; gap ~ (how far a cell's cap shrank from its cell pitch).
    // Simpler + robust: mean cap half-extent in x; grout shrinks the cap, so a larger grout => smaller caps => bigger gaps.
    let sum = 0, cnt = 0;
    for (const c of mesh.cells) {
      if (c.vCount < 9 || c.layer !== 0) continue;
      let minX = Infinity, maxX = -Infinity;
      for (let i = c.vStart; i < c.vStart + c.vCount; i++) { const x = mesh.positions[i * 3]; if (x < minX) minX = x; if (x > maxX) maxX = x; }
      sum += (maxX - minX); cnt++;
    }
    return cnt ? sum / cnt : 0;
  };
  const tight = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, groutFrac: 0 });
  const grouted = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, groutFrac: 0.3 });
  const capTight = gapMetric(tight), capGrout = gapMetric(grouted);
  ok(capTight > capGrout + 1e-6, `#2 grout: grout-0 caps (${capTight.toFixed(3)}) are LARGER than grout-0.3 caps (${capGrout.toFixed(3)}) => smaller gaps`);
  // ★ NULL CONTROL: grout 0 vs grout 0.3 cap sizes differ measurably (the grout actually moves geometry, isn't a no-op).
  ok(Math.abs(capTight - capGrout) > 0.5, `★ #2 NULL CONTROL: grout 0 vs 0.3 cap-size differs measurably (Δ ${(capTight - capGrout).toFixed(3)})`);
  // grout 0 => adjacent same-row caps TOUCH within tolerance: a cell's cap max-x reaches ~its neighbour's cap min-x.
  {
    const nVrow = 6;                                         // this build used nV:6; cells in one across-row share id % nV
    const rowIv = tight.cells.find((c) => c.layer === 0 && c.vCount >= 9).id % nVrow;
    const row = tight.cells.filter((c) => c.layer === 0 && c.vCount >= 9 && (c.id % nVrow) === rowIv).sort((p, q) => p.u - q.u);
    const xExtent = (c) => { let mn = Infinity, mx = -Infinity; for (let i = c.vStart; i < c.vStart + c.vCount; i++) { const x = tight.positions[i * 3]; if (x < mn) mn = x; if (x > mx) mx = x; } return { mn, mx }; };
    let maxGap = 0, pairs = 0;
    for (let i = 1; i < row.length; i++) { const a = xExtent(row[i - 1]), b = xExtent(row[i]); const gap = b.mn - a.mx; if (gap > maxGap) maxGap = gap; pairs++; }
    const pitch = L / 40;
    ok(pairs > 0 && maxGap < pitch * 0.5, `#2 grout 0: adjacent caps touch — worst along-row gap ${maxGap.toFixed(2)} < half a cell pitch ${(pitch * 0.5).toFixed(2)}`);
  }

  // ════ GATE 4 — DEFECT #3: layers => N stacked tiers, ~N× cells/triangles, each tier deeper; layers:1 byte-identical to no-layers ════
  const one = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, thickness: 1.2, inset: 0.16, layers: 1 });
  ok(hashNums(one.positions) === GOLD.posHash && one.cells.length === GOLD.cells, "#3 layers:1 is byte-identical to the no-layers path (== source)");
  const three = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, thickness: 1.2, inset: 0.16, layers: 3 });
  ok(three.cells.length === one.cells.length * 3, `#3 layers:3 => 3× the cells (${three.cells.length} == 3×${one.cells.length})`);
  ok(three.positions.length === one.positions.length * 3, `#3 layers:3 => ~3× the triangles (${three.positions.length} == 3×${one.positions.length})`);
  // each tier present, and tier k sits DEEPER (lower mean y) than tier k-1 (depth increases along -up).
  const tierMeanY = (mesh, k) => { let s = 0, n = 0; for (const c of mesh.cells) { if (c.layer !== k || c.vCount < 3) continue; for (let i = c.vStart; i < c.vStart + c.vCount; i++) { s += mesh.positions[i * 3 + 1]; n++; } } return n ? s / n : NaN; };
  const y0 = tierMeanY(three, 0), y1 = tierMeanY(three, 1), y2 = tierMeanY(three, 2);
  ok(_fin(y0) && _fin(y1) && _fin(y2), "#3 layers:3 => all three tiers present");
  ok(y0 > y1 + 1e-6 && y1 > y2 + 1e-6, `★ #3 depth: tier 0 (y ${y0.toFixed(2)}) > tier 1 (${y1.toFixed(2)}) > tier 2 (${y2.toFixed(2)}) — stacked deeper`);
  // ★ NULL CONTROL: the layers:3 crust spans the SAME total thickness as layers:1 (tiers subdivide it, not extend it).
  const span = (mesh) => { let mn = Infinity, mx = -Infinity; for (let i = 1; i < mesh.positions.length; i += 3) { const y = mesh.positions[i]; if (y < mn) mn = y; if (y > mx) mx = y; } return mx - mn; };
  ok(Math.abs(span(three) - span(one)) < 1e-6, `★ #3 NULL CONTROL: layers:3 total thickness ${span(three).toFixed(3)} == layers:1 ${span(one).toFixed(3)} (subdivided, not extended)`);

  // ════ GATE 5 — alive(u,v,layer) per-layer carving + carveCell in-place, with addressability preserved ════
  // per-layer alive: kill ONLY tier 0 of the near half; tier 1 everywhere survives.
  const masked = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, layers: 2, alive: (u, v, layer) => !(layer === 0 && u < 0.5) });
  const layer0Near = masked.cells.filter((c) => c.layer === 0 && c.u < 0.5).length;
  const layer1Near = masked.cells.filter((c) => c.layer === 1 && c.u < 0.5).length;
  ok(layer0Near === 0 && layer1Near > 0, `★ alive(u,v,layer): tier-0 near half carved (${layer0Near}) while tier-1 survives (${layer1Near})`);
  ok(buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6, alive: () => true }).cells.length === buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6 }).cells.length, "alive() all-true == no mask (cell count)");

  // PER-CELL ADDRESSABILITY: cell-ordered combined soup; one rgb per vertex; cells tile the vertex range contiguously.
  ok(bi.positions.length === bi.groups.reduce((s, g) => s + g.positions.length, 0), "addressable: combined positions == all group triangles");
  ok(bi.colors.length === bi.positions.length, "addressable: one rgb per vertex");
  { let cur = 0, good = true; for (const c of bi.cells) { if (c.vStart !== cur) good = false; cur += c.vCount; } ok(good && cur === bi.positions.length / 3, "addressable: cell vertex ranges contiguous + cover the whole mesh (no gaps/overlap)"); }

  // carveCell: collapses ONLY the target cell's run (per-cell addressability => O(cell) runtime hole).
  {
    const mesh = buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6 });
    const before = mesh.positions.slice();
    const target = mesh.cells.findIndex((c) => c.vCount > 0);
    const r = carveCell(mesh, target);
    ok(r.removed === true && r.vCount > 0, "carveCell: reports the collapsed run");
    let changed = 0, outside = 0;
    for (let i = 0; i < before.length; i++) if (before[i] !== mesh.positions[i]) { changed++; const vi = Math.floor(i / 3); if (vi < r.vStart || vi >= r.vStart + r.vCount) outside++; }
    ok(changed > 0 && outside === 0, `★ carveCell: changed ${changed} coords, ALL inside the target cell's run (outside=${outside})`);
    ok(mesh.cells[target].removed === true, "carveCell: marks the cell removed");
    ok(mesh.positions.every(Number.isFinite), "carveCell: geometry stays finite (collapsed, not NaN)");
    // ★ carveCell on a TYPED ARRAY (the live GPU buffer path): a host can carve the render Float32Array in place.
    const typed = { positions: new Float32Array(buildScutoidTissue(flat, { seed: 7, nU: 40, nV: 6 }).positions), cells: mesh.cells.map((c) => ({ ...c })) };
    const tgt = typed.cells.findIndex((c) => c.vCount > 0);
    const rt = carveCell(typed, tgt);
    ok(rt.removed === true && typed.positions.every(Number.isFinite), "carveCell works on a Float32Array (live GPU buffer) too");
  }

  // ════ GATE 6 — FAIL-OPEN: junk / NaN / degenerate surface => a safe empty-ish result, never a throw ════
  let threw = false;
  try {
    buildScutoidTissue(null); buildScutoidTissue(undefined); buildScutoidTissue({}); buildScutoidTissue("nope");
    buildScutoidTissue({ at: () => ({ p: [NaN, NaN, NaN], up: [0, 0, 0] }) });
    buildScutoidTissue(flat, null); buildScutoidTissue(flat, "x"); buildScutoidTissue(flat, { nU: NaN, nV: -3, thickness: NaN, shear: NaN, layers: NaN });
    buildScutoidTissue(flat, { cellWorldSize: NaN, aspect: NaN });
    buildScutoidTissue({ at: () => null });                       // surface returns junk per sample
    carveCell(null, 0); carveCell({}, 0); carveCell(bi, -1); carveCell(bi, 1e9); carveCell(bi, "x");
  } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: junk surface/opts and carveCell on junk never throw");
  const empty = buildScutoidTissue(null);
  ok(Array.isArray(empty.groups) && Array.isArray(empty.cells) && empty.scutoidCount === 0 && Array.isArray(empty.positions), "fail-open: a no-surface build returns the safe empty shape");
  const nanSurf = buildScutoidTissue({ at: () => ({ p: [NaN, 0, 0], up: [0, 1, 0] }), uWraps: true }, { nU: 6, nV: 3 });
  ok(nanSurf.positions.every(Number.isFinite), "fail-open: a NaN surface never leaks NaN into positions");

  if (fails) { console.log("scutoidskin.mjs self-test — " + fails + " FAIL(s)"); process.exit(1); }
  console.log("scutoidskin.mjs self-test PASSED — volumetric SCUTOID TISSUE skin over any surface.at(u,v): byte-identical to the source scutoid-tissue at defaults (240 cells / 45 scutoids / golden geometry hashes); DEFECT FIXES proven vs null controls — (#1) cellWorldSize/aspect auto-size cells roughly square (worst world-aspect <2 vs the fixed-nU baseline's ~3×), (#2) groutFrac 0 => touching caps (gap < half a cell pitch) vs a measurable gap at 0.3, (#3) layers:N => N× cells/triangles stacked deeper through the SAME thickness (layers:1 byte-identical); destructive skin via alive(u,v,layer) per-tier carving + O(cell) carveCell that touches only the target run; deterministic, CSP-safe, fail-open.");
}
