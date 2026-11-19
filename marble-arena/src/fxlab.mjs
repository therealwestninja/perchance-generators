// marble-arena/src/fxlab.mjs — the FX LAB / WORKSHOP driver: the headless-testable, DOM-free logic behind fxlab.html.
//
// It builds on the VENDORED juice substrate (vendor/juiceprofile.mjs + vendor/juicestage.mjs + vendor/juice3d.mjs) and adds the
// three things a dev needs to build + tune visual effects OUTSIDE a live match:
//   1. profile EDITING helpers — add/remove/reorder a Step, set a typed/clamped knob, set an event's cooldown/enabled. Every one
//      returns a NEW sanitizeProfile()'d profile (immutable edits; the registry clamps). Pure data in, pure data out.
//   2. SCRUB — because FX pools are NOT reversible (particles/shakes/flash decay forward only), a scrub is a DETERMINISTIC REPLAY:
//      build a fresh seeded player+stage, fire the event at frame 0, apply(dt) N times, and record the measurable snapshot at
//      EACH frame. Stepping to frame K = replay 0..K. Same seed ⇒ identical timeline (A/B-able, frame-exact).
//   3. MEASURE + A/B — reduce a timeline to {peakParticles, shakePeak, flashPeak, settleFrame, frames}; abCompare runs two
//      profiles through the same event and diffs the metrics (the measure-don't-look surface for the UI).
//
// Pure w.r.t. the page: no DOM, no globals, no Math.random on the replay path (the seed drives the vendored rng). THREE is NOT
// required headlessly — scrub mints a tiny deterministic THREE stub so the REAL vendored player/stage/j3 simulate particles +
// shake + flash in node. A caller (the browser page) may inject its own stageFactory to measure the live backend instead. Fail-open
// everywhere: junk profile/event/opts never throw. `node src/fxlab.mjs`.

import { makeJuicePlayer, sanitizeProfile, defaultProfile, JUICE_PRIMITIVES, JUICE_EVENTS, JUICE_PRIMITIVE_NAMES } from "../vendor/juiceprofile.mjs";
import { makeJuiceStage } from "../vendor/juicestage.mjs";
import { makeJuice3d } from "../vendor/juice3d.mjs";
import { num as _num } from "./renderutil.mjs";   // the finite guard (W4: was the local `const _num` copy)

const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
// deep clone a plain profile (pure data; no functions survive — sanitizeProfile re-validates anyway). Fail-open → null.
function _clone(p) { try { return p == null ? null : JSON.parse(JSON.stringify(p)); } catch (_e) { return null; } }

// ── a minimal, deterministic THREE stub so the REAL vendored juice3d + juicestage run headlessly (real particle sim, real shake,
//    real emissive paint) — mirrors the stubs the vendored self-tests use, unified into one object. No WebGL, no DOM. ──
function _stubTHREE() {
  const _hx = (v) => { let h = String(v == null ? "#ffffff" : v).replace("#", ""); if (h.length === 3) h = h.split("").map((x) => x + x).join(""); if (h.length < 6) h = (h + "000000").slice(0, 6); return [parseInt(h.slice(0, 2), 16) / 255 || 0, parseInt(h.slice(2, 4), 16) / 255 || 0, parseInt(h.slice(4, 6), 16) / 255 || 0]; };
  class Color { constructor(v) { this.set(v); } set(v) { const c = _hx(v); this.r = c[0]; this.g = c[1]; this.b = c[2]; return this; } setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; } copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; } multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; } lerp() { return this; } }
  class V3 { constructor(x, y, z) { this.x = x || 0; this.y = y || 0; this.z = z || 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
  class MeshStandardMaterial { constructor(p) { p = p || {}; this.color = new Color(p.color || "#ffffff"); this.emissive = new Color(p.emissive || "#000000"); this.emissiveIntensity = p.emissiveIntensity != null ? p.emissiveIntensity : 1; this.disposed = false; } dispose() { this.disposed = true; } }
  class BoxGeometry { constructor() { this.disposed = false; } dispose() { this.disposed = true; } }
  class Mesh { constructor(g, m) { this.geometry = g; this.material = m; this.scale = new V3(1, 1, 1); this.position = new V3(0, 0, 0); this.name = ""; this.userData = {}; } }
  class BufferGeometry { constructor() { this.attributes = {}; } setAttribute(k, a) { this.attributes[k] = a; } dispose() {} }
  class BufferAttribute { constructor(arr) { this.array = arr; this.needsUpdate = false; } }
  class PointsMaterial { constructor(o) { Object.assign(this, o || {}); } dispose() {} }
  class Points { constructor(g, m) { this.geometry = g; this.material = m; this.frustumCulled = true; this.renderOrder = 0; } }
  return { Color, Vector3: V3, MeshStandardMaterial, BoxGeometry, Mesh, BufferGeometry, BufferAttribute, PointsMaterial, Points, AdditiveBlending: 2 };
}
// a fresh headless scene (just collects added objects) — enough for juice3d to attach its Points cloud + juicestage its demo mesh.
function _stubScene() { const added = []; return { added, add(x) { added.push(x); }, remove(x) { const i = added.indexOf(x); if (i >= 0) added.splice(i, 1); } }; }

// Build a fresh, seeded headless stage bound to `profile`: the SAME wiring render.mjs/the page uses, but on stub THREE so it runs
// in node. Returns a stage with fire/apply/snapshot/debug/dispose. One seed ⇒ one deterministic timeline.
function _headlessStage(profile, seed) {
  const THREE = _stubTHREE();
  const scene = _stubScene();
  const j3 = makeJuice3d(THREE, { scene, seed: (seed >>> 0) || 0xBEE });
  const player = makeJuicePlayer({ profile, j3, seed: (seed >>> 0) || 0x5eed });
  const stage = makeJuiceStage(THREE, { scene, j3, player, seed: (seed >>> 0) || 0x5747a9e });
  return stage;
}

// capture one measurable FRAME: the stage's headless snapshot (cam/camRot/fx/player) PLUS the painted flash amt + scale from
// stage.debug() (the emissive/scale the subject mesh is showing this frame). Flattened so measure() + the UI read one record.
function _frame(stage, i) {
  let snap, dbg;
  try { snap = stage.snapshot(); } catch (_e) { snap = { cam: { x: 0, y: 0, z: 0 }, camRot: { x: 0, y: 0, z: 0 }, fx: null, player: null }; }
  try { dbg = stage.debug(); } catch (_e) { dbg = { amt: 0, scaleX: 1 }; }
  const cam = snap.cam || { x: 0, y: 0, z: 0 };
  const fx = snap.fx || { live: 0, shakes: 0, tfx: 0, emitters: 0, rumble: 0 };
  const camMag = Math.hypot(_num(cam.x, 0), _num(cam.y, 0), _num(cam.z, 0));
  return {
    frame: i,
    particles: _num(fx.live, 0), shakes: _num(fx.shakes, 0), tfx: _num(fx.tfx, 0),
    emitters: _num(fx.emitters, 0), rumble: _num(fx.rumble, 0),
    flash: _num(dbg.amt, 0), scaleX: _num(dbg.scaleX, 1),
    camMag: +camMag.toFixed(6),
    cam: { x: _num(cam.x, 0), y: _num(cam.y, 0), z: _num(cam.z, 0) },
    snap,
  };
}
// a frame is "at rest" when nothing is live: no particles, no shake, no per-target fx, no emitters, flash ≈ 0, camera settled.
function _atRest(f) { return f.particles === 0 && f.shakes === 0 && f.tfx === 0 && f.emitters === 0 && f.flash <= 1e-3 && f.camMag <= 1e-4; }

// ── SCRUB: deterministic replay of an event into a frame-by-frame timeline. opts: {seed, dt, frames, ctx, stageFactory}. ──
//   seed         — the rng seed (default 0xFXLAB); identical seed ⇒ identical timeline.
//   dt           — per-frame delta in SECONDS (default 1/60); matches render.mjs's dts = dtMs/1000.
//   frames       — timeline length including frame 0 (default 90 ≈ 1.5s @60fps).
//   ctx          — the fire ctx {x,y,z,id} (default anchors on the subject: {x:0,y:1,z:0}).
//   stageFactory — optional (profile, seed) => stageLike {fire,apply,snapshot,debug}; the page injects one to measure the LIVE
//                  backend. Default = the internal headless stage (stub THREE).
// Frame 0 = state immediately after fire() (pre-tick); frame i>0 = after i applies of dt. Stepping to frame K = replay 0..K.
export function scrub(profile, event, opts) {
  const o = opts || {};
  const seed = (o.seed >>> 0) || 0xF7AB;
  const dt = _num(o.dt, 1 / 60);
  const frames = Math.max(1, Math.min(2000, Math.floor(_num(o.frames, 90))));
  const ctx = (o.ctx && typeof o.ctx === "object") ? o.ctx : { x: 0, y: 1, z: 0 };
  const clean = sanitizeProfile(profile) || { v: 1, events: {} };
  const timeline = [];
  let stage = null;
  try {
    stage = (typeof o.stageFactory === "function") ? o.stageFactory(clean, seed) : _headlessStage(clean, seed);
    if (!stage) return { event, seed, dt, frames, ctx, timeline };
    try { stage.fire(event, Object.assign({ id: "demo" }, ctx)); } catch (_e) { /* fail-open */ }
    timeline.push(_frame(stage, 0));
    for (let i = 1; i < frames; i++) { try { stage.apply(dt); } catch (_e) { /* */ } timeline.push(_frame(stage, i)); }
  } catch (_e) { /* fail-open — return whatever we captured */ }
  finally { try { if (stage && typeof stage.dispose === "function") stage.dispose(); } catch (_e) { /* */ } }
  return { event, seed, dt, frames: timeline.length, ctx, timeline };
}

// ── MEASURE: reduce a scrub() result (or a bare timeline array) to the headless summary. ──
//   peakParticles — max live particle count across the timeline.
//   shakePeak     — max camera-shake offset magnitude (world units).
//   flashPeak     — max painted hit-flash amount (0..1) on the subject.
//   settleFrame   — first frame AFTER the last active frame (= frames when it never settles within the window).
//   frames        — timeline length.
export function measure(timelineOrRun) {
  const tl = Array.isArray(timelineOrRun) ? timelineOrRun : (timelineOrRun && Array.isArray(timelineOrRun.timeline) ? timelineOrRun.timeline : []);
  let peakParticles = 0, shakePeak = 0, flashPeak = 0, scalePeak = 1, lastActive = -1;
  for (let i = 0; i < tl.length; i++) {
    const f = tl[i]; if (!f) continue;
    if (f.particles > peakParticles) peakParticles = f.particles;
    if (f.camMag > shakePeak) shakePeak = f.camMag;
    if (f.flash > flashPeak) flashPeak = f.flash;
    if (f.scaleX > scalePeak) scalePeak = f.scaleX;
    if (!_atRest(f)) lastActive = i;
  }
  const frames = tl.length;
  const settleFrame = (lastActive < 0) ? 0 : Math.min(lastActive + 1, frames);
  return { peakParticles, shakePeak: +shakePeak.toFixed(5), flashPeak: +flashPeak.toFixed(5), scalePeak: +scalePeak.toFixed(5), settleFrame, frames };
}

// ── A/B COMPARE: run the SAME event (same seed/opts) through two profiles and diff the metrics (diff = B − A). ──
export function abCompare(profileA, profileB, event, opts) {
  const a = scrub(profileA, event, opts), b = scrub(profileB, event, opts);
  const ma = measure(a), mb = measure(b);
  const diff = {
    peakParticles: mb.peakParticles - ma.peakParticles,
    shakePeak: +(mb.shakePeak - ma.shakePeak).toFixed(5),
    flashPeak: +(mb.flashPeak - ma.flashPeak).toFixed(5),
    scalePeak: +(mb.scalePeak - ma.scalePeak).toFixed(5),
    settleFrame: mb.settleFrame - ma.settleFrame,
  };
  return { event, a, b, metricsA: ma, metricsB: mb, diff };
}

// ── profile EDITING helpers — each returns a NEW sanitized profile (immutable; the registry clamps/whitelists). ──

// ensure events[event] exists on a cloned profile, returning {clone, ev}; null event (unknown) ⇒ {clone, ev:null}.
function _ensureEvent(profile, event) {
  let clone = _clone(profile);
  if (!clone || typeof clone !== "object" || Array.isArray(clone)) clone = { v: 1, events: {} };
  if (!clone.events || typeof clone.events !== "object") clone.events = {};
  if (JUICE_EVENTS.indexOf(event) < 0) return { clone, ev: null };
  if (!clone.events[event] || typeof clone.events[event] !== "object") clone.events[event] = { enabled: true, cooldown: 0, steps: [] };
  if (!Array.isArray(clone.events[event].steps)) clone.events[event].steps = [];
  return { clone, ev: clone.events[event] };
}

// add a Step (a primitive invocation) to an event's stack. fx must be a known primitive; params optional (clamped on sanitize).
export function addStep(profile, event, fx, params) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev && JUICE_PRIMITIVES[fx]) ev.steps.push({ fx, params: (params && typeof params === "object") ? params : {} });
  return sanitizeProfile(clone) || defaultProfile();
}
// remove the Step at `index` from an event's stack.
export function removeStep(profile, event, index) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev && index >= 0 && index < ev.steps.length) ev.steps.splice(index, 1);
  return sanitizeProfile(clone) || defaultProfile();
}
// move the Step at `from` to `to` (reorder within the stack).
export function reorderStep(profile, event, from, to) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev) { const n = ev.steps.length; const a = _clamp(Math.floor(_num(from, -1)), 0, n - 1), b = _clamp(Math.floor(_num(to, -1)), 0, n - 1);
    if (n > 1 && a !== b && a >= 0 && b >= 0) { const [s] = ev.steps.splice(a, 1); ev.steps.splice(b, 0, s); } }
  return sanitizeProfile(clone) || defaultProfile();
}
// set a single knob on a Step to `value` (typed + clamped via the registry on sanitize). Unknown fx/knob ⇒ dropped by sanitize.
export function setKnob(profile, event, index, knob, value) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev && index >= 0 && index < ev.steps.length) { const st = ev.steps[index];
    if (!st.params || typeof st.params !== "object") st.params = {}; st.params[knob] = value; }
  return sanitizeProfile(clone) || defaultProfile();
}
// set an event's cooldown (seconds; clamped 0..10 by sanitize).
export function setCooldown(profile, event, cooldown) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev) ev.cooldown = _num(cooldown, 0);
  return sanitizeProfile(clone) || defaultProfile();
}
// enable/disable an event (a disabled event fires nothing).
export function setEnabled(profile, event, enabled) {
  const { clone, ev } = _ensureEvent(profile, event);
  if (ev) ev.enabled = !!enabled;
  return sanitizeProfile(clone) || defaultProfile();
}

// ── MARBLE-ARENA FX: the charge-tell STUB SIM, in the driver so it is headless-testable + matches the exact public telegraph
//    contract makeChargeTell consumes (sim.charges():Array, sim.timeMs, sim.cfg.chargeFullMs, sim.arena). It publishes ONE
//    winding-up slot for `atkSeat` aimed at `goalSeat` with lateral `lat`. The hidden bit `real` is carried verbatim — the tell
//    MUST render identically for real:true/false (the mind-game invariant), so the lab never leaks it either. Fail-open on junk. ──
export function chargeStubSim(opts) {
  const o = opts || {};
  const arena = (o.arena && typeof o.arena === "object") ? o.arena : { seats: [], radius: 10 };
  const n = Array.isArray(arena.seats) ? arena.seats.length : _num(o.seatCount, 4);
  const slots = []; for (let i = 0; i < n; i++) slots.push(null);
  const atk = Math.floor(_num(o.atkSeat, 0));
  if (atk >= 0 && atk < n) slots[atk] = { goalSeat: Math.floor(_num(o.goalSeat, 0)), releaseAtMs: _num(o.releaseAtMs, 900), lat: _num(o.lat, 0), real: o.real !== false };
  return { timeMs: _num(o.timeMs, 0), cfg: { chargeFullMs: _num(o.chargeFullMs, 900) }, arena, charges: () => slots };
}

// re-export the registry surface the UI needs (so the page imports ONE module).
export { JUICE_EVENTS, JUICE_PRIMITIVES, JUICE_PRIMITIVE_NAMES, defaultProfile, sanitizeProfile };

// ── guarded self-test — `node src/fxlab.mjs` (headless: the REAL vendored player/stage/j3 on a stub THREE; no DOM) ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("src/fxlab.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  const prof = defaultProfile();

  // ── SCRUB is deterministic: same seed ⇒ byte-identical timeline (NO Math.random on the replay path) ──
  const r1 = scrub(prof, "kill", { seed: 7, frames: 60 });
  const r2 = scrub(prof, "kill", { seed: 7, frames: 60 });
  ok(r1.timeline.length === 60 && r2.timeline.length === 60, "scrub returns a frames-long timeline");
  ok(JSON.stringify(r1.timeline) === JSON.stringify(r2.timeline), "same seed ⇒ identical timeline (deterministic replay)");
  const r3 = scrub(prof, "kill", { seed: 8, frames: 60 });
  ok(JSON.stringify(r3.timeline) !== JSON.stringify(r1.timeline), "a different seed ⇒ a different timeline (rng is live, variance seeded)");

  // ── the event actually PRODUCES measurable fx (kill = burst + flash + shake) ──
  const mk = measure(r1);
  ok(mk.peakParticles > 0, "kill produces particles (peakParticles > 0), got " + mk.peakParticles);
  ok(mk.shakePeak > 0, "kill produces camera shake (shakePeak > 0), got " + mk.shakePeak);
  ok(mk.flashPeak > 0, "kill produces a hit-flash on the subject (flashPeak > 0), got " + mk.flashPeak);
  ok(mk.settleFrame > 0 && mk.settleFrame <= mk.frames, "settleFrame is within the window, got " + mk.settleFrame + "/" + mk.frames);

  // the effect SETTLES within a long-enough window (particles + flash + shake all decay to rest) ──
  const rLong = scrub(prof, "kill", { seed: 7, frames: 240 });
  const mLong = measure(rLong);
  ok(mLong.settleFrame < mLong.frames, "kill settles before the end of a long window (settle " + mLong.settleFrame + " < " + mLong.frames + ")");
  ok(_atRest(rLong.timeline[rLong.timeline.length - 1]), "the final frame of a long scrub is fully at rest");

  // ── NULL CONTROL: a disabled event, and an empty profile, fire NOTHING (all metrics zero) ──
  const offProf = setEnabled(prof, "kill", false);
  const mOff = measure(scrub(offProf, "kill", { seed: 7, frames: 60 }));
  ok(mOff.peakParticles === 0 && mOff.shakePeak === 0 && mOff.flashPeak === 0, "a DISABLED event fires nothing (null control: all metrics 0)");
  const mEmpty = measure(scrub({ v: 1, events: {} }, "kill", { seed: 7, frames: 60 }));
  ok(mEmpty.peakParticles === 0 && mEmpty.settleFrame === 0, "an empty profile fires nothing (off-by-default)");

  // ── MEASURE reduces correctly on a hand-built timeline ──
  const fake = [
    { frame: 0, particles: 0, shakes: 0, tfx: 0, emitters: 0, flash: 0, scaleX: 1, camMag: 0 },
    { frame: 1, particles: 12, shakes: 1, tfx: 1, emitters: 0, flash: 0.8, scaleX: 1.2, camMag: 0.3 },
    { frame: 2, particles: 20, shakes: 1, tfx: 1, emitters: 0, flash: 1.0, scaleX: 1.4, camMag: 0.5 },
    { frame: 3, particles: 5, shakes: 0, tfx: 0, emitters: 0, flash: 0.2, scaleX: 1.05, camMag: 0.0 },
    { frame: 4, particles: 0, shakes: 0, tfx: 0, emitters: 0, flash: 0, scaleX: 1, camMag: 0 },
    { frame: 5, particles: 0, shakes: 0, tfx: 0, emitters: 0, flash: 0, scaleX: 1, camMag: 0 },
  ];
  const mf = measure(fake);
  ok(mf.peakParticles === 20, "measure peakParticles = max particles");
  ok(mf.shakePeak === 0.5, "measure shakePeak = max camMag");
  ok(mf.flashPeak === 1 && mf.scalePeak === 1.4, "measure flashPeak + scalePeak = their maxima");
  ok(mf.settleFrame === 4, "measure settleFrame = lastActive(3) + 1 = 4");

  // ── EDITING helpers clamp / sanitize ──
  // addStep adds a real primitive; an unknown primitive is a no-op.
  const added = addStep({ v: 1, events: {} }, "hit", "burst", { n: 9999, color: "#00ff00" });
  ok(added.events.hit && added.events.hit.steps.length === 1 && added.events.hit.steps[0].fx === "burst", "addStep adds a Step to the event");
  ok(added.events.hit.steps[0].params.n === JUICE_PRIMITIVES.burst.knobs.n.max, "addStep clamps an out-of-range knob (n → max) via sanitize");
  ok(added.events.hit.steps[0].params.color === "#00ff00", "addStep keeps a valid color knob");
  const addBad = addStep({ v: 1, events: {} }, "hit", "notAPrimitive");
  ok(!addBad.events.hit || addBad.events.hit.steps.length === 0, "addStep with an unknown primitive adds nothing");
  const addBadEv = addStep({ v: 1, events: {} }, "notAnEvent", "burst");
  ok(!addBadEv.events.notAnEvent, "addStep to an unknown event is dropped by sanitize");

  // setKnob clamps to the registry range.
  const base = addStep({ v: 1, events: {} }, "hit", "shake", {});
  const knobbed = setKnob(base, "hit", 0, "mag", 1000);
  ok(knobbed.events.hit.steps[0].params.mag === JUICE_PRIMITIVES.shake.knobs.mag.max, "setKnob clamps mag to its registry max");
  const knobLow = setKnob(base, "hit", 0, "mag", -50);
  ok(knobLow.events.hit.steps[0].params.mag === JUICE_PRIMITIVES.shake.knobs.mag.min, "setKnob clamps mag to its registry min");

  // removeStep / reorderStep.
  let multi = addStep({ v: 1, events: {} }, "hit", "flashTarget", {});
  multi = addStep(multi, "hit", "burst", { n: 5 });
  multi = addStep(multi, "hit", "shake", { mag: 3 });
  ok(multi.events.hit.steps.length === 3, "three steps stacked");
  const reordered = reorderStep(multi, "hit", 0, 2);
  ok(reordered.events.hit.steps[2].fx === "flashTarget" && reordered.events.hit.steps[0].fx === "burst", "reorderStep moves a step (0→2)");
  const removed = removeStep(multi, "hit", 1);
  ok(removed.events.hit.steps.length === 2 && removed.events.hit.steps.map((s) => s.fx).join(",") === "flashTarget,shake", "removeStep drops the middle step");

  // setCooldown / setEnabled.
  const cd = setCooldown(multi, "hit", 0.25);
  ok(cd.events.hit.cooldown === 0.25, "setCooldown sets the cooldown");
  const cdClamp = setCooldown(multi, "hit", 999);
  ok(cdClamp.events.hit.cooldown === 10, "setCooldown clamps to the 0..10 range");
  const dis = setEnabled(multi, "hit", false);
  ok(dis.events.hit.enabled === false, "setEnabled disables an event");

  // edits are IMMUTABLE: the input profile is unchanged.
  const original = defaultProfile(); const killStepsBefore = original.events.kill.steps.length;
  addStep(original, "kill", "burst"); removeStep(original, "kill", 0); setKnob(original, "kill", 0, "mag", 1);
  ok(original.events.kill.steps.length === killStepsBefore, "editing helpers do NOT mutate the input profile (immutable)");

  // an edit visibly changes the measured outcome: more burst particles ⇒ a higher peakParticles.
  const lean = addStep({ v: 1, events: {} }, "hit", "burst", { n: 4 });
  const fat = setKnob(lean, "hit", 0, "n", 60);
  const mLean = measure(scrub(lean, "hit", { seed: 3, frames: 40 }));
  const mFat = measure(scrub(fat, "hit", { seed: 3, frames: 40 }));
  ok(mFat.peakParticles > mLean.peakParticles, "tuning a knob (n 4→60) raises peakParticles (" + mLean.peakParticles + " → " + mFat.peakParticles + ")");

  // ── A/B returns two timelines + a per-metric diff ──
  const ab = abCompare(lean, fat, "hit", { seed: 3, frames: 40 });
  ok(Array.isArray(ab.a.timeline) && Array.isArray(ab.b.timeline), "abCompare returns both timelines");
  ok(ab.diff.peakParticles === (mFat.peakParticles - mLean.peakParticles), "abCompare diff.peakParticles = B − A");
  ok(ab.metricsA && ab.metricsB && typeof ab.diff.shakePeak === "number", "abCompare returns metricsA/metricsB + a numeric diff");

  // ── stepping to frame K == the K-th frame of the full scrub (replay 0..K is a prefix of the full timeline) ──
  const full = scrub(prof, "hit", { seed: 5, frames: 50 });
  const short = scrub(prof, "hit", { seed: 5, frames: 20 });
  let prefixOk = true; for (let i = 0; i < 20; i++) if (JSON.stringify(full.timeline[i]) !== JSON.stringify(short.timeline[i])) prefixOk = false;
  ok(prefixOk, "a shorter scrub is a frame-exact PREFIX of a longer one (stepping to K = replay 0..K)");

  // ── FAIL-OPEN: junk everywhere never throws ──
  let threw = false;
  try {
    scrub(null, "kill", {}); scrub({}, "nope", { frames: 5 }); scrub(42, "kill");
    scrub(prof, "kill", { seed: NaN, dt: NaN, frames: NaN, ctx: null });
    measure(null); measure({}); measure([null, undefined, {}]); measure("x");
    abCompare(null, undefined, "kill", {});
    addStep(null, "hit", "burst"); removeStep(42, "hit", 99); reorderStep({}, "hit", -1, 9);
    setKnob(null, "hit", -1, "mag", NaN); setCooldown("x", "hit", NaN); setEnabled(null, "x", true);
    // injected stageFactory that throws → still fail-open
    scrub(prof, "kill", { stageFactory: () => { throw new Error("boom"); } });
    scrub(prof, "kill", { stageFactory: () => null });
  } catch (_e) { threw = true; console.log("  (threw: " + _e.message + ")"); }
  ok(!threw, "junk profile/event/opts/stageFactory never throw (fail-open)");

  // an injected stageFactory is honoured (the page uses this to measure a live backend).
  let injected = false;
  const stubFactory = () => { let fired = false; return { fire() { fired = true; injected = true; return true; }, apply() {}, snapshot() { return { cam: { x: fired ? 0.2 : 0, y: 0, z: 0 }, camRot: { x: 0, y: 0, z: 0 }, fx: { live: fired ? 7 : 0, shakes: 0, tfx: 0, emitters: 0, rumble: 0 }, player: null }; }, debug() { return { amt: 0, scaleX: 1 }; }, dispose() {} }; };
  const inj = scrub(prof, "kill", { stageFactory: stubFactory, frames: 3 });
  ok(injected && measure(inj).peakParticles === 7, "an injected stageFactory drives the scrub (measures a custom backend)");

  // ══ FACTORY-DEBUG REGRESSION LOCKS (6 attacked classes; each falsified → locked so a regression would re-raise it) ══

  // H1 — scrub determinism holds across EVERY event, and a shorter scrub is a frame-exact PREFIX of a longer one (= stepping to K
  //      via replay equals running forward to K; the live page uses a FIXED dt for both forward-play and replay, so no desync).
  for (const ev of JUICE_EVENTS) {
    const a = scrub(prof, ev, { seed: 42, frames: 70 }), b = scrub(prof, ev, { seed: 42, frames: 70 });
    ok(JSON.stringify(a.timeline) === JSON.stringify(b.timeline), "H1: scrub deterministic for event '" + ev + "'");
    const sh = scrub(prof, ev, { seed: 42, frames: 25 });
    let pref = true; for (let i = 0; i < 25; i++) if (JSON.stringify(a.timeline[i]) !== JSON.stringify(sh.timeline[i])) pref = false;
    ok(pref, "H1: a 25-frame scrub is a frame-exact prefix of a 70-frame one for '" + ev + "' (step-to-K == replay-0..K)");
  }

  // H2 — A/B correctness: identity (A==B) ⇒ all-zero diff; disabled/empty profiles ⇒ finite (no NaN/Infinity) diff.
  const idab = abCompare(prof, prof, "kill", { seed: 7, frames: 100 });
  ok(idab.diff.peakParticles === 0 && idab.diff.shakePeak === 0 && idab.diff.flashPeak === 0 && idab.diff.scalePeak === 0 && idab.diff.settleFrame === 0, "H2: identical profiles ⇒ an all-zero A/B diff");
  const dab = abCompare(setEnabled(prof, "kill", false), { v: 1, events: {} }, "kill", { seed: 1, frames: 30 });
  ok(Object.values(dab.diff).every((v) => Number.isFinite(v)), "H2: a disabled vs empty A/B diff is all-finite (no NaN/Infinity)");

  // H3 — RED-ROOM the untrusted ingest path: a __proto__ / constructor.prototype payload through JSON.parse → sanitizeProfile →
  //      editing helpers must NOT pollute Object.prototype, and junk never throws.
  const evilRaw = '{"__proto__":{"polluted":true},"constructor":{"prototype":{"p2":1}},"events":{"hit":{"steps":[{"fx":"burst","params":{"n":5}}]}}}';
  const cleanedEvil = sanitizeProfile(JSON.parse(evilRaw));
  ok(({}).polluted === undefined, "H3: sanitizeProfile ingest does NOT pollute Object.prototype via __proto__");
  setKnob(cleanedEvil, "hit", 0, "n", 9); addStep(cleanedEvil, "hit", "shake", {});
  ok(({}).polluted === undefined && ({}).p2 === undefined, "H3: editing-helper clone path does NOT pollute the prototype");
  let threwIngest = false;
  try {
    sanitizeProfile("x"); sanitizeProfile(123); sanitizeProfile([1, 2, 3]); sanitizeProfile(() => 1);
    scrub(JSON.parse('{"events":{"hit":{"steps":[{"fx":"burst","params":{"n":"NaNstr","color":9999}}]}}}'), "hit", { frames: 8 });
    let deep = {}, c = deep; for (let i = 0; i < 4000; i++) { c.x = {}; c = c.x; } sanitizeProfile({ events: { hit: { steps: [{ fx: "burst", params: deep }] } } });
  } catch (_e) { threwIngest = true; }
  ok(!threwIngest, "H3: malformed / deeply-nested / wrong-typed profile ingest never throws (fail-open)");

  // H4 — KNOB↔REGISTRY: every primitive's every knob has a type the widget switch covers; number knobs clamp BOTH ends.
  const COVERED = ["number", "color", "enum", "text"];
  let drift = 0, unclamped = 0;
  for (const n of JUICE_PRIMITIVE_NAMES) for (const kn in JUICE_PRIMITIVES[n].knobs) {
    const spec = JUICE_PRIMITIVES[n].knobs[kn];
    if (COVERED.indexOf(spec.type) < 0) drift++;
    if (spec.type === "number") {
      const p = addStep({ v: 1, events: {} }, "hit", n, {});
      const hi = setKnob(p, "hit", 0, kn, 1e9).events.hit.steps[0].params[kn];
      const lo = setKnob(p, "hit", 0, kn, -1e9).events.hit.steps[0].params[kn];
      if (spec.max != null && hi > spec.max) unclamped++;
      if (spec.min != null && lo < spec.min) unclamped++;
    }
  }
  ok(drift === 0, "H4: every primitive knob type is one the widget renders (no widget/registry drift)");
  ok(unclamped === 0, "H4: every number knob clamps to its registry [min,max] on setKnob");

  // H5 — charge-tell STUB SIM matches the public telegraph contract, and does NOT leak the hidden `real` bit (identical render
  //      for real:true vs real:false), and fuzzed args (bad seat/lat) never throw. Uses the committed chargetell + a fake THREE.
  {
    const { buildArena } = await import("../engine/geometry.mjs");
    const { makeChargeTell } = await import("./chargetell.mjs");
    const a4 = buildArena({ N: 4, radius: 11 });
    const sReal = chargeStubSim({ arena: a4, timeMs: 450, releaseAtMs: 900, chargeFullMs: 900, atkSeat: 2, goalSeat: 0, lat: 1.5, real: true });
    const sFeint = chargeStubSim({ arena: a4, timeMs: 450, releaseAtMs: 900, chargeFullMs: 900, atkSeat: 2, goalSeat: 0, lat: 1.5, real: false });
    // shape matches the contract chargetell reads
    ok(Array.isArray(sReal.charges()) && sReal.charges().length === a4.seats.length, "H5: stub charges() is an arena-sized array");
    ok(typeof sReal.timeMs === "number" && sReal.cfg && typeof sReal.cfg.chargeFullMs === "number" && sReal.arena === a4, "H5: stub carries timeMs + cfg.chargeFullMs + arena (the telegraph contract)");
    ok(sReal.charges()[2] && sReal.charges()[2].real === true && sFeint.charges()[2].real === false, "H5: stub carries the hidden `real` bit verbatim");
    // fake THREE (same shape chargetell's own self-test uses) → drive both and compare the drawn opacities/positions
    class V3 { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
    class Col { constructor(h) { this.h = h >>> 0; } setHex(h) { this.h = h >>> 0; return this; } lerp() { return this; } copy(c) { this.h = c.h; return this; } }
    class Grp { constructor() { this.children = []; this.visible = true; this.position = new V3(); this.parent = null; } add(c) { this.children.push(c); c.parent = this; } remove(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); } }
    class MeshT { constructor(g, m) { this.geometry = g; this.material = m; this.rotation = { x: 0, y: 0, z: 0 }; this.scale = new V3(); this.position = new V3(); this.visible = true; this.parent = null; } add() {} }
    const FakeTHREE = { Group: Grp, Mesh: MeshT, Color: Col, DoubleSide: 2, MeshBasicMaterial: class { constructor(p) { this.color = p && p.color; this.opacity = p ? p.opacity : 1; } dispose() {} }, TorusGeometry: class { dispose() {} }, CircleGeometry: class { dispose() {} }, CylinderGeometry: class { dispose() {} } };
    const render = (sim) => { const added = []; const scene = { children: [], add(g) { this.children.push(g); g.parent = this; added.push(g); }, remove() {} }; const t = makeChargeTell(scene, a4, { marbleRadius: 0.5, chargeFullMs: 900 }, FakeTHREE, { floorHeightAt: () => 0.3 }); t.update(sim, 16.7); const g = added[0]; return { pos: [g.position.x, g.position.y, g.position.z], ops: g.children.map((c) => c.material.opacity) }; };
    const rr = render(sReal), rf = render(sFeint);
    ok(JSON.stringify(rr.pos) === JSON.stringify(rf.pos), "H5: the lab telegraph position is IDENTICAL for real vs feint (hidden bit not leaked)");
    ok(JSON.stringify(rr.ops) === JSON.stringify(rf.ops), "H5: the lab telegraph opacities are IDENTICAL for real vs feint (hidden bit not leaked)");
    let threwStub = false;
    try { const T = makeChargeTell({ children: [], add() {}, remove() {} }, a4, { marbleRadius: 0.5, chargeFullMs: 900 }, FakeTHREE, {});
      for (const g of [-1, 99, NaN]) for (const l of [NaN, Infinity, 1e9]) T.update(chargeStubSim({ arena: a4, atkSeat: 2, goalSeat: g, lat: l, timeMs: 450 }), 16.7);
      chargeStubSim(null); chargeStubSim({}); chargeStubSim({ arena: 42, atkSeat: NaN }); } catch (_e) { threwStub = true; }
    ok(!threwStub, "H5: a fuzzed stub (bad goalSeat/lat/arena) never throws through the charge tell");
  }

  // H6 — LEAK: 300 scrubs across all events keep the particle peak within the vendored pool cap (260) and the measure finite
  //      (each scrub builds+disposes its own stage; nothing accumulates across runs).
  let maxPeak = 0, finite = true;
  for (let i = 0; i < 300; i++) { const m = measure(scrub(prof, JUICE_EVENTS[i % JUICE_EVENTS.length], { seed: i, frames: 50 })); if (m.peakParticles > maxPeak) maxPeak = m.peakParticles; if (!Number.isFinite(m.shakePeak) || !Number.isFinite(m.flashPeak)) finite = false; }
  ok(maxPeak <= 260, "H6: particle peak stays within the pool cap across 300 scrubs (got " + maxPeak + ")");
  ok(finite, "H6: measure stays finite across 300 scrubs (no drift/NaN)");

  if (fails) { console.log("fxlab.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("fxlab.mjs self-test PASSED — deterministic scrub (seed ⇒ identical frame-exact timeline, shorter = prefix of longer), measure reduces to peak particles/shake/flash + settleFrame, editing helpers clamp/sanitize/immutable, a knob edit moves the measured outcome, A/B returns two timelines + a B−A diff, null control (disabled/empty fires nothing), injected stageFactory honoured; fail-open on all junk.");
}
