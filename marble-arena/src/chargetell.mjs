// marble-arena/src/chargetell.mjs — the human-facing CHARGE WIND-UP TELL (presentation-only, Penguin Wars mind-game).
//
// The sim already ships a BOT-facing telegraph: a governed bot WINDS UP a charged shot (sim.setCharge) and both the attacker
// and a reading defender see it via sim.charges() / sim.chargeAt(goal). This module turns that same public telegraph into a
// VISUAL tell a HUMAN defender can react to — a glow that shows WHEN a charge is winding up and WHERE it's committed (the lane
// on the targeted goal), intensifying toward release. It reads ONLY: sim.charges(), sim.timeMs, sim.arena, sim.cfg.chargeFullMs.
//
// HIDDEN BIT: a charge slot carries `real` (true stun-charge vs feint) — the thing the human must GUESS. NOTHING visual here may
// depend on `real`; real and feint render IDENTICALLY (the whole point of the mind-game). We never read slot.real.
//
// Lane math (source of truth = engine/bots.mjs releaseCharge): for a slot aimed at goalSeat with lateral `lat`,
//   g = arena.seats[goalSeat].goalCenter ; tang = arena.seats[goalSeat].edge.goal.dir ; lane = { x:g.x+tang.x*lat, y:g.y+tang.y*lat }.
// chargeLaneXY() below computes exactly that and is the only place the lane is derived.
//
// THREE is INJECTED (esm.sh in the browser, a stub/null in node). CSP-safe: no DOM/network/eval, no globals, importing does nothing.
// Fail-open: null scene/THREE, absent sim.charges, or an empty telegraph → a silent no-op; it never throws into the render loop and
// adds no visual when nothing is charging (OFF ⇒ byte-identical to the base view). Render-only: it never calls a sim mutator.

import { num } from "./renderutil.mjs";   // the finite guard (W4: was the local `const num` copy)

// Pure: the committed lane world-XY for a charge aimed at goalSeat with lateral offset `lat`. Equals releaseCharge's g + tang*lat.
export function chargeLaneXY(arena, goalSeat, lat) {
  const seats = arena && arena.seats;
  const pk = seats && (seats[goalSeat] || seats.find((s) => s && s.index === goalSeat));
  if (!pk) return null;
  const g = pk.goalCenter || (pk.edge && pk.edge.goal && pk.edge.goal.center);
  const tang = (pk.edge && pk.edge.goal && pk.edge.goal.dir) || { x: 0, y: 0 };
  if (!g) return null;
  const L = (typeof lat === "number" && isFinite(lat)) ? lat : 0;
  return { x: g.x + tang.x * L, y: g.y + tang.y * L };
}

// Progress of a wind-up in [0,1]: 0 at the start of the wind-up, 1 at release. clamp(1 - (releaseAtMs - timeMs)/chargeFullMs).
export function chargeProgress(timeMs, releaseAtMs, chargeFullMs) {
  const full = (typeof chargeFullMs === "number" && chargeFullMs > 0) ? chargeFullMs : 1;
  let p = 1 - (releaseAtMs - timeMs) / full;
  if (!(p > 0)) p = 0; if (p > 1) p = 1;
  return p;
}

const NOOP = { update() {}, dispose() {} };

/**
 * makeChargeTell(scene, arena, cfg, THREE, opts)
 *   scene  — the object to .add() meshes to (render.mjs passes its rotated `root`, same as juice3d gets).
 *   arena  — the arena descriptor (seats/goals); a fallback when a live sim doesn't carry its own arena.
 *   cfg    — the sim config (marbleRadius, chargeFullMs) as a fallback.
 *   THREE  — the injected three.js (r128-compatible). null/absent ⇒ fail-open no-op.
 *   opts   — { floorHeightAt?:(r)=>y } — render.mjs passes its hAt so the tell sits exactly on the dome floor; defaults to y=0.
 * Returns { update(sim, dtMs), dispose() }.
 *   update(sim, dtMs) — read sim.charges(); for every winding-up slot, show/animate the lane telegraph; fade + hide released ones.
 *   dispose()         — remove every mesh from the scene.
 */
export function makeChargeTell(scene, arena, cfg, THREE, opts) {
  // fail-open: nothing to draw on / no THREE ⇒ a silent no-op (headless, or a renderer without a scene).
  if (!scene || !THREE || !THREE.Group || !THREE.Mesh) return NOOP;

  const o = opts || {};
  const floorHeightAt = typeof o.floorHeightAt === "function" ? o.floorHeightAt : (() => 0);
  const baseR = num(cfg && cfg.marbleRadius, 0.5);
  const arenaR = num(arena && arena.radius, 10);

  // warm "incoming danger" palette — amber at the start of the wind-up, hot red at release. Independent of slot.real.
  const COLD = 0xffc24a, HOT = 0xff3b30;
  const ringR = baseR * 2.6, tube = baseR * 0.42;
  const beamH = Math.max(0.8, arenaR * 0.13);

  const slots = [];   // one lazily-built telegraph per attacker seat index

  function mkMat(color, opacity) {
    return new THREE.MeshBasicMaterial({ color: new THREE.Color(color), transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide || 2 });
  }

  // build (once, lazily) the meshes for attacker seat `s`: a flat outer ring + a filling inner disc + a vertical beam.
  function ensure(s) {
    if (slots[s]) return slots[s];
    const grp = new THREE.Group();
    grp.visible = false;
    const mats = [];

    // flat outer ring at the lane (the WHERE marker)
    const ringMat = mkMat(COLD, 0.0); mats.push(ringMat);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(ringR, tube, 10, 28), ringMat);
    ring.rotation.x = -Math.PI / 2;
    grp.add(ring);

    // inner disc that FILLS (scales 0→1) as the wind-up advances (the WHEN meter)
    const fillMat = mkMat(COLD, 0.0); mats.push(fillMat);
    const fill = new THREE.Mesh(new THREE.CircleGeometry(ringR * 0.9, 28), fillMat);
    fill.rotation.x = -Math.PI / 2;
    grp.add(fill);

    // a vertical beam so the tell is legible from the 3/4 camera (CylinderGeometry is Y-up by default)
    const beamMat = mkMat(COLD, 0.0); mats.push(beamMat);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(tube * 0.9, tube * 1.3, beamH, 10), beamMat);
    grp.add(beam);

    scene.add(grp);
    const rec = { grp, ring, fill, beam, ringMat, fillMat, beamMat, mats, alpha: 0 };
    slots[s] = rec;
    return rec;
  }

  // tween a color IN PLACE from COLD→HOT by t (no allocation of a fresh Color each frame where avoidable)
  const _c = THREE.Color ? new THREE.Color() : null;
  function tint(mat, t) {
    if (!_c || !mat || !mat.color) return;
    try { _c.setHex(COLD).lerp(new THREE.Color(HOT), t); mat.color.copy(_c); } catch (_e) {}
  }

  function update(sim, dtMs) {
    try {
      if (!sim || typeof sim.charges !== "function") { hideAll(dtMs); return; }
      const list = sim.charges();
      if (!Array.isArray(list)) { hideAll(dtMs); return; }
      const ar = sim.arena || arena;
      const timeMs = num(sim.timeMs, 0);
      const full = num(sim.cfg && sim.cfg.chargeFullMs, num(cfg && cfg.chargeFullMs, 0));
      const dt = num(dtMs, 16.7);

      for (let s = 0; s < list.length; s++) {
        const slot = list[s];
        const live = slot && timeMs <= num(slot.releaseAtMs, -Infinity) + 120;   // keep it up through the release instant, then fade
        if (!live) { if (slots[s]) fade(slots[s], dt); continue; }

        const lane = chargeLaneXY(ar, slot.goalSeat, slot.lat);
        if (!lane) { if (slots[s]) fade(slots[s], dt); continue; }

        const rec = ensure(s);
        const p = chargeProgress(timeMs, slot.releaseAtMs, full);                 // 0 → 1 toward release (NOTE: never reads slot.real)
        // rise in quickly when a wind-up is active (snappy appearance), driven by alpha→1
        rec.alpha = Math.min(1, rec.alpha + dt / 90);

        const r = Math.hypot(lane.x, lane.y);
        const y = num(floorHeightAt(r), 0);
        rec.grp.visible = true;
        rec.grp.position.set(lane.x, y + 0.04, lane.y);

        // pulse accelerates toward release; a bright "about to fire" throb near p→1
        const rate = 0.004 + p * 0.014;
        const pulse = 0.5 + 0.5 * Math.sin(timeMs * rate * Math.PI);
        const a = rec.alpha;
        const ringOp = a * (0.45 + 0.4 * p) * (0.6 + 0.4 * pulse);
        setOp(rec.ringMat, ringOp);
        setOp(rec.fillMat, a * (0.12 + 0.33 * p));
        setOp(rec.beamMat, a * (0.22 + 0.4 * p) * (0.55 + 0.45 * pulse));

        // the fill disc grows with progress; the beam stands at the lane and the ring throbs a touch with the pulse
        const fs = 0.15 + 0.85 * p;
        rec.fill.scale.set(fs, fs, fs);
        const rs = 1 + 0.12 * pulse * p;
        rec.ring.scale.set(rs, rs, 1);
        rec.beam.position.set(0, beamH * 0.5, 0);
        const bs = 0.6 + 0.4 * p;
        rec.beam.scale.set(1, bs, 1);

        tint(rec.ringMat, p); tint(rec.fillMat, p); tint(rec.beamMat, p);
      }

      // seats beyond the current list length (shouldn't happen, but fail-open): fade any stragglers
      for (let s = list.length; s < slots.length; s++) if (slots[s]) fade(slots[s], dt);
    } catch (_e) { /* fail-open: never throw into the render loop */ }
  }

  function setOp(mat, v) { if (mat) mat.opacity = v < 0 ? 0 : (v > 1 ? 1 : v); }

  function fade(rec, dt) {
    rec.alpha = Math.max(0, rec.alpha - num(dt, 16.7) / 180);
    if (rec.alpha <= 0.001) { rec.grp.visible = false; return; }
    for (const m of rec.mats) setOp(m, (m.opacity || 0) * 0.82);
  }
  function hideAll(dt) { for (const rec of slots) if (rec) fade(rec, dt); }

  function dispose() {
    for (const rec of slots) {
      if (!rec) continue;
      if (rec.grp && rec.grp.parent && rec.grp.parent.remove) rec.grp.parent.remove(rec.grp);
      for (const child of (rec.grp && rec.grp.children) || []) { try { child.geometry && child.geometry.dispose && child.geometry.dispose(); } catch (_e) {} }
      for (const m of rec.mats) { try { m.dispose && m.dispose(); } catch (_e) {} }
    }
    slots.length = 0;
  }

  return { update, dispose };
}

// ── guarded self-test — `node src/chargetell.mjs` (pure lane/progress math + a FAKE-THREE build + fail-open; glow proven in-browser) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/chargetell.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // ── (1) lane math MUST equal releaseCharge's g + tang*lat on a REAL arena ──
  const { buildArena, domeHeight } = await import("../engine/geometry.mjs");
  for (const N of [2, 4, 6]) {
    const ar = buildArena({ N, radius: 11 });
    for (const goalSeat of ar.seats.map((s) => s.index)) {
      for (const lat of [0, 1.7, -2.3]) {
        const g = ar.seats[goalSeat].goalCenter, tang = ar.seats[goalSeat].edge.goal.dir;   // the sim's own source fields
        const want = { x: g.x + tang.x * lat, y: g.y + tang.y * lat };                        // releaseCharge formula, verbatim
        const got = chargeLaneXY(ar, goalSeat, lat);
        ok(got && near(got.x, want.x) && near(got.y, want.y),
          "lane N=" + N + " goal " + goalSeat + " lat " + lat + ": chargeLaneXY == g + tang*lat");
      }
    }
  }
  // lat=0 lands on the goal center exactly
  const a4 = buildArena({ N: 4, radius: 11 });
  ok(near(chargeLaneXY(a4, 1, 0).x, a4.seats[1].goalCenter.x) && near(chargeLaneXY(a4, 1, 0).y, a4.seats[1].goalCenter.y), "lat=0 ⇒ lane == goalCenter");
  // junk goalSeat / arena ⇒ null (fail-open), no throw
  ok(chargeLaneXY(a4, 99, 0) === null, "out-of-range goalSeat ⇒ null");
  ok(chargeLaneXY(null, 0, 0) === null && chargeLaneXY({}, 0, 0) === null, "junk arena ⇒ null");

  // ── (2) progress clamps 0→1 across the wind-up, independent of `real` ──
  ok(chargeProgress(0, 400, 400) === 0, "progress 0 at wind-up start");
  ok(near(chargeProgress(200, 400, 400), 0.5), "progress 0.5 at the midpoint");
  ok(chargeProgress(400, 400, 400) === 1, "progress 1 at release");
  ok(chargeProgress(1000, 400, 400) === 1 && chargeProgress(-50, 400, 400) === 0, "progress clamps outside [0,1]");
  ok(chargeProgress(100, 400, 0) >= 0 && chargeProgress(100, 400, undefined) >= 0, "progress fail-open on bad chargeFullMs");

  // ── (3) fail-open: null scene / null THREE ⇒ a no-op whose update()/dispose() never throw ──
  let threw = false;
  try {
    const n0 = makeChargeTell(null, a4, {}, null);
    const n1 = makeChargeTell({}, a4, {}, null);            // THREE missing
    n0.update({ charges: () => [null, null] }, 16); n0.dispose();
    n1.update(null, 16); n1.update({ charges: () => null }, 16); n1.dispose();
  } catch (_e) { threw = true; }
  ok(!threw, "null scene / null THREE ⇒ no-op, never throws");

  // ── (4) with a minimal FAKE THREE + FAKE scene, a winding-up slot BUILDS + SHOWS a telegraph; a null slot draws nothing;
  //        released slots fade + hide. And NOTHING reads slot.real (identical output for real:true vs real:false). ──
  const added = [];
  class V3 { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class Col { constructor(h) { this.h = h >>> 0; } setHex(h) { this.h = h >>> 0; return this; } lerp() { return this; } copy(c) { this.h = c.h; return this; } }
  class Grp { constructor() { this.children = []; this.visible = true; this.position = new V3(); this.parent = null; } add(c) { this.children.push(c); c.parent = this; } remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); } }
  class MeshT { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.rotation = { x: 0, y: 0, z: 0 }; this.scale = new V3(); this.position = new V3(); this.visible = true; this.parent = null; } add() {} }
  const FakeTHREE = {
    Group: Grp, Mesh: MeshT, Color: Col, DoubleSide: 2,
    MeshBasicMaterial: class { constructor(p) { this.color = p && p.color; this.opacity = p ? p.opacity : 1; this.transparent = true; this.disposed = false; } dispose() { this.disposed = true; } },
    TorusGeometry: class { dispose() {} }, CircleGeometry: class { dispose() {} }, CylinderGeometry: class { dispose() {} },
  };
  const scene = { children: [], add(g) { this.children.push(g); g.parent = this; added.push(g); }, remove(g) { const i = this.children.indexOf(g); if (i >= 0) this.children.splice(i, 1); } };
  const tell = makeChargeTell(scene, a4, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, { floorHeightAt: () => 0.3 });

  // a winding-up slot from seat 2 aimed at goal 0, lat 1.5, releasing at t=400; sim at t=200 (mid wind-up)
  const mkSim = (real) => ({ timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => { const a = [null, null, null, null]; a[2] = { goalSeat: 0, releaseAtMs: 400, lat: 1.5, real }; return a; } });
  tell.update(mkSim(true), 16.7);
  ok(added.length === 1, "a winding-up slot builds exactly one telegraph group, got " + added.length);
  const grp = added[0];
  ok(grp.visible === true, "the telegraph is shown during the wind-up");
  const lane = chargeLaneXY(a4, 0, 1.5);
  ok(near(grp.position.x, lane.x) && near(grp.position.z, lane.y) && near(grp.position.y, 0.34), "telegraph sits at the committed lane world-XY (y = floorHeightAt+0.04)");
  const ringOpReal = grp.children[0].material.opacity;
  ok(ringOpReal > 0, "the ring is visible (opacity > 0) mid wind-up");

  // IDENTICAL for a FEINT: a fresh tell fed real:false must produce the same geometry + opacities as real:true ──
  const added2 = [];
  const scene2 = { children: [], add(g) { this.children.push(g); g.parent = this; added2.push(g); }, remove() {} };
  const tell2 = makeChargeTell(scene2, a4, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, { floorHeightAt: () => 0.3 });
  tell2.update(mkSim(false), 16.7);
  const grpF = added2[0];
  ok(near(grpF.position.x, grp.position.x) && near(grpF.position.y, grp.position.y) && near(grpF.position.z, grp.position.z), "feint telegraph position IDENTICAL to real (real not revealed by position)");
  ok(near(grpF.children[0].material.opacity, ringOpReal) && near(grpF.children[1].material.opacity, grp.children[1].material.opacity) && near(grpF.children[2].material.opacity, grp.children[2].material.opacity), "feint opacities IDENTICAL to real (real not revealed by brightness)");

  // the fill disc grows with progress: at t=380 (p≈0.95) the fill scale exceeds the t=200 (p=0.5) fill scale
  const fillAtMid = grp.children[1].scale.x;
  tell.update({ timeMs: 380, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => { const a = [null, null, null, null]; a[2] = { goalSeat: 0, releaseAtMs: 400, lat: 1.5, real: true }; return a; } }, 16.7);
  ok(grp.children[1].scale.x > fillAtMid, "the fill disc grows as the wind-up advances (WHEN meter)");

  // slot returns to null ⇒ the telegraph fades toward hidden (no new group, opacity drops)
  for (let i = 0; i < 40; i++) tell.update({ timeMs: 900, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => [null, null, null, null] }, 16.7);
  ok(added.length === 1, "a cleared slot creates NO new group");
  ok(grp.visible === false, "a cleared slot fades out and HIDES the telegraph");

  // empty telegraph with no prior slots ⇒ nothing added at all (OFF ⇒ byte-identical, draws nothing)
  const added3 = [];
  const scene3 = { children: [], add(g) { added3.push(g); g.parent = this; }, remove() {} };
  const tellOff = makeChargeTell(scene3, a4, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, {});
  for (let i = 0; i < 10; i++) tellOff.update({ timeMs: i * 16, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => [null, null, null, null] }, 16.7);
  ok(added3.length === 0, "nothing charging ⇒ nothing added to the scene (OFF ≡ base view)");

  // dispose() removes groups + disposes materials, never throws
  let threw2 = false; try { tell.dispose(); tell2.dispose(); tellOff.dispose(); } catch (_e) { threw2 = true; }
  ok(!threw2, "dispose() is fail-open");
  ok(grp.parent == null || scene.children.indexOf(grp) < 0, "dispose() detaches the telegraph groups from the scene");

  // ── (5) FACTORY-DEBUG LOCK — RED-ROOM the untrusted sim.charges() seam: a wide battery of malformed inputs never throws into
  //        the host render loop and never yields a visible group with a NaN/Infinity position (fail-open hardening). ──
  { let threwFuzz = false, badPos = false;
    const addedR = [];
    const sc = { children: [], add(g) { this.children.push(g); g.parent = this; addedR.push(g); }, remove() {} };
    const T = makeChargeTell(sc, a4, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, { floorHeightAt: () => 0.3 });
    const bad = [
      null, undefined, {}, { charges: 7 },
      { charges: () => null, timeMs: 200, arena: a4 }, { charges: () => 42, timeMs: 200, arena: a4 },
      { charges: () => "x", timeMs: 200, arena: a4 }, { charges: () => ({ 0: { goalSeat: 0 } }), timeMs: 200, arena: a4 },
      { charges: () => { throw new Error("boom"); }, timeMs: 200, arena: a4 },
      { charges: () => [{ goalSeat: 99, releaseAtMs: 1e4, lat: 1 }], timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4 },
      { charges: () => [{ goalSeat: -1, releaseAtMs: 1e4, lat: 1 }], timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4 },
      { charges: () => [{ goalSeat: 0, releaseAtMs: 1e4, lat: NaN }], timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4 },
      { charges: () => [{ goalSeat: 0, releaseAtMs: NaN, lat: Infinity }], timeMs: 200, cfg: { chargeFullMs: NaN }, arena: a4 },
      { charges: () => [{ goalSeat: 0, releaseAtMs: -1e9, lat: -Infinity }], timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4 },
      { charges: () => [7, "x", true, NaN, {}, null], timeMs: NaN, cfg: { chargeFullMs: 0 }, arena: {} },
      { charges: () => [{ goalSeat: 0, releaseAtMs: 400, lat: 1 }], timeMs: 200, cfg: { chargeFullMs: -5 }, arena: a4 },
    ];
    for (const sim of bad) for (const d of [16.7, NaN, undefined, -1]) { try { T.update(sim, d); } catch (_e) { threwFuzz = true; } }
    for (const g of addedR) if (g.visible) for (const c of [g.position.x, g.position.y, g.position.z]) if (!isFinite(c)) badPos = true;
    ok(!threwFuzz, "red-room: a malformed sim.charges() seam never throws into the host render loop");
    ok(!badPos, "red-room: no visible telegraph ever has a NaN/Infinity position under malformed input");
  }

  // ── (6) FACTORY-DEBUG LOCK — LIFECYCLE: many charge/clear cycles across every seat REUSE groups (bounded by N), never orphan,
  //        and a full clear leaves nothing visible (no leak, no stuck ring; covers the mid-wind-up fizzle via abrupt null). ──
  { const addedL = [];
    const sceneL = { children: [], add(g) { this.children.push(g); g.parent = this; addedL.push(g); }, remove(g) { const i = this.children.indexOf(g); if (i >= 0) { this.children.splice(i, 1); g.parent = null; } } };
    const tellL = makeChargeTell(sceneL, a4, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, { floorHeightAt: () => 0 });
    const ON = { timeMs: 200, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => [{ goalSeat: 1, releaseAtMs: 400, lat: 1.2, real: true }, { goalSeat: 2, releaseAtMs: 400, lat: -0.8, real: false }, { goalSeat: 3, releaseAtMs: 400, lat: 2.0, real: true }, { goalSeat: 0, releaseAtMs: 400, lat: -1.5, real: false }] };
    const OFF = { timeMs: 1200, cfg: { chargeFullMs: 400 }, arena: a4, charges: () => [null, null, null, null] };
    let maxLive = 0;
    for (let cyc = 0; cyc < 120; cyc++) {
      tellL.update(ON, 16.7);
      if (sceneL.children.length > maxLive) maxLive = sceneL.children.length;
      for (let i = 0; i < 30; i++) tellL.update(OFF, 16.7);   // clear (incl. abrupt mid-wind-up fizzle) → must drain to hidden
    }
    ok(addedL.length <= 4, "lifecycle: groups reused (total ever created <= N across 120 cycles), got " + addedL.length);
    ok(maxLive <= 4, "lifecycle: live scene groups bounded by N (max " + maxLive + ")");
    const anyVis = sceneL.children.some((g) => g.visible && Math.max(...g.children.map((c) => c.material.opacity || 0)) > 0);
    ok(!anyVis, "lifecycle: after a full clear, no telegraph remains visible (no stuck/orphan ring)");
  }

  // ── (7) FACTORY-DEBUG LOCK — FLOOR SEAT: the tell sits EXACTLY on the renderer's floor (floorHeightAt(laneR)+0.04) at every
  //        dome profile and a BIG radius — no z-fight float/sink when the arena is scaled or tilted. ──
  for (const prof of ["paraboloid", "flatbay", "tilt", "lipbay"]) {
    for (const radius of [11, 40]) {
      const arR = buildArena({ N: 2, radius, domeProfile: prof });
      const hAtR = (r) => domeHeight(arR, r) * 1.1;   // mirrors render.mjs hAt (DOME_H = 1.1)
      const addedF = []; const sceneF = { children: [], add(g) { this.children.push(g); g.parent = this; addedF.push(g); }, remove() {} };
      const tF = makeChargeTell(sceneF, arR, { marbleRadius: 0.5, chargeFullMs: 400 }, FakeTHREE, { floorHeightAt: hAtR });
      const laneF = chargeLaneXY(arR, 0, 1.5), rF = Math.hypot(laneF.x, laneF.y);
      tF.update({ timeMs: 200, cfg: { chargeFullMs: 400 }, arena: arR, charges: () => { const a = [null, null]; a[0] = { goalSeat: 0, releaseAtMs: 400, lat: 1.5, real: true }; return a; } }, 16.7);
      ok(addedF[0] && near(addedF[0].position.y, hAtR(rF) + 0.04), prof + " r=" + radius + ": tell sits exactly on the floor (hAt(r)+0.04), no z-fight float/sink");
    }
  }

  if (fails) { console.log("chargetell.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("chargetell.mjs self-test PASSED — lane == releaseCharge's g+tang*lat (N=2/4/6), progress clamps 0→1, real vs feint render IDENTICALLY, fade-out + OFF-draws-nothing, fail-open on null scene/THREE/charges; factory-debug locks: red-room fuzz no-throw/no-NaN, lifecycle bounded-by-N no-leak, floor-seat exact across profiles+big radius.");
}
