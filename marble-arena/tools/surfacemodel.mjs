// marble-arena/tools/surfacemodel.mjs — the DOMAIN CORE for the SURFACE/MATERIAL authoring panel of the 3D editor
// (propstudio3d.html). Pure, self-tested, out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never
// imports it). The editor UI (a rotate-45 of lightmodel's rig editor onto the MATERIAL domain) plugs INTO this: it knows the
// surface-authoring contract, this knows nothing about the UI. The only thing that crosses into the game is the EXPORTED cfg
// partial, pasted by hand.
//
// It does NOT import engine/surfaces.mjs — the editor owns no live surface object; this is a pure core that mirrors the SHAPE the
// game already reads (cfg.surfaces override + the four existing render cfg knobs). The one engine import is the preset catalogue
// engine/skinmaterial.mjs (MATERIAL_NAMES) — the single source of truth for the valid material list.
//
// The editor holds a STATE object (two layers, side by side — the 45° offset):
//   surfaces : the NEW per-surface override layer — { wall:{material,bump}, floor:{material,bump}, props:{material,bump} }
//              (material 'default' = null/no override; bump 0..1).
//   wallMaterial, goalieMaterial, goalieSkin, wallDent : the EXISTING render cfg knobs the game already reads (surfaced here so
//              one panel authors the whole surface story). wallMaterial is 'plain'|'copper' (null=plain is the game default).
//
// exportConfig() emits only the leaves that moved off the base — the null control (all-default) is an empty {} partial.

import { MATERIAL_NAMES } from "../engine/skinmaterial.mjs";

// ── the valid material dropdown: 'default' (null / no override) first, then every skinmaterial preset. Single source of truth. ──
export const MATERIAL_OPTIONS = ["default", ...MATERIAL_NAMES];

// ── authoring schema (data-driven, so the Surfaces panel is just a render of this). Each GROUP is one surface (or one existing
//    cfg knob cluster); each param is a key + a control kind. kind:'material' → a dropdown of MATERIAL_OPTIONS; 'wallmat' → the
//    ['plain','copper'] dropdown; 'bool' → a checkbox; a bump param carries a slider range. `k` is the path leaf within the group
//    (surfaces.<id>.<k> for wall/floor/props; a top-level state key for goalie/wallExtra — see pathFor). ──
export const SURFACE_CONTROLS = [
  { id: "wall", label: "Walls", params: [
    { k: "material", label: "material", kind: "material" },
    { k: "bump", label: "bump", min: 0, max: 1, step: 0.05 },
  ] },
  { id: "floor", label: "Floor", params: [
    { k: "material", label: "material", kind: "material" },
    { k: "bump", label: "bump", min: 0, max: 1, step: 0.05 },
  ] },
  { id: "props", label: "Props", params: [
    { k: "material", label: "material", kind: "material" },
    { k: "bump", label: "bump", min: 0, max: 1, step: 0.05 },
  ] },
  { id: "goalie", label: "Goalie", params: [
    { k: "goalieSkin", label: "scutoid skin", kind: "bool" },
    { k: "goalieMaterial", label: "material", kind: "material" },
  ] },
  { id: "wallExtra", label: "Wall (existing)", params: [
    { k: "wallMaterial", label: "wall material", kind: "wallmat", options: ["plain", "copper"] },
    { k: "wallDent", label: "dents", kind: "bool" },
  ] },
];

// the dot-path a given (group, param) addresses in the STATE. wall/floor/props live under `surfaces.<id>.<k>`; the goalie and
// wall-extra groups surface EXISTING top-level cfg knobs, so their params are top-level state keys. (Used by the self-test and
// available to the editor so it never hand-builds a path.)
export function pathFor(group, param) {
  const gid = group && group.id, k = param && param.k;
  if (!gid || !k) return undefined;
  return (gid === "wall" || gid === "floor" || gid === "props") ? "surfaces." + gid + "." + k : k;
}

// ── the pristine authoring state: every surface un-overridden ('default' material, 0 bump) + the existing cfg knobs at their game
//    defaults (wallMaterial 'plain', goalieMaterial 'default', goalieSkin/wallDent off). ──
export function defaultState() {
  return {
    surfaces: {
      wall: { material: "default", bump: 0 },
      floor: { material: "default", bump: 0 },
      props: { material: "default", bump: 0 },
    },
    wallMaterial: "plain",
    goalieMaterial: "default",
    goalieSkin: false,
    wallDent: false,
  };
}

// ── dot-path read: walk the keys, bailing to undefined on any missing hop (fail-open — never throws on junk state/path). ──
export function getPath(state, path) {
  if (!state || typeof state !== "object" || typeof path !== "string" || !path) return undefined;
  let cur = state;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

// ── dot-path write: return a state with only the objects ALONG the path shallow-cloned (structural sharing elsewhere), the leaf
//    set to `value`. NEVER mutates the input. Fail-open: junk state/path → the input is returned unchanged (a safe no-op). ──
export function setPath(state, path, value) {
  if (!state || typeof state !== "object") return state;
  if (typeof path !== "string" || !path) return state;
  const keys = path.split(".");
  const root = Array.isArray(state) ? state.slice() : Object.assign({}, state);   // clone the touched root
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], child = cur[k];
    if (child == null || typeof child !== "object") return state;                 // path doesn't exist in the state → no-op
    const clone = Array.isArray(child) ? child.slice() : Object.assign({}, child);   // clone each nested object we descend into
    cur[k] = clone; cur = clone;
  }
  cur[keys[keys.length - 1]] = value;
  return root;
}

// ── export: the MINIMAL cfg partial — only the surfaces/knobs that moved off the base. Mapping rules:
//    • cfg.surfaces includes a surface ONLY if its material !== 'default' OR bump > 0. material 'default' → null (no override);
//      a surface with just a bump still carries material:null so the game reads "bump this surface's existing material".
//    • wallMaterial included ONLY if 'copper' (null=plain is the game default — omit it otherwise).
//    • goalieMaterial included ONLY if != 'default'.
//    • goalieSkin / wallDent included ONLY if true (false is the default — omit).
//    An all-default state → partial {} (THE null control). `text` is a paste-ready JS literal (unquoted keys). Fail-open. ──
export function exportConfig(state) {
  const empty = { partial: {}, text: "{}" };
  if (!state || typeof state !== "object") return empty;
  const partial = {};

  const S = state.surfaces;
  if (S && typeof S === "object") {
    const surfaces = {};
    for (const id of ["wall", "floor", "props"]) {
      const s = S[id];
      if (!s || typeof s !== "object") continue;
      const mat = s.material;
      const bump = typeof s.bump === "number" && isFinite(s.bump) ? s.bump : 0;
      const hasMat = mat != null && mat !== "default";
      if (hasMat || bump > 0) {
        const entry = { material: hasMat ? mat : null };
        if (bump > 0) entry.bump = bump;
        surfaces[id] = entry;
      }
    }
    if (Object.keys(surfaces).length) partial.surfaces = surfaces;
  }

  if (state.wallMaterial === "copper") partial.wallMaterial = "copper";
  if (state.goalieMaterial != null && state.goalieMaterial !== "default") partial.goalieMaterial = state.goalieMaterial;
  if (state.goalieSkin === true) partial.goalieSkin = true;
  if (state.wallDent === true) partial.wallDent = true;

  const text = JSON.stringify(partial, null, 2).replace(/"([a-zA-Z_]\w*)":/g, "$1:");
  return { partial, text };
}

// ── guarded self-test — `node tools/surfacemodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/surfacemodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // MATERIAL_OPTIONS: 'default' sentinel first, then every skinmaterial preset name present.
  ok(MATERIAL_OPTIONS[0] === "default", "MATERIAL_OPTIONS[0] is the 'default' (null) sentinel");
  for (const n of MATERIAL_NAMES) ok(MATERIAL_OPTIONS.includes(n), "MATERIAL_OPTIONS includes skinmaterial preset: " + n);

  // SCHEMA: every required group present, and every param's path resolves on defaultState (schema ↔ state in sync).
  const gids = SURFACE_CONTROLS.map((g) => g.id);
  for (const want of ["wall", "floor", "props", "goalie", "wallExtra"]) ok(gids.includes(want), "SURFACE_CONTROLS has a '" + want + "' group");
  const st0 = defaultState();
  for (const g of SURFACE_CONTROLS) for (const p of g.params) ok(getPath(st0, pathFor(g, p)) !== undefined, "param path resolves: " + pathFor(g, p));

  // GET: dot-path reads a leaf; a junk path is undefined (no throw).
  ok(getPath(st0, "surfaces.wall.material") === "default", "getPath reads surfaces.wall.material");
  ok(getPath(st0, "nope.x") === undefined, "getPath on a missing path → undefined (no throw)");

  // SET: returns a clone with the leaf changed, siblings preserved, and the ORIGINAL left untouched (immutability).
  const st1 = setPath(st0, "surfaces.wall.material", "steel");
  ok(st1.surfaces.wall.material === "steel", "setPath sets surfaces.wall.material on the clone");
  ok(st0.surfaces.wall.material === "default", "setPath does NOT mutate the original state");
  ok(st1 !== st0 && st1.surfaces !== st0.surfaces && st1.surfaces.floor === st0.surfaces.floor, "setPath clones only the touched path (structural sharing elsewhere)");

  // EXPORT — NULL CONTROL: an all-default state is an empty partial / empty literal (the null control).
  const nul = exportConfig(defaultState());
  ok(eq(nul.partial, {}), "NULL CONTROL: exportConfig(defaultState()).partial is {}");
  ok(nul.text === "{}" || nul.text === "{ }", "NULL CONTROL: its text is an empty literal");

  // EXPORT: one surface material override → surfaces.wall only (NOT floor/props), material carried, no bump leaf.
  const ex1 = exportConfig(setPath(defaultState(), "surfaces.wall.material", "steel"));
  ok(eq(ex1.partial, { surfaces: { wall: { material: "steel" } } }), "export: a wall material override → surfaces:{wall:{material:'steel'}} and NOT floor/props");

  // EXPORT: bump-only on a 'default' surface → material:null + bump (the game bumps the existing material).
  const ex2 = exportConfig(setPath(defaultState(), "surfaces.floor.bump", 0.5));
  ok(eq(ex2.partial, { surfaces: { floor: { material: null, bump: 0.5 } } }), "export: bump-only surface → material:null + bump");

  // EXPORT: the existing knobs map correctly. wallMaterial 'copper' appears; 'plain' never does; goalie/wallDent only when true.
  const exC = exportConfig(setPath(defaultState(), "wallMaterial", "copper"));
  ok(exC.partial.wallMaterial === "copper", "export: wallMaterial 'copper' appears in the partial");
  ok(exportConfig(defaultState()).partial.wallMaterial === undefined, "export: wallMaterial 'plain' (the default) is omitted");
  let stK = defaultState();
  stK = setPath(stK, "goalieSkin", true); stK = setPath(stK, "goalieMaterial", "gold"); stK = setPath(stK, "wallDent", true);
  const exK = exportConfig(stK);
  ok(exK.partial.goalieSkin === true && exK.partial.goalieMaterial === "gold" && exK.partial.wallDent === true, "export: goalieSkin/goalieMaterial/wallDent carried when set");
  ok(exportConfig(defaultState()).partial.goalieSkin === undefined && exportConfig(defaultState()).partial.goalieMaterial === undefined, "export: false goalieSkin + 'default' goalieMaterial omitted");

  // a 'default' material choice NEVER appears anywhere in the export (the sentinel never leaks into cfg).
  ok(!/default/.test(exportConfig(stK).text) && !JSON.stringify(exportConfig(stK).partial).includes("default"), "a 'default' material choice never appears in the export");

  // text is paste-ready (unquoted keys) for a real override.
  ok(/surfaces:/.test(ex1.text) && /material:/.test(ex1.text) && !/"surfaces"/.test(ex1.text), "export text is a paste-ready literal (unquoted keys)");

  // FAIL-OPEN: every entry survives junk/null inputs without throwing.
  let threw = false;
  try { getPath(null, "a"); setPath(null, "a", 1); exportConfig(null); exportConfig(42); exportConfig({ surfaces: 7, goalieMaterial: null }); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null/junk inputs never throw");
  ok(eq(exportConfig(null).partial, {}) && exportConfig(null).text === "{}", "fail-open: junk state → empty partial");

  if (fails) { console.log("surfacemodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("surfacemodel.mjs self-test PASSED — MATERIAL_OPTIONS ('default' + skinmaterial presets), SURFACE_CONTROLS schema (wall/floor/props/goalie/wallExtra, every param path resolves on defaultState), getPath/setPath (immutable clone-along-path), exportConfig minimal cfg partial (null control = {}, 'default'→null/omit, wallMaterial only if copper, goalie/wallDent only if true); pure, deterministic, fail-open.");
}
