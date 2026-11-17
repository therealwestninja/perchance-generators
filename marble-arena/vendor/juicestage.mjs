// marble-arena/vendor/juicestage.mjs — VENDORED from rook-home-app/home-editor/game/core/juicestage.mjs (faithful; only the self-test guard path changed). Original header:
// home-editor/game/core/juicestage.mjs — the live-preview PLAYGROUND driver that makes the juice editor "useful to create
// and edit effects": it binds a makeJuicePlayer (the profile data model) to a makeJuice3d backend over ONE on-screen subject,
// so an author fires an event and SEES it. fire(event) → player.play; apply(dt) is the per-frame hook that ticks both and
// paints the subject mesh from juice3d's per-target query (emissive flash + squash scale); snapshot() returns the measurable
// FX state so a HEADLESS script can assert fire→effect→settle with NO eyes. If no target mesh is injected it mints a small
// demo box (id "demo") and remembers its base emissive/color so the flash is non-destructive (restores toward base as amt→0).
//
// THREE + the scene + the j3/player backends are INJECTED (pure w.r.t. the page, node-testable with stubs). Fail-open: a
// missing THREE/scene/j3/player, or junk, ⇒ a safe no-op object, NEVER throws into the caller. Deterministic via an injected
// rng (default mulberry32; NO Math.random) — the demo's placement jitter is seeded. Off-by-default: fire nothing ⇒ the subject
// is byte-identical. `node home-editor/game/core/juicestage.mjs`.

function jsMul(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// hex "#rgb"/"#rrggbb" → [r,g,b] in 0..1 (junk → white), and back (clamped). The ONE place color is (de)serialized here.
function _hexToRgb(c) { let h = String(c == null ? "#ffffff" : c).replace("#", ""); if (h.length === 3) h = h.split("").map((x) => x + x).join(""); if (h.length < 6) h = (h + "000000").slice(0, 6); const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16); return [(r >= 0 ? r : 0) / 255, (g >= 0 ? g : 0) / 255, (b >= 0 ? b : 0) / 255]; }
function _rgbToHex(r, g, b) { const h = (v) => { let n = Math.round(Math.max(0, Math.min(1, +v || 0)) * 255); return (n < 16 ? "0" : "") + n.toString(16); }; return "#" + h(r) + h(g) + h(b); }
// read a THREE.Color-ish (or a hex string) → [r,g,b] 0..1; write it back via setRGB / set(hex) / raw channels (fail-open).
function _readRgb(colorObj) { if (!colorObj) return [0, 0, 0]; if (typeof colorObj === "string") return _hexToRgb(colorObj); if (typeof colorObj.getHexString === "function") { try { return _hexToRgb("#" + colorObj.getHexString()); } catch (_e) { /* */ } } if (Number.isFinite(colorObj.r)) return [colorObj.r || 0, colorObj.g || 0, colorObj.b || 0]; return [0, 0, 0]; }
function _writeRgb(colorObj, r, g, b) { try { if (!colorObj) return; if (typeof colorObj.setRGB === "function") { colorObj.setRGB(r, g, b); return; } if (typeof colorObj.set === "function") { colorObj.set(_rgbToHex(r, g, b)); return; } colorObj.r = r; colorObj.g = g; colorObj.b = b; } catch (_e) { /* fail-open */ } }

// bind a profile-player + a juice3d backend to ONE subject mesh; fire events and apply the per-frame paint. See header.
export function makeJuiceStage(THREE, opts) {
  const o = opts || {};
  const scene = o.scene, j3 = o.j3, player = o.player;
  // fail-open: without THREE + a scene + both backends there is nothing to drive ⇒ a safe no-op surface.
  if (!THREE || !scene || typeof scene.add !== "function" || !j3 || !player) {
    return { fire() { return false; }, apply() {}, setTarget() {}, snapshot() { return { cam: { x: 0, y: 0, z: 0 }, camRot: { x: 0, y: 0, z: 0 }, fx: null, player: null }; }, debug() { return { targetId: null, demo: false, amt: 0 }; }, dispose() {} };
  }
  const rng = (typeof o.rng === "function") ? o.rng : jsMul((o.seed >>> 0) || 0x5747a9e);

  let target = null, targetId = "demo", createdDemo = false;
  let baseEmissive = [0, 0, 0], baseColor = [0, 0, 0], baseScale = { x: 1, y: 1, z: 1 };
  let _lastAmt = 0, _lastScale = { x: 1, y: 1, z: 1 }, _demoPos = { x: 0, z: 0 };

  function _rememberBase(mesh) {
    const mat = mesh && mesh.material;
    baseEmissive = _readRgb(mat && mat.emissive);
    baseColor = _readRgb(mat && mat.color);
    baseScale = (mesh && mesh.scale && Number.isFinite(mesh.scale.x)) ? { x: mesh.scale.x, y: mesh.scale.y, z: mesh.scale.z } : { x: 1, y: 1, z: 1 };
  }
  function _removeDemo() { if (createdDemo && target) { try { scene.remove(target); if (target.geometry && target.geometry.dispose) target.geometry.dispose(); if (target.material && target.material.dispose) target.material.dispose(); } catch (_e) { /* */ } } createdDemo = false; }
  function _restoreTarget() { if (!target) return; try { const mat = target.material; if (mat && mat.emissive) _writeRgb(mat.emissive, baseEmissive[0], baseEmissive[1], baseEmissive[2]); if (target.scale && typeof target.scale.set === "function") target.scale.set(baseScale.x, baseScale.y, baseScale.z); } catch (_e) { /* */ } }

  // mint a small demo box when no target is injected; seeded jitter so placement is deterministic (not Math.random).
  function _makeDemo() {
    try {
      const geo = THREE.BoxGeometry ? new THREE.BoxGeometry(1, 1, 1) : (THREE.BufferGeometry ? new THREE.BufferGeometry() : {});
      const mat = new THREE.MeshStandardMaterial({ color: "#6f8bd0", emissive: "#000000", emissiveIntensity: 1 });
      const mesh = new THREE.Mesh(geo, mat); mesh.name = "demo";
      _demoPos = { x: (rng() * 2 - 1) * 0.5, z: (rng() * 2 - 1) * 0.5 };
      try { if (mesh.position && typeof mesh.position.set === "function") mesh.position.set(_demoPos.x, 1, _demoPos.z); } catch (_e) { /* */ }
      scene.add(mesh); target = mesh; targetId = "demo"; createdDemo = true; _rememberBase(mesh);
    } catch (_e) { target = null; createdDemo = false; }
  }

  // swap the subject to an injected Object3D (removes a demo we made). id = its .name, else "demo".
  function setTarget(obj3d) { _restoreTarget(); _removeDemo(); target = obj3d || null; if (target) { targetId = (typeof target.name === "string" && target.name) ? target.name : "demo"; _rememberBase(target); } }

  if (o.target) setTarget(o.target); else _makeDemo();

  // fire an authored event at the subject (default ctx anchors on the subject's id).
  function fire(event, ctx) { try { return player.play(event, ctx || { x: 0, y: 1, z: 0, id: targetId }); } catch (_e) { return false; } }

  // the per-frame hook: advance both backends, then paint the subject from juice3d's per-target query.
  function apply(dt) {
    try { player.tick(dt); } catch (_e) { /* */ }
    try { j3.tick(dt); } catch (_e) { /* */ }
    if (!target) return;
    let fx; try { fx = j3.targetFx(targetId); } catch (_e) { fx = null; }
    const flash = (fx && fx.flash) ? fx.flash : { amt: 0, color: "#ffffff" };
    const scale = (fx && fx.scale) ? fx.scale : { x: 1, y: 1, z: 1 };
    const amt = Math.max(0, Math.min(1, +flash.amt || 0));
    _lastAmt = amt;
    try {
      const mat = target.material;
      if (mat && mat.emissive) {   // lerp base→flash by amt (recomputed from base each frame ⇒ non-destructive restore)
        const fc = _hexToRgb(flash.color || "#ffffff");
        _writeRgb(mat.emissive, baseEmissive[0] + (fc[0] - baseEmissive[0]) * amt, baseEmissive[1] + (fc[1] - baseEmissive[1]) * amt, baseEmissive[2] + (fc[2] - baseEmissive[2]) * amt);
      }
    } catch (_e) { /* */ }
    try { if (target.scale && typeof target.scale.set === "function") { target.scale.set(scale.x, scale.y, scale.z); _lastScale = { x: scale.x, y: scale.y, z: scale.z }; } } catch (_e) { /* */ }
  }

  // the HEADLESS measurement surface: cam shake + per-target fx debug + player debug, so a script asserts fire→effect→settle.
  function snapshot() { let cam, camRot, fx, pl; try { cam = j3.camOffset(); } catch (_e) { cam = { x: 0, y: 0, z: 0 }; } try { camRot = j3.camOffsetRot(); } catch (_e) { camRot = { x: 0, y: 0, z: 0 }; } try { fx = j3.debug(); } catch (_e) { fx = null; } try { pl = player.debug(); } catch (_e) { pl = null; } return { cam, camRot, fx, player: pl }; }
  function debug() { return { targetId, demo: createdDemo, amt: +(+_lastAmt).toFixed(3), scaleX: +(+_lastScale.x).toFixed(3), demoX: +(+_demoPos.x).toFixed(3), demoZ: +(+_demoPos.z).toFixed(3) }; }
  function dispose() { _restoreTarget(); _removeDemo(); try { if (typeof j3.clear === "function") j3.clear(); } catch (_e) { /* */ } target = null; _lastAmt = 0; _lastScale = { x: 1, y: 1, z: 1 }; }

  return { fire, apply, setTarget, snapshot, debug, dispose };
}

// ── guarded self-test — `node home-editor/game/core/juicestage.mjs` (THREE stub + MOCK j3/player record every call) ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("juicestage.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  // THREE stub: Color(set/setRGB), Vector3-ish, MeshStandardMaterial, Mesh, BoxGeometry.
  const _hx = (v) => { let h = String(v == null ? "#ffffff" : v).replace("#", ""); if (h.length === 3) h = h.split("").map((x) => x + x).join(""); if (h.length < 6) h = (h + "000000").slice(0, 6); return [parseInt(h.slice(0, 2), 16) / 255 || 0, parseInt(h.slice(2, 4), 16) / 255 || 0, parseInt(h.slice(4, 6), 16) / 255 || 0]; };
  class Color { constructor(v) { this.set(v); } set(v) { const c = _hx(v); this.r = c[0]; this.g = c[1]; this.b = c[2]; return this; } setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; } }
  class V3 { constructor(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class MeshStandardMaterial { constructor(p) { p = p || {}; this.color = new Color(p.color || "#ffffff"); this.emissive = new Color(p.emissive || "#000000"); this.emissiveIntensity = p.emissiveIntensity != null ? p.emissiveIntensity : 1; this.needsUpdate = false; this.disposed = false; } dispose() { this.disposed = true; } }
  class BoxGeometry { constructor() { this.disposed = false; } dispose() { this.disposed = true; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.scale = new V3(1, 1, 1); this.position = new V3(0, 0, 0); this.name = ""; this.userData = {}; } }
  const THREE = { Color, Vector3: V3, MeshStandardMaterial, BoxGeometry, Mesh };
  const freshScene = () => { const added = []; return { added, scene: { add(x) { added.push(x); }, remove(x) { const i = added.indexOf(x); if (i >= 0) added.splice(i, 1); } } }; };
  // MOCK j3: records targetFx/tick/clear + a settable fx return; camOffset/camOffsetRot/debug are measurable constants.
  const mockJ3 = () => { let fx = { flash: { amt: 0, color: "#ffffff" }, scale: { x: 1, y: 1, z: 1 } }; const calls = []; return { calls, setFx(f) { fx = f; }, targetFx(id) { calls.push({ name: "targetFx", id }); return fx; }, tick(dt) { calls.push({ name: "tick", dt }); }, camOffset() { return { x: 0.1, y: 0.2, z: 0.3 }; }, camOffsetRot() { return { x: 0.01, y: 0, z: 0 }; }, debug() { return { live: 0, shakes: 0, tfx: 1 }; }, clear() { calls.push({ name: "clear" }); } }; };
  // MOCK player: records play/tick/debug/load.
  const mockPlayer = () => { const calls = []; return { calls, play(ev, ctx) { calls.push({ name: "play", ev, ctx }); return true; }, tick(dt) { calls.push({ name: "tick", dt }); }, debug() { return { events: 3, pending: 0, clock: 0 }; }, load() { calls.push({ name: "load" }); } }; };

  // fire() routes to player.play; a demo box is minted into the scene; default ctx anchors on the demo id.
  const S = freshScene(); const J = mockJ3(), PL = mockPlayer();
  const stage = makeJuiceStage(THREE, { scene: S.scene, j3: J, player: PL, seed: 1 });
  ok(S.added.length === 1, "a demo box is minted into the scene when no target is injected");
  stage.fire("hit", { x: 1, y: 1, z: 0, id: "demo" });
  ok(PL.calls.some((c) => c.name === "play" && c.ev === "hit"), "fire() routes to player.play with the event");
  PL.calls.length = 0; stage.fire("kill");
  const pc = PL.calls.find((c) => c.name === "play"); ok(pc && pc.ctx && pc.ctx.id === "demo", "fire() supplies a default ctx anchored on the target id");

  // apply() ticks BOTH backends and WRITES the mesh emissive + scale from j3.targetFx.
  const S2 = freshScene(); const J2 = mockJ3(), PL2 = mockPlayer();
  const stage2 = makeJuiceStage(THREE, { scene: S2.scene, j3: J2, player: PL2, seed: 2 });
  J2.setFx({ flash: { amt: 1, color: "#ff0000" }, scale: { x: 2, y: 0.5, z: 2 } });
  stage2.apply(0.016);
  ok(J2.calls.some((c) => c.name === "tick") && PL2.calls.some((c) => c.name === "tick"), "apply() ticks both the player and j3");
  ok(J2.calls.some((c) => c.name === "targetFx" && c.id === "demo"), "apply() reads j3.targetFx for the subject id");
  const demo = S2.added[0];
  ok(Math.abs(demo.material.emissive.r - 1) < 0.02 && demo.material.emissive.g < 0.02 && demo.material.emissive.b < 0.02, "apply() writes emissive toward the flash color (red at amt=1)");
  ok(demo.scale.x === 2 && demo.scale.y === 0.5 && demo.scale.z === 2, "apply() writes the mesh scale from targetFx");

  // NULL CONTROL: flash amt 0 restores the base emissive (non-destructive), scale back to 1,1,1.
  J2.setFx({ flash: { amt: 0, color: "#ff0000" }, scale: { x: 1, y: 1, z: 1 } }); stage2.apply(0.016);
  ok(demo.material.emissive.r < 1e-6 && demo.material.emissive.g < 1e-6 && demo.material.emissive.b < 1e-6, "amt 0 restores base emissive (null control, non-destructive)");
  ok(demo.scale.x === 1 && demo.scale.y === 1 && demo.scale.z === 1, "amt 0 settles scale back to 1,1,1");

  // snapshot() returns the measurable headless state.
  const snap = stage2.snapshot();
  ok(snap && snap.cam && snap.cam.x === 0.1 && snap.camRot && snap.camRot.x === 0.01 && snap.fx && snap.fx.tfx === 1 && snap.player && snap.player.events === 3, "snapshot() returns cam + camRot + fx + player state");

  // setTarget() swaps the subject to an injected mesh; fire + apply then target ITS id + emissive.
  const S3 = freshScene(); const J3m = mockJ3(), PL3 = mockPlayer();
  const st3 = makeJuiceStage(THREE, { scene: S3.scene, j3: J3m, player: PL3, seed: 4 });
  const ext = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ emissive: "#000000" })); ext.name = "ext1";
  ok(S3.added.length === 1, "demo present before setTarget"); st3.setTarget(ext); ok(S3.added.length === 0, "setTarget removes the demo box");
  PL3.calls.length = 0; st3.fire("hit"); const fc = PL3.calls.find((c) => c.name === "play");
  ok(fc && fc.ctx && fc.ctx.id === "ext1", "fire() anchors on the injected target's id after setTarget");
  J3m.setFx({ flash: { amt: 1, color: "#00ff00" }, scale: { x: 1, y: 1, z: 1 } }); st3.apply(0.016);
  ok(J3m.calls.some((c) => c.name === "targetFx" && c.id === "ext1") && Math.abs(ext.material.emissive.g - 1) < 0.02, "apply() paints the injected target's emissive");

  // a target injected at construction → NO demo box minted.
  const S4 = freshScene(); const given = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ emissive: "#000000" })); given.name = "given";
  makeJuiceStage(THREE, { scene: S4.scene, j3: mockJ3(), player: mockPlayer(), target: given, seed: 5 });
  ok(S4.added.length === 0, "a supplied target → no demo box created");

  // DETERMINISM: same seed → identical demo placement; different seed → different placement (rng actually drives it).
  const sa = makeJuiceStage(THREE, { scene: freshScene().scene, j3: mockJ3(), player: mockPlayer(), seed: 7 });
  const sb = makeJuiceStage(THREE, { scene: freshScene().scene, j3: mockJ3(), player: mockPlayer(), seed: 7 });
  const sd = makeJuiceStage(THREE, { scene: freshScene().scene, j3: mockJ3(), player: mockPlayer(), seed: 8 });
  ok(JSON.stringify(sa.debug()) === JSON.stringify(sb.debug()), "same seed → identical stage debug (deterministic, no Math.random)");
  ok(sa.debug().demoX !== sd.debug().demoX, "a different seed → different demo placement (rng is live, not constant)");

  // dispose removes the demo box + clears j3.
  const S5 = freshScene(); const J5 = mockJ3(); const st5 = makeJuiceStage(THREE, { scene: S5.scene, j3: J5, player: mockPlayer(), seed: 1 });
  ok(S5.added.length === 1, "demo present before dispose"); st5.dispose();
  ok(S5.added.length === 0 && J5.calls.some((c) => c.name === "clear"), "dispose() removes the demo box and clears j3");

  // FAIL-OPEN: no scene / missing backends ⇒ a no-op surface that never throws.
  let threw = false;
  try { const noop = makeJuiceStage(THREE, {}); ok(noop.fire("hit") === false, "no-scene stage: fire → false"); noop.apply(0.1); noop.snapshot(); noop.setTarget({}); noop.debug(); noop.dispose();
    const noop2 = makeJuiceStage(THREE, { scene: freshScene().scene }); ok(noop2.fire("x") === false, "missing j3/player → no-op false");
    const noop3 = makeJuiceStage(null, { scene: freshScene().scene, j3: mockJ3(), player: mockPlayer() }); noop3.fire("x"); noop3.apply(0.1);
    // junk ctx / junk dt on a live stage never throws.
    stage.fire("hit", null); stage.apply(NaN); stage.apply(-5); } catch (_e) { threw = true; }
  ok(!threw, "no THREE / no scene / missing backends / junk never throws (fail-open)");

  if (fails) { console.log("juicestage.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("juicestage.mjs self-test PASSED — fire→player.play, apply ticks player+j3 then paints the subject emissive+scale from j3.targetFx, null control (amt 0 restores base, non-destructive), snapshot exposes cam/camRot/fx/player for headless asserts, setTarget swaps subject, deterministic demo placement, dispose cleans up; THREE-injected, fail-open, off-by-default.");
}
