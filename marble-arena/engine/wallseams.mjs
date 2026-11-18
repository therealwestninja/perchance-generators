// marble-arena/engine/wallseams.mjs — the "wall seam nudge" resolver: src/render.mjs builds each wall as a BoxGeometry
// along a segment from endpoint `a` to `b` (sim-plane points {x,y}); where segments meet at arena corners / goal-mouth ends
// there can be a visible GAP or overlap. This module lets an editor NUDGE those seams closed — extend a wall's ends along its
// length, shift it along its inward normal, and raise it — per arena edge, plus a global amount. Pure, no THREE/DOM/RNG.
//
// OVERRIDE/IDENTITY design (byte-identity guarantee): with no `cfg.wallSeams`, every value is 0 and applySeam returns the
// endpoints UNCHANGED (deep-equal, lift 0). resolveSeams merges a PARTIAL cfg.wallSeams over zero defaults, clamps each
// override, and fails OPEN to all-zero on junk; it never mutates cfg. All amounts are world units.
//
// INWARD-NORMAL CONVENTION: for the direction a→b, the inward normal is the LEFT-HAND perpendicular, (-dy, dx)/len. So for a
// segment running along +x (a→b), the inward normal is (0, +1): a positive shiftIn moves both points toward +y.
//
// Caller (render.mjs) combines global + per-edge like so, per edge i:
//   applySeam(a, b, { grow: resolved.grow + (resolved.edges[i]?.grow || 0),
//                     shiftIn: resolved.edges[i]?.shiftIn || 0,
//                     lift:    resolved.edges[i]?.lift    || 0 })

// Clamp a single numeric OVERRIDE field: a NaN / non-number falls back to `def`; otherwise clamp to [lo,hi]. Defaults (0) are
// always valid, so clamping is applied ONLY to override values.
function clampNum(v, def, lo, hi) {
  if (typeof v !== "number" || !Number.isFinite(v)) return def;   // junk → fall open to the default
  return v < lo ? lo : (v > hi ? hi : v);
}

// Merge one per-edge override entry over the zero default, clamping each field; junk entry → all zeros.
function mergeEdge(o) {
  const src = (o && typeof o === "object") ? o : {};
  return {
    grow: clampNum(src.grow, 0, -0.5, 1.5),
    shiftIn: clampNum(src.shiftIn, 0, -0.5, 0.5),
    lift: clampNum(src.lift, 0, -0.5, 1),
  };
}

// Merge cfg.wallSeams (a PARTIAL override; may be undefined/null/non-object/junk) over the zero defaults. Returns a NEW plain
// object { grow, edges } where edges has length opts.N (default 0), each { grow, shiftIn, lift } all 0 by default. Fails OPEN
// to all-zero on junk, never mutates cfg.
export function resolveSeams(cfg, opts) {
  const N = (opts && typeof opts === "object" && Number.isFinite(opts.N) && opts.N > 0) ? Math.floor(opts.N) : 0;
  const o = (cfg && typeof cfg === "object" && cfg.wallSeams && typeof cfg.wallSeams === "object") ? cfg.wallSeams : {};
  // edges may be a dense ARRAY (index→entry) OR a sparse OBJECT keyed by edge index — the editor (tools/seammodel) exports the
  // sparse object form, so accept both or the editor's nudges are silently dropped.
  const srcEdges = o.edges;
  const edgeAt = (i) => Array.isArray(srcEdges) ? srcEdges[i] : ((srcEdges && typeof srcEdges === "object") ? (srcEdges[i] !== undefined ? srcEdges[i] : srcEdges[String(i)]) : undefined);
  const edges = new Array(N);
  for (let i = 0; i < N; i++) edges[i] = mergeEdge(edgeAt(i));
  return { grow: clampNum(o.grow, 0, -0.5, 1.5), edges };
}

// Apply a (combined) seam to endpoints a,b. Extend BOTH ends outward along a→b by `grow` each (segment grows 2·grow longer,
// centered), then shift BOTH points along the INWARD normal (-dy,dx)/len by `shiftIn`, and pass `lift` through. With an
// all-zero / null / junk seam → returns a,b IDENTICAL (deep-equal) and lift 0. Fail-open: zero-length segment → unchanged.
// Pure — never mutates a or b; returns NEW point objects.
export function applySeam(a, b, seam) {
  const ax = (a && typeof a === "object" && Number.isFinite(a.x)) ? a.x : 0;
  const ay = (a && typeof a === "object" && Number.isFinite(a.y)) ? a.y : 0;
  const bx = (b && typeof b === "object" && Number.isFinite(b.x)) ? b.x : 0;
  const by = (b && typeof b === "object" && Number.isFinite(b.y)) ? b.y : 0;

  const s = (seam && typeof seam === "object") ? seam : {};
  const grow = Number.isFinite(s.grow) ? s.grow : 0;
  const shiftIn = Number.isFinite(s.shiftIn) ? s.shiftIn : 0;
  const lift = Number.isFinite(s.lift) ? s.lift : 0;

  const dx = bx - ax, dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);

  // Fail-open: a zero-length segment has no direction/normal — pass the endpoints through unchanged (lift still rides along).
  // Also guard a huge-coordinate overflow (dx = bx-ax → ±Infinity → len non-finite → ux = dx/len = NaN): pass through, no NaN out.
  if (!(len > 0) || !Number.isFinite(len)) return { a: { x: ax, y: ay }, b: { x: bx, y: by }, lift };

  const ux = dx / len, uy = dy / len;        // unit a→b direction
  const nx = -uy, ny = ux;                    // inward normal = left-hand perpendicular (-dy,dx)/len

  const gx = ux * grow, gy = uy * grow;       // outward end-extension vector (each end by `grow`)
  const sx = nx * shiftIn, sy = ny * shiftIn; // inward-normal shift vector

  return {
    a: { x: ax - gx + sx, y: ay - gy + sy },  // a extends OUTWARD (away from b) then shifts inward
    b: { x: bx + gx + sx, y: by + gy + sy },  // b extends OUTWARD (away from a) then shifts inward
    lift,
  };
}

// ── guarded self-test — `node engine/wallseams.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/wallseams.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const near = (x, y) => Math.abs(x - y) < 1e-9;

  // THE identity null control: no cfg → grow 0, edges length N all {0,0,0}
  const r0 = resolveSeams(undefined, { N: 4 });
  ok(r0.grow === 0, "resolveSeams(undefined) grow 0");
  ok(r0.edges.length === 4, "resolveSeams(undefined) edges length 4");
  ok(r0.edges.every(e => e.grow === 0 && e.shiftIn === 0 && e.lift === 0), "all edges {0,0,0} (identity null control)");
  ok(resolveSeams(undefined, undefined).edges.length === 0, "no opts → N default 0");

  // applySeam identity: all-zero seam returns the SAME endpoints + lift 0
  const A = { x: 0, y: 0 }, B = { x: 4, y: 0 };
  const idn = applySeam(A, B, { grow: 0, shiftIn: 0, lift: 0 });
  ok(deepEq(idn.a, A) && deepEq(idn.b, B) && idn.lift === 0, "applySeam zero seam = identity (deep-equal + lift 0)");

  // grow: segment is 1.0 longer, centered (a at x=-0.5, b at x=4.5)
  const g = applySeam(A, B, { grow: 0.5, shiftIn: 0, lift: 0 });
  ok(near(g.a.x, -0.5) && near(g.a.y, 0), "grow 0.5 → a at x=-0.5");
  ok(near(g.b.x, 4.5) && near(g.b.y, 0), "grow 0.5 → b at x=4.5 (2*grow longer, centered)");

  // shiftIn: for a→b along +x, inward normal is (0,1) → both y += 0.3
  const sh = applySeam(A, B, { grow: 0, shiftIn: 0.3, lift: 0 });
  ok(near(sh.a.y, 0.3) && near(sh.b.y, 0.3), "shiftIn 0.3 → both points y += 0.3 (inward normal (0,1))");
  ok(near(sh.a.x, 0) && near(sh.b.x, 4), "shiftIn leaves x unchanged");

  // lift passes through
  ok(applySeam(A, B, { grow: 0, shiftIn: 0, lift: 0.7 }).lift === 0.7, "lift passes through");

  // resolveSeams clamps junk (grow 1e9 → 1.5; a NaN edge entry → zeros)
  const rc = resolveSeams({ wallSeams: { grow: 1e9, edges: [{ grow: NaN, shiftIn: 99, lift: -99 }] } }, { N: 2 });
  ok(rc.grow === 1.5, "grow 1e9 clamps to 1.5");
  ok(rc.edges[0].grow === 0, "NaN edge grow → 0");
  ok(rc.edges[0].shiftIn === 0.5, "edge shiftIn 99 clamps to 0.5");
  ok(rc.edges[0].lift === -0.5, "edge lift -99 clamps to -0.5");
  ok(rc.edges[1].grow === 0 && rc.edges[1].shiftIn === 0 && rc.edges[1].lift === 0, "missing edge entry → zeros");

  // partial merge: global grow set, edges stay zero
  const rp = resolveSeams({ wallSeams: { grow: 0.2 } }, { N: 3 });
  ok(rp.grow === 0.2 && rp.edges.length === 3 && rp.edges.every(e => e.grow === 0), "partial: global grow set, edges zero");

  // REGRESSION (prove-the-wire): the editor (tools/seammodel) exports `edges` as a SPARSE OBJECT {i:{...}}, not an array — the
  // resolver must read it, or the editor's per-edge nudges are silently dropped (a preview-vs-real lie).
  const rObj = resolveSeams({ wallSeams: { edges: { 1: { shiftIn: 0.2 }, "3": { grow: 0.4 } } } }, { N: 4 });
  ok(rObj.edges[1].shiftIn === 0.2, "object-keyed edges (numeric key) honored");
  ok(rObj.edges[3].grow === 0.4, "object-keyed edges (string key) honored");
  ok(rObj.edges[0].grow === 0 && rObj.edges[2].grow === 0, "untouched edges stay zero");

  // fail-open: never throw on junk
  let threw = false;
  try { applySeam(null, null, null); resolveSeams("junk", { N: 4 }); resolveSeams({ wallSeams: 42 }, { N: 1 }); applySeam(A, A, { grow: 1 }); }
  catch (e) { threw = true; }
  ok(!threw, "fail-open: applySeam(null,...)/resolveSeams('junk')/zero-length never throw");
  ok(deepEq(applySeam(A, A, { grow: 1, shiftIn: 1 }), { a: { x: 0, y: 0 }, b: { x: 0, y: 0 }, lift: 0 }), "zero-length segment → unchanged");
  // REGRESSION (factory-debug): a huge-coord overflow (len → Infinity) must pass endpoints through FINITE, never emit NaN into the geometry
  const hb = applySeam({ x: 1e308, y: 0 }, { x: -1e308, y: 0 }, { grow: 1, shiftIn: 1 });
  ok(Number.isFinite(hb.a.x) && Number.isFinite(hb.b.x) && Number.isFinite(hb.a.y) && Number.isFinite(hb.b.y), "huge-coord overflow (len→∞) → finite endpoints (no NaN reaches the wall BoxGeometry)");

  // determinism + no mutation
  const cfg = { wallSeams: { grow: 0.3, edges: [{ lift: 0.5 }] } };
  ok(deepEq(resolveSeams(cfg, { N: 2 }), resolveSeams(cfg, { N: 2 })), "resolveSeams deterministic");
  resolveSeams(cfg, { N: 2 }); applySeam(A, B, { grow: 0.5, shiftIn: 0.3 });
  ok(cfg.wallSeams.grow === 0.3 && cfg.wallSeams.edges.length === 1 && A.x === 0 && B.x === 4, "never mutates cfg / a / b");

  if (fails) { console.log("wallseams.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("wallseams.mjs self-test PASSED — zero defaults are identity, applySeam grows/shifts/lifts + fails open, resolveSeams partial-merges + clamps + never mutates.");
}
