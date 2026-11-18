// marble-arena/engine/walldents.mjs — a PURE progressive-DENT field for a pinball wall's copper play-face. A wall's play surface is
// a flat nu×nv grid of vertices; this accumulates inward DENT depth where the ball strikes, so a wall gets visibly more battered as the
// match wears on. It owns the 1D→2D accumulation math only (a gaussian splat per hit, clamped, monotonic) — the renderer turns the
// returned depths into inward vertex displacement + re-normals. Render-only, so there is NO sim/determinism coupling.
//
// Rotate-45 on copperwear.mjs: copperwear BAKES a fixed wear field once (simulate→bake→reuse); this is its LIVE sibling — the same
// "wear accumulates in a band where the ball plays" idea, but accreted at runtime from real impacts instead of pre-baked. Both leave
// the physics untouched; both are a scalar field over a surface. Here the field GROWS over a match (monotonic), never decays.
//
// PURE: no DOM, no THREE, no Date, no Math.random, no imports. Deterministic for a given sequence of add() calls. Fail-open: junk /
// non-finite inputs are ignored (never a throw, never a NaN in the buffer). CSP-safe.

const _fin = (v) => typeof v === "number" && Number.isFinite(v);
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const _int = (v, d) => { const x = Math.round(+v); return Number.isFinite(x) ? x : d; };

// makeWallDents(nu, nv, opts?) -> { nu, nv, depths:Float32Array, add(u,v,amount)->bool, peak(), dirty, clearDirty(), reset() }
//   nu,nv  — play-face grid resolution (columns along the wall length × rows up the face). Clamped to [2, 256] each.
//   opts   — { radius=0.14 (splat sigma in UV), maxDepth=1 (saturation cap, in depth units) }.
//   add(u,v,amount) — splat a gaussian dent centred at (u,v)∈[0,1]² with peak `amount`, accumulate into depths (clamped to maxDepth,
//                     monotonic — dents only deepen). Returns true if anything changed (so the caller can skip a no-op re-upload).
export function makeWallDents(nu, nv, opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const NU = _clamp(_int(nu, 8), 2, 256);
  const NV = _clamp(_int(nv, 4), 2, 256);
  const radius = (() => { const r = +o.radius; return (Number.isFinite(r) && r > 1e-4) ? r : 0.14; })();
  const maxDepth = (() => { const m = +o.maxDepth; return (Number.isFinite(m) && m > 0) ? m : 1; })();
  const depths = new Float32Array(NU * NV);
  const inv2s2 = 1 / (2 * radius * radius);
  // only touch grid vertices within ~3σ of the hit (a gaussian is ~0 past that) — keeps add() O(local), not O(grid).
  const uW = Math.max(1, Math.ceil(3 * radius * (NU - 1)));
  const vW = Math.max(1, Math.ceil(3 * radius * (NV - 1)));
  const state = { nu: NU, nv: NV, depths, dirty: false };

  state.add = function add(u, v, amount) {
    if (!_fin(u) || !_fin(v) || !_fin(amount) || amount <= 0) return false;   // fail-open: ignore junk
    const cu = _clamp(u, 0, 1), cv = _clamp(v, 0, 1);
    const ci = Math.round(cu * (NU - 1)), cj = Math.round(cv * (NV - 1));
    let changed = false;
    for (let j = Math.max(0, cj - vW); j <= Math.min(NV - 1, cj + vW); j++) {
      const gv = j / (NV - 1), dv = gv - cv;
      for (let i = Math.max(0, ci - uW); i <= Math.min(NU - 1, ci + uW); i++) {
        const gu = i / (NU - 1), du = gu - cu;
        const g = amount * Math.exp(-(du * du + dv * dv) * inv2s2);
        if (g <= 1e-6) continue;
        const k = j * NU + i, next = _clamp(depths[k] + g, 0, maxDepth);
        if (next !== depths[k]) { depths[k] = next; changed = true; }
      }
    }
    if (changed) state.dirty = true;
    return changed;
  };
  state.peak = function peak() { let mx = 0; for (let i = 0; i < depths.length; i++) if (depths[i] > mx) mx = depths[i]; return mx; };
  state.clearDirty = function clearDirty() { state.dirty = false; };
  state.reset = function reset() { depths.fill(0); state.dirty = true; };
  return state;
}

// ── guarded self-test — `node engine/walldents.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/walldents.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // ── a dent at the centre raises the centre vertex most; far corners stay ~0 (null control) ──
  const wd = makeWallDents(9, 5, { radius: 0.12, maxDepth: 1 });
  const at = (u, v) => wd.depths[Math.round(v * (wd.nv - 1)) * wd.nu + Math.round(u * (wd.nu - 1))];
  ok(wd.depths.length === 45, "grid is nu×nv (9×5=45), got " + wd.depths.length);
  const ch = wd.add(0.5, 0.5, 0.6);
  ok(ch === true && wd.dirty === true, "add() changes the field + sets dirty");
  ok(at(0.5, 0.5) > 0.3, "centre vertex dented (" + at(0.5, 0.5).toFixed(3) + ")");
  ok(at(0, 0) < 1e-6 && at(1, 0) < 1e-6, "★ null control: far CORNERS are untouched by a centre dent");
  ok(at(0.5, 0.5) > at(0.25, 0.5) && at(0.25, 0.5) >= at(0, 0.5), "dent falls off with distance from the hit");

  // ── ACCUMULATION: hitting the same spot repeatedly DEEPENS it, monotonically, up to maxDepth (progressive battering) ──
  const before = at(0.5, 0.5);
  wd.add(0.5, 0.5, 0.6);
  ok(at(0.5, 0.5) > before, "★ a second hit at the same spot DEEPENS the dent (accumulates)");
  for (let k = 0; k < 50; k++) wd.add(0.5, 0.5, 0.6);
  ok(at(0.5, 0.5) <= 1 + 1e-6, "★ accumulation CLAMPS at maxDepth (no runaway / swiss-cheese): " + at(0.5, 0.5).toFixed(3));
  ok(wd.peak() <= 1 + 1e-6 && wd.peak() > 0.9, "peak reaches ~maxDepth after many hits");

  // ── monotonic: no add() ever LOWERS a vertex ──
  const snap = wd.depths.slice();
  wd.add(0.2, 0.5, 0.3);
  let lowered = 0; for (let i = 0; i < snap.length; i++) if (wd.depths[i] < snap[i] - 1e-9) lowered++;
  ok(lowered === 0, "★ monotonic: dents only deepen — no vertex is ever lowered by a later hit");

  // ── reset clears the field ──
  wd.reset(); ok(wd.peak() === 0, "reset() clears every dent");

  // ── FAIL-OPEN: junk u/v/amount are ignored, buffer stays finite, no throw; clamped grid dims ──
  let threw = false;
  try {
    const w2 = makeWallDents(NaN, -3, { radius: NaN, maxDepth: -1 });
    ok(w2.nu >= 2 && w2.nv >= 2, "fail-open: junk grid dims clamped to ≥2 (" + w2.nu + "×" + w2.nv + ")");
    ok(w2.add(NaN, 0.5, 1) === false && w2.add(0.5, 0.5, NaN) === false && w2.add(0.5, 0.5, -1) === false && w2.add(0.5, 0.5, 0) === false, "fail-open: NaN/≤0 inputs ignored (no change)");
    w2.add(0.5, 0.5, 0.5);
    ok(w2.depths.every(Number.isFinite), "fail-open: buffer stays finite after a valid add");
    // u/v out of [0,1] are clamped, not crashing
    w2.add(5, -2, 0.5); ok(w2.depths.every(Number.isFinite), "fail-open: out-of-range u/v clamped, buffer finite");
  } catch (_e) { threw = true; }
  ok(!threw, "fail-open: junk never throws");

  // ── DETERMINISM: the same add() sequence → byte-identical depths ──
  const seq = (w) => { w.add(0.3, 0.4, 0.5); w.add(0.7, 0.2, 0.3); w.add(0.3, 0.4, 0.5); return Array.from(w.depths); };
  ok(JSON.stringify(seq(makeWallDents(12, 4))) === JSON.stringify(seq(makeWallDents(12, 4))), "★ determinism: same add() sequence → identical depths");

  if (fails) { console.log("walldents.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("walldents.mjs self-test PASSED — progressive wall-DENT field: gaussian splat per hit, ACCUMULATES (monotonic, deepens on repeat), CLAMPS at maxDepth, local-only update, null control (far verts untouched), deterministic, fail-open.");
}
