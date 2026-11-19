// marble-arena/tools/seammodel.mjs — the DOMAIN CORE for the wall-seam authoring editor (propstudio3d.html). Pure, self-tested,
// out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI (a rotate-45
// of lightmodel's light-rig editor onto the WALL-SEAM domain) plugs INTO this: it knows the seam contract, this knows nothing
// about the UI. The only thing that crosses into the game is the EXPORTED cfg.wallSeams partial, pasted by hand.
//
// It does NOT import engine/wallseams.mjs — the editor owns the live state and this stays a pure core that MIRRORS the frozen
// wallSeams shape (a global grow + a sparse per-edge map of { grow, shiftIn, lift }, all plain numbers / world units):
//   cfg.wallSeams = { grow, edges: { [i]: { grow, shiftIn, lift } } }
// Caller (render.mjs) combines global + per-edge per edge i as grow = global.grow + edge.grow, shiftIn/lift per-edge. This core
// holds the EDITOR STATE of the same shape and emits a MINIMAL partial (only the leaves that moved; the null control is {}).

import { blockLiteral } from "./editorcore.mjs";   // shared JSON→JS-literal emitter (unquoted keys)

// ── per-edge inspector schema (data-driven, so the per-edge inspector panel is just a render of this). Ranges mirror
//    engine/wallseams.mjs's clamp envelope exactly, so the editor offers exactly what the resolver accepts. ──
export const SEAM_PARAMS = [
  { k: "grow", label: "extend", min: -0.5, max: 1.5, step: 0.02 },
  { k: "shiftIn", label: "shift in", min: -0.5, max: 0.5, step: 0.02 },
  { k: "lift", label: "raise", min: -0.5, max: 1, step: 0.02 },
];

// ── the GLOBAL grow control (one slider that extends every wall end) — same envelope as the per-edge grow. ──
export const GLOBAL_PARAM = { k: "grow", label: "extend all", min: -0.5, max: 1.5, step: 0.02 };

// ── the editor's zero state: a global grow of 0 and NO per-edge overrides (the null control → an empty cfg.wallSeams). ──
export function defaultState() {
  return { grow: 0, edges: {} };
}

// ── resolve the per-edge seam for edge i: state.edges[i] merged over zeros. Fail-open to all-zero on junk state/i. ──
export function edgeSeam(state, i) {
  const base = { grow: 0, shiftIn: 0, lift: 0 };
  const edges = state && typeof state === "object" ? state.edges : null;
  const e = edges && typeof edges === "object" ? edges[i] : null;
  if (!e || typeof e !== "object") return base;
  for (const p of SEAM_PARAMS) if (typeof e[p.k] === "number" && Number.isFinite(e[p.k])) base[p.k] = e[p.k];
  return base;
}

// ── immutable per-edge set: return a clone with state.edges[i][k] = value, cloning ONLY along the touched path (the edges map
//    and the one edge entry). NEVER mutates the input. Fail-open: junk state → a fresh default; junk i/k → the input unchanged. ──
export function setEdge(state, i, k, value) {
  if (!state || typeof state !== "object") state = defaultState();
  if (!SEAM_PARAMS.some((p) => p.k === k)) return state;                      // unknown field → no-op (fail-open)
  if (i == null || (typeof i !== "number" && typeof i !== "string")) return state;
  const edges = Object.assign({}, (state.edges && typeof state.edges === "object") ? state.edges : {});
  edges[i] = Object.assign({}, edgeSeam(state, i), { [k]: value });          // merge over the resolved (zeroed) entry
  return Object.assign({}, state, { edges });
}

// ── immutable global set: return a clone with grow = value. NEVER mutates the input; fail-open to a fresh default on junk. ──
export function setGlobal(state, value) {
  if (!state || typeof state !== "object") state = defaultState();
  return Object.assign({}, state, { grow: value });
}

// ── one draggable handle per arena edge: the edge midpoint + its outward unit normal, so the editor can draw a seam handle
//    to drag along the wall. Reads arena.edges[i].mid / .outward (the geometry.mjs contract). Fail-open to [] on a junk arena. ──
export function seamHandles(arena) {
  const edges = arena && typeof arena === "object" ? arena.edges : null;
  if (!Array.isArray(edges)) return [];
  const out = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e || typeof e !== "object" || !e.mid || !e.outward) continue;
    out.push({ i, mid: { x: e.mid.x, y: e.mid.y }, outward: { x: e.outward.x, y: e.outward.y } });
  }
  return out;
}

// ── export: the MINIMAL cfg.wallSeams partial — `grow` only if != 0, and an `edges` object holding ONLY the edges with a
//    non-zero grow/shiftIn/lift (each as just its non-zero fields). An all-zero state → partial {} (THE null control) + text
//    "{}". Fail-open to the null export on junk. Text is a paste-ready JS literal (unquoted keys, like lightmodel's). ──
export function exportSeams(state) {
  const partial = {};
  if (state && typeof state === "object") {
    if (typeof state.grow === "number" && Number.isFinite(state.grow) && state.grow !== 0) partial.grow = state.grow;
    const edges = state.edges && typeof state.edges === "object" ? state.edges : {};
    const outEdges = {};
    let any = false;
    for (const key of Object.keys(edges)) {
      const seam = edgeSeam(state, key);
      const entry = {};
      let moved = false;
      for (const p of SEAM_PARAMS) if (seam[p.k] !== 0) { entry[p.k] = seam[p.k]; moved = true; }
      if (moved) { outEdges[key] = entry; any = true; }
    }
    if (any) partial.edges = outEdges;
  }
  const text = blockLiteral(partial);
  return { partial, text };
}

// ── guarded self-test — `node tools/seammodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/seammodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const { buildArena } = await import("../engine/geometry.mjs");

  // DEFAULT state: zero global grow, no per-edge overrides
  const d = defaultState();
  ok(d.grow === 0 && eq(d.edges, {}), "defaultState() → grow 0, edges {}");

  // SCHEMA: the per-edge inspector covers grow/shiftIn/lift; the global control is grow
  const ks = SEAM_PARAMS.map((p) => p.k);
  for (const want of ["grow", "shiftIn", "lift"]) ok(ks.includes(want), "SEAM_PARAMS has '" + want + "'");
  ok(GLOBAL_PARAM.k === "grow", "GLOBAL_PARAM is grow");

  // SET EDGE: immutable (original edges untouched), the leaf lands, siblings/other edges stay zero
  const s1 = setEdge(d, 2, "grow", 0.3);
  ok(eq(d.edges, {}), "setEdge does NOT mutate the original state (edges still {})");
  ok(edgeSeam(s1, 2).grow === 0.3, "setEdge: edge 2 grow is 0.3 on the clone");
  ok(edgeSeam(s1, 2).shiftIn === 0 && edgeSeam(s1, 2).lift === 0, "setEdge: untouched fields of edge 2 stay zero");
  const e0 = edgeSeam(s1, 0);
  ok(e0.grow === 0 && e0.shiftIn === 0 && e0.lift === 0, "setEdge: an untouched edge (0) is all-zero");

  // SET GLOBAL: immutable clone with grow set
  const s2 = setGlobal(s1, 0.1);
  ok(s2.grow === 0.1 && s1.grow === 0, "setGlobal: immutable clone with grow set (original unchanged)");

  // HANDLES: one per arena edge, each with a mid and an ~unit outward normal
  const arena = buildArena({ N: 4, radius: 11 });
  const h = seamHandles(arena);
  ok(h.length === 4, "seamHandles(N=4) → 4 handles");
  ok(h.every((x) => x.mid && typeof x.mid.x === "number" && typeof x.mid.y === "number"), "each handle carries a mid {x,y}");
  ok(h.every((x) => Math.abs(Math.hypot(x.outward.x, x.outward.y) - 1) < 1e-9), "each handle's outward is ~unit length");

  // EXPORT null control: an all-zero state is an empty override
  const nul = exportSeams(defaultState());
  ok(eq(nul.partial, {}), "NULL CONTROL: exportSeams(defaultState()).partial is {}");
  ok(nul.text === "{}" || nul.text === "{ }", "NULL CONTROL: its text is an empty literal");

  // EXPORT after edits: the moved global grow + ONLY the edited edge appear; untouched edges do NOT
  const edited = setGlobal(setEdge(defaultState(), 2, "grow", 0.3), 0.1);
  const ex = exportSeams(edited);
  ok(ex.partial.grow === 0.1, "export: global grow 0.1 present");
  ok(ex.partial.edges && eq(ex.partial.edges["2"], { grow: 0.3 }), "export: edge 2 present with ONLY its non-zero field");
  ok(!("0" in (ex.partial.edges || {})) && !("1" in (ex.partial.edges || {})), "export: untouched edges absent (minimal)");

  // FAIL-OPEN: null inputs never throw
  let threw = false;
  try { edgeSeam(null, 0); setEdge(null, 0, "grow", 1); setEdge(d, null, "nope", 1); seamHandles(null); exportSeams(null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null/junk inputs never throw");

  if (fails) { console.log("seammodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("seammodel.mjs self-test PASSED — global + per-edge seam schema, defaultState, immutable setEdge/setGlobal (clone-along-path), seamHandles (edge mid + outward normal), minimal cfg.wallSeams export (null control = {}); fail-open.");
}
