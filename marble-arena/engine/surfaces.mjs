// marble-arena/engine/surfaces.mjs — a PURE per-surface MATERIAL OVERRIDE resolver. src/render.mjs reads this so an editor can
// swap the material (and add a procedural "bump") on individual surfaces — the WALLS, the FLOOR, and the PROPS — WITHOUT changing
// today's look when no override is present. Pure, no THREE/DOM/RNG, node-testable. (build-perchance.mjs auto-bundles it.)
//
// Rotate-45: the renderer stays the consumer of plain fields — this module just decides WHICH material (if any) and HOW MUCH bump.
// The whole point of the OVERRIDE design is BYTE-IDENTITY: with no cfg.surfaces, every field is null/0 and render applies NOTHING
// (the existing wall/floor/prop materials stay EXACTLY as they are). resolveSurfaces deep-merges a PARTIAL cfg.surfaces over
// DEFAULT_SURFACES, validates each material name against skinmaterial's MATERIAL_NAMES (unknown/absent → null = no override),
// clamps bump to [0,1] (NaN/junk → 0), returns a NEW plain object, never mutates cfg, and FAILS OPEN to the defaults on junk.

import { MATERIAL_NAMES } from "./skinmaterial.mjs";

// a `null` material means "no override — keep render's CURRENT material for this surface"; bump 0 means "no procedural bump".
export const DEFAULT_SURFACES = {
  wall: { material: null, bump: 0 },
  floor: { material: null, bump: 0 },
  props: { material: null, bump: 0 },
};

const SURFACE_KEYS = ["wall", "floor", "props"];

// validate a material-name OVERRIDE: a string IN MATERIAL_NAMES passes through; anything else (unknown name, absent, junk) → null.
function materialOr(v) {
  return (typeof v === "string" && MATERIAL_NAMES.indexOf(v) >= 0) ? v : null;
}

// clamp a bump OVERRIDE to [0,1]: a finite number clamps; NaN / non-number → 0 (no bump).
function bump01(v) {
  const x = +v;
  return Number.isFinite(x) ? (x < 0 ? 0 : (x > 1 ? 1 : x)) : 0;
}

// resolve ONE raw surface entry over the DEFAULT_SURFACES default (always null/0), fail OPEN to the default on junk.
function resolveOne(raw) {
  const o = (raw && typeof raw === "object") ? raw : {};
  return { material: materialOr(o.material), bump: bump01(o.bump) };
}

// Deep-merge cfg.surfaces (a PARTIAL override; may be undefined/null/non-object/junk) over DEFAULT_SURFACES, validate materials,
// clamp bump, fail OPEN to the defaults on any junk, and return a NEW plain object. Never mutates cfg. Siblings left untouched.
export function resolveSurfaces(cfg) {
  const o = (cfg && typeof cfg === "object" && cfg.surfaces && typeof cfg.surfaces === "object") ? cfg.surfaces : {};
  const out = {};
  for (const k of SURFACE_KEYS) out[k] = resolveOne(o[k]);
  return out;
}

// true if ANY surface carries a real override (a non-null material OR bump > 0), so render can skip all override work when false.
export function hasOverride(surfaces) {
  if (!surfaces || typeof surfaces !== "object") return false;
  for (const k of SURFACE_KEYS) {
    const s = surfaces[k];
    if (s && typeof s === "object" && (s.material != null || (+s.bump > 0))) return true;
  }
  return false;
}

// ── guarded self-test — `node engine/surfaces.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/surfaces.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ★ NULL CONTROL (THE byte-identity gate): no cfg → a deep copy of DEFAULT_SURFACES (all null/0), and NO override.
  const none = resolveSurfaces(undefined);
  ok(deepEq(none, DEFAULT_SURFACES), "resolveSurfaces(undefined) deep-equals DEFAULT_SURFACES (all null/0)");
  ok(none.wall.material === null && none.wall.bump === 0 && none.floor.material === null && none.floor.bump === 0 && none.props.material === null && none.props.bump === 0, "every field null/0 (no override)");
  ok(hasOverride(none) === false, "NULL CONTROL: hasOverride(defaults) === false (render applies NOTHING → byte-identical)");
  ok(none !== DEFAULT_SURFACES && none.wall !== DEFAULT_SURFACES.wall, "returns a NEW object (not the shared default)");

  // a real override: valid material + bump on the wall; floor/props stay null/0 (siblings untouched); hasOverride true.
  const r = resolveSurfaces({ surfaces: { wall: { material: "steel", bump: 0.5 } } });
  ok(r.wall.material === "steel", "wall.material === 'steel'");
  ok(r.wall.bump === 0.5, "wall.bump === 0.5");
  ok(r.floor.material === null && r.floor.bump === 0 && r.props.material === null && r.props.bump === 0, "floor/props still null/0 (siblings untouched)");
  ok(hasOverride(r) === true, "hasOverride === true when a surface has a material");

  // an UNKNOWN material → null (no override); its bump still resolves.
  const unk = resolveSurfaces({ surfaces: { wall: { material: "nope" } } });
  ok(unk.wall.material === null, "unknown material 'nope' → null (no override)");
  ok(hasOverride(unk) === false, "unknown-material-only surface → hasOverride false");

  // bump clamp: 1e9 → 1, -5 → 0, NaN → 0.
  const b = resolveSurfaces({ surfaces: { wall: { bump: 1e9 }, floor: { bump: -5 }, props: { bump: NaN } } });
  ok(b.wall.bump === 1, "bump 1e9 clamps to 1");
  ok(b.floor.bump === 0, "bump -5 clamps to 0");
  ok(b.props.bump === 0, "bump NaN → 0");
  ok(hasOverride(b) === true, "a bump > 0 alone counts as an override");

  // fail-open: junk cfg / junk surfaces → the defaults verbatim.
  ok(deepEq(resolveSurfaces("junk"), DEFAULT_SURFACES), "resolveSurfaces('junk') fails open to defaults");
  ok(deepEq(resolveSurfaces({ surfaces: 42 }), DEFAULT_SURFACES), "resolveSurfaces({surfaces:42}) fails open to defaults");
  ok(deepEq(resolveSurfaces(null), DEFAULT_SURFACES), "resolveSurfaces(null) fails open to defaults");
  ok(hasOverride(resolveSurfaces("junk")) === false, "junk → no override");

  // every valid material name is accepted as a wall override.
  for (const n of MATERIAL_NAMES) ok(resolveSurfaces({ surfaces: { wall: { material: n } } }).wall.material === n, n + " accepted as a material override");

  // determinism: two resolves of the same cfg deep-equal.
  const cfg = { surfaces: { props: { material: "copper", bump: 0.3 } } };
  ok(deepEq(resolveSurfaces(cfg), resolveSurfaces(cfg)), "resolveSurfaces deterministic (two calls deep-equal)");

  // never mutates cfg.
  const snap = JSON.stringify(cfg);
  resolveSurfaces(cfg);
  ok(JSON.stringify(cfg) === snap, "resolveSurfaces never mutates cfg");

  // hasOverride fail-open on junk input.
  ok(hasOverride(undefined) === false && hasOverride(null) === false && hasOverride("junk") === false, "hasOverride fails open on junk");

  if (fails) { console.log("surfaces.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("surfaces.mjs self-test PASSED — per-surface material-override resolver: no cfg.surfaces → all null/0 (byte-identical null control, hasOverride false), valid material + clamped bump [0,1] override wall/floor/props, unknown material → null, fails open on junk, never mutates cfg, deterministic.");
}
