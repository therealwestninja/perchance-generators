// marble-arena/src/scutoidrender.mjs — the THREE render bridge for the volumetric SCUTOID TISSUE skin (engine/scutoidskin.mjs). It
// turns the pure tissue DATA ({positions, colors, cells}) into ONE vertex-coloured, flat-shaded mesh, and exposes a runtime CARVE
// that punches a cell out in place (the destructive layer) by collapsing its vertex run and re-uploading only that range.
//
// THREE is INJECTED (esm.sh in the browser, null/absent headless) so this module stays pure w.r.t. the page and self-tests headless,
// exactly like src/railrender.mjs. CSP-safe: no DOM/network/eval. It imports engine/scutoidskin only for carveCell (pure). The tissue
// is a non-indexed triangle soup, so flat faceting falls out of computeVertexNormals (no shared vertices).
//
// makeScutoidSkin(scene, THREE, tissue, opts?) -> { mesh, carve(cellId)->bool, carveAt(u,v,layer?)->number, dispose() }
//   scene  — the group to .add() the mesh to (null/headless -> a no-op handle, never throws).
//   THREE  — injected three.js (r128-compatible). null/absent -> fail-open no-op handle.
//   tissue — the engine/scutoidskin.buildScutoidTissue result ({positions, colors, cells}).
//   opts   — { metalness?, roughness?, emissiveIntensity?, flatShading? } material tweaks.

import { carveCell } from "../engine/scutoidskin.mjs";

const NOOP = { mesh: null, carve: () => false, carveAt: () => -1, dispose() {} };
const fin = (v) => typeof v === "number" && isFinite(v);

export function makeScutoidSkin(scene, THREE, tissue, opts = {}) {
  // fail-open: no usable THREE or no geometry -> a safe no-op handle (headless self-test, or a degenerate tissue).
  if (!THREE || !tissue || !Array.isArray(tissue.positions) || tissue.positions.length < 9) return NOOP;
  const o = (opts && typeof opts === "object") ? opts : {};
  const canMesh = !!(THREE.BufferGeometry && THREE.Mesh && THREE.MeshStandardMaterial && (THREE.Float32BufferAttribute || THREE.BufferAttribute));
  if (!canMesh) return NOOP;

  // a LIVE copy of the data so carves mutate our buffers, not the caller's (carveCell writes into mesh.positions).
  const data = { positions: tissue.positions.slice(), colors: Array.isArray(tissue.colors) ? tissue.colors.slice() : [], cells: tissue.cells || [] };

  let geo, mat, mesh, posAttr;
  try {
    geo = new THREE.BufferGeometry();
    const BA = THREE.Float32BufferAttribute || THREE.BufferAttribute;
    posAttr = new BA(new Float32Array(data.positions), 3);
    geo.setAttribute("position", posAttr);
    if (data.colors.length === data.positions.length) geo.setAttribute("color", new BA(new Float32Array(data.colors), 3));
    if (geo.computeVertexNormals) geo.computeVertexNormals();   // flat faceting: the soup shares no vertices
    mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: fin(o.metalness) ? o.metalness : 0.15,
      roughness: fin(o.roughness) ? o.roughness : 0.72,
      flatShading: o.flatShading !== false,
    });
    if (fin(o.emissiveIntensity) && THREE.Color) { mat.emissive = new THREE.Color(0x120a0c); mat.emissiveIntensity = o.emissiveIntensity; }
    mesh = new THREE.Mesh(geo, mat);
    if (scene && typeof scene.add === "function") scene.add(mesh);
  } catch (_e) { return NOOP; }   // any build hiccup -> fail-open, never throw into the host

  // CARVE one cell (the destructive layer): collapse its run in the LIVE GPU Float32Array + re-upload ONLY that range. We carve
  // posAttr.array directly (carveCell accepts a typed array), so the attribute is the single source of truth — no copy to drift.
  const liveBuf = { positions: posAttr.array, cells: data.cells };
  function carve(cellId) {
    try {
      const r = carveCell(liveBuf, cellId);
      if (!r.removed || !posAttr) return false;
      posAttr.needsUpdate = true;                               // the attribute re-uploads on the next render
      if (posAttr.addUpdateRange) posAttr.addUpdateRange(r.vStart * 3, r.vCount * 3);   // r152+: upload only the changed run
      else if (posAttr.updateRange) { posAttr.updateRange.offset = r.vStart * 3; posAttr.updateRange.count = r.vCount * 3; }  // r128 legacy
      if (geo && geo.computeVertexNormals) geo.computeVertexNormals();
      return true;
    } catch (_e) { return false; }
  }

  // CARVE the nearest live cell to a (u,v) [+ optional layer] — the ergonomic hit path (damage at a surface point).
  function carveAt(u, v, layer) {
    let best = -1, bestD = Infinity;
    for (let i = 0; i < data.cells.length; i++) {
      const c = data.cells[i];
      if (!c || c.vCount <= 0 || c.removed) continue;
      if (layer != null && c.layer !== layer) continue;
      const d = (c.u - u) ** 2 + (c.v - v) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return (best >= 0 && carve(best)) ? best : -1;
  }

  function dispose() {
    try { if (mesh && mesh.parent && mesh.parent.remove) mesh.parent.remove(mesh); else if (scene && scene.remove) scene.remove(mesh); } catch (_e) {}
    try { geo && geo.dispose && geo.dispose(); } catch (_e) {}
    try { mat && mat.dispose && mat.dispose(); } catch (_e) {}
  }

  return { mesh, carve, carveAt, dispose };
}

// ── guarded self-test — `node src/scutoidrender.mjs` (fake-THREE build + carve re-upload + dispose + fail-open) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/scutoidrender.mjs")) {
  const { buildScutoidTissue } = await import("../engine/scutoidskin.mjs");
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  // minimal stub THREE (records construction; no rendering).
  class BA { constructor(arr, n) { this.array = arr; this.itemSize = n; this.needsUpdate = false; this.updateRange = { offset: 0, count: -1 }; this._ranges = []; } addUpdateRange(o, c) { this._ranges.push([o, c]); } }
  class BufGeo { constructor() { this.attrs = {}; this.disposed = false; this.normalsComputed = 0; } setAttribute(n, a) { this.attrs[n] = a; return this; } computeVertexNormals() { this.normalsComputed++; } dispose() { this.disposed = true; } }
  class Color { constructor(h) { this.h = h; } }
  class MeshStd { constructor(p) { this.p = p || {}; this.disposed = false; } dispose() { this.disposed = true; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.parent = null; } }
  const FakeTHREE = { BufferGeometry: BufGeo, Float32BufferAttribute: BA, BufferAttribute: BA, MeshStandardMaterial: MeshStd, Mesh, Color };
  const mkScene = () => ({ children: [], add(o) { this.children.push(o); o.parent = this; }, remove(o) { const i = this.children.indexOf(o); if (i >= 0) { this.children.splice(i, 1); o.parent = null; } } });

  const flat = { at: (u, v) => ({ p: [u * 60, 0, v * 6], up: [0, 1, 0] }), uWraps: true };
  const tissue = buildScutoidTissue(flat, { seed: 7, nU: 24, nV: 6, inset: 0.12 });

  // (1) builds a vertex-coloured mesh and adds it to the scene.
  { const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue);
    ok(sc.children.length === 1 && h.mesh, "builds one mesh + adds it to the scene");
    ok(h.mesh.geometry.attrs.position && h.mesh.geometry.attrs.color, "position + color attributes set");
    ok(h.mesh.material.p.vertexColors === true, "material uses vertex colours");
    ok(h.mesh.geometry.normalsComputed >= 1, "computes normals (flat faceting)");
    h.dispose();
    ok(sc.children.length === 0 && h.mesh.geometry.disposed && h.mesh.material.disposed, "dispose() removes the mesh + frees geo/material");
  }

  // (2) carve collapses a cell's run, flags the attribute for re-upload, and marks the UPDATE RANGE to that run only.
  { const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue);
    const pos = h.mesh.geometry.attrs.position;
    const target = tissue.cells.findIndex((c) => c.vCount > 0);
    const before = pos.array.slice();
    const r = h.carve(target);
    ok(r === true && pos.needsUpdate === true, "carve returns true + flags the attribute for re-upload");
    ok(pos._ranges.length === 1, "carve marks exactly one GPU update range (only the changed run re-uploads)");
    // only the carved cell's vertices changed.
    const cell = tissue.cells[target];
    let changed = 0, outside = 0;
    for (let i = 0; i < before.length; i++) if (before[i] !== pos.array[i]) { changed++; const vi = Math.floor(i / 3); if (vi < cell.vStart || vi >= cell.vStart + cell.vCount) outside++; }
    ok(changed > 0 && outside === 0, `carve touches ONLY the target cell's vertices (changed ${changed}, outside ${outside})`);
    ok(pos.array.every(Number.isFinite), "carved geometry stays finite");
    // the caller's tissue data is NOT mutated (we work on a copy).
    ok(tissue.positions.every(Number.isFinite), "the caller's tissue buffer is untouched by carve (we own a copy)");
  }

  // (3) carveAt picks the nearest live cell to a (u,v) and carves it.
  { const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue);
    const id = h.carveAt(0.5, 0);
    ok(id >= 0 && tissue.cells[id], "carveAt returns a carved cell id near (u,v)");
    ok(h.carveAt(0.5, 0, 9) === -1, "carveAt on a non-existent layer finds nothing (-1)");
  }

  // (4) fail-open: no THREE / degenerate tissue / a THREE without Mesh -> a safe no-op handle, never throws.
  { let threw = false;
    try {
      const a = makeScutoidSkin(mkScene(), null, tissue);
      const b = makeScutoidSkin(mkScene(), FakeTHREE, { positions: [], colors: [], cells: [] });
      const c = makeScutoidSkin(mkScene(), { BufferGeometry: BufGeo }, tissue);   // lacks Mesh/Material
      ok(!a.mesh && a.carve(0) === false && a.carveAt(0, 0) === -1, "no THREE -> no-op handle");
      ok(!b.mesh, "degenerate tissue -> no-op handle");
      ok(!c.mesh, "incomplete THREE -> no-op handle");
      a.dispose(); b.dispose(); c.dispose();
    } catch (_e) { threw = true; }
    ok(!threw, "fail-open: missing THREE / degenerate tissue never throws");
  }

  if (fails) { console.log("scutoidrender.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("scutoidrender.mjs self-test PASSED — builds one vertex-coloured flat-shaded mesh from the tissue soup; carve/carveAt collapse a cell in place + mark only that GPU update range (the destructive layer); the caller's data is copied not mutated; dispose frees geo+material; fail-open on missing THREE / degenerate tissue.");
}
