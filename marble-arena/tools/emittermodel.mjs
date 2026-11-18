// marble-arena/tools/emittermodel.mjs — the DOMAIN CORE for the particle-emitter authoring tool (propstudio3d.html). Pure,
// self-tested, out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI
// (a rotate-45 of propmodel's prop editor + lightmodel's inspector onto the PARTICLE-EMITTER domain) plugs INTO this: it knows
// how to place + aim decorative emitters on the table, this knows nothing about the UI. The only thing that crosses into the
// game is the EXPORTED cfg.emitters array, pasted by hand.
//
// It does NOT import engine/emitters.mjs — it MIRRORS that module's spec shape only (so the editor stays a pure core and can't
// drag the runtime particle system into a dev harness). The frozen emitter spec (one cfg.emitters entry, all plain numbers / a
// hex-int color):
//   { id, x, y, kind:'fountain'|'spark'|'smoke'|'jet', rate, speed, spread, tilt, aim, life, size, color, gravity }
// where x,y = sim-plane position (same plane propmodel edits); up = 3D +Y; spread = cone half-angle (rad) about the aim axis;
// tilt = lean (rad) from vertical toward azimuth `aim` (rad) in the X(=sim x)/Z(=sim y) plane; gravity pulls -Y.

import { buildArena } from "../engine/geometry.mjs";

// ── emitter presets (data-driven, so the palette is just a render of this). Each is a PARTIAL spec of tuned params for one
//    kind — makeEmitter merges it over sane defaults. `label` drives the palette button; `color` is a hex int (not rounded on
//    export). These are the four decorative families the runtime emitters.mjs knows. ──
export const EMITTER_KINDS = {
  fountain: { label: "Fountain", color: 0x4fc3f7, rate: 40, speed: 6,  spread: 0.5,  tilt: 0,   life: 1.2, size: 0.18, gravity: 9 },
  spark:    { label: "Sparks",   color: 0xff8a2b, rate: 80, speed: 12, spread: 1.2,  tilt: 0,   life: 0.6, size: 0.1,  gravity: 14 },
  smoke:    { label: "Smoke",    color: 0x8da0c0, rate: 18, speed: 2.5, spread: 0.35, tilt: 0,   life: 3,   size: 0.4,  gravity: -1 },
  jet:      { label: "Jet",      color: 0xb14cff, rate: 60, speed: 16, spread: 0.12, tilt: 0.5, life: 1,   size: 0.14, gravity: 6 },
};
export const EMITTER_ORDER = ["fountain", "spark", "smoke", "jet"];

// ── inspector schema (data-driven, so the inspector panel is just a render of this — like lightmodel's LIGHT_CONTROLS). Each
//    entry is a spec key + a slider range, OR a {kind:'color'} hex swatch. Ranges match emitters.mjs's usable envelope. ──
export const EMITTER_PARAMS = [
  { k: "rate",    label: "rate",    min: 0,     max: 200,  step: 1 },
  { k: "speed",   label: "speed",   min: 0,     max: 30,   step: 0.5 },
  { k: "spread",  label: "spread",  min: 0,     max: 3.14, step: 0.05 },
  { k: "tilt",    label: "tilt",    min: -1.57, max: 1.57, step: 0.05 },
  { k: "aim",     label: "aim",     min: 0,     max: 6.28, step: 0.05 },
  { k: "life",    label: "life",    min: 0.1,   max: 6,    step: 0.1 },
  { k: "size",    label: "size",    min: 0.02,  max: 1.5,  step: 0.02 },
  { k: "gravity", label: "gravity", min: -5,    max: 40,   step: 1 },
  { k: "color",   label: "color",   kind: "color" },
];

// ── sane defaults every emitter carries (the preset is merged OVER this, so an incomplete preset still yields a full spec).
//    aim 0 unless the preset overrides it (fountain/spark/smoke lean straight up; jet leans but still aims along +x by default). ──
const EMITTER_DEFAULTS = { rate: 20, speed: 6, spread: 0.5, tilt: 0, aim: 0, life: 1.5, size: 0.2, color: 0xffffff, gravity: 9 };

// monotonic id seed (deterministic: no Math.random — ids are stable within a run so re-exporting is byte-stable).
let _seq = 0;

// ── make a fresh emitter of `kind` at sim (x,y): the kind preset merged over the defaults, with a unique string id. Unknown
//    kind falls OPEN to 'fountain' (never null — the palette can't produce a bad kind, but a stale paste might). ──
export function makeEmitter(kind, x, y) {
  const k = EMITTER_KINDS[kind] ? kind : "fountain";               // fail-open: unknown/missing kind → fountain
  const preset = EMITTER_KINDS[k];
  const e = Object.assign({}, EMITTER_DEFAULTS, preset);           // defaults first, preset wins where it specifies
  delete e.label;                                                  // label is palette-only metadata, not part of the spec
  e.id = "em" + (++_seq);                                          // unique string id (deterministic monotonic seed)
  e.kind = k;
  e.x = Number.isFinite(x) ? x : 0;                                // finite-guard (not just typeof) so a NaN/Infinity coord can't leak into the spec/export
  e.y = Number.isFinite(y) ? y : 0;
  if (e.aim === undefined) e.aim = 0;                              // aim 0 if a preset somehow omitted it
  return e;
}

// ── aim direction — a UNIT 3D vector the emitter points, for the aim gizmo. Start at up = (0,1,0), lean by `tilt` toward
//    azimuth `aim` in the X/Z plane: dir = normalize( (sin(tilt)·cos(aim), cos(tilt), sin(tilt)·sin(aim)) ). (The vector is
//    already unit for any finite tilt/aim; we normalize anyway so junk inputs can't leak a non-unit result.) Fail-open to
//    straight up (0,1,0) on a null/junk emitter. ──
export function aimVector(emitter) {
  const tilt = emitter && Number.isFinite(emitter.tilt) ? emitter.tilt : 0;   // finite-guard: a NaN tilt must not leak a (NaN,NaN,NaN) aim vector
  const aim = emitter && Number.isFinite(emitter.aim) ? emitter.aim : 0;
  const st = Math.sin(tilt);
  let x = st * Math.cos(aim), y = Math.cos(tilt), z = st * Math.sin(aim);
  const L = Math.hypot(x, y, z) || 1;                              // guard a zero-length (can't happen for finite input, but safe)
  return { x: x / L, y: y / L, z: z / L };
}

// ── interior distance of a point from the arena (min over edges of how far INSIDE the point is; negative = outside). Copied
//    EXACTLY from propmodel.mjs's interiorDist so the editor's bounds test is the same one the prop editor uses. ──
function interiorDist(arena, x, y) {
  let m = Infinity;
  for (const e of arena.edges) { const d = -(e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y)); if (d < m) m = d; }
  return m;
}

// ── LIVE validation — one flag record per emitter: { inBounds, ok }. An emitter is a decorative point source, so the only
//    gate is that its (x,y) sits STRICTLY inside the arena (interiorDist > 0); ok === inBounds. Fail-open: null list → []. ──
export function validate(emitters, arena) {
  const list = Array.isArray(emitters) ? emitters : [];
  if (!arena || !Array.isArray(arena.edges)) return list.map(() => ({ inBounds: false, ok: false }));
  return list.map((e) => {
    const x = e && typeof e.x === "number" ? e.x : 0, y = e && typeof e.y === "number" ? e.y : 0;
    const inBounds = interiorDist(arena, x, y) > 0;                // strictly inside every wall
    return { inBounds, ok: inBounds };
  });
}

// ── export: a clean, paste-ready cfg.emitters array literal (coords/params rounded to 3dp, color kept as a hex INT) + the raw
//    array. Mirrors propmodel's exportObstacles text idiom (unquoted keys). Fail-open: null → an empty array + "[]". ──
export function exportEmitters(emitters) {
  const dp = 3;
  const r = (n) => (typeof n === "number" ? +n.toFixed(dp) : n);
  const clean = (Array.isArray(emitters) ? emitters : []).map((e) => ({
    id: e.id, x: r(e.x), y: r(e.y), kind: e.kind,
    rate: r(e.rate), speed: r(e.speed), spread: r(e.spread), tilt: r(e.tilt), aim: r(e.aim),
    life: r(e.life), size: r(e.size), color: e.color, gravity: r(e.gravity),   // color stays an int (not rounded)
  }));
  // JSON can't carry a hex int literally, so stringify then rewrite color:<dec> back to color: 0x<hex> and unquote keys.
  const line = (e) => "  " + JSON.stringify(e)
    .replace(/"([a-zA-Z_]\w*)":/g, "$1: ").replace(/,/g, ", ")
    .replace(/color:\s*(\d+)/, (_m, d) => "color: 0x" + Number(d).toString(16));
  return { array: clean, text: "[\n" + clean.map(line).join(",\n") + "\n]" };
}

// ── guarded self-test — `node tools/emittermodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/emittermodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const arena = buildArena({ N: 2, radius: 11 });

  // makeEmitter: a jet carries the jet preset's tuned params at the requested position with a string id
  const jet = makeEmitter("jet", 1, -2);
  ok(jet.kind === "jet", "makeEmitter('jet') has kind 'jet'");
  ok(jet.rate === EMITTER_KINDS.jet.rate && jet.speed === EMITTER_KINDS.jet.speed && jet.tilt === EMITTER_KINDS.jet.tilt, "jet carries the jet preset's rate/speed/tilt");
  ok(jet.x === 1 && jet.y === -2, "makeEmitter places the emitter at (x,y)");
  ok(typeof jet.id === "string" && jet.id.length > 0, "makeEmitter stamps a string id");
  // unknown kind falls open to fountain
  ok(makeEmitter("nope", 0, 0).kind === "fountain", "unknown kind → falls open to 'fountain'");

  // aimVector: tilt 0 points straight up and is unit length; a 90° tilt toward aim 0 points +x
  const up = aimVector({ tilt: 0 });
  ok(Math.abs(up.x) < 1e-9 && Math.abs(up.y - 1) < 1e-9 && Math.abs(up.z) < 1e-9, "aimVector(tilt:0) ≈ (0,1,0) straight up");
  ok(Math.abs(Math.hypot(up.x, up.y, up.z) - 1) < 1e-9, "aimVector is unit length");
  const lean = aimVector({ tilt: 1.5707963, aim: 0 });
  ok(lean.x > 0.9 && Math.abs(lean.y) < 1e-3, "aimVector(tilt:≈π/2, aim:0) leans toward +x (x>0.9, y≈0)");

  // EMITTER_PARAMS schema covers every tunable key
  const pk = EMITTER_PARAMS.map((p) => p.k);
  for (const want of ["rate", "speed", "spread", "tilt", "aim", "life", "size", "gravity", "color"]) ok(pk.includes(want), "EMITTER_PARAMS covers '" + want + "'");

  // validate: an emitter far outside the top wall flags out-of-bounds; one well inside passes
  const outside = validate([makeEmitter("fountain", 0, 50)], arena);
  ok(!outside[0].inBounds && !outside[0].ok, "validate flags an emitter at (0,50) as out-of-bounds");
  const inside = validate([makeEmitter("fountain", 0, -2)], arena);
  ok(inside[0].inBounds && inside[0].ok, "validate passes an emitter at (0,-2) (inside the bay)");

  // export: paste-ready text, starts with '[', keeps color as an int (0x hex literal, NOT a rounded decimal)
  const ex = exportEmitters([makeEmitter("jet", 1.23456, -2.6789)]);
  ok(Array.isArray(ex.array) && ex.array[0].x === 1.235 && ex.text.startsWith("["), "export: rounded coords, paste-ready array + text");
  ok(ex.array[0].color === EMITTER_KINDS.jet.color && /color: 0x[0-9a-f]+/.test(ex.text), "export: color kept as a hex int (not rounded)");

  // FAIL-OPEN: every entry survives null inputs without throwing
  let threw = false;
  try { makeEmitter(null); aimVector(null); validate(null, arena); exportEmitters(null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null inputs never throw");

  // REGRESSION (factory-debug): the finite-guards — a NaN/Infinity coord or tilt/aim must not leak a non-finite value.
  const fe = makeEmitter("jet", NaN, Infinity);
  ok(fe.x === 0 && fe.y === 0, "makeEmitter finite-guards a NaN/Infinity coord → (0,0) (was admitted by a bare typeof check)");
  const av = aimVector({ tilt: NaN, aim: NaN });
  ok(Number.isFinite(av.x) && Number.isFinite(av.y) && Number.isFinite(av.z), "aimVector(NaN tilt/aim) stays finite (was (NaN,NaN,NaN))");

  if (fails) { console.log("emittermodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("emittermodel.mjs self-test PASSED — emitter presets (4 kinds), EMITTER_PARAMS inspector schema, makeEmitter factory (fail-open to fountain), aimVector unit aim gizmo, in-bounds validation (mirrors propmodel interiorDist), paste-ready export (color kept as hex int); fail-open.");
}
