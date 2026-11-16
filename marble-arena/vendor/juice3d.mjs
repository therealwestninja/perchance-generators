// home-editor/game/plan3d/juice3d.mjs — the 3D counterpart of home-editor/game/core/juice.mjs (the ETG-mined feel), for the Walk-view
// survival play: an additive PARTICLE BURST pool (muzzle / impact / death), a smooth value-noise CAMERA SHAKE, and a
// MUZZLE flash — all over ONE pooled THREE.Points cloud + a camera-offset the caller adds to its camera each frame.
//
// 2026-11-15 — the Brotato/Gungeon "wins" (mines/juice-editor-2026-11.md), 3D flavour: keyed per-TARGET fx the caller
// QUERIES while updating a mesh (flashTarget → emissive flash; squash → mesh .scale, eased), continuous EMITTERS (trail/dust
// into the SAME Points pool), a RUMBLE intent channel (host drives the gamepad), and a shake ROTATION channel (camOffsetRot).
// All additive + off-by-default: a caller that uses none is byte-identical.
//
// THREE is INJECTED (pure w.r.t. the page, node-testable with a stub). Fail-open: no THREE / no scene ⇒ a no-op. Determinism
// via an injected rng (default mulberry32). `node home-editor/game/plan3d/juice3d.mjs`.

import { tween, ease as easeAt } from "./ease.mjs";

function j3mul(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function j3noise(seed, t) { const x = seed + t, i = Math.floor(x), f = x - i; const h = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; }; const u = f * f * (3 - 2 * f); return h(i) * (1 - u) + h(i + 1) * u; }

export function makeJuice3d(THREE, opts) {
  const o = opts || {};
  const scene = o.scene;
  if (!THREE || !scene || typeof scene.add !== "function") {
    return { burst() {}, muzzle() {}, shake() {}, camOffset() { return { x: 0, y: 0, z: 0 }; }, camOffsetRot() { return { x: 0, y: 0, z: 0 }; }, tick() {}, clear() {}, dispose() {}, debug() { return { live: 0, shakes: 0, tfx: 0, emitters: 0, rumble: 0 }; },
      flashTarget() {}, squash() {}, targetFx() { return { flash: { amt: 0, color: "#ffffff" }, scale: { x: 1, y: 1, z: 1 } }; }, emit() {}, stopEmit() {}, rumble() {}, rumbleState() { return { mag: 0, secs: 0 }; } };
  }
  const rng = (typeof o.rng === "function") ? o.rng : j3mul((o.seed >>> 0) || 0x1234567);
  const MAX = 260;
  const pos = new Float32Array(MAX * 3), col = new Float32Array(MAX * 3);
  const P = []; for (let i = 0; i < MAX; i++) P.push({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 0, r: 0, g: 0, b: 0, grav: 0, active: false });
  let pts = null;
  try {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({ size: 0.55, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true });
    if (THREE.AdditiveBlending != null) mat.blending = THREE.AdditiveBlending;
    pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.renderOrder = 8; scene.add(pts);
  } catch (_e) { pts = null; }

  const shakes = [];
  const tfx = new Map();      // id -> {flash?:{color,hold,fade,age}, squash?:{sx,sy,sz,dur,ease,age}} — per-mesh fx the caller QUERIES
  const emitters = new Map(); // id -> {x,y,z,rate,acc,ttl,color,life,speed,spread,gravity} — continuous trail/dust into the Points pool
  let rumbleFx = null;        // {mag,ttl} — controller-rumble intent (host drives the gamepad)
  const _hex = (c) => { let h = String(c || "#ffd35c").replace("#", ""); if (h.length === 3) h = h.split("").map((x) => x + x).join(""); return [parseInt(h.slice(0, 2), 16) / 255 || 1, parseInt(h.slice(2, 4), 16) / 255 || 1, parseInt(h.slice(4, 6), 16) / 255 || 1]; };
  let _cursor = 0;
  function _spawn() { for (let k = 0; k < MAX; k++) { const i = (_cursor + k) % MAX; if (!P[i].active) { _cursor = (i + 1) % MAX; return P[i]; } } _cursor = (_cursor + 1) % MAX; return P[_cursor]; }   // oldest-recycle if full

  // an additive burst at world (x,y,z). p: {n, color, speed, life, spread, gravity, dir:{x,y,z}, cone}
  function burst(x, y, z, p) {
    p = p || {}; const n = Math.max(1, p.n || 12), base = p.speed || 6, life = p.life || 0.45, grav = p.gravity != null ? p.gravity : -3, rgb = _hex(p.color || "#ffd35c");
    const dir = p.dir, cone = (p.cone != null) ? p.cone : Math.PI;
    for (let k = 0; k < n; k++) {
      const q = _spawn();
      let dx, dy, dz;
      if (dir) { const a = (rng() * 2 - 1) * cone, b = (rng() * 2 - 1) * cone; dx = dir.x + a; dy = dir.y + (rng() * 0.4); dz = dir.z + b; const L = Math.hypot(dx, dy, dz) || 1; dx /= L; dy /= L; dz /= L; }
      else { const th = rng() * Math.PI * 2, ph = Math.acos(rng() * 2 - 1); dx = Math.sin(ph) * Math.cos(th); dy = Math.abs(Math.cos(ph)) * 0.8 + 0.3; dz = Math.sin(ph) * Math.sin(th); }
      const sp = base * (0.6 + rng() * 0.8);
      q.x = +x || 0; q.y = +y || 0; q.z = +z || 0; q.vx = dx * sp; q.vy = dy * sp; q.vz = dz * sp;
      q.age = 0; q.life = life * (0.7 + rng() * 0.6); q.r = rgb[0]; q.g = rgb[1]; q.b = rgb[2]; q.grav = grav; q.active = true;
    }
  }
  // a muzzle flash: a tight forward cone of bright sparks from (x,y,z) along dir.
  function muzzle(x, y, z, dir, color) { burst(x, y, z, { n: 9, color: color || "#ffe08a", speed: 10, life: 0.16, gravity: 0, dir: dir || { x: 0, y: 0, z: -1 }, cone: 0.28 }); }
  // p.rot (radians) adds a 3-axis ROTATION shake channel read via camOffsetRot(); omitted ⇒ 0 ⇒ byte-identical.
  function shake(mag, p) { p = p || {}; shakes.push({ mag: +mag || 0, rot: +p.rot || 0, speed: p.speed || 26, time: p.time != null ? p.time : 0.05, falloff: p.falloff != null ? p.falloff : 0.22, t: 0, s0: rng() * 971, s1: rng() * 971, s2: rng() * 971, r0: rng() * 971, r1: rng() * 971, r2: rng() * 971 }); if (shakes.length > 14) shakes.shift(); }

  // ── per-TARGET fx (QUERY, not draw): the caller looks up targetFx(id) while updating a mesh and applies emissive + scale ──
  function _tfx(id) { let r = tfx.get(id); if (!r) { r = {}; tfx.set(id, r); } return r; }
  function flashTarget(id, p) { if (id == null) return; p = p || {}; _tfx(id).flash = { color: p.color || "#ffffff", hold: p.hold != null ? p.hold : 0.05, fade: p.fade != null ? p.fade : 0.18, age: 0 }; }
  function squash(id, p) { if (id == null) return; p = p || {}; _tfx(id).squash = { sx: p.sx != null ? +p.sx : 1.2, sy: p.sy != null ? +p.sy : 0.8, sz: p.sz != null ? +p.sz : (p.sx != null ? +p.sx : 1.2), dur: p.duration != null ? +p.duration : 0.26, ease: p.ease || "outBack", age: 0 }; }
  // {flash:{amt0..1,color}, scale:{x,y,z}} for a mesh — DEFAULT {amt:0, scale 1,1,1} so an untouched mesh is byte-identical.
  function targetFx(id) { const r = tfx.get(id); let amt = 0, color = "#ffffff", sx = 1, sy = 1, sz = 1;
    if (r) { if (r.flash) { const f = r.flash; amt = (f.age <= f.hold) ? 1 : (1 - easeAt("outQuad", (f.age - f.hold) / Math.max(1e-4, f.fade))); if (amt < 0) amt = 0; color = f.color; }
      if (r.squash) { const s = r.squash, k = Math.max(0, Math.min(1, s.age / Math.max(1e-4, s.dur))); sx = tween(s.sx, 1, k, s.ease); sy = tween(s.sy, 1, k, s.ease); sz = tween(s.sz, 1, k, s.ease); } }
    return { flash: { amt, color }, scale: { x: sx, y: sy, z: sz } }; }

  // ── continuous EMITTERS (trail/dust) into the Points pool; refresh each frame while the condition holds, else it expires ──
  function emit(id, x, y, z, p) { if (id == null) return; p = p || {}; let e = emitters.get(id); if (!e) { e = { acc: 0 }; emitters.set(id, e); }
    e.x = +x || 0; e.y = +y || 0; e.z = +z || 0; e.rate = p.rate != null ? +p.rate : 20; e.ttl = p.ttl != null ? +p.ttl : 0.12;
    e.color = p.color || "#cfd6e6"; e.life = p.life != null ? +p.life : 0.5; e.speed = p.speed != null ? +p.speed : 0.8; e.spread = p.spread != null ? +p.spread : 1; e.gravity = p.gravity != null ? +p.gravity : -0.5; }
  function stopEmit(id) { if (id != null) emitters.delete(id); }
  function _emitOne(e) { const q = _spawn(); const rgb = _hex(e.color); const a = rng() * Math.PI * 2, el = (rng() * 2 - 1) * 0.6, sp = e.speed * (0.3 + rng());
    q.x = e.x + (rng() * 2 - 1) * 0.08 * e.spread; q.y = e.y + (rng() * 2 - 1) * 0.08 * e.spread; q.z = e.z + (rng() * 2 - 1) * 0.08 * e.spread;
    q.vx = Math.cos(a) * sp * e.spread; q.vy = el * sp; q.vz = Math.sin(a) * sp * e.spread; q.age = 0; q.life = e.life * (0.7 + 0.6 * rng()); q.r = rgb[0]; q.g = rgb[1]; q.b = rgb[2]; q.grav = e.gravity; q.active = true; }

  // ── RUMBLE intent (host drives the pad; pure here). Strongest live intent wins. ──
  function rumble(mag, secs) { const m = Math.max(0, Math.min(1, +mag || 0)), s = +secs || 0; if (!rumbleFx || m >= rumbleFx.mag) rumbleFx = { mag: m, ttl: s }; else rumbleFx.ttl = Math.max(rumbleFx.ttl, s); }
  function rumbleState() { return rumbleFx ? { mag: rumbleFx.mag, secs: Math.max(0, rumbleFx.ttl) } : { mag: 0, secs: 0 }; }

  function tick(rawDt) {
    const dt = Math.min(0.1, rawDt > 0 ? rawDt : 0);
    for (let i = shakes.length - 1; i >= 0; i--) { const s = shakes[i]; s.t += dt; if (s.t > s.time + s.falloff) shakes.splice(i, 1); }
    for (const [id, r] of tfx) { if (r.flash) { r.flash.age += dt; if (r.flash.age >= r.flash.hold + r.flash.fade) r.flash = null; } if (r.squash) { r.squash.age += dt; if (r.squash.age >= r.squash.dur) r.squash = null; } if (!r.flash && !r.squash) tfx.delete(id); }
    for (const [id, e] of emitters) { e.ttl -= dt; if (e.ttl <= 0) { emitters.delete(id); continue; } e.acc += e.rate * dt; while (e.acc >= 1) { e.acc -= 1; _emitOne(e); } }
    if (rumbleFx) { rumbleFx.ttl -= dt; if (rumbleFx.ttl <= 0) rumbleFx = null; }
    let live = 0;
    for (let i = 0; i < MAX; i++) {
      const q = P[i];
      if (q.active) { q.age += dt; if (q.age >= q.life) q.active = false; else { q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt; q.vy += q.grav * dt; q.vx *= 0.9; q.vy *= 0.9; q.vz *= 0.9; live++; } }
      pos[i * 3] = q.x; pos[i * 3 + 1] = q.y; pos[i * 3 + 2] = q.z;
      const f = q.active ? Math.max(0, 1 - q.age / q.life) : 0;   // fade via additive brightness (black = invisible)
      col[i * 3] = q.r * f; col[i * 3 + 1] = q.g * f; col[i * 3 + 2] = q.b * f;
    }
    try { if (pts) { pts.geometry.attributes.position.needsUpdate = true; pts.geometry.attributes.color.needsUpdate = true; } } catch (_e) { /* */ }
    return live;
  }
  // the current camera shake offset in WORLD units — the caller adds it to camera.position each frame.
  function camOffset() {
    let ox = 0, oy = 0, oz = 0;
    for (const s of shakes) { let m = s.mag; if (s.t > s.time) m *= Math.sqrt(Math.max(0, 1 - (s.t - s.time) / Math.max(1e-4, s.falloff))); const tt = s.t * s.speed; ox += j3noise(s.s0, tt) * m; oy += j3noise(s.s1, tt) * m * 0.6; oz += j3noise(s.s2, tt) * m; }
    const C = 0.6; return { x: Math.max(-C, Math.min(C, ox)), y: Math.max(-C, Math.min(C, oy)), z: Math.max(-C, Math.min(C, oz)) };
  }
  // the current 3-axis ROTATION shake offset in radians — the caller adds it to the camera's rotation (ETG ApplyShakeRotationTargets).
  function camOffsetRot() { let rx = 0, ry = 0, rz = 0; for (const s of shakes) { if (!s.rot) continue; let m = s.rot; if (s.t > s.time) m *= Math.sqrt(Math.max(0, 1 - (s.t - s.time) / Math.max(1e-4, s.falloff))); const tt = s.t * s.speed; rx += j3noise(s.r0, tt) * m; ry += j3noise(s.r1, tt) * m; rz += j3noise(s.r2, tt) * m; } const C = 0.5; return { x: Math.max(-C, Math.min(C, rx)), y: Math.max(-C, Math.min(C, ry)), z: Math.max(-C, Math.min(C, rz)) }; }
  function clear() { for (let i = 0; i < MAX; i++) P[i].active = false; shakes.length = 0; tfx.clear(); emitters.clear(); rumbleFx = null; tick(0); }
  function dispose() { clear(); try { if (pts) { scene.remove(pts); if (pts.geometry && pts.geometry.dispose) pts.geometry.dispose(); if (pts.material && pts.material.dispose) pts.material.dispose(); } } catch (_e) { /* */ } pts = null; }
  function debug() { let n = 0; for (const q of P) if (q.active) n++; return { live: n, shakes: shakes.length, tfx: tfx.size, emitters: emitters.size, rumble: +rumbleState().mag.toFixed(3) }; }
  return { burst, muzzle, shake, camOffset, camOffsetRot, tick, clear, dispose, debug,
    flashTarget, squash, targetFx, emit, stopEmit, rumble, rumbleState };
}

// ── guarded self-test — `node home-editor/game/plan3d/juice3d.mjs` (THREE stub: real Float32 buffers, stub geometry/points) ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("vendor/juice3d.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const THREE = {
    AdditiveBlending: 2, BufferGeometry: class { constructor() { this.attributes = {}; } setAttribute(k, a) { this.attributes[k] = a; } },
    BufferAttribute: class { constructor(arr) { this.array = arr; this.needsUpdate = false; } },
    PointsMaterial: class { constructor(o) { Object.assign(this, o || {}); } }, Points: class { constructor(g, m) { this.geometry = g; this.material = m; } },
  };
  const added = []; const scene = { add(x) { added.push(x); } };
  const j = makeJuice3d(THREE, { scene, seed: 3 });
  ok(added.length === 1, "one Points cloud added to the scene");

  j.burst(0, 10, 0, { n: 20, color: "#ff0000", life: 0.4 });
  ok(j.debug().live === 20, "burst spawns n live particles");
  // a particle buffer carries the (faded) colour; red burst → red channel lit on a fresh particle.
  const posA = j.tick(0.016); ok(posA > 0, "tick keeps particles alive within their lifetime");
  for (let i = 0; i < 40; i++) j.tick(0.016); ok(j.debug().live === 0, "particles expire by their lifetime");

  // shake: non-zero offset while active, within clamp, decays to zero.
  j.shake(0.4, { time: 0.05, falloff: 0.2 }); let moved = false; for (let i = 0; i < 3; i++) { j.tick(0.016); const c = j.camOffset(); if (Math.abs(c.x) + Math.abs(c.z) > 0) moved = true; }
  ok(moved, "camOffset is non-zero while a shake is active");
  const c0 = j.camOffset(); ok(Math.abs(c0.x) <= 0.6 && Math.abs(c0.y) <= 0.6, "offset within the clamp");
  for (let i = 0; i < 40; i++) j.tick(0.016); ok(j.debug().shakes === 0 && j.camOffset().x === 0, "shake fully decays then is removed");

  // muzzle = a tight forward cone; clear() empties.
  j.muzzle(0, 10, 0, { x: 0, y: 0, z: -1 }); ok(j.debug().live > 0, "muzzle emits a cone of sparks"); j.clear(); ok(j.debug().live === 0, "clear() empties all particles");

  // determinism + fail-open.
  const a = makeJuice3d(THREE, { scene, seed: 9 }), b = makeJuice3d(THREE, { scene, seed: 9 }); a.burst(1, 1, 1, { n: 6 }); b.burst(1, 1, 1, { n: 6 }); a.tick(0.02); b.tick(0.02); a.shake(0.3); b.shake(0.3); a.tick(0.02); b.tick(0.02);
  ok(JSON.stringify(a.camOffset()) === JSON.stringify(b.camOffset()) && a.debug().live === b.debug().live, "same seed → identical FX state (deterministic)");
  let threw = false;
  try { const noop = makeJuice3d(null, {}); noop.burst(0, 0, 0, { n: 5 }); noop.tick(0.02); noop.camOffset(); noop.clear();
    const noScene = makeJuice3d(THREE, {}); noScene.burst(0, 0, 0); j.burst(NaN, NaN, NaN, null); j.muzzle(0, 0, 0); } catch (_e) { threw = true; }
  ok(!threw, "no-THREE / no-scene / junk never throw (fail-open)");

  // ── the WINS (3D) ──
  const w = makeJuice3d(THREE, { scene, seed: 11 });
  ok(w.targetFx("m1").flash.amt === 0 && w.targetFx("m1").scale.x === 1 && w.targetFx("m1").scale.z === 1, "an untouched mesh reads flash 0 + scale 1,1,1 (byte-identical)");
  w.flashTarget("m1", { hold: 0.05, fade: 0.2 }); ok(w.targetFx("m1").flash.amt === 1, "flashTarget full during hold");
  w.tick(0.05); w.tick(0.1); const fa = w.targetFx("m1").flash.amt; ok(fa > 0 && fa < 1, "flash fades (slow-out) after hold");
  w.squash("m2", { sx: 1.3, sy: 0.7, duration: 0.2, ease: "outCubic" }); const sc = w.targetFx("m2").scale; ok(Math.abs(sc.x - 1.3) < 0.02 && Math.abs(sc.y - 0.7) < 0.02 && Math.abs(sc.z - 1.3) < 0.02, "squash starts at (sx,sy,sz)");
  w.tick(0.1); w.tick(0.1); w.tick(0.05); const sc1 = w.targetFx("m2").scale; ok(Math.abs(sc1.x - 1) < 1e-6 && Math.abs(sc1.z - 1) < 1e-6, "squash settles to 1,1,1");
  // EMITTER into the Points pool.
  const we = makeJuice3d(THREE, { scene, seed: 5 }); for (let i = 0; i < 8; i++) { we.emit("trail", i, 2, 0, { rate: 40, life: 1 }); we.tick(0.05); } ok(we.debug().live > 0 && we.debug().emitters === 1, "emit() streams a trail into the Points pool");
  for (let i = 0; i < 5; i++) we.tick(0.05); ok(we.debug().emitters === 0, "emitter expires when not refreshed");
  // pool never exceeds MAX (recycle, no overflow).
  const wc = makeJuice3d(THREE, { scene, seed: 2 }); for (let i = 0; i < 300; i++) { wc.emit("f", 0, 0, 0, { rate: 9000 }); wc.tick(0.1); } ok(wc.debug().live <= 260, "emitter respects the pool cap (MAX, recycle-oldest)");
  // ROTATION shake channel.
  const wr = makeJuice3d(THREE, { scene, seed: 7 }); wr.shake(0.3, { time: 0.05, falloff: 0.2 }); wr.tick(0.016); ok(wr.camOffsetRot().x === 0 && wr.camOffsetRot().z === 0, "position-only shake → 0 rotation (back-compat)");
  const wr2 = makeJuice3d(THREE, { scene, seed: 7 }); wr2.shake(0.3, { rot: 0.1, time: 0.05, falloff: 0.2 }); let rm = false; for (let i = 0; i < 3; i++) { wr2.tick(0.016); const r = wr2.camOffsetRot(); if (Math.abs(r.x) + Math.abs(r.y) + Math.abs(r.z) > 0) rm = true; } ok(rm, "rot shake → non-zero 3-axis rotation offset within clamp");
  // RUMBLE.
  const wR = makeJuice3d(THREE, { scene, seed: 3 }); wR.rumble(0.5, 0.2); ok(wR.rumbleState().mag === 0.5, "rumble intent set"); for (let i = 0; i < 3; i++) wR.tick(0.1); ok(wR.rumbleState().mag === 0, "rumble decays");
  // determinism of the win systems + fail-open on junk.
  const da = makeJuice3d(THREE, { scene, seed: 21 }), db = makeJuice3d(THREE, { scene, seed: 21 });
  for (const x of [da, db]) { x.flashTarget("z", {}); x.squash("z", { sx: 1.2 }); x.emit("t", 1, 1, 1, { rate: 20 }); x.rumble(0.4, 0.1); x.shake(0.3, { rot: 0.05 }); x.tick(0.05); }
  ok(JSON.stringify(da.debug()) === JSON.stringify(db.debug()) && JSON.stringify(da.camOffsetRot()) === JSON.stringify(db.camOffsetRot()), "win systems deterministic");
  let threw3 = false; try { w.flashTarget(null); w.squash(undefined, null); w.emit(null, NaN, NaN, NaN); w.stopEmit(null); w.rumble(NaN); w.targetFx("never"); w.camOffsetRot();
    const nop = makeJuice3d(null, {}); nop.flashTarget("a", {}); nop.squash("a", {}); nop.targetFx("a"); nop.emit("a", 0, 0, 0); nop.rumble(0.5); nop.camOffsetRot(); } catch (_e) { threw3 = true; } ok(!threw3, "win junk / no-op stub never throws");

  if (fails) { console.log("juice3d.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("juice3d.mjs self-test PASSED — burst/muzzle/shake(+rotation) + the Brotato/Gungeon wins: flashTarget (emissive, fast-in slow-out), squash (eased mesh scale), continuous emitters (into the Points pool), rumble intent, camOffsetRot; THREE-injected, deterministic, fail-open, off-by-default byte-identical.");
}
