// marble-arena/tools/railmodel.mjs — the DOMAIN CORE for the rail-authoring editor (propstudio3d.html). Pure, self-tested,
// out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI (a rotate-45
// of propmodel's prop editor onto the pinball-RAIL domain) plugs INTO this: it knows how to PLACE and BEND wire rails on the
// arena, this knows nothing about the UI. The only thing that crosses into the game is the EXPORTED cfg.rails spec array,
// pasted by hand.
//
// It does NOT reimplement the bezier — it IMPORTS rescueRail from engine/railgen.mjs (the single source of the frozen spec), so
// the editor's derived spec is byte-identical to what the procedural generator would emit for the same handles.
//
// Two shapes live here (the rotate-45 — same substrate, offset):
//   AUTHORING object (what the editor EDITS, with the draggable bend): { id, kind:"rescue", from:{x,y}, to:{x,y}, bow, width,
//                                                                        speed, exitSpeed, samples }
//   consumed SPEC (what the GAME reads — frozen by engine/railgen.mjs:70): { id, path:[{x,y},…]≥2, width>0, speed>0,
//                                                                        exitSpeed>0, kind:"rescue" }
// The spec (with its flattened `path`) is DERIVED on demand from an authoring object via rescueRail — the editor never stores a
// path, only the handles, so a drag re-derives cleanly. `bow` is a SIGNED perpendicular fraction of the chord length (0 =
// straight; the chord midpoint is pushed by bow·chordLength along the chord's unit perpendicular).

import { rescueRail } from "../engine/railgen.mjs";
import { buildArena } from "../engine/geometry.mjs";   // (self-test only — in-bounds parity against a real arena)

// ── rail catalogue (data-driven, so the inspector panel is just a render of this). One kind today (rescue); `params[]` drives
//    the inspector sliders, each a key into the authoring object + a range. Ranges match railgen's usable envelope. ──
export const RAIL_KINDS = {
  rescue: { label: "Rescue rail", params: [
    { k: "width",     label: "width",   min: 0.4, max: 4,  step: 0.1  },
    { k: "speed",     label: "speed",   min: 4,   max: 60, step: 1    },
    { k: "exitSpeed", label: "exit",    min: 0,   max: 60, step: 1    },
    { k: "bow",       label: "bend",    min: -1.2, max: 1.2, step: 0.05 },
    { k: "samples",   label: "samples", min: 4,   max: 48, step: 1    },
  ] },
};

// ── finite-number + point guards (fail-open — mirrors railgen's _n/_pt idiom so junk never throws) ──
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _pt = (p, dx, dy) => ({ x: _n(p && p.x, dx), y: _n(p && p.y, dy) });

let _counter = 0;   // monotone id source so each fresh rail gets a unique string id ("rail0", "rail1", …)

// ── make a fresh authoring rail of `kind` from (from) to (to), with the catalogue defaults. Fail-open: junk from/to collapse to
//    {x:0,y:0} (via _pt), kind defaults to "rescue", and the id is a unique string. ──
export function makeRail(from, to, kind) {
  return {
    id: "rail" + (_counter++),
    kind: (kind && RAIL_KINDS[kind]) ? kind : "rescue",
    from: _pt(from, 0, 0),
    to: _pt(to, 0, 0),
    bow: 0.35, width: 1.4, speed: 22, exitSpeed: 16, samples: 16,
  };
}

// ── derive the consumed SPEC (path + fields) from an authoring object — just hand the authoring fields to rescueRail, which
//    owns the bezier + the frozen shape. Fail-open: junk authoring → rescueRail's own safe straight 2-point spec (it guards
//    everything), so this never throws. ──
export function toSpec(authoring) {
  const a = (authoring && typeof authoring === "object") ? authoring : {};
  return rescueRail({
    from: a.from, to: a.to, bow: a.bow, width: a.width,
    speed: a.speed, exitSpeed: a.exitSpeed, id: a.id, samples: a.samples,
  });
}

// ── handle positions (sim-plane) for the editor's drag gizmos: the two endpoints + the BEND handle. The bend handle is the
//    chord MIDPOINT pushed PERPENDICULAR to the chord by bow·chordLength (so bow 0 ⇒ bend == midpoint). This is the visible
//    control the user drags; setBowFromHandle is its inverse. Fail-open: junk → all three collapse to a safe point. ──
export function railHandles(authoring) {
  const a = (authoring && typeof authoring === "object") ? authoring : {};
  const from = _pt(a.from, 0, 0), to = _pt(a.to, 0, 0);
  const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;        // chord midpoint
  const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy);
  const bow = _n(a.bow, 0);
  if (!(L > 1e-9)) return { from, to, bend: { x: mx, y: my } };    // zero-length chord → bend sits on the midpoint
  const nx = -dy / L, ny = dx / L, off = bow * L;                 // unit perpendicular (matches railgen's nx=-uy, ny=ux) × bow·L
  return { from, to, bend: { x: mx + nx * off, y: my + ny * off } };
}

// ── inverse of railHandles' bend: recompute `bow` from a dragged handle at (px,py). bow = ((handle − midpoint)·perp) /
//    chordLength — the signed perpendicular displacement as a fraction of the chord. Returns a CLONE (never mutates the input);
//    fail-open: a zero-length chord (perp undefined) leaves bow unchanged. ──
export function setBowFromHandle(authoring, px, py) {
  const a = (authoring && typeof authoring === "object") ? authoring : {};
  const clone = Object.assign({}, a);
  const from = _pt(a.from, 0, 0), to = _pt(a.to, 0, 0);
  const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy);
  if (!(L > 1e-9) || !Number.isFinite(+px) || !Number.isFinite(+py)) return clone;   // can't invert → bow unchanged
  const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
  const nx = -dy / L, ny = dx / L;                                // same unit perpendicular as railHandles
  clone.bow = ((+px - mx) * nx + (+py - my) * ny) / L;            // project onto perp, normalize by chord length
  return clone;
}

// interior distance of a point from the arena (min over edges of how far INSIDE the point is; negative = outside) — the SAME
// test as propmodel's interiorDist (a point is inside iff on the interior side of every edge).
function interiorDist(arena, x, y) {
  let m = Infinity;
  for (const e of arena.edges) { const d = -(e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y)); if (d < m) m = d; }
  return m;
}

// ── LIVE validation — one flag record per rail: { endpointsInBounds, ok }. Both endpoints (`from` and `to`) must be strictly
//    inside the arena (interior side of every edge, with a small margin so a point ON the wall doesn't read as in). ok mirrors
//    endpointsInBounds. Fail-open: a junk list → [], a junk arena → every rail flagged not-in-bounds (never throws). ──
export function validate(authorings, arena) {
  const list = Array.isArray(authorings) ? authorings : [];
  const MARGIN = 0.05;   // a hair inside the wall counts as inside; exactly on it does not (strictly inside)
  const hasArena = arena && Array.isArray(arena.edges) && arena.edges.length > 0;
  return list.map((a) => {
    const from = _pt(a && a.from, 0, 0), to = _pt(a && a.to, 0, 0);
    const inBounds = hasArena
      && interiorDist(arena, from.x, from.y) > MARGIN
      && interiorDist(arena, to.x, to.y) > MARGIN;
    return { endpointsInBounds: inBounds, ok: inBounds };
  });
}

// ── export: the consumed cfg.rails array (each authoring → toSpec) + a clean, paste-ready JS-array literal (unquoted keys, like
//    propmodel's exportObstacles text). Fail-open: junk → an empty array + "[]". ──
export function exportRails(authorings) {
  const list = Array.isArray(authorings) ? authorings : [];
  const specs = list.map((a) => toSpec(a));
  const line = (s) => "  " + JSON.stringify(s).replace(/"([a-zA-Z_]\w*)":/g, "$1: ").replace(/,/g, ", ");
  const text = specs.length ? "[\n" + specs.map(line).join(",\n") + "\n]" : "[]";
  return { specs, text };
}

// ── guarded self-test — `node tools/railmodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/railmodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);
  // signed perpendicular distance of p from the straight chord a→b (0 ⇒ on the chord) — the straightness probe.
  const perpDist = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1; return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / L; };

  // CATALOGUE: the rescue kind exists with a data-driven param schema covering the five authoring knobs
  ok(RAIL_KINDS.rescue && Array.isArray(RAIL_KINDS.rescue.params), "RAIL_KINDS.rescue has a params schema");
  for (const want of ["width", "speed", "exitSpeed", "bow", "samples"]) ok(RAIL_KINDS.rescue.params.some((p) => p.k === want), "param schema has '" + want + "'");

  // MAKE: a fresh authoring rail carries the catalogue defaults + a string id + kind 'rescue'
  const a = makeRail({ x: 9, y: -7 }, { x: 0, y: 0 });
  ok(a.kind === "rescue" && typeof a.id === "string" && a.id.length > 0, "makeRail: kind 'rescue' + a string id");
  ok(a.width === 1.4 && a.speed === 22 && a.exitSpeed === 16 && a.bow === 0.35 && a.samples === 16, "makeRail: the documented defaults");
  ok(a.from.x === 9 && a.from.y === -7 && a.to.x === 0 && a.to.y === 0, "makeRail: endpoints taken from the args");
  ok(makeRail({ x: 0, y: 0 }, { x: 1, y: 0 }).id !== a.id, "makeRail: each rail gets a UNIQUE id");
  { const j = makeRail(null, undefined); ok(j.from.x === 0 && j.from.y === 0 && j.to.x === 0 && j.to.y === 0 && j.kind === "rescue", "makeRail fail-open: junk from/to → {0,0}, kind defaults"); }

  // TO-SPEC: the derived spec has a real bowed path with exact endpoints and the frozen kind
  const spec = toSpec(a);
  ok(Array.isArray(spec.path) && spec.path.length >= 2, "toSpec: path has ≥2 points");
  ok(near(spec.path[0].x, 9) && near(spec.path[0].y, -7), "toSpec: path[0] ≈ from (9,-7)");
  const lastP = spec.path[spec.path.length - 1];
  ok(near(lastP.x, 0) && near(lastP.y, 0), "toSpec: path last ≈ to (0,0)");
  ok(spec.kind === "rescue" && spec.width > 0 && spec.speed > 0 && spec.exitSpeed > 0, "toSpec: kind 'rescue', fields > 0");
  ok(spec.path.some((p) => perpDist(p, a.from, a.to) > 0.1), "toSpec: bow 0.35 → a middle point is OFF the chord (bowed)");

  // NULL CONTROL: bow 0 → the derived path is straight (every point on the chord)
  const straight = toSpec(Object.assign({}, a, { bow: 0 }));
  ok(straight.path.every((p) => perpDist(p, a.from, a.to) < 1e-6), "NULL CONTROL: bow 0 → every path point lies on the chord (straight)");

  // HANDLES: bow 0 → bend handle sits exactly on the chord midpoint
  const h0 = railHandles(Object.assign({}, a, { bow: 0 }));
  ok(near(h0.bend.x, (a.from.x + a.to.x) / 2) && near(h0.bend.y, (a.from.y + a.to.y) / 2), "railHandles: bow 0 → bend == chord midpoint");
  ok(near(h0.from.x, a.from.x) && near(h0.to.y, a.to.y), "railHandles: endpoints echoed");

  // ROUND-TRIP: drag the bend handle to midpoint + perp·0.3·L → bow recomputes to ≈0.3, and the input is NOT mutated
  { const from = a.from, to = a.to, dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy);
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2, nx = -dy / L, ny = dx / L;
    const before = a.bow;
    const dragged = setBowFromHandle(a, mx + nx * 0.3 * L, my + ny * 0.3 * L);
    ok(Math.abs(dragged.bow - 0.3) < 1e-6, "setBowFromHandle: round-trips the perp handle to bow ≈ 0.3 (got " + dragged.bow.toFixed(6) + ")");
    ok(a.bow === before && dragged !== a, "setBowFromHandle: returns a CLONE, does NOT mutate the input");
    // and the handle derived from that bow lands back where we dragged (railHandles ∘ setBowFromHandle is identity)
    const hb = railHandles(dragged);
    ok(Math.abs(hb.bend.x - (mx + nx * 0.3 * L)) < 1e-6 && Math.abs(hb.bend.y - (my + ny * 0.3 * L)) < 1e-6, "railHandles ∘ setBowFromHandle is the identity on the bend point");
  }

  // VALIDATE: against a real arena — an in-bounds rail passes, one with an endpoint outside the rim flags not-in-bounds
  const arena = buildArena({ N: 2, radius: 11 });
  const inRail = makeRail({ x: 0, y: -3 }, { x: 0, y: 0 });
  ok(validate([inRail], arena)[0].ok, "validate: a rail with both endpoints inside the arena is ok");
  const outRail = makeRail({ x: 0, y: -1000 }, { x: 0, y: 0 });   // `from` way past the wall
  const vf = validate([outRail], arena)[0];
  ok(!vf.endpointsInBounds && !vf.ok, "validate: an endpoint OUTSIDE the arena flags endpointsInBounds=false, ok=false");

  // EXPORT: paste-ready cfg.rails text — a JS-array literal with unquoted keys that parses conceptually
  const ex = exportRails([inRail]);
  ok(Array.isArray(ex.specs) && ex.specs.length === 1 && ex.specs[0].kind === "rescue", "exportRails: specs is the derived spec array");
  ok(ex.text.startsWith("[") && ex.text.trim().endsWith("]") && /kind: "rescue"/.test(ex.text) && /path:/.test(ex.text), "exportRails: paste-ready array literal (unquoted keys, has kind + path)");
  ok(exportRails([]).text === "[]", "exportRails: empty list → \"[]\"");

  // FAIL-OPEN: every entry survives null inputs without throwing
  let threw = false;
  try { toSpec(null); railHandles(null); setBowFromHandle(null, 1, 2); validate(null, arena); exportRails(null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null inputs to toSpec/railHandles/setBowFromHandle/validate/exportRails never throw");
  ok(toSpec(null).path.length >= 2 && toSpec(null).kind === "rescue", "fail-open: toSpec(null) → a safe straight 2-point spec");

  if (fails) { console.log("railmodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("railmodel.mjs self-test PASSED — rail catalogue (data-driven params), makeRail factory (unique-id authoring objects), toSpec (derives the frozen spec via railgen.rescueRail — no reimplemented bezier), railHandles/setBowFromHandle (bend-handle ⇄ bow round-trip, immutable), in-bounds validate (mirrors propmodel's interiorDist), paste-ready cfg.rails export; fail-open.");
}
