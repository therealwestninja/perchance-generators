// marble-arena/vendor/juiceprofile.mjs — the JUICE EDITOR data model + the one-profile-many-backends player.
// VENDORED from rook-home-app/home-editor/game/core/juiceprofile.mjs (design: that repo's mines/juice-editor-2026-11.md),
// kept faithful for vendor-sync — the ONLY change from upstream is the self-test guard path (so `node vendor/juiceprofile.mjs`
// self-tests here). A juice profile is plain, sanitizable, seed-deterministic DATA: per EVENT (place/delete/hit/kill/… and, for
// marble-arena, the game events the fxlab binds) an ordered stack of Steps, each ONE effect-primitive invocation with a target,
// delay, knobs, ease and per-knob variance. ONE model drives all the juice backends — here juice3d.mjs is the `j3` backend; a
// 2D/plan backend can bind the same profile — through a thin registry (the rotate-45: reuse the substrate at an offset).
//
// Pure: no DOM/globals; backends are INJECTED (node-testable with a mock that records calls); rng injected for seeded,
// deterministic variance (A/B-able, replayable). Fail-open: unknown event/primitive/backend → silent no-op. No-code: a profile
// round-trips through sanitizeProfile (enum/number/color knobs only — any smuggled function/unknown field dropped). Off-by-default:
// an empty/absent profile → the engines behave exactly as today. `node vendor/juiceprofile.mjs`.

import { EASE_NAMES } from "./ease.mjs";

function jpMul(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const _num = (v, d) => (Number.isFinite(+v) ? +v : d);
const _col = (v, d) => (typeof v === "string" && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : d);

// ── the EVENT vocabulary (shared across the editor + the games; a backend binds only the ones it can fire) ──
export const JUICE_EVENTS = ["place", "delete", "snap", "select", "hit", "kill", "waveStart", "doorBreach", "alarm", "pickup", "heroBlast", "coreDamage"];

// ── the PRIMITIVE REGISTRY: the editor PALETTE, the sanitizer SCHEMA, and the play() DISPATCH, in one place. Each entry's
//    `knobs` gives the editor its widgets + the sanitizer its whitelist; `apply(B,ctx,p)` fans the call to whatever backends
//    are present (B.j2 = 2D game, B.j3 = juice3d.mjs, B.plan = 2D plan). `targets` = where it anchors; `backends` = support. ──
const K = {
  mag: { type: "number", def: 10, min: 0, max: 40 }, speed: { type: "number", def: 30, min: 1, max: 120 },
  time: { type: "number", def: 0.06, min: 0, max: 1 }, falloff: { type: "number", def: 0.3, min: 0, max: 2 }, rot: { type: "number", def: 0, min: 0, max: 1 },
  color: { type: "color", def: "#ffd35c" }, life: { type: "number", def: 0.4, min: 0.05, max: 3 }, size: { type: "number", def: 0.22, min: 0.02, max: 2 },
};
export const JUICE_PRIMITIVES = {
  shake: { label: "Shake", targets: ["camera"], backends: ["j2", "j3"],
    knobs: { mag: { type: "number", def: 10, min: 0, max: 40 }, speed: K.speed, time: K.time, falloff: K.falloff, rot: K.rot },
    apply(B, ctx, p) { const o = { speed: p.speed, time: p.time, falloff: p.falloff, rot: p.rot }; if (B.j2) B.j2.shake(p.mag, o); if (B.j3) B.j3.shake(p.mag * 0.04, o); } },
  hitstop: { label: "Hit-stop / freeze", targets: ["self"], backends: ["j2"],
    knobs: { mult: { type: "number", def: 0, min: 0, max: 1 }, secs: { type: "number", def: 0.05, min: 0, max: 1 } },
    apply(B, ctx, p) { if (B.j2) B.j2.hitstop(p.mult, p.secs, ctx.id != null ? ("hs" + ctx.id) : undefined); } },
  burst: { label: "Spark burst", targets: ["world"], backends: ["j2", "j3"],
    knobs: { n: { type: "number", def: 12, min: 1, max: 80 }, speed: { type: "number", def: 7, min: 0.5, max: 40 }, spread: { type: "number", def: 0.5, min: 0, max: 1 }, color: K.color, life: K.life, size: K.size, gravity: { type: "number", def: 0, min: -20, max: 20 } },
    apply(B, ctx, p) { const o = { n: p.n, speed: p.speed, spread: p.spread, color: p.color, life: p.life, size: p.size, gravity: p.gravity }; if (B.j2) B.j2.burst(ctx.x, ctx.y, o); if (B.j3) B.j3.burst(ctx.x, ctx.y, ctx.z || 0, o); } },
  number: { label: "Floating number", targets: ["world"], backends: ["j2"],
    knobs: { text: { type: "text", def: "" }, color: { type: "color", def: "#ffffff" }, life: { type: "number", def: 1.5, min: 0.3, max: 4 } },
    apply(B, ctx, p) { if (B.j2) B.j2.damageNumber(ctx.x, ctx.y, p.text || (ctx.text != null ? ctx.text : ""), { color: p.color, life: p.life }); } },
  vignette: { label: "Screen flash / vignette", targets: ["screen"], backends: ["j2"],
    knobs: { power: { type: "number", def: 1, min: 0, max: 1 } },
    apply(B, ctx, p) { if (B.j2) B.j2.damage(p.power); } },
  flashTarget: { label: "Flash the target (white hit-flash)", targets: ["self"], backends: ["j2", "j3"],
    knobs: { color: { type: "color", def: "#ffffff" }, hold: { type: "number", def: 0.05, min: 0, max: 0.5 }, fade: { type: "number", def: 0.18, min: 0.02, max: 1 } },
    apply(B, ctx, p) { const o = { color: p.color, hold: p.hold, fade: p.fade }; if (B.j2) B.j2.flashTarget(ctx.id, o); if (B.j3) B.j3.flashTarget(ctx.id, o); } },
  squash: { label: "Squash & stretch", targets: ["self"], backends: ["j2", "j3"],
    knobs: { sx: { type: "number", def: 1.25, min: 0.2, max: 3 }, sy: { type: "number", def: 0.8, min: 0.2, max: 3 }, duration: { type: "number", def: 0.26, min: 0.05, max: 1.5 }, ease: { type: "enum", def: "outBack", options: EASE_NAMES } },
    apply(B, ctx, p) { const o = { sx: p.sx, sy: p.sy, duration: p.duration, ease: p.ease }; if (B.j2) B.j2.squash(ctx.id, o); if (B.j3) B.j3.squash(ctx.id, o); } },
  trail: { label: "Trail / dust (continuous)", targets: ["self", "world"], backends: ["j2", "j3"],
    knobs: { rate: { type: "number", def: 24, min: 1, max: 120 }, life: { type: "number", def: 0.5, min: 0.05, max: 3 }, color: { type: "color", def: "#cfd6e6" }, size: { type: "number", def: 0.14, min: 0.02, max: 1 }, speed: { type: "number", def: 1.2, min: 0, max: 10 }, spread: { type: "number", def: 1, min: 0, max: 3 } },
    apply(B, ctx, p) { const id = ctx.id != null ? ("trail" + ctx.id) : "trail"; const o = { rate: p.rate, life: p.life, color: p.color, size: p.size, speed: p.speed, spread: p.spread }; if (B.j2) B.j2.emit(id, ctx.x, ctx.y, o); if (B.j3) B.j3.emit(id, ctx.x, ctx.y, ctx.z || 0, o); } },
  rumble: { label: "Controller rumble", targets: ["device"], backends: ["j2", "j3"],
    knobs: { mag: { type: "number", def: 0.5, min: 0, max: 1 }, secs: { type: "number", def: 0.2, min: 0, max: 2 } },
    apply(B, ctx, p) { if (B.j2) B.j2.rumble(p.mag, p.secs); else if (B.j3) B.j3.rumble(p.mag, p.secs); } },
  pop: { label: "Placement pop (2D plan)", targets: ["world"], backends: ["plan"],
    knobs: { color: { type: "color", def: "#7fd0e6" } },
    apply(B, ctx, p) { if (B.plan && B.plan.pop) B.plan.pop(ctx.x, ctx.y, p.color); } },
  // ── palette primitives bound to extra backends when present (lights/shapes/post); fail-open when a backend is absent ──
  pulse: { label: "Glow / light pulse", targets: ["self"], backends: ["lights"],
    knobs: { hz: { type: "number", def: 2, min: 0, max: 12 }, min: { type: "number", def: 0, min: 0, max: 1 }, max: { type: "number", def: 1, min: 0, max: 1 }, color: { type: "color", def: "#ffd35c" }, secs: { type: "number", def: 0, min: 0, max: 6 } },
    apply(B, ctx, p) { if (B.lights) B.lights.pulse(ctx.id, { hz: p.hz, min: p.min, max: p.max, color: p.color, secs: p.secs }); } },
  projectile: { label: "Emit shape / projectile", targets: ["world"], backends: ["shapes"],
    knobs: { shape: { type: "enum", def: "billboard", options: ["billboard", "sprite", "box", "sphere", "plane"] }, speed: { type: "number", def: 4, min: 0, max: 40 }, life: { type: "number", def: 0.8, min: 0.05, max: 4 }, size: { type: "number", def: 0.4, min: 0.02, max: 3 }, color: { type: "color", def: "#ffd35c" }, gravity: { type: "number", def: 0, min: -20, max: 20 }, spin: { type: "number", def: 0, min: -20, max: 20 } },
    apply(B, ctx, p) { if (B.shapes) B.shapes.fire({ shape: p.shape, x: ctx.x, y: ctx.y, z: ctx.z, dir: ctx.dir || { x: 0, y: 1, z: 0 }, speed: p.speed, life: p.life, size: p.size, color: p.color, gravity: p.gravity, spin: p.spin }); } },
  distort: { label: "Screen distortion (chromatic aberration)", targets: ["screen"], backends: ["post"],
    knobs: { amount: { type: "number", def: 0.6, min: 0, max: 1 }, secs: { type: "number", def: 0.3, min: 0.02, max: 2 }, ease: { type: "enum", def: "outQuad", options: EASE_NAMES } },
    apply(B, ctx, p) { if (B.post) B.post.trigger({ amount: p.amount, secs: p.secs, ease: p.ease }); } },
};
export const JUICE_PRIMITIVE_NAMES = Object.keys(JUICE_PRIMITIVES);

// resolve a Step's params: start from the primitive's knob DEFAULTS, overlay the step's params (clamped/typed per the knob
// schema — unknown knobs dropped), then apply per-knob ± variance through the injected rng (seeded ⇒ deterministic).
function _resolveParams(prim, step, rng) {
  const out = {}; const sp = (step && step.params) || {}, vr = (step && step.variance) || {};
  for (const kn in prim.knobs) {
    const spec = prim.knobs[kn]; let v;
    if (spec.type === "number") { v = _num(sp[kn], spec.def); const amt = _num(vr[kn], 0); if (amt) v += (rng() * 2 - 1) * amt; if (spec.min != null) v = _clamp(v, spec.min, spec.max); }
    else if (spec.type === "color") v = _col(sp[kn], spec.def);
    else if (spec.type === "enum") v = (spec.options && spec.options.indexOf(sp[kn]) >= 0) ? sp[kn] : spec.def;
    else v = (sp[kn] != null) ? String(sp[kn]).slice(0, 120) : spec.def;   // text
    out[kn] = v;
  }
  return out;
}
// the anchor of a Step: event = ctx pos, offset = ctx + at, anchor = absolute at.
function _anchor(step, ctx) { const at = (step && step.at) || {}; const m = at.mode || "event";
  if (m === "anchor") return { x: _num(at.x, 0), y: _num(at.y, 0), z: _num(at.z, 0), id: ctx.id, text: ctx.text };
  if (m === "offset") return { x: _num(ctx.x, 0) + _num(at.x, 0), y: _num(ctx.y, 0) + _num(at.y, 0), z: _num(ctx.z, 0) + _num(at.z, 0), id: ctx.id, text: ctx.text };
  return { x: _num(ctx.x, 0), y: _num(ctx.y, 0), z: _num(ctx.z, 0), id: ctx.id, text: ctx.text }; }

// ── the PLAYER: bind a profile + backends, then play(event, ctx). Delays schedule onto a queue advanced by tick(dt);
//    per-event cooldown debounces a storm. Pure w.r.t. the page (backends injected). ──
export function makeJuicePlayer(opts) {
  const o = opts || {};
  let profile = sanitizeProfile(o.profile) || { v: 1, events: {} };
  const B = { j2: o.j2 || null, j3: o.j3 || null, plan: o.plan || null, lights: o.lights || null, shapes: o.shapes || null, post: o.post || null };
  const rng = (typeof o.rng === "function") ? o.rng : jpMul((o.seed >>> 0) || 0x5eed);
  const pending = [];                 // {due, prim, ctx, params}
  const lastFired = new Map();        // event -> clock
  let clock = 0;

  function load(p) { profile = sanitizeProfile(p) || { v: 1, events: {} }; pending.length = 0; lastFired.clear(); }
  function _fireStep(step, ctx) { const prim = JUICE_PRIMITIVES[step.fx]; if (!prim) return; const params = _resolveParams(prim, step, rng); const c = _anchor(step, ctx);
    const delay = _num(step.delay, 0); if (delay > 0) pending.push({ due: clock + delay, prim, ctx: c, params }); else try { prim.apply(B, c, params); } catch (_e) { /* fail-open */ } }
  // play an event's whole Step stack. ctx = {x,y,z,id,text}. Respects enabled + cooldown. Unknown event → no-op.
  function play(event, ctx) { const ev = profile.events && profile.events[event]; if (!ev || ev.enabled === false || !Array.isArray(ev.steps)) return false;
    const cd = _num(ev.cooldown, 0); const last = lastFired.get(event); if (cd > 0 && last != null && clock - last < cd) return false;
    lastFired.set(event, clock); const c = ctx || {}; for (const step of ev.steps) { if (step && step.fx) _fireStep(step, c); } return true; }
  // advance scheduled (delayed) steps.
  function tick(dt) { clock += Math.max(0, +dt || 0); if (!pending.length) return; for (let i = pending.length - 1; i >= 0; i--) { if (pending[i].due <= clock) { const q = pending[i]; pending.splice(i, 1); try { q.prim.apply(B, q.ctx, q.params); } catch (_e) { /* */ } } } }
  function debug() { return { events: Object.keys(profile.events || {}).length, pending: pending.length, clock: +clock.toFixed(3) }; }
  return { play, tick, load, debug, get profile() { return profile; } };
}

// ── SANITIZE: a profile → the no-code safe shape (known events, known primitives, whitelisted typed knobs only). Any function,
//    unknown event/primitive, or unknown knob is DROPPED — this is what makes a signed user feel-pack safe to ingest (§1.8). ──
export function sanitizeProfile(p) {
  if (!p || typeof p !== "object") return null;
  const out = { v: 1, id: typeof p.id === "string" ? p.id.slice(0, 64) : undefined, name: typeof p.name === "string" ? p.name.slice(0, 80) : undefined, events: {} };
  const evs = (p.events && typeof p.events === "object") ? p.events : {};
  for (const ev of JUICE_EVENTS) {
    const src = evs[ev]; if (!src || typeof src !== "object") continue;
    const steps = []; const srcSteps = Array.isArray(src.steps) ? src.steps : [];
    for (const s of srcSteps) {
      if (!s || typeof s !== "object") continue; const prim = JUICE_PRIMITIVES[s.fx]; if (!prim) continue;
      const params = {}, variance = {}; const sp = (s.params && typeof s.params === "object") ? s.params : {}, vr = (s.variance && typeof s.variance === "object") ? s.variance : {};
      for (const kn in prim.knobs) { const spec = prim.knobs[kn];
        if (spec.type === "number") { if (sp[kn] != null && Number.isFinite(+sp[kn])) params[kn] = _clamp(+sp[kn], spec.min != null ? spec.min : -1e9, spec.max != null ? spec.max : 1e9); if (vr[kn] != null && Number.isFinite(+vr[kn])) variance[kn] = Math.abs(+vr[kn]); }
        else if (spec.type === "color") { if (_col(sp[kn], null)) params[kn] = sp[kn]; }
        else if (spec.type === "enum") { if (spec.options && spec.options.indexOf(sp[kn]) >= 0) params[kn] = sp[kn]; }
        else if (spec.type === "text") { if (typeof sp[kn] === "string") params[kn] = sp[kn].slice(0, 120); } }
      const step = { fx: s.fx, params };
      if (Object.keys(variance).length) step.variance = variance;
      if (["world", "screen", "self", "camera", "device"].indexOf(s.target) >= 0) step.target = s.target;
      if (s.at && typeof s.at === "object" && ["event", "offset", "anchor"].indexOf(s.at.mode) >= 0) step.at = { mode: s.at.mode, x: _num(s.at.x, 0), y: _num(s.at.y, 0), z: _num(s.at.z, 0) };
      if (s.delay != null && Number.isFinite(+s.delay)) step.delay = _clamp(+s.delay, 0, 10);
      steps.push(step);
    }
    out.events[ev] = { enabled: src.enabled !== false, cooldown: (src.cooldown != null && Number.isFinite(+src.cooldown)) ? _clamp(+src.cooldown, 0, 10) : 0, steps };
  }
  return out;
}

// a starter profile (the first first-party "feel pack" seed — Brotato's named-preset idea): sensible defaults per event.
export function defaultProfile() {
  return sanitizeProfile({ v: 1, id: "default", name: "Default feel", events: {
    place: { steps: [{ fx: "pop", params: {} }, { fx: "squash", params: { sx: 1.2, sy: 0.82, ease: "outBack" } }] },
    hit: { steps: [{ fx: "flashTarget", params: {} }, { fx: "shake", params: { mag: 6, time: 0.04 } }, { fx: "burst", params: { n: 8, life: 0.3 } }] },
    kill: { cooldown: 0.05, steps: [{ fx: "hitstop", params: { mult: 0, secs: 0.04 } }, { fx: "flashTarget", params: {} }, { fx: "burst", params: { n: 22, speed: 10, color: "#ff6b4a" } }, { fx: "projectile", params: { shape: "box", speed: 6, life: 0.6, color: "#ff8a3a", gravity: -8, spin: 8 } }, { fx: "shake", params: { mag: 10, rot: 0.04 } }, { fx: "rumble", params: { mag: 0.4, secs: 0.12 } }] },
    waveStart: { steps: [{ fx: "shake", params: { mag: 5 } }, { fx: "vignette", params: { power: 0.4 } }] },
    pickup: { steps: [{ fx: "squash", params: { sx: 0.85, sy: 1.2 } }, { fx: "burst", params: { n: 6, color: "#ffe08a", speed: 5 } }] },
    alarm: { steps: [{ fx: "pulse", params: { hz: 4, min: 0.2, max: 1, color: "#ff3b30", secs: 2 } }, { fx: "distort", params: { amount: 0.5, secs: 0.4 } }] },
    doorBreach: { steps: [{ fx: "shake", params: { mag: 12, rot: 0.06 } }, { fx: "distort", params: { amount: 0.7, secs: 0.3 } }, { fx: "burst", params: { n: 16, color: "#cfd6e6" } }] },
  } });
}

// ── guarded self-test — `node vendor/juiceprofile.mjs` (MOCK backends record every call) ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("juiceprofile.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const mock = () => { const calls = []; const rec = (name) => (...a) => calls.push({ name, a }); return { calls, j2: { shake: rec("j2.shake"), hitstop: rec("j2.hitstop"), burst: rec("j2.burst"), damageNumber: rec("j2.number"), damage: rec("j2.vignette"), flashTarget: rec("j2.flash"), squash: rec("j2.squash"), emit: rec("j2.emit"), rumble: rec("j2.rumble") }, j3: { shake: rec("j3.shake"), burst: rec("j3.burst"), flashTarget: rec("j3.flash"), squash: rec("j3.squash"), emit: rec("j3.emit"), rumble: rec("j3.rumble") }, plan: { pop: rec("plan.pop") }, lights: { pulse: rec("lights.pulse") }, shapes: { fire: rec("shapes.fire") }, post: { trigger: rec("post.trigger") } }; };

  // play dispatches a profile's steps to the present backends.
  let M = mock(); let P = makeJuicePlayer({ profile: defaultProfile(), j2: M.j2, j3: M.j3, plan: M.plan, lights: M.lights, shapes: M.shapes, post: M.post, seed: 1 });
  ok(P.play("hit", { x: 2, y: 3, z: 0, id: "d1" }), "play(hit) returns true for a defined event");
  const names = M.calls.map((c) => c.name);
  ok(names.includes("j2.flash") && names.includes("j3.flash"), "flashTarget fans to BOTH 2D + 3D backends");
  ok(names.includes("j2.burst") && names.includes("j3.burst"), "burst fans to both, with the 3D z arg");
  const flash = M.calls.find((c) => c.name === "j2.flash"); ok(flash && flash.a[0] === "d1", "flashTarget gets the entity id from ctx");
  ok(P.play("nope", {}) === false, "unknown event → no-op false");
  // the extra-backend primitives dispatch to their backends.
  M = mock(); P = makeJuicePlayer({ profile: defaultProfile(), j2: M.j2, j3: M.j3, lights: M.lights, shapes: M.shapes, post: M.post, seed: 1 });
  P.play("kill", { x: 1, y: 1, z: 1, id: "z1" }); const kn = M.calls.map((c) => c.name);
  ok(kn.includes("shapes.fire"), "kill fans a projectile to the shapes backend");
  const proj = M.calls.find((c) => c.name === "shapes.fire"); ok(proj && proj.a[0].shape === "box" && proj.a[0].x === 1 && proj.a[0].z === 1, "projectile carries the shape + the event anchor");
  P.play("alarm", { id: "a1" }); const an = M.calls.map((c) => c.name);
  ok(an.includes("lights.pulse"), "alarm fans a pulse to the lights backend");
  const pul = M.calls.find((c) => c.name === "lights.pulse"); ok(pul && pul.a[0] === "a1" && pul.a[1].hz === 4, "pulse gets the entity id + knobs");
  ok(an.includes("post.trigger"), "alarm fans a distort to the post backend");
  // a backend absent ⇒ its primitive is a silent no-op (fail-open), the rest still fire.
  const M2 = mock(); const P2 = makeJuicePlayer({ profile: defaultProfile(), j2: M2.j2, seed: 1 }); P2.play("kill", { id: "z" });
  ok(M2.calls.some((c) => c.name === "j2.burst") && !M2.calls.some((c) => c.name === "shapes.fire"), "a missing backend (shapes) → its step no-ops, others still fire");

  // DELAY schedules onto tick(); not fired until due.
  M = mock(); P = makeJuicePlayer({ profile: { v: 1, events: { kill: { steps: [{ fx: "shake", params: { mag: 8 }, delay: 0.2 }] } } }, j2: M.j2, seed: 2 });
  P.play("kill", {}); ok(M.calls.length === 0, "a delayed step does NOT fire immediately");
  P.tick(0.1); ok(M.calls.length === 0, "still pending before the delay elapses");
  P.tick(0.15); ok(M.calls.some((c) => c.name === "j2.shake"), "the delayed step fires after its delay via tick()");

  // COOLDOWN debounces a storm.
  M = mock(); P = makeJuicePlayer({ profile: { v: 1, events: { kill: { cooldown: 0.1, steps: [{ fx: "burst", params: {} }] } } }, j2: M.j2, seed: 3 });
  ok(P.play("kill", {}) === true && P.play("kill", {}) === false, "cooldown blocks a second fire within the window");
  P.tick(0.11); ok(P.play("kill", {}) === true, "cooldown clears after the window");

  // VARIANCE is seeded-deterministic; two players same seed → identical param draw.
  const prof = { v: 1, events: { hit: { steps: [{ fx: "burst", params: { n: 10 }, variance: { n: 4 } }] } } };
  const Ma = mock(), Mb = mock(); const Pa = makeJuicePlayer({ profile: prof, j2: Ma.j2, seed: 9 }), Pb = makeJuicePlayer({ profile: prof, j2: Mb.j2, seed: 9 });
  Pa.play("hit", {}); Pb.play("hit", {}); const na = Ma.calls[0].a[2].n, nb = Mb.calls[0].a[2].n;
  ok(na === nb && na >= 6 && na <= 14, "variance is seeded-deterministic + within range");

  // SANITIZE: drops a smuggled function, an unknown event, an unknown primitive, and an unknown knob; clamps numbers.
  const dirty = { id: "x", name: "y", evil: () => 1, events: { hit: { steps: [{ fx: "burst", params: { n: 9999, bad: () => 1, color: "#00ff00" }, evilField: () => 1 }, { fx: "notAPrimitive", params: {} }] }, notAnEvent: { steps: [{ fx: "burst" }] } } };
  const clean = sanitizeProfile(dirty);
  ok(clean && !("evil" in clean) && !clean.events.notAnEvent, "sanitize drops top-level functions + unknown events");
  ok(clean.events.hit.steps.length === 1 && clean.events.hit.steps[0].fx === "burst", "sanitize drops the unknown-primitive step");
  const st = clean.events.hit.steps[0]; ok(!("bad" in st.params) && !("evilField" in st) && st.params.color === "#00ff00", "sanitize keeps only whitelisted typed knobs; no smuggled fns");
  ok(st.params.n === JUICE_PRIMITIVES.burst.knobs.n.max, "sanitize clamps an out-of-range number knob to its max");
  ok(JSON.stringify(sanitizeProfile(JSON.parse(JSON.stringify(clean)))) === JSON.stringify(clean), "sanitize is idempotent (round-trips)");

  // off-by-default / fail-open: empty profile fires nothing; missing backends never throw.
  const Me = mock(); const Pe = makeJuicePlayer({ profile: {}, j2: Me.j2, seed: 1 }); Pe.play("kill", {}); ok(Me.calls.length === 0, "an empty profile fires nothing (off-by-default)");
  let threw = false; try { const Pn = makeJuicePlayer({ profile: defaultProfile() }); Pn.play("kill", { x: 1, y: 1 }); Pn.tick(0.3); Pn.play("hit", null); Pn.load(null); sanitizeProfile(null); sanitizeProfile(42); } catch (_e) { threw = true; }
  ok(!threw, "no backends / junk ctx / junk profile never throw (fail-open)");
  // registry integrity: every primitive has knobs + an apply; every default-profile step names a real primitive.
  ok(JUICE_PRIMITIVE_NAMES.every((n) => JUICE_PRIMITIVES[n].knobs && typeof JUICE_PRIMITIVES[n].apply === "function"), "every primitive has knobs + apply");

  if (fails) { console.log("juiceprofile.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("juiceprofile.mjs self-test PASSED — event→Step data model + " + JUICE_PRIMITIVE_NAMES.length + "-primitive registry (palette/sanitizer/dispatch); one profile fans to j2/j3/plan, delay schedules via tick, cooldown debounces, variance seeded-deterministic, sanitize drops all non-whitelisted data (no-code), off-by-default + fail-open.");
}
