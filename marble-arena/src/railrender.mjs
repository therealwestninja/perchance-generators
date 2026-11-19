// marble-arena/src/railrender.mjs — the 3D renderer for pinball RAIL wireforms (presentation-only). Draws each rail SPEC as a
// raised STEEL wireform tube along its path; in the neon theme it also adds a bright additive edge so the rail GLOWS.
//
// THREE is INJECTED (esm.sh in the browser, a stub/null in node), so this module stays pure w.r.t. the page and self-tests
// headless. CSP-safe: no DOM/network/eval, no globals. It consumes the frozen rail SPEC only — it does NOT import the other
// rail files. Deterministic (no rng).
//
// Coordinate convention: rail specs live in the sim PLANE {x,y}. We map sim (x,y) → world (x, floorY, y): world X = sim x,
// world Z = sim y, world Y = height from the injected floorHeightAt(radius) (this matches render.mjs's hAt mapping). The rail
// is a RAISED wireform, so we lift it by `lift` above the floor.
//
// Fail-open + headless-safe: a missing scene / floorHeightAt ⇒ a no-op; a THREE lacking TubeGeometry/CatmullRomCurve3 (a
// headless stub) ⇒ that rail is skipped; a degenerate rail (path < 2 pts, non-finite) ⇒ skipped. It NEVER throws into the host.
//
// FROZEN SPEC (read-only input): { id, path:[{x,y}…], width, speed, exitSpeed?, kind?:"rescue"|"feed" }.

import { num } from "./renderutil.mjs";   // the finite guard (W4: was the local `const num` copy)
const finitePt = (p) => p && isFinite(p.x) && isFinite(p.y);
const NOOP = { dispose() {} };

/**
 * makeRailRender(scene, THREE, opts) → { dispose() }
 *   scene — the group to .add() meshes to (render.mjs passes its rotated `root`).
 *   THREE — the injected three.js (r128-compatible). null/absent ⇒ fail-open no-op.
 *   opts  — { rails:[spec], floorHeightAt:(r)=>number, neon?:boolean, lift?:number }.
 *     floorHeightAt(radius) gives world Y at a sim radius; lift (default 0.35) raises the wireform above the floor.
 *     neon ⇒ also add a bright additive neon edge (a glowing line) in cyan over each steel tube.
 */
export function makeRailRender(scene, THREE, opts) {
  // fail-open: nothing to draw on / no usable THREE ⇒ a silent no-op (headless, or a renderer without a scene).
  if (!scene || typeof scene.add !== "function" || !THREE) return NOOP;

  const o = opts || {};
  const floorHeightAt = typeof o.floorHeightAt === "function" ? o.floorHeightAt : null;
  if (!floorHeightAt) return NOOP;   // without a floor we can't place the wireform — fail-open no-op

  const rails = Array.isArray(o.rails) ? o.rails : [];
  const neon = !!o.neon;
  const lift = num(o.lift, 0.35);

  // steel + neon palette: brushed grey metal tube; a bright cyan glow edge in the neon theme.
  const STEEL = 0x9aa7bd, NEON = 0x4fe3ff;
  const tubeRadius = 0.12, radial = 8;

  const added = [];     // every object we add to `scene` (for dispose)
  const geoms = [];     // geometries to dispose
  const mats = [];      // materials to dispose

  // optional per-arc-length HEIGHT: a z-offset added to world Y so a rail can CLIMB / crest a hill (a roller-coaster wireform).
  // INJECTED as a function `heightFn(spec, d, L) → zOffset` (railrender stays free of the railheight import, like the THREE injection).
  // Absent / non-function ⇒ no offset ⇒ the mapping is byte-identical to before.
  const heightFn = typeof o.heightFn === "function" ? o.heightFn : null;

  // world point for a sim point {x,y}: (x, floorHeightAt(hypot(x,y))+lift+zoff, y)
  function worldPt(p, zoff) {
    const r = Math.hypot(p.x, p.y);
    const y = num(floorHeightAt(r), 0) + lift + (num(zoff, 0));
    return new THREE.Vector3(p.x, y, p.y);
  }

  // can this THREE build a smooth tube wireform? (a headless stub lacks these)
  const canTube = !!(THREE.CatmullRomCurve3 && THREE.TubeGeometry && THREE.Mesh && THREE.MeshStandardMaterial && THREE.Vector3);
  const canLine = !!(THREE.BufferGeometry && (THREE.Line || THREE.LineSegments) && THREE.LineBasicMaterial && THREE.Vector3);

  function addRail(spec) {
    if (!spec || !Array.isArray(spec.path) || spec.path.length < 2) return;   // degenerate: < 2 pts
    const path = spec.path.filter(finitePt);
    if (path.length < 2) return;                                              // degenerate: non-finite points

    // per-point z offset from the injected height field (arc length along THIS polyline → zOffset). No heightFn ⇒ all zeros.
    let zoff = null;
    if (heightFn) {
      let L = 0; const ds = [0];
      for (let i = 1; i < path.length; i++) { L += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y); ds.push(L); }
      if (L > 0) { zoff = ds.map((d) => { let z; try { z = heightFn(spec, d, L); } catch (_e) { z = 0; } return num(z, 0); }); }
    }
    const world = path.map((p, i) => worldPt(p, zoff ? zoff[i] : 0));
    if (world.some((v) => !isFinite(v.x) || !isFinite(v.y) || !isFinite(v.z))) return;

    // STEEL wireform tube — the body of the rail. Skipped (whole rail) if this THREE can't build tubes (headless stub).
    if (canTube) {
      try {
        const curve = new THREE.CatmullRomCurve3(world);
        const segs = Math.max(8, (path.length - 1) * 8);
        const geo = new THREE.TubeGeometry(curve, segs, tubeRadius, radial, false);
        const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(STEEL), metalness: 0.9, roughness: 0.25 });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh); added.push(mesh); geoms.push(geo); mats.push(mat);
      } catch (_e) { /* fail-open: a tube hiccup skips this rail's body, not the host */ }
    }

    // NEON edge — a bright additive glow line tracing the same world path (cyan), so the rail reads as self-lit.
    if (neon && canLine) {
      try {
        const geo = new THREE.BufferGeometry();
        if (geo.setFromPoints) geo.setFromPoints(world);
        else {
          const flat = [];
          for (const v of world) flat.push(v.x, v.y, v.z);
          const BA = THREE.Float32BufferAttribute || THREE.BufferAttribute;
          geo.setAttribute("position", new BA(new Float32Array(flat), 3));
        }
        const mat = new THREE.LineBasicMaterial({ color: new THREE.Color(NEON), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
        const LineCls = THREE.Line || THREE.LineSegments;
        const line = new LineCls(geo, mat);
        scene.add(line); added.push(line); geoms.push(geo); mats.push(mat);
      } catch (_e) { /* fail-open */ }
    }

    // minimal capture-zone HINT: a small marker at the entry point (first path point) so the rail's mouth reads.
    if (canTube) {
      try {
        const e = world[0];
        const geo = new THREE.SphereGeometry ? new THREE.SphereGeometry(tubeRadius * 1.8, 8, 6) : null;
        if (geo) {
          const col = neon ? NEON : STEEL;
          const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(col), metalness: 0.6, roughness: 0.3, emissive: new THREE.Color(col).multiplyScalar(neon ? 0.6 : 0.12) });
          const mk = new THREE.Mesh(geo, mat);
          if (mk.position && mk.position.set) mk.position.set(e.x, e.y, e.z);
          scene.add(mk); added.push(mk); geoms.push(geo); mats.push(mat);
        }
      } catch (_e) { /* fail-open */ }
    }
  }

  for (const spec of rails) { try { addRail(spec); } catch (_e) { /* one bad rail never sinks the rest */ } }

  function dispose() {
    for (const obj of added) { try { if (obj && obj.parent && obj.parent.remove) obj.parent.remove(obj); else if (scene.remove) scene.remove(obj); } catch (_e) {} }
    for (const g of geoms) { try { g && g.dispose && g.dispose(); } catch (_e) {} }
    for (const m of mats) { try { m && m.dispose && m.dispose(); } catch (_e) {} }
    added.length = 0; geoms.length = 0; mats.length = 0;
  }

  return { dispose };
}

// ── guarded self-test — `node src/railrender.mjs` (a FAKE-THREE build + mapping + neon-edge + dispose + fail-open; glow proven in-browser) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/railrender.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // minimal stub THREE: classes record construction so we can assert; no rendering.
  class V3 { constructor(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } multiplyScalar(s) { return new V3(this.x * s, this.y * s, this.z * s); } }
  class Col { constructor(h) { this.h = (h || 0) >>> 0; } multiplyScalar(s) { return new Col(this.h); } }
  class Curve { constructor(pts) { this.points = pts; } }
  class TubeGeo { constructor(curve, segs, r, radial) { this.kind = "tube"; this.curve = curve; this.segs = segs; this.r = r; this.radial = radial; this.disposed = false; } dispose() { this.disposed = true; } }
  class SphereGeo { constructor(r) { this.kind = "sphere"; this.r = r; this.disposed = false; } dispose() { this.disposed = true; } }
  class BufGeo { constructor() { this.kind = "buf"; this.attrs = {}; this.disposed = false; } setFromPoints(p) { this.points = p.slice(); return this; } setAttribute(n, a) { this.attrs[n] = a; return this; } dispose() { this.disposed = true; } }
  class BufAttr { constructor(arr, n) { this.array = arr; this.itemSize = n; } }
  class MeshStd { constructor(p) { this.p = p || {}; this.disposed = false; } dispose() { this.disposed = true; } }
  class LineBasic { constructor(p) { this.p = p || {}; this.disposed = false; } dispose() { this.disposed = true; } }
  class Mesh { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.position = new V3(); this.parent = null; } }
  class Line { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.parent = null; } }
  const FakeTHREE = {
    Vector3: V3, Color: Col, CatmullRomCurve3: Curve, TubeGeometry: TubeGeo, SphereGeometry: SphereGeo,
    BufferGeometry: BufGeo, Float32BufferAttribute: BufAttr, BufferAttribute: BufAttr,
    MeshStandardMaterial: MeshStd, LineBasicMaterial: LineBasic, Mesh, Line, AdditiveBlending: 2,
  };
  const mkScene = () => ({ children: [], add(o) { this.children.push(o); o.parent = this; }, remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } } });

  const RAILS = [
    { id: "rescue0", path: [{ x: 9, y: -6 }, { x: 6, y: -3.8 }, { x: 3, y: -1.6 }, { x: 0, y: 0 }], width: 1.4, speed: 22, kind: "rescue" },
    { id: "feed0", path: [{ x: -8, y: 4 }, { x: -4, y: 2 }, { x: 0, y: 0 }], width: 1.2, speed: 18, kind: "feed" },
  ];
  const LIFT = 0.35, FLOOR = (r) => 0.2 + r * 0.01;

  // ── (1) non-neon: 2 rails add meshes (count > 0); each rail builds a steel tube (+ entry marker), no neon line ──
  { const sc = mkScene();
    const rr = makeRailRender(sc, FakeTHREE, { rails: RAILS, floorHeightAt: FLOOR, lift: LIFT });
    ok(sc.children.length > 0, "non-neon: 2 rails add meshes to the scene, got " + sc.children.length);
    const tubes = sc.children.filter((o) => o.geometry && o.geometry.kind === "tube");
    ok(tubes.length === 2, "non-neon: one steel tube per rail (2), got " + tubes.length);
    ok(sc.children.every((o) => !(o instanceof Line)), "non-neon: no neon glow line added");
    const steel = tubes[0].material;
    ok(steel.p.metalness >= 0.8 && steel.p.roughness <= 0.3, "steel tube material is metallic (high metalness, low roughness)");
    rr.dispose();
    ok(sc.children.length === 0, "dispose() empties what it added (non-neon)");
  }

  // ── (2) neon adds MORE than non-neon (the glow edge line) ──
  let nonNeonCount, neonCount;
  { const sc1 = mkScene(); const r1 = makeRailRender(sc1, FakeTHREE, { rails: RAILS, floorHeightAt: FLOOR, lift: LIFT }); nonNeonCount = sc1.children.length; r1.dispose();
    const sc2 = mkScene(); const r2 = makeRailRender(sc2, FakeTHREE, { rails: RAILS, floorHeightAt: FLOOR, lift: LIFT, neon: true }); neonCount = sc2.children.length;
    ok(neonCount > nonNeonCount, "neon mode adds MORE objects than non-neon (the glow edge): neon " + neonCount + " > " + nonNeonCount);
    const lines = sc2.children.filter((o) => o instanceof Line);
    ok(lines.length === 2, "neon: one additive glow line per rail (2), got " + lines.length);
    const lm = lines[0].material;
    ok(lm.p.blending === FakeTHREE.AdditiveBlending && lm.p.depthWrite === false, "neon glow line is additive + depthWrite:false");
    r2.dispose();
    ok(sc2.children.length === 0, "dispose() empties what it added (neon)");
  }

  // ── (3) world mapping on a known point: sim (x,y) → curve point world X=x, Z=y, Y=floorHeightAt(hypot)+lift ──
  { const sc = mkScene();
    const spec = { id: "k", path: [{ x: 3, y: 4 }, { x: 0, y: 0 }], width: 1, speed: 10 };
    makeRailRender(sc, FakeTHREE, { rails: [spec], floorHeightAt: FLOOR, lift: LIFT });
    const tube = sc.children.find((o) => o.geometry && o.geometry.kind === "tube");
    const pts = tube.geometry.curve.points;
    const p0 = pts[0];
    const r0 = Math.hypot(3, 4);   // = 5
    ok(near(p0.x, 3) && near(p0.z, 4) && near(p0.y, FLOOR(r0) + LIFT), "world map: sim (3,4) → world (x=3, z=4, y=floorHeightAt(5)+lift)");
    const p1 = pts[1];
    ok(near(p1.x, 0) && near(p1.z, 0) && near(p1.y, FLOOR(0) + LIFT), "world map: sim (0,0) → world (0, floorHeightAt(0)+lift, 0)");
  }

  // ── (4) a degenerate rail (1-pt path / NaN) is SKIPPED — no throw, no mesh for it ──
  { const sc = mkScene(); let threw = false;
    const bad = [
      { id: "onept", path: [{ x: 1, y: 1 }], width: 1, speed: 5 },       // < 2 pts
      { id: "empty", path: [], width: 1, speed: 5 },                      // 0 pts
      { id: "nopath", width: 1, speed: 5 },                               // no path
      { id: "nan", path: [{ x: NaN, y: 1 }, { x: 2, y: 3 }], width: 1, speed: 5 }, // non-finite → filtered to < 2
      null,
      { id: "good", path: [{ x: 5, y: 0 }, { x: 0, y: 0 }], width: 1, speed: 5 },
    ];
    try { makeRailRender(sc, FakeTHREE, { rails: bad, floorHeightAt: FLOOR }); } catch (_e) { threw = true; }
    ok(!threw, "degenerate rails never throw");
    const tubes = sc.children.filter((o) => o.geometry && o.geometry.kind === "tube");
    ok(tubes.length === 1, "only the one valid rail builds a tube (degenerate ones skipped), got " + tubes.length);
  }

  // ── (5) fail-open: missing scene / missing floorHeightAt / missing THREE ⇒ no-op, never throws ──
  { let threw = false;
    try {
      const a = makeRailRender(null, FakeTHREE, { rails: RAILS, floorHeightAt: FLOOR });
      const b = makeRailRender(mkScene(), FakeTHREE, { rails: RAILS });                  // no floorHeightAt
      const c = makeRailRender(mkScene(), null, { rails: RAILS, floorHeightAt: FLOOR }); // no THREE
      a.dispose(); b.dispose(); c.dispose();
    } catch (_e) { threw = true; }
    ok(!threw, "missing scene / floorHeightAt / THREE ⇒ no-op, never throws");
    // and a THREE that lacks TubeGeometry/CatmullRomCurve3 (a true headless stub) skips the rail body without throwing
    const StubTHREE = { Vector3: V3, Color: Col, BufferGeometry: BufGeo, Line, LineBasicMaterial: LineBasic, AdditiveBlending: 2, Float32BufferAttribute: BufAttr };
    const sc = mkScene(); let threw2 = false;
    try { makeRailRender(sc, StubTHREE, { rails: RAILS, floorHeightAt: FLOOR, neon: true }); } catch (_e) { threw2 = true; }
    ok(!threw2, "a THREE lacking TubeGeometry/CatmullRomCurve3 skips the tube without throwing");
    ok(sc.children.every((o) => !(o.geometry && o.geometry.kind === "tube")), "no tube built when TubeGeometry is absent (headless stub)");
  }

  // ── (6) heightFn RAISES the tube: a climb-style z-offset lifts later path points' world Y above the no-height baseline; a
  //    throwing / NaN heightFn fails open to the baseline (byte-identical). ──
  { const spec = { id: "climb", path: [{ x: 0, y: 0 }, { x: 3, y: 0 }, { x: 6, y: 0 }], width: 1, speed: 10 };
    const r0 = Math.hypot(0, 0), rEnd = Math.hypot(6, 0);
    const scBase = mkScene(); makeRailRender(scBase, FakeTHREE, { rails: [spec], floorHeightAt: FLOOR, lift: LIFT });
    const yBaseEnd = scBase.children.find((o) => o.geometry && o.geometry.kind === "tube").geometry.curve.points[2].y;
    const scH = mkScene(); makeRailRender(scH, FakeTHREE, { rails: [spec], floorHeightAt: FLOOR, lift: LIFT, heightFn: (sp, d, L) => 5 * (d / L) });   // linear climb to +5
    const ptsH = scH.children.find((o) => o.geometry && o.geometry.kind === "tube").geometry.curve.points;
    ok(near(ptsH[0].y, FLOOR(r0) + LIFT), "heightFn: entry (d=0) unraised");
    ok(near(ptsH[2].y, yBaseEnd + 5), "heightFn: the climb raises the exit point by +5 above the no-height baseline (" + ptsH[2].y.toFixed(2) + " vs " + yBaseEnd.toFixed(2) + ")");
    ok(ptsH[1].y > ptsH[0].y && ptsH[2].y > ptsH[1].y, "heightFn: world Y increases monotonically along the climb");
    let threw = false; const scBad = mkScene();
    try { makeRailRender(scBad, FakeTHREE, { rails: [spec], floorHeightAt: FLOOR, lift: LIFT, heightFn: () => { throw new Error("boom"); } }); } catch (_e) { threw = true; }
    ok(!threw, "heightFn: a throwing height field never throws into the host");
    const ptsBad = scBad.children.find((o) => o.geometry && o.geometry.kind === "tube").geometry.curve.points;
    ok(near(ptsBad[2].y, yBaseEnd), "heightFn: a throwing/NaN height fails open to the baseline (byte-identical)");
  }

  if (fails) { console.log("railrender.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("railrender.mjs self-test PASSED — 2 rails add steel-tube meshes, neon adds a bright additive glow edge (MORE than non-neon), world map (x,y)→(x, floorHeightAt(r)+lift, y) exact, injected heightFn RAISES the tube (climb) + fails open to baseline, degenerate/NaN rails SKIPPED, fail-open on missing scene/floorHeightAt/THREE and on a TubeGeometry-less headless stub; dispose() empties the scene.");
}
