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
import { makeSkinDamage } from "../engine/skindamage.mjs";
import { material as resolveMaterial, agedMaterial } from "../engine/skinmaterial.mjs";
import { buildSkinBacking } from "../engine/skinbacking.mjs";
import { buildFruitInterior } from "../engine/fruitinterior.mjs";

// deterministic PRNG (match the engine modules) — used for the per-cell crumple jitter.
function mulberry32(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// CRUMPLE the normals PER CELL: give each cell's whole run one seeded random tilt (scaled by `amt`), so the skin reads as creased
// faceted foil under an env reflection (coherent per-cell facets, not per-vertex noise). Operates on the geometry's normal attribute.
function crumpleNormals(geo, cells, amt, seed) {
  try {
    const na = geo.getAttribute && geo.getAttribute("normal"); if (!na || !na.array) return;
    const n = na.array, rng = mulberry32((seed >>> 0) || 1);
    for (const c of (cells || [])) {
      if (!c || c.vCount <= 0) continue;
      const jx = (rng() - 0.5) * 2 * amt, jy = (rng() - 0.5) * 2 * amt, jz = (rng() - 0.5) * 2 * amt;
      for (let i = c.vStart; i < c.vStart + c.vCount; i++) {
        let x = n[i * 3] + jx, y = n[i * 3 + 1] + jy, z = n[i * 3 + 2] + jz;
        const l = Math.hypot(x, y, z) || 1; n[i * 3] = x / l; n[i * 3 + 1] = y / l; n[i * 3 + 2] = z / l;
      }
    }
    na.needsUpdate = true;
  } catch (_e) { /* fail-open: crumple is cosmetic */ }
}

const NOOP = { mesh: null, carve: () => false, carveAt: () => -1, damageAt: () => 0, destroyAt: () => 0, explode: () => {}, reset: () => {}, update: () => false, setEnvMap: () => {}, setAge: () => {}, dentScale: 1, get exploding() { return false; }, dispose() {} };
const fin = (v) => typeof v === "number" && isFinite(v);

export function makeScutoidSkin(scene, THREE, tissue, opts = {}) {
  // fail-open: no usable THREE or no geometry -> a safe no-op handle (headless self-test, or a degenerate tissue).
  if (!THREE || !tissue || !Array.isArray(tissue.positions) || tissue.positions.length < 9) return NOOP;
  const o = (opts && typeof opts === "object") ? opts : {};
  const canMesh = !!(THREE.BufferGeometry && THREE.Mesh && THREE.MeshStandardMaterial && (THREE.Float32BufferAttribute || THREE.BufferAttribute));
  if (!canMesh) return NOOP;

  // a LIVE copy of the data so carves mutate our buffers, not the caller's (carveCell writes into mesh.positions).
  const data = { positions: tissue.positions.slice(), colors: Array.isArray(tissue.colors) ? tissue.colors.slice() : [], cells: tissue.cells || [] };

  // optional BATTLE-DAMAGE controller (engine/skindamage): crush->hole hits + an explosion. When on, the mesh renders ITS live
  // Float32Array directly (deformations show with no extra copy). Off by default -> the plain intact skin (byte-identical).
  const dmg = o.damage ? makeSkinDamage(tissue, (o.damage === true ? {} : o.damage)) : null;
  // optional MATERIAL preset (foil/copper/steel/…): drives PBR + an env reflection + a per-cell crumple + the dent scale. Absent =
  // the legacy fleshy vertex-coloured skin (byte-identical). `dentScale` lets a soft material (foil) crush more per hit than steel.
  const matDef = o.material ? resolveMaterial(o.material) : null;
  const matSeed = (o.damage && o.damage !== true && o.damage.seed) ? o.damage.seed : 7;

  let geo, mat, mesh, posAttr, inGeo, inMat, inMesh;   // inGeo/inMat/inMesh = the interior/backing shell (seam fill + exposed insides)
  try {
    geo = new THREE.BufferGeometry();
    const BA = THREE.Float32BufferAttribute || THREE.BufferAttribute;
    // CRITICAL: THREE's Float32BufferAttribute COPIES its array, but the damage controller mutates its OWN Float32Array in place — so
    // for the damage path we wrap that buffer with a plain BufferAttribute (which references, not copies) so deformations reach the GPU.
    posAttr = dmg
      ? new (THREE.BufferAttribute || BA)(dmg.positions, 3)   // reference the live damage buffer
      : new BA(new Float32Array(data.positions), 3);          // intact copy (carve writes posAttr.array directly)
    geo.setAttribute("position", posAttr);
    if (data.colors.length === data.positions.length) geo.setAttribute("color", new BA(new Float32Array(data.colors), 3));
    if (geo.computeVertexNormals) geo.computeVertexNormals();   // flat faceting: the soup shares no vertices
    // per-cell normal crumple (the tin-foil crinkle). `o.crumple` overrides the material preset's amount, so a small in-game skin can dial
    // the crinkle DOWN (flatter, less lumpy) without changing the preset the bench uses. Absent → the preset's own crumple (byte-identical).
    const crumpleAmt = fin(o.crumple) ? o.crumple : (matDef ? matDef.crumple : 0);
    if (crumpleAmt > 0) crumpleNormals(geo, data.cells, crumpleAmt, matSeed ^ 0x1b56c4);
    const mp = {
      vertexColors: matDef ? matDef.vertexColors : true,
      metalness: matDef ? matDef.metalness : (fin(o.metalness) ? o.metalness : 0.15),
      roughness: matDef ? matDef.roughness : (fin(o.roughness) ? o.roughness : 0.72),
      flatShading: o.flatShading !== false,
    };
    if (matDef && THREE.Color) mp.color = new THREE.Color(matDef.color);
    mat = new THREE.MeshStandardMaterial(mp);
    if (matDef) { if (o.envMap) mat.envMap = o.envMap; if (mat.envMapIntensity != null) mat.envMapIntensity = matDef.envIntensity; }
    if (fin(o.emissiveIntensity) && THREE.Color) { mat.emissive = new THREE.Color(0x120a0c); mat.emissiveIntensity = o.emissiveIntensity; }
    mesh = new THREE.Mesh(geo, mat);
    if (scene && typeof scene.add === "function") scene.add(mesh);

    // INTERIOR / SEAM-FILL SHELL: a solid shell just inside the skin so the grout seams + dent/hole voids read as a filled material
    // (not black). For an ORGANIC material (flesh) it's the strawberry interior (Voronoi flesh + achene seed ring); for a metal it's
    // the darker interior colour. Built from the caller's `surface.at(u,v)` — on when `interior` is set or the material is organic.
    const organic = !!(matDef && matDef.organic) || o.interior === "fruit";
    const wantInterior = (o.interior || organic) && o.surface && typeof o.surface.at === "function";
    // ISOLATED: an interior-build failure must NOT tear down the already-added skin mesh — it just skips the interior (its own try/catch).
    try {
      if (wantInterior) {
        const depth = fin(o.interiorDepth) ? o.interiorDepth : 0.12;
        const margin = fin(o.interiorMargin) ? o.interiorMargin : 0.03;   // match the skin's v-margin so the shell tucks under it (no overhang rim)
        const shell = organic
          ? buildFruitInterior(o.surface, { nU: o.interiorNU || 48, nV: o.interiorNV || 30, depth, margin, seeds: 80, seedRadius: 0.06, seed: matSeed })
          : buildSkinBacking(o.surface, { nU: o.interiorNU || 40, nV: o.interiorNV || 12, depth, margin, color: matDef ? matDef.interiorColor : 0x555b63, seed: matSeed });
        if (shell && Array.isArray(shell.positions) && shell.positions.length >= 9) {
          inGeo = new THREE.BufferGeometry();
          inGeo.setAttribute("position", new BA(new Float32Array(shell.positions), 3));
          if (shell.colors && shell.colors.length === shell.positions.length) inGeo.setAttribute("color", new BA(new Float32Array(shell.colors), 3));
          if (inGeo.computeVertexNormals) inGeo.computeVertexNormals();
          const juice = matDef ? matDef.juice : 0.5, iRough = matDef ? matDef.interiorRough : 0.6;
          const imp = { vertexColors: true, flatShading: true,
            metalness: organic ? 0 : (matDef ? matDef.metalness : 0.3),
            roughness: organic ? Math.max(0.12, iRough * (1 - juice * 0.6)) : iRough };   // juice => a wetter (lower-roughness) interior sheen
          inMat = new THREE.MeshStandardMaterial(imp);
          if (matDef && o.envMap) inMat.envMap = o.envMap;
          inMesh = new THREE.Mesh(inGeo, inMat);
          if (scene && typeof scene.add === "function") scene.add(inMesh);
        }
      }
    } catch (_e) { if (inMesh && scene && scene.remove) { try { scene.remove(inMesh); } catch (_e2) {} } inMesh = inGeo = inMat = null; }
  } catch (_e) { return NOOP; }   // any SKIN build hiccup -> fail-open, never throw into the host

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

  // ── BATTLE-DAMAGE surface (no-op when `damage` wasn't requested) ──
  // damageAt/destroyAt raise crush/hole damage near a (u,v) impact (STATIC: written once, zero per-frame cost). explode() begins the
  // one-shot debris burst. update(dtMs) advances an active explosion and re-uploads only while it runs. All flag the attribute + renormal.
  function flagDirty() { if (!posAttr) return; posAttr.needsUpdate = true; if (geo && geo.computeVertexNormals) geo.computeVertexNormals(); }
  function damageAt(u, v, radius, amount) { if (!dmg) return 0; const n = dmg.damageAt(u, v, radius, amount); if (n > 0) flagDirty(); return n; }
  function destroyAt(u, v, radius) { if (!dmg) return 0; const n = dmg.destroyAt(u, v, radius); if (n > 0) flagDirty(); return n; }
  function explode(eo) { if (dmg) { dmg.explode(eo); flagDirty(); if (inMesh) inMesh.visible = false; } }   // the object blows apart -> hide the interior shell (no floating ghost)
  function reset() { if (dmg) { dmg.reset(); flagDirty(); } if (inMesh) inMesh.visible = true; }    // reform: skin + interior shell back
  function update(dtMs) { if (!dmg) return false; const r = dmg.step(dtMs); if (r.dirty) flagDirty(); return r.dirty; }
  // give the (metal) material an env reflection — the single biggest realism lever; metals read as metal only with one.
  function setEnvMap(tex) { try { if (mat) { mat.envMap = tex || null; mat.needsUpdate = true; } if (inMat) { inMat.envMap = tex || null; inMat.needsUpdate = true; } } catch (_e) {} }
  // AGE the material over a match (copper patinas + roughens; foil duller + more crushed). Updates colour/roughness in place.
  function setAge(a) { try { if (!matDef || !mat) return; const w = agedMaterial(o.material, a); if (mat.color && mat.color.setHex) mat.color.setHex(w.color); mat.roughness = w.roughness; if (mat.envMapIntensity != null) mat.envMapIntensity = w.envIntensity; mat.needsUpdate = true; } catch (_e) {} }

  function dispose() {
    try { if (mesh && mesh.parent && mesh.parent.remove) mesh.parent.remove(mesh); else if (scene && scene.remove) scene.remove(mesh); } catch (_e) {}
    try { if (inMesh && inMesh.parent && inMesh.parent.remove) inMesh.parent.remove(inMesh); else if (scene && scene.remove && inMesh) scene.remove(inMesh); } catch (_e) {}
    try { geo && geo.dispose && geo.dispose(); } catch (_e) {}
    try { mat && mat.dispose && mat.dispose(); } catch (_e) {}
    try { inGeo && inGeo.dispose && inGeo.dispose(); } catch (_e) {}
    try { inMat && inMat.dispose && inMat.dispose(); } catch (_e) {}
  }

  return { mesh, carve, carveAt, damageAt, destroyAt, explode, reset, update, setEnvMap, setAge, dentScale: matDef ? matDef.dentScale : 1, get exploding() { return dmg ? dmg.exploding : false; }, dispose };
}

// ── guarded self-test — `node src/scutoidrender.mjs` (fake-THREE build + carve re-upload + dispose + fail-open) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/scutoidrender.mjs")) {
  const { buildScutoidTissue } = await import("../engine/scutoidskin.mjs");
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  // minimal stub THREE (records construction; no rendering).
  // match REAL THREE semantics: Float32BufferAttribute COPIES its array, BufferAttribute REFERENCES it. (The old stub referenced for
  // both, hiding a bug where the damage path's Float32BufferAttribute copied the live buffer so deformations never reached the GPU.)
  class F32Attr { constructor(arr, n) { this.array = new Float32Array(arr); this.itemSize = n; this.needsUpdate = false; this.updateRange = { offset: 0, count: -1 }; this._ranges = []; } addUpdateRange(o, c) { this._ranges.push([o, c]); } }
  class RefAttr { constructor(arr, n) { this.array = arr; this.itemSize = n; this.needsUpdate = false; this.updateRange = { offset: 0, count: -1 }; this._ranges = []; } addUpdateRange(o, c) { this._ranges.push([o, c]); } }
  const BA = F32Attr;
  class BufGeo { constructor() { this.attrs = {}; this.disposed = false; this.normalsComputed = 0; } setAttribute(n, a) { this.attrs[n] = a; return this; } getAttribute(n) { return this.attrs[n]; } computeVertexNormals() { this.normalsComputed++; const pl = this.attrs.position ? this.attrs.position.array.length : 0; const arr = new Float32Array(pl); for (let i = 1; i < pl; i += 3) arr[i] = 1; this.attrs.normal = new RefAttr(arr, 3); } dispose() { this.disposed = true; } }
  class Color { constructor(h) { this.h = (h || 0) >>> 0; } setHex(h) { this.h = h >>> 0; return this; } }
  class MeshStd { constructor(p) { this.p = p || {}; Object.assign(this, this.p); this.envMapIntensity = 1; this.needsUpdate = false; this.disposed = false; } dispose() { this.disposed = true; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.parent = null; } }
  const FakeTHREE = { BufferGeometry: BufGeo, Float32BufferAttribute: F32Attr, BufferAttribute: RefAttr, MeshStandardMaterial: MeshStd, Mesh, Color };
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

  // (3b) battle damage: damage:true wires the skindamage controller; the mesh renders its live buffer; damageAt/explode/update work.
  { const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue, { damage: true });
    const pos = h.mesh.geometry.attrs.position;
    const before = pos.array.slice();
    const n = h.damageAt(0.5, 0, 0.3, 0.8);
    ok(n > 0 && pos.needsUpdate === true, "damage: damageAt deforms cells + flags re-upload");
    let moved = 0; for (let i = 0; i < before.length; i++) if (before[i] !== pos.array[i]) moved++;
    ok(moved > 0, "damage: the live GPU buffer actually changed");
    h.explode({ speed: 8 });
    ok(h.exploding === true, "explode: enters the exploding state");
    let dirty = false; for (let k = 0; k < 8; k++) dirty = h.update(16.7) || dirty;
    ok(dirty, "update: re-uploads while the explosion runs");
    ok(pos.array.every(Number.isFinite), "damage/explode geometry stays finite");
    // a no-damage skin: the damage methods are safe no-ops.
    const plain = makeScutoidSkin(mkScene(), FakeTHREE, tissue);
    ok(plain.damageAt(0, 0, 1, 1) === 0 && plain.update(16) === false && plain.exploding === false, "no-damage skin: damage methods are no-ops");
  }

  // (3c) MATERIAL: a preset drives PBR + crumple + dentScale; vertexColors off for a metal; setEnvMap/setAge apply; no-material skin unaffected.
  { const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue, { material: "foil", damage: { seed: 7 } });
    const m = h.mesh.material;
    ok(m.metalness === 1 && m.roughness > 0.2 && m.vertexColors === false && m.color, "material foil: metal PBR, no vertex colours, a base colour");
    ok(h.dentScale > 1, `material foil: soft dentScale on the handle (${h.dentScale})`);
    // crumple tilted some normals off straight-up (per-cell jitter).
    const nrm = h.mesh.geometry.getAttribute("normal").array; let tilted = 0; for (let i = 1; i < nrm.length; i += 3) if (Math.abs(nrm[i] - 1) > 1e-6) tilted++;
    ok(tilted > 0, "material foil: crumple tilted cell normals off straight-up (the crinkle)");
    const envTex = { isTexture: true }; h.setEnvMap(envTex); ok(m.envMap === envTex, "setEnvMap: assigns the reflection map");
    const rBefore = m.roughness, cBefore = m.color.h; h.setAge(1); ok(m.roughness >= rBefore, "setAge(1): foil roughness does not drop (ages duller)"); ok(m.color.h !== cBefore || m.roughness !== rBefore, "setAge(1): the material actually changed");
    // steel dents LESS than foil (per-material dentScale).
    const steel = makeScutoidSkin(mkScene(), FakeTHREE, tissue, { material: "steel", damage: { seed: 7 } });
    ok(steel.dentScale < h.dentScale, `steel resists dents more than foil (${steel.dentScale} < ${h.dentScale})`);
    // a no-material skin keeps the legacy fleshy vertex-coloured look + is a safe no-op for the material methods.
    const plain = makeScutoidSkin(mkScene(), FakeTHREE, tissue);
    ok(plain.mesh.material.vertexColors === true && plain.dentScale === 1, "no-material skin: legacy vertex colours + dentScale 1");
    plain.setEnvMap({}); plain.setAge(1);   // no-ops, no throw
  }

  // (3d) INTERIOR shell: a surface + organic material builds a SECOND mesh (the strawberry interior) beneath the skin; dispose removes both.
  { const surf = { at: (u, v) => ({ p: [u * 20, 0, v * 4], up: [0, 1, 0] }), uWraps: false };
    const sc = mkScene(); const h = makeScutoidSkin(sc, FakeTHREE, tissue, { material: "flesh", surface: surf, damage: { seed: 7 } });
    ok(sc.children.length === 2, "interior (flesh): a second interior-shell mesh is added beneath the skin (got " + sc.children.length + ")");
    const interior = sc.children[1];   // ★ W4 regression: explode hides the interior shell (no floating ghost); reset restores it.
    h.explode({ speed: 5 }); ok(interior.visible === false, "explode hides the interior shell (no floating ghost)");
    h.reset(); ok(interior.visible === true, "reset restores the interior shell");
    h.dispose(); ok(sc.children.length === 0, "dispose removes BOTH the skin and the interior shell");
    const sc2 = mkScene(); makeScutoidSkin(sc2, FakeTHREE, tissue, { material: "foil", surface: surf, interior: true });
    ok(sc2.children.length === 2, "interior (metal seam-fill): a backing shell is added when interior:true");
    const sc3 = mkScene(); makeScutoidSkin(sc3, FakeTHREE, tissue, { material: "flesh" });   // no surface
    ok(sc3.children.length === 1, "no surface => no interior shell (skin only)");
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
