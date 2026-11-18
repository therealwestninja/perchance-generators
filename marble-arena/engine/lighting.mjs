// marble-arena/engine/lighting.mjs — the "light rig": every lighting constant src/render.mjs used to hardcode, centralized
// into ONE resolvable rig so an editor can override it via cfg.lighting. Pure, no THREE/DOM/RNG, node-testable.
//
// Rotate-45: the renderer stays the consumer of plain numbers (hex ints, world units, fractions) — this module just decides
// WHICH numbers. defaultRig reproduces today's constants EXACTLY (so with no override the render is byte-identical), and
// resolveRig deep-merges a PARTIAL cfg.lighting over the defaults, clamping each override to a sane range and failing OPEN
// to the default on any junk. Positions / fog are ABSOLUTE world units (already ×R); the "Frac" spot fields are fractions of
// R that the renderer multiplies (it owns R at draw time, so a saved rig stays R-independent).

// The full rig for a given radius R and neon flag. Values copied verbatim from render.mjs (neon branch first, else = non-neon).
export function defaultRig({ R, neon }) {
  return {
    bg: neon ? 0x000000 : 0x0a0e18,                         // scene background + fog color
    fog: { near: neon ? R * 3.0 : R * 2.4, far: neon ? R * 6.8 : R * 5.2 },   // ABSOLUTE world units
    ambient: neon ? { color: 0x1a2744, intensity: 0.45 } : { color: 0x6677aa, intensity: 0.7 },
    key: { color: 0xffffff, intensity: neon ? 0.55 : 0.95, pos: [R * 0.6, R * 2.0, R * 0.8] },   // pos ABSOLUTE
    rim: { color: 0x88aaff, intensity: neon ? 0.3 : 0.4, pos: [-R, R, -R] },                      // pos ABSOLUTE
    grid: 0x3a6cff,                                         // neon grid color
    emMul: neon ? 2.1 : 1,                                  // emissive multiplier
    neonPalette: [0x3a6cff, 0xff3ea5, 0xb14cff, 0xff8a2b, 0x8bff3a],
    spots: { count: 4, ringFrac: 0.66, topYFrac: 2.6, angle: 0.085, intensity: 0.45, distFrac: 4.5, penumbra: 0.8, decay: 1.6, coneOpacity: 0.012, angleOffset: 0.5 },
    trim: { perSeg: 2, size: 0.42, chaseSpeed: 0.0011 },
    bloom: { strength: 1.05, radius: 0.6, threshold: 0.62 },
  };
}

// Clamp a single numeric OVERRIDE field: a NaN / non-number falls back to the default; otherwise clamp to [lo,hi] (and round
// when `int`). Defaults are always valid, so clamping is applied ONLY to override values — never to defaultRig's own numbers.
function clampNum(v, def, lo, hi, int) {
  if (typeof v !== "number" || !Number.isFinite(v)) return def;   // junk → fall open to the default
  let x = v < lo ? lo : (v > hi ? hi : v);
  return int ? Math.round(x) : x;
}

// A hex-int / passthrough override field: accept a finite number (a color or raw int), else keep the default.
function numOr(v, def) { return (typeof v === "number" && Number.isFinite(v)) ? v : def; }

// Merge an override color+intensity light block (ambient/key/rim) over its default, clamping intensity ≥ 0 and ≤ ~5.
function mergeLight(o, def, hasPos) {
  const src = (o && typeof o === "object") ? o : {};
  const out = { color: numOr(src.color, def.color), intensity: clampNum(src.intensity, def.intensity, 0, 5, false) };
  if (hasPos) {
    const p = Array.isArray(src.pos) && src.pos.length === 3 ? src.pos : def.pos;
    out.pos = [numOr(p[0], def.pos[0]), numOr(p[1], def.pos[1]), numOr(p[2], def.pos[2])];
  }
  return out;
}

// Deep-merge cfg.lighting (a PARTIAL override; may be undefined/null/non-object/junk) over defaultRig, clamp numeric fields to
// sane ranges, fail OPEN to defaults on any junk, and return a NEW plain object. Never mutates cfg. Siblings left untouched.
export function resolveRig(cfg, { R, neon }) {
  const d = defaultRig({ R, neon });
  const o = (cfg && typeof cfg === "object" && cfg.lighting && typeof cfg.lighting === "object") ? cfg.lighting : {};

  const fogO = (o.fog && typeof o.fog === "object") ? o.fog : {};
  const spO = (o.spots && typeof o.spots === "object") ? o.spots : {};
  const trO = (o.trim && typeof o.trim === "object") ? o.trim : {};
  const blO = (o.bloom && typeof o.bloom === "object") ? o.bloom : {};

  // neonPalette: accept a length-5 array of finite numbers (each color falls back per-slot), else keep the default.
  let palette = d.neonPalette;
  if (Array.isArray(o.neonPalette) && o.neonPalette.length === 5) {
    palette = d.neonPalette.map((def, i) => numOr(o.neonPalette[i], def));
  }

  return {
    bg: numOr(o.bg, d.bg),
    fog: { near: clampNum(fogO.near, d.fog.near, 0, 1e9, false), far: clampNum(fogO.far, d.fog.far, 0, 1e9, false) },
    ambient: mergeLight(o.ambient, d.ambient, false),
    key: mergeLight(o.key, d.key, true),
    rim: mergeLight(o.rim, d.rim, true),
    grid: numOr(o.grid, d.grid),
    emMul: clampNum(o.emMul, d.emMul, 0, 5, false),
    neonPalette: palette,
    spots: {
      count: clampNum(spO.count, d.spots.count, 0, 12, true),
      ringFrac: clampNum(spO.ringFrac, d.spots.ringFrac, 0, 6, false),
      topYFrac: clampNum(spO.topYFrac, d.spots.topYFrac, 0, 6, false),
      angle: clampNum(spO.angle, d.spots.angle, 0.02, 0.5, false),
      intensity: clampNum(spO.intensity, d.spots.intensity, 0, 5, false),
      distFrac: clampNum(spO.distFrac, d.spots.distFrac, 0, 6, false),
      penumbra: clampNum(spO.penumbra, d.spots.penumbra, 0, 1, false),
      decay: clampNum(spO.decay, d.spots.decay, 0, 5, false),
      coneOpacity: clampNum(spO.coneOpacity, d.spots.coneOpacity, 0, 1, false),
      angleOffset: clampNum(spO.angleOffset, d.spots.angleOffset, 0, 6, false),
    },
    trim: {
      perSeg: clampNum(trO.perSeg, d.trim.perSeg, 0, 12, true),
      size: clampNum(trO.size, d.trim.size, 0, 6, false),
      chaseSpeed: clampNum(trO.chaseSpeed, d.trim.chaseSpeed, 0, 1e9, false),
    },
    bloom: {
      strength: clampNum(blO.strength, d.bloom.strength, 0, 5, false),
      radius: clampNum(blO.radius, d.bloom.radius, 0, 5, false),
      threshold: clampNum(blO.threshold, d.bloom.threshold, 0, 1, false),
    },
  };
}

// ── guarded self-test — `node engine/lighting.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/lighting.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // defaultRig neon: EXACT today's constants
  const dn = defaultRig({ R: 11, neon: true });
  ok(dn.ambient.intensity === 0.45, "neon ambient intensity 0.45");
  ok(deepEq(dn.key.pos, [6.6, 22, 8.8]), "neon key.pos = [R*0.6, R*2.0, R*0.8] at R=11");
  ok(dn.rim.pos[0] === -11, "neon rim.pos[0] = -R");
  ok(dn.spots.count === 4, "spots.count 4");
  ok(dn.spots.angle === 0.085, "spots.angle 0.085");
  ok(dn.bloom.threshold === 0.62, "bloom.threshold 0.62");
  ok(dn.neonPalette[2] === 0xb14cff, "neonPalette[2] = 0xb14cff");
  ok(dn.bg === 0x000000, "neon bg 0x000000");
  ok(dn.fog.far === 11 * 6.8, "neon fog.far = R*6.8");

  // non-neon differs
  const dp = defaultRig({ R: 11, neon: false });
  ok(dp.ambient.intensity === 0.7, "non-neon ambient intensity 0.7");
  ok(dp.bg === 0x0a0e18, "non-neon bg 0x0a0e18");
  ok(dp.key.intensity === 0.95, "non-neon key intensity 0.95");

  // partial merge: an override sets the field but leaves siblings at the default
  const r1 = resolveRig({ lighting: { spots: { intensity: 0.9 } } }, { R: 11, neon: true });
  ok(r1.spots.intensity === 0.9, "override sets spots.intensity 0.9");
  ok(r1.spots.count === 4, "partial merge keeps spots.count 4 (sibling untouched)");
  ok(r1.ambient.intensity === 0.45, "partial merge keeps ambient.intensity 0.45 (unrelated block untouched)");

  // fail-open: null/junk cfg → the defaults verbatim
  ok(deepEq(resolveRig(null, { R: 11, neon: true }), dn), "resolveRig(null) deep-equals defaultRig (fail-open)");
  ok(deepEq(resolveRig("junk", { R: 11, neon: true }), dn), "resolveRig(non-object) fails open");
  ok(deepEq(resolveRig({ lighting: 42 }, { R: 11, neon: true }), dn), "resolveRig(junk lighting) fails open");

  // junk override fields clamp / fall back
  const r2 = resolveRig({ lighting: { spots: { intensity: -5, angle: NaN } } }, { R: 11, neon: true });
  ok(r2.spots.intensity >= 0, "negative intensity clamps to >= 0");
  ok(r2.spots.angle === 0.085, "NaN angle falls back to the default 0.085");

  // determinism + no mutation of the input cfg
  const cfg = { lighting: { bloom: { threshold: 0.3 } } };
  const a = resolveRig(cfg, { R: 11, neon: true }), b = resolveRig(cfg, { R: 11, neon: true });
  ok(deepEq(a, b), "resolveRig deterministic (two calls deep-equal)");
  ok(cfg.lighting.bloom.threshold === 0.3 && !("fog" in cfg.lighting), "resolveRig never mutates cfg");

  if (fails) { console.log("lighting.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("lighting.mjs self-test PASSED — default rig reproduces render.mjs constants, resolveRig partial-merges + clamps + fails open.");
}
