// marble-arena/tools/indicatormodel.mjs — the DOMAIN CORE for the on-table INDICATOR authoring tool (propstudio3d.html). Pure,
// self-tested, out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI
// (a rotate-45 of emittermodel's emitter editor + propmodel's inspector onto the HUD-INDICATOR domain) plugs INTO this: it knows
// how to place + aim stock-readout / chase-strip indicators on the table, this knows nothing about the UI. The only thing that
// crosses into the game is the EXPORTED cfg.indicators array, pasted by hand.
//
// It does NOT import engine/indicators.mjs — it MIRRORS that module's spec shape only (so the editor stays a pure core and can't
// drag the runtime indicator system into a dev harness). The frozen indicator spec (one cfg.indicators entry, plain numbers / a
// hex-int color):
//   { id, kind:'stock'|'chase', x, y, seat, max, aim, len, color, size, speed }
// where x,y = sim-plane position (same plane propmodel edits); aim = azimuth (rad) in the sim plane; a STOCK readout reads a
// seat's live marble count and lights `max` bar segments; a CHASE strip is `len` world-units long along `aim`, animating at
// `speed`.

import { buildArena } from "../engine/geometry.mjs";

// ── indicator presets (data-driven, so the palette is just a render of this). Each is a PARTIAL spec of tuned params for one
//    kind — makeIndicator merges it over sane defaults. `label` drives the palette button; `color` is a hex int (not rounded on
//    export). These are the two HUD families the runtime indicators.mjs knows. ──
export const INDICATOR_KINDS = {
  stock: { label: "Stock readout", color: 0x4fc3f7, max: 7, size: 0.3, seat: 0 },
  chase: { label: "Chase strip",   color: 0xff8a2b, len: 4, speed: 1.5, size: 0.2, aim: 0 },
};
export const INDICATOR_ORDER = ["stock", "chase"];

// ── inspector schema (data-driven, so the inspector panel is just a render of this — like emittermodel's EMITTER_PARAMS). Each
//    entry is a spec key + a slider range, OR a {kind:'color'} hex swatch. ──
export const INDICATOR_PARAMS = [
  { k: "seat",  label: "seat",     min: 0,    max: 7,    step: 1 },
  { k: "max",   label: "segments", min: 1,    max: 12,   step: 1 },
  { k: "aim",   label: "aim",      min: 0,    max: 6.28, step: 0.05 },
  { k: "len",   label: "length",   min: 0.5,  max: 10,   step: 0.25 },
  { k: "speed", label: "speed",    min: 0,    max: 6,    step: 0.25 },
  { k: "size",  label: "size",     min: 0.05, max: 1,    step: 0.05 },
  { k: "color", label: "color",    kind: "color" },
];

// ── sane defaults every indicator carries (the preset is merged OVER this, so an incomplete preset still yields a full spec). ──
const INDICATOR_DEFAULTS = { seat: 0, max: 7, aim: 0, len: 4, color: 0xffffff, size: 0.3, speed: 1.5 };

// monotonic id seed (deterministic: no Math.random — ids are stable within a run so re-exporting is byte-stable).
let _seq = 0;

// ── make a fresh indicator of `kind` at sim (x,y): the kind preset merged over the defaults, with a unique string id. Unknown
//    kind falls OPEN to 'stock' (never null — the palette can't produce a bad kind, but a stale paste might). ──
export function makeIndicator(kind, x, y) {
  const k = INDICATOR_KINDS[kind] ? kind : "stock";                // fail-open: unknown/missing kind → stock
  const preset = INDICATOR_KINDS[k];
  const ind = Object.assign({}, INDICATOR_DEFAULTS, preset);       // defaults first, preset wins where it specifies
  delete ind.label;                                                // label is palette-only metadata, not part of the spec
  ind.id = "ind" + (++_seq);                                       // unique string id (deterministic monotonic seed)
  ind.kind = k;
  ind.x = Number.isFinite(x) ? x : 0;                              // finite-guard (not just typeof) so a NaN/Infinity coord can't leak into the spec/export
  ind.y = Number.isFinite(y) ? y : 0;
  return ind;
}

// ── aim direction — a 2D sim-plane UNIT vector the chase strip points, for the aim gizmo: (cos(aim), sin(aim)). `z` here is the
//    sim-y component (the editor renders the sim plane as X/Z in 3D). Fail-open to (1,0) on a null/junk indicator. ──
export function aimVector(ind) {
  const aim = ind && Number.isFinite(ind.aim) ? ind.aim : 0;       // finite-guard: a NaN aim must not leak a (NaN,NaN) vector
  return { x: Math.cos(aim), z: Math.sin(aim) };
}

// ── interior distance of a point from the arena (min over edges of how far INSIDE the point is; negative = outside). Copied
//    EXACTLY from propmodel.mjs's interiorDist so the editor's bounds test is the same one the prop editor uses. ──
function interiorDist(arena, x, y) {
  let m = Infinity;
  for (const e of arena.edges) { const d = -(e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y)); if (d < m) m = d; }
  return m;
}

// ── LIVE validation — one flag record per indicator: { inBounds, ok }. An indicator is a HUD readout anchored on the table, so
//    the only gate is that its (x,y) sits STRICTLY inside the arena (interiorDist > 0); ok === inBounds. Fail-open: null → []. ──
export function validate(indicators, arena) {
  const list = Array.isArray(indicators) ? indicators : [];
  if (!arena || !Array.isArray(arena.edges)) return list.map(() => ({ inBounds: false, ok: false }));
  return list.map((ind) => {
    const x = ind && typeof ind.x === "number" ? ind.x : 0, y = ind && typeof ind.y === "number" ? ind.y : 0;
    const inBounds = interiorDist(arena, x, y) > 0;                // strictly inside every wall
    return { inBounds, ok: inBounds };
  });
}

// ── export: a clean, paste-ready cfg.indicators array literal (coords/params rounded to 3dp, color kept as a hex INT) + the raw
//    array. Mirrors emittermodel's exportEmitters text idiom (unquoted keys, color re-emitted as 0x hex). Fail-open: null → "[]". ──
export function exportIndicators(indicators) {
  const dp = 3;
  const r = (n) => (Number.isFinite(n) ? +n.toFixed(dp) : 0);        // finite-guard: NaN/Infinity/junk → 0 (never leak into .array)
  const clean = (Array.isArray(indicators) ? indicators : []).filter((ind) => ind && typeof ind === "object").map((ind) => ({
    id: typeof ind.id === "string" ? ind.id : "", kind: ind.kind === "chase" ? "chase" : "stock", x: r(ind.x), y: r(ind.y),
    seat: r(ind.seat), max: r(ind.max), aim: r(ind.aim), len: r(ind.len),
    color: Number.isFinite(ind.color) ? ind.color : 0, size: r(ind.size), speed: r(ind.speed),   // color stays an int (not rounded)
  }));
  // JSON can't carry a hex int literally, so stringify then rewrite color:<dec> back to color: 0x<hex> and unquote keys.
  const line = (ind) => "  " + JSON.stringify(ind)
    .replace(/"([a-zA-Z_]\w*)":/g, "$1: ").replace(/,/g, ", ")
    .replace(/color:\s*(\d+)/, (_m, d) => "color: 0x" + Number(d).toString(16));
  return { array: clean, text: "[\n" + clean.map(line).join(",\n") + "\n]" };
}

// ── guarded self-test — `node tools/indicatormodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/indicatormodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const arena = buildArena({ N: 2, radius: 11 });

  // makeIndicator: a chase carries the chase preset's tuned params at the requested position with a string id
  const chase = makeIndicator("chase", 1, -2);
  ok(chase.kind === "chase", "makeIndicator('chase') has kind 'chase'");
  ok(chase.len === INDICATOR_KINDS.chase.len && chase.speed === INDICATOR_KINDS.chase.speed, "chase carries the chase preset's len/speed");
  ok(chase.x === 1 && chase.y === -2, "makeIndicator places the indicator at (x,y)");
  ok(typeof chase.id === "string" && chase.id.length > 0, "makeIndicator stamps a string id");
  // unknown kind falls open to stock
  ok(makeIndicator("nope", 0, 0).kind === "stock", "unknown kind → falls open to 'stock'");

  // aimVector: aim 0 points +x and is unit length; aim π/2 points +z (sim-y)
  const a0 = aimVector({ aim: 0 });
  ok(Math.abs(a0.x - 1) < 1e-9 && Math.abs(a0.z) < 1e-9, "aimVector(aim:0) ≈ {x:1,z:0}");
  ok(Math.abs(Math.hypot(a0.x, a0.z) - 1) < 1e-9, "aimVector is unit length");
  const a90 = aimVector({ aim: Math.PI / 2 });
  ok(Math.abs(a90.x) < 1e-9 && Math.abs(a90.z - 1) < 1e-9, "aimVector(aim:π/2) ≈ {x:0,z:1}");

  // INDICATOR_PARAMS schema covers every tunable key
  const pk = INDICATOR_PARAMS.map((p) => p.k);
  for (const want of ["seat", "max", "aim", "len", "speed", "size", "color"]) ok(pk.includes(want), "INDICATOR_PARAMS covers '" + want + "'");

  // validate: an indicator far outside the top wall flags out-of-bounds; one well inside passes
  const outside = validate([makeIndicator("stock", 0, 50)], arena);
  ok(!outside[0].inBounds && !outside[0].ok, "validate flags an indicator at (0,50) as out-of-bounds");
  const inside = validate([makeIndicator("stock", 0, -2)], arena);
  ok(inside[0].inBounds && inside[0].ok, "validate passes an indicator at (0,-2) (inside the bay)");

  // export: paste-ready text, starts with '[', keeps color as an int (0x hex literal, NOT a rounded decimal)
  const ex = exportIndicators([makeIndicator("stock", 1.23456, -2.6789)]);
  ok(Array.isArray(ex.array) && ex.array[0].x === 1.235 && ex.text.startsWith("["), "export: rounded coords, paste-ready array + text");
  ok(ex.array[0].color === INDICATOR_KINDS.stock.color && /color: 0x[0-9a-f]+/.test(ex.text), "export: color kept as a hex int (not rounded)");

  // FAIL-OPEN: every entry survives null inputs without throwing
  let threw = false;
  try { makeIndicator(null); aimVector(null); validate(null, arena); exportIndicators(null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null inputs never throw");

  // REGRESSION: the finite-guards — a NaN/Infinity coord or aim must not leak a non-finite value.
  const fi = makeIndicator("chase", NaN, Infinity);
  ok(fi.x === 0 && fi.y === 0, "makeIndicator finite-guards a NaN/Infinity coord → (0,0)");
  const av = aimVector({ aim: NaN });
  ok(Number.isFinite(av.x) && Number.isFinite(av.z), "aimVector(NaN aim) stays finite (fail-open to {x:1,z:0})");

  // REGRESSION (factory-debug): exportIndicators must fail-open on a null/undefined ARRAY ELEMENT (not just the whole array) and
  // must never leak NaN/Infinity into .array (a non-finite field → 0), so .array and the JSON .text never disagree.
  let exThrew = false; let exArr = null;
  try { exArr = exportIndicators([null, undefined, { kind: "chase", seat: Infinity, aim: NaN, len: NaN, size: Infinity, x: NaN, color: NaN }]).array; } catch (_e) { exThrew = true; }
  ok(!exThrew, "exportIndicators fails open on a null/undefined array element (no throw)");
  ok(Array.isArray(exArr) && exArr.length === 1, "exportIndicators drops null/undefined elements (1 valid entry)");
  ok(exArr && Object.values(exArr[0]).every((v) => typeof v !== "number" || Number.isFinite(v)), "exportIndicators emits NO NaN/Infinity into .array (non-finite → 0)");

  if (fails) { console.log("indicatormodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("indicatormodel.mjs self-test PASSED — indicator presets (2 kinds: stock/chase), INDICATOR_PARAMS inspector schema, makeIndicator factory (fail-open to stock), aimVector sim-plane unit aim gizmo, in-bounds validation (mirrors propmodel interiorDist), paste-ready export (color kept as hex int); fail-open.");
}
