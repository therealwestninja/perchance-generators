// marble-arena/engine/indicators.mjs — placeable on-table INDICATOR elements: a per-seat STOCK readout (how many marbles a
// seat still owns, read from the live snapshot each frame) and a decorative animated CHASE light strip. Pure, no THREE/DOM/RNG,
// node-testable. src/render.mjs is the consumer (build-perchance.mjs auto-bundles it).
//
// Rotate-45: the sim snapshot stays untouched — indicators are RENDER-ONLY. A 'stock' indicator carries NO count of its own; it
// names a seat and a segment max, and the renderer reads snapshot.counts[seat] live each frame (so it tracks the real game with
// zero duplicated state). A 'chase' indicator is pure eye-candy — a strip of `len` world-units along azimuth `aim`, animated at
// `speed`. With no cfg.indicators resolveIndicators returns [] and the render is byte-identical. resolveIndicators deep-merges +
// clamps a partial cfg.indicators array over DEFAULT_INDICATOR and FAILS OPEN on junk (defaults in, never throws).
//
// Frame: x,y = sim-plane position (render maps sim x→local X, sim y→local Z). aim = azimuth in radians. color/size are visual.

// The baseline indicator: every field the renderer reads, at a sane stock-readout default.
export const DEFAULT_INDICATOR = { kind: "stock", x: 0, y: 0, seat: 0, max: 7, aim: 0, len: 3, color: 0x4fc3f7, size: 0.25, speed: 1 };

const KINDS = ["stock", "chase"];

// Clamp a single numeric OVERRIDE field: NaN / non-number falls back to the default; else clamp to [lo,hi] (round when `int`).
function clampNum(v, def, lo, hi, int) {
  if (typeof v !== "number" || !Number.isFinite(v)) return def;
  let x = v < lo ? lo : (v > hi ? hi : v);
  return int ? Math.round(x) : x;
}

// A finite passthrough (no range) field: accept any finite number, else the default. (aim: angle, wraps naturally downstream.)
function finiteOr(v, def) { return (typeof v === "number" && Number.isFinite(v)) ? v : def; }

// Deep-merge ONE raw indicator entry over DEFAULT_INDICATOR, clamp every field to a sane range, fail OPEN to the default on junk,
// and return a NEW plain object (never mutates the input). A non-object entry → a pure default (with its index id).
function clampIndicator(raw, index) {
  const o = (raw && typeof raw === "object") ? raw : {};
  const d = DEFAULT_INDICATOR;
  const kind = (typeof o.kind === "string" && KINDS.indexOf(o.kind) >= 0) ? o.kind : d.kind;
  const id = (typeof o.id === "string") ? o.id : String(index);
  return {
    id,
    kind,
    x: finiteOr(o.x, d.x),
    y: finiteOr(o.y, d.y),
    seat: clampNum(o.seat, d.seat, 0, 23, true),
    max: clampNum(o.max, d.max, 1, 24, true),
    aim: finiteOr(o.aim, d.aim),
    len: clampNum(o.len, d.len, 0.3, 12, false),
    color: finiteOr(o.color, d.color),
    size: clampNum(o.size, d.size, 0.05, 1, false),
    speed: clampNum(o.speed, d.speed, 0, 6, false),
  };
}

// Resolve cfg.indicators (undefined / null / non-array / junk → []) into a clamped array of indicator specs. Never mutates cfg.
export function resolveIndicators(cfg) {
  const arr = (cfg && typeof cfg === "object" && Array.isArray(cfg.indicators)) ? cfg.indicators : null;
  if (!arr) return [];
  return arr.map((e, i) => clampIndicator(e, i));
}

// ── guarded self-test — `node engine/indicators.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/indicators.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // resolveIndicators fail-open on junk → []
  ok(deepEq(resolveIndicators(undefined), []), "resolveIndicators(undefined) deep-equals []");
  ok(deepEq(resolveIndicators(null), []), "resolveIndicators(null) → []");
  ok(deepEq(resolveIndicators({ indicators: "x" }), []), "resolveIndicators(non-array indicators) → []");
  ok(deepEq(resolveIndicators({}), []), "resolveIndicators(no indicators key) → []");

  // two indicators: clamp extremes, preserve each kind, string id
  const r = resolveIndicators({ indicators: [{ kind: "stock", seat: -5, max: 1e9 }, { kind: "chase", len: 1e9, speed: -3 }] });
  ok(r.length === 2, "two-indicator cfg → length 2");
  ok(r[0].seat === 0, "seat -5 clamps to 0");
  ok(r[0].max === 24 && Number.isInteger(r[0].max), "max 1e9 clamps to 24 (integer)");
  ok(r[0].kind === "stock", "kind 'stock' preserved");
  ok(r[1].len === 12, "len 1e9 clamps to 12");
  ok(r[1].speed === 0, "speed -3 clamps to 0");
  ok(r[1].kind === "chase", "kind 'chase' preserved");
  ok(typeof r[0].id === "string" && typeof r[1].id === "string", "ids are strings (index-derived)");

  // bad kind falls back to stock
  const rk = resolveIndicators({ indicators: [{ kind: "nope" }] });
  ok(rk[0].kind === "stock", "unknown kind → 'stock'");

  // NaN / junk numeric fields fall back to defaults; aim finite passthrough
  const rn = resolveIndicators({ indicators: [{ seat: NaN, max: "big", len: Infinity, size: null, speed: {}, aim: 2.5, x: NaN, y: "nope", color: NaN }] });
  ok(rn[0].seat === DEFAULT_INDICATOR.seat, "NaN seat → default");
  ok(rn[0].max === DEFAULT_INDICATOR.max, "non-number max → default");
  ok(rn[0].len === DEFAULT_INDICATOR.len, "Infinity len → default");
  ok(rn[0].size === DEFAULT_INDICATOR.size, "null size → default");
  ok(rn[0].speed === DEFAULT_INDICATOR.speed, "object speed → default");
  ok(rn[0].aim === 2.5, "finite aim passes through");
  ok(rn[0].x === 0 && rn[0].y === 0, "junk x,y → 0");
  ok(rn[0].color === DEFAULT_INDICATOR.color, "NaN color → default");

  // never mutates cfg
  const cfg = { indicators: [{ kind: "chase", len: 10 }] };
  const snap = JSON.stringify(cfg);
  resolveIndicators(cfg);
  ok(JSON.stringify(cfg) === snap, "resolveIndicators never mutates cfg");

  // determinism: two calls deep-equal
  const a = resolveIndicators(cfg), b = resolveIndicators(cfg);
  ok(deepEq(a, b), "resolveIndicators deterministic (two calls deep-equal)");

  if (fails) { console.log("indicators.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("indicators.mjs self-test PASSED — resolveIndicators clamps+fails-open, deterministic, no mutation; stock reads live snapshot.counts, chase is decorative.");
}
