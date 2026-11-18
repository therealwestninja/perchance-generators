// marble-arena/tools/lightmodel.mjs — the DOMAIN CORE for the light-rig editor (propstudio3d.html). Pure, self-tested,
// out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI (a rotate-45
// of propmodel's prop editor onto the LIGHTING domain) plugs INTO this: it knows the light-rig contract, this knows nothing
// about the UI. The only thing that crosses into the game is the EXPORTED cfg.lighting override object, pasted by hand.
//
// It does NOT import engine/lighting.mjs — the editor owns the live rig object and passes it in, so this stays a pure core that
// speaks only the frozen RIG shape (all plain numbers / hex strings / arrays):
//   { bg, fog:{near,far}, ambient:{color,intensity}, key:{color,intensity,pos:[x,y,z]}, rim:{color,intensity,pos:[x,y,z]},
//     grid, emMul, neonPalette:[h,h,h,h,h],
//     spots:{ count, ringFrac, topYFrac, angle, intensity, distFrac, penumbra, decay, coneOpacity, angleOffset },
//     trim:{ perSeg, size, chaseSpeed }, bloom:{ strength, radius, threshold } }
//
// It mirrors render.mjs buildSpots EXACTLY for the 3D gizmo positions (so the editor's spot handles sit where the game renders
// them) and offers a minimal deep-diff export (only the leaves that moved off the base rig — the null control is an empty {}).

// ── inspector schema (data-driven, so the inspector panel is just a render of this). Each GROUP is one collapsible section;
//    each param is a dot-path into the rig + a slider range, OR a {kind:'color'} hex swatch. Ranges match render.mjs's usable
//    envelope (intensities 0..2, cone angles in radians, bloom 0..3). `path` is the single source of truth for get/set. ──
export const LIGHT_CONTROLS = [
  { id: "ambient", label: "Ambient", params: [
    { path: "ambient.intensity", label: "intensity", min: 0, max: 2, step: 0.01 },
    { path: "ambient.color", label: "color", kind: "color" },
  ] },
  { id: "key", label: "Key light", params: [
    { path: "key.intensity", label: "intensity", min: 0, max: 2, step: 0.01 },
    { path: "key.color", label: "color", kind: "color" },
  ] },
  { id: "rim", label: "Rim light", params: [
    { path: "rim.intensity", label: "intensity", min: 0, max: 2, step: 0.01 },
    { path: "rim.color", label: "color", kind: "color" },
  ] },
  { id: "spots", label: "Spotlights", params: [
    { path: "spots.count", label: "count", min: 0, max: 12, step: 1 },
    { path: "spots.intensity", label: "intensity", min: 0, max: 2, step: 0.01 },
    { path: "spots.angle", label: "cone angle", min: 0.02, max: 0.5, step: 0.005 },
    { path: "spots.penumbra", label: "penumbra", min: 0, max: 1, step: 0.01 },
    { path: "spots.coneOpacity", label: "cone opacity", min: 0, max: 0.1, step: 0.002 },
    { path: "spots.ringFrac", label: "ring frac", min: 0, max: 1.5, step: 0.01 },
    { path: "spots.topYFrac", label: "top-Y frac", min: 1, max: 5, step: 0.05 },
  ] },
  { id: "trim", label: "Trim lights", params: [
    { path: "trim.chaseSpeed", label: "chase speed", min: 0, max: 0.004, step: 0.0001 },
    { path: "trim.size", label: "size", min: 0.1, max: 1.5, step: 0.01 },
  ] },
  { id: "bloom", label: "Bloom", params: [
    { path: "bloom.strength", label: "strength", min: 0, max: 3, step: 0.01 },
    { path: "bloom.radius", label: "radius", min: 0, max: 2, step: 0.01 },
    { path: "bloom.threshold", label: "threshold", min: 0, max: 1, step: 0.01 },
  ] },
];

// ── dot-path read: walk the keys, bailing to undefined on any missing hop (fail-open — never throws on junk rig/path). ──
export function getPath(rig, path) {
  if (!rig || typeof rig !== "object" || typeof path !== "string" || !path) return undefined;
  let cur = rig;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

// ── dot-path write: return a rig with only the objects ALONG the path shallow-cloned (structural sharing elsewhere), the leaf
//    set to `value`. NEVER mutates the input. Fail-open: junk rig/path → the input is returned unchanged (a safe no-op). ──
export function setPath(rig, path, value) {
  if (!rig || typeof rig !== "object") return rig;
  if (typeof path !== "string" || !path) return rig;
  const keys = path.split(".");
  const root = Array.isArray(rig) ? rig.slice() : Object.assign({}, rig);   // clone the touched root
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], child = cur[k];
    if (child == null || typeof child !== "object") return rig;             // path doesn't exist in the rig → no-op (fail-open)
    const clone = Array.isArray(child) ? child.slice() : Object.assign({}, child);   // clone each nested object we descend into
    cur[k] = clone; cur = clone;
  }
  cur[keys[keys.length - 1]] = value;
  return root;
}

// ── 3D gizmo placement — mirrors render.mjs buildSpots EXACTLY so the editor's spot handles land where the game draws them:
//    for i in 0..count-1: a = (i/count)*2π + angleOffset; (cx,cz) = (cos a, sin a)·R·ringFrac; topY = R·topYFrac;
//    floorY = hAt(0) (the arena floor height under centre, 0 for a flat bay); the spot sits at (cx,topY,cz) aimed straight down
//    at (cx,floorY,cz), tinted by the neon palette. Fail-open to [] on a junk rig/opts. ──
export function spotGizmos(rig, opts) {
  const spots = rig && rig.spots;
  if (!spots || typeof spots !== "object") return [];
  const count = spots.count | 0;
  if (!(count > 0)) return [];
  const o = opts || {};
  const R = typeof o.R === "number" ? o.R : (typeof rig.radius === "number" ? rig.radius : 11);
  const floorY = typeof o.hAt === "function" ? o.hAt(0) : 0;
  const ringFrac = spots.ringFrac || 0, topYFrac = spots.topYFrac || 0, angleOffset = spots.angleOffset || 0;
  const palette = Array.isArray(rig.neonPalette) && rig.neonPalette.length ? rig.neonPalette : ["#ffffff"];
  const topY = R * topYFrac;
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * 2 * Math.PI + angleOffset;
    const cx = Math.cos(a) * R * ringFrac, cz = Math.sin(a) * R * ringFrac;
    out.push({ id: "spot" + i, index: i, pos: [cx, topY, cz], target: [cx, floorY, cz], color: palette[i % palette.length] });
  }
  return out;
}

// ── deep-diff two values (leaves compared with ===, arrays element-wise, objects recursively). Returns undefined when EQUAL,
//    else the minimal sub-tree of `cur` that differs from `base` (so an object contributes only the leaves that moved). ──
function diff(cur, base) {
  if (cur === base) return undefined;
  if (Array.isArray(cur) || Array.isArray(base)) {
    // arrays compared element-wise: any length/element mismatch → the whole (current) array is the override (atomic leaf).
    if (!Array.isArray(cur) || !Array.isArray(base) || cur.length !== base.length) return cur;
    for (let i = 0; i < cur.length; i++) if (diff(cur[i], base[i]) !== undefined) return cur.slice();
    return undefined;
  }
  if (cur && base && typeof cur === "object" && typeof base === "object") {
    const out = {}; let any = false;
    for (const k of Object.keys(cur)) { const d = diff(cur[k], base[k]); if (d !== undefined) { out[k] = d; any = true; } }
    return any ? out : undefined;
  }
  return cur;   // scalar / type mismatch → current value is the override
}

// ── export: the MINIMAL cfg.lighting override (only the leaves of `rig` that differ from `baseRig`) + a paste-ready JS literal
//    (unquoted keys, like propmodel's exportObstacles text). An unchanged rig → partial {} and text "{}" (THE null control). ──
export function exportLighting(rig, baseRig) {
  if (!rig || typeof rig !== "object") return { partial: {}, text: "{}" };
  const partial = diff(rig, baseRig && typeof baseRig === "object" ? baseRig : {}) || {};
  const text = JSON.stringify(partial, null, 2).replace(/"([a-zA-Z_]\w*)":/g, "$1:");
  return { partial, text };
}

// ── guarded self-test — `node tools/lightmodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/lightmodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // a representative rig literal (values matching the frozen shape — a plausible neon night-bay rig)
  const rig = {
    bg: "#05060a", fog: { near: 20, far: 80 }, ambient: { color: "#223049", intensity: 0.55 },
    key: { color: "#ffffff", intensity: 1.1, pos: [8, 14, 6] }, rim: { color: "#5fb0ff", intensity: 0.7, pos: [-7, 9, -5] },
    grid: "#13203a", emMul: 1.4, neonPalette: ["#ff2e97", "#2effd1", "#ffe14d", "#8a5bff", "#2e9bff"],
    spots: { count: 5, ringFrac: 0.85, topYFrac: 2.2, angle: 0.18, intensity: 1.0, distFrac: 2.5, penumbra: 0.4, decay: 1.5, coneOpacity: 0.03, angleOffset: 0.25 },
    trim: { perSeg: 6, size: 0.6, chaseSpeed: 0.0015 }, bloom: { strength: 1.2, radius: 0.6, threshold: 0.2 },
  };

  // SCHEMA: every required group present, and every param.path resolves on the sample rig (schema ↔ contract in sync)
  const gids = LIGHT_CONTROLS.map((g) => g.id);
  for (const want of ["ambient", "key", "rim", "spots", "trim", "bloom"]) ok(gids.includes(want), "LIGHT_CONTROLS has a '" + want + "' group");
  for (const g of LIGHT_CONTROLS) for (const p of g.params) ok(getPath(rig, p.path) !== undefined, "param path resolves: " + p.path);

  // GET: dot-path reads a leaf; a junk path is undefined (no throw)
  ok(getPath(rig, "spots.angle") === 0.18, "getPath reads spots.angle");
  ok(getPath(rig, "nope.x") === undefined, "getPath on a missing path → undefined (no throw)");

  // SET: returns a clone with the leaf changed, count preserved, and the ORIGINAL left untouched (immutability)
  const r2 = setPath(rig, "spots.intensity", 0.9);
  ok(r2.spots.intensity === 0.9, "setPath sets spots.intensity on the clone");
  ok(rig.spots.intensity === 1.0 && 0.9 !== rig.spots.intensity, "setPath does NOT mutate the original rig");
  ok(r2.spots.count === rig.spots.count, "setPath preserves sibling fields (spots.count)");
  ok(r2 !== rig && r2.spots !== rig.spots && r2.trim === rig.trim, "setPath clones only the touched path (structural sharing elsewhere)");

  // GIZMOS: one per spot, element 0 at radius ≈ R·ringFrac, tinted by neonPalette[0], aimed at the floor (hAt(0))
  const gz = spotGizmos(rig, { R: 11, hAt: () => 0 });
  ok(gz.length === rig.spots.count, "spotGizmos yields one gizmo per spot");
  ok(Math.abs(Math.hypot(gz[0].pos[0], gz[0].pos[2]) - 11 * rig.spots.ringFrac) < 1e-9, "gizmo 0 sits at radius R·ringFrac");
  ok(gz[0].color === rig.neonPalette[0] && gz[0].target[1] === 0, "gizmo 0 is palette[0]-tinted and aims at the floor");

  // EXPORT: the null control (rig vs itself) is an empty override; one moved leaf is the ONLY thing exported (minimal diff)
  const nul = exportLighting(rig, rig);
  ok(eq(nul.partial, {}), "NULL CONTROL: exportLighting(rig, rig).partial is {}");
  ok(nul.text === "{}" || nul.text === "{ }", "NULL CONTROL: its text is an empty literal");
  const ch = exportLighting(setPath(rig, "spots.intensity", 0.9), rig);
  ok(eq(ch.partial, { spots: { intensity: 0.9 } }), "exportLighting exports ONLY the moved leaf (minimal deep-diff)");

  // FAIL-OPEN: every entry survives null inputs without throwing
  let threw = false;
  try { getPath(null, "a"); setPath(null, "a", 1); spotGizmos(null, {}); exportLighting(null, null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null rig/path/base never throw");

  if (fails) { console.log("lightmodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("lightmodel.mjs self-test PASSED — inspector schema (6 groups, dot-path params), getPath/setPath (immutable clone-along-path), spotGizmos (mirrors render.mjs buildSpots), minimal deep-diff export (null control = {}); fail-open.");
}
