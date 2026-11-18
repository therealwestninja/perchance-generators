// marble-arena/tools/propmodel.mjs — the DOMAIN CORE for the prop-placement editor (propstudio.html). Pure, self-tested,
// out-of-ship (a dev harness module — NOT in build-perchance's MODULES; the game never imports it). The editor UI (a rotate-45
// of the Rook Home Editor's 2D/3D canvas substrate) plugs INTO this: it knows marble-arena's arena + obstacle contract, this
// knows nothing about the UI. The only thing that crosses into the game is the EXPORTED obstacle array, pasted by hand.
//
// Contract it speaks (fixed by sim.mjs + render.mjs, copied from a live layout):
//   CIRCLE prop : { type, x, y, r, ...params }   — bumper{kick} spinner{boost} target{drop,bankId,points} saucer{holdMs,
//                                                   ejectSpeed,points} magnet{strength} post{}
//   SEGMENT prop: { type, a:{x,y}, b:{x,y}, ...params } — slingshot{kick} gate{pass:±1}
//   ARENA       : engine/geometry.buildArena(cfg) → { N, radius, edges[], seats[], cfg } (edges carry goal mouths + walls).
//
// It mirrors engine/presets.mjs's checkLayout gate (no-overlap / in-bounds / clear-of-goal-mouth) so the editor flags live
// exactly what the standing test would reject, and engine/symmetry.mjs so edits to one fundamental domain mirror to the rest.

import { buildArena } from "../engine/geometry.mjs";
import { symmetrize, lozengeImages } from "../engine/symmetry.mjs";
import { headToHead, headToHeadObstacles } from "../engine/presets.mjs";   // (self-test only — real-table gate-parity check)

// ── placeable prop catalogue (data-driven, so the palette + inspector are just a render of this). `r` defaults + slider ranges
//    are ABSOLUTE world units (the obstacle stores absolute r), seeded off a reference R≈11. params[] drives the inspector. ──
export const PROP_TYPES = {
  bumper:    { shape: "circle",  color: "#ffd24a", label: "Bumper",    rDefault: 0.90, params: [{ k: "r", label: "radius", min: 0.3, max: 1.8, step: 0.02 }, { k: "kick", label: "kick", min: 4, max: 12, step: 0.5, def: 8 }] },
  spinner:   { shape: "circle",  color: "#4fc3f7", label: "Spinner",   rDefault: 0.58, params: [{ k: "r", label: "radius", min: 0.3, max: 1.4, step: 0.02 }, { k: "boost", label: "boost", min: 1, max: 6, step: 0.5, def: 3 }] },
  target:    { shape: "circle",  color: "#ff6b6b", label: "Drop target",rDefault: 0.48, params: [{ k: "r", label: "radius", min: 0.3, max: 1.0, step: 0.02 }, { k: "points", label: "points", min: 0, max: 200, step: 10, def: 50 }, { k: "bankId", label: "bank id", kind: "text", def: "" }, { k: "drop", label: "drop target", kind: "bool", def: true }] },
  saucer:    { shape: "circle",  color: "#b14cff", label: "Saucer",    rDefault: 0.65, params: [{ k: "r", label: "radius", min: 0.3, max: 1.2, step: 0.02 }, { k: "holdMs", label: "hold ms", min: 0, max: 1500, step: 50, def: 650 }, { k: "ejectSpeed", label: "eject", min: 6, max: 24, step: 1, def: 16 }, { k: "points", label: "points", min: 0, max: 300, step: 10, def: 200 }] },
  magnet:    { shape: "circle",  color: "#ff3ea5", label: "Magnet",    rDefault: 0.66, params: [{ k: "r", label: "radius", min: 0.3, max: 1.2, step: 0.02 }, { k: "strength", label: "strength", min: 10, max: 80, step: 5, def: 40 }] },
  post:      { shape: "circle",  color: "#8bff3a", label: "Post/peg",  rDefault: 0.50, params: [{ k: "r", label: "radius", min: 0.25, max: 1.0, step: 0.02 }] },
  slingshot: { shape: "segment", color: "#ff8a2b", label: "Slingshot", halfLen: 0.95, params: [{ k: "kick", label: "kick", min: 5, max: 14, step: 0.5, def: 9 }] },
  gate:      { shape: "segment", color: "#9aa7c0", label: "Gate",      halfLen: 0.80, params: [{ k: "pass", label: "pass side", kind: "side", def: -1 }] },
};
export const PROP_ORDER = ["bumper", "spinner", "target", "saucer", "magnet", "post", "slingshot", "gate"];

// ── geometry helpers (shared with the gate) ──
const repOf = (o) => (o.a ? { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 } : { x: o.x, y: o.y });
const isSeg = (o) => !!(o && o.a && o.b);
const radOf = (o) => (isSeg(o) ? 0.15 : (o.r || 0));   // a segment's "thickness" for clearance (matches checkLayout's 0.15)
function ptSeg(px, py, a, b) { const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1; let t = ((px - a.x) * dx + (py - a.y) * dy) / L2; t = Math.max(0, Math.min(1, t)); return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy)); }
function segSeg(A, B) { let m = Infinity; for (let t = 0; t <= 1; t += 0.1) { const p = { x: A.a.x + (A.b.x - A.a.x) * t, y: A.a.y + (A.b.y - A.a.y) * t }; m = Math.min(m, ptSeg(p.x, p.y, B.a, B.b)); } return m; }
// surface-to-surface clearance between two props (matches presets.checkLayout.clearance exactly)
export function clearance(o1, o2) {
  return isSeg(o1) && isSeg(o2) ? segSeg(o1, o2) - radOf(o1) - radOf(o2)
    : isSeg(o1) ? ptSeg(o2.x, o2.y, o1.a, o1.b) - radOf(o1) - radOf(o2)
    : isSeg(o2) ? ptSeg(o1.x, o1.y, o2.a, o2.b) - radOf(o1) - radOf(o2)
    : Math.hypot(repOf(o1).x - repOf(o2).x, repOf(o1).y - repOf(o2).y) - radOf(o1) - radOf(o2);
}

// interior distance of a point from the arena (min over edges of how far INSIDE the point is; negative = outside).
function interiorDist(arena, x, y) {
  let m = Infinity;
  for (const e of arena.edges) { const d = -(e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y)); if (d < m) m = d; }
  return m;
}

// ── make a fresh prop of `type` at world (x,y), sized off the arena radius R (defaults from the catalogue). ──
export function makeProp(type, x, y, R, arena) {
  const def = PROP_TYPES[type]; if (!def) return null;
  const Rr = R || (arena && arena.radius) || 11;
  if (def.shape === "segment") {
    // orient TANGENTIALLY (perpendicular to the radial) so a slingshot deflects back toward center — same convention as procgen.
    const rad = Math.hypot(x, y) || 1e-6, tx = -y / rad, ty = x / rad, half = def.halfLen * (Rr / 11);
    const o = { type, a: { x: x - tx * half, y: y - ty * half }, b: { x: x + tx * half, y: y + ty * half } };
    for (const p of def.params) if (p.k !== "r") o[p.k] = p.def;
    return o;
  }
  const o = { type, x, y, r: def.rDefault * (Rr / 11) };
  for (const p of def.params) if (p.k !== "r" && p.def !== undefined) o[p.k] = p.def;
  return o;
}

// ── LIVE validation — mirrors engine/presets.mjs checkLayout so the editor red-flags exactly what the standing gate rejects.
//    Returns one flag record per obstacle: { overlap, outOfBounds, inGoalMouth, nearLaunch, ok }. ──
export function validate(obstacles, arena, opts) {
  const o = opts || {};
  const cfg = arena.cfg || {};
  const mr = cfg.marbleRadius || 0.42;
  const GAP = o.gap == null ? mr * 1.6 : o.gap;                 // min surface gap between props (a marble must fit)
  const mouthKeep = o.mouthKeep == null ? mr + 1.4 : o.mouthKeep;
  const launchKeep = o.launchKeep == null ? mr * 3.0 : o.launchKeep;
  const list = Array.isArray(obstacles) ? obstacles : [];
  const flags = list.map(() => ({ overlap: false, outOfBounds: false, inGoalMouth: false, nearLaunch: false, ok: true }));
  for (let i = 0; i < list.length; i++) {
    const oi = list[i], rad = radOf(oi), pts = isSeg(oi) ? [oi.a, oi.b] : [{ x: oi.x, y: oi.y }];
    // in-bounds: every point must be at least (rad + mr) inside every wall
    for (const p of pts) if (interiorDist(arena, p.x, p.y) < rad + mr) flags[i].outOfBounds = true;
    // clear of every seat's goal mouth (a HARD gate rule — checkLayout's "no prop in front of a goal mouth"). The launch zone is
    // only an ADVISORY overlay (nearLaunch): procgen's clearOfRim enforces it for RANDOM tables, but hand-authored tables bend it
    // on purpose (the real pinball table feeds a spinner into the flipper launch), and checkLayout does NOT check it — so it must
    // not flip `ok`, or the editor would red-flag the shipped table. Mirror the standing gate, surface the rest as guidance.
    for (const s of arena.seats) {
      const g = s.edge.goal;
      for (const p of pts) {
        if (g && ptSeg(p.x, p.y, g.a, g.b) < rad + mouthKeep) flags[i].inGoalMouth = true;
        if (Math.hypot(p.x - s.launch.x, p.y - s.launch.y) < rad + launchKeep) flags[i].nearLaunch = true;   // advisory only
      }
    }
    // overlap with any other prop
    for (let j = 0; j < list.length; j++) if (j !== i && clearance(oi, list[j]) < GAP) { flags[i].overlap = true; break; }
    flags[i].ok = !(flags[i].overlap || flags[i].outOfBounds || flags[i].inGoalMouth);   // exactly checkLayout's three hard rules
  }
  return flags;
}

// ── symmetry: expand a FUNDAMENTAL-DOMAIN list (what the user edits — one half / one sector) into the full symmetric set, so
//    every seat faces the same table. mode: "mirror" | "flip" (N=2) or N-fold rotation (N-gon, via symmetrize). ──
export function expandSymmetry(fundamental, arena, mode) {
  const list = Array.isArray(fundamental) ? fundamental : [];
  if (arena.N === 2) return symmetrize(list, mode === "flip" ? "flip" : "mirror");   // 2P lozenge: mirror across y=0, or flip 180°
  // N-gon: the fundamental is ONE angular sector; rotate it through the full N-fold orbit so every seat faces the same table.
  // (A proper rotation preserves gate.pass = v·n — symmetry.mjs §; our prop set carries no other directional param.)
  const N = arena.N, out = [];
  for (let k = 0; k < N; k++) {
    const ang = (k * 2 * Math.PI) / N, c = Math.cos(ang), s = Math.sin(ang);
    const rot = (p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c });
    for (const o of list) out.push(isSeg(o) ? Object.assign({}, o, { a: rot(o.a), b: rot(o.b) }) : Object.assign({}, o, rot(o)));
  }
  return out;
}

// ── export: a clean, paste-ready obstacle-array literal (rounded coords) for presets.mjs / cfg.obstacles, + the raw array. ──
export function exportObstacles(obstacles, opts) {
  const dp = (opts && opts.decimals) || 3;
  const r = (n) => (typeof n === "number" ? +n.toFixed(dp) : n);
  const clean = (obstacles || []).map((o) => {
    const out = { type: o.type };
    if (isSeg(o)) { out.a = { x: r(o.a.x), y: r(o.a.y) }; out.b = { x: r(o.b.x), y: r(o.b.y) }; }
    else { out.x = r(o.x); out.y = r(o.y); out.r = r(o.r); }
    for (const k of Object.keys(o)) if (!["type", "x", "y", "r", "a", "b"].includes(k)) out[k] = o[k];
    return out;
  });
  const line = (o) => "  " + JSON.stringify(o).replace(/"([a-zA-Z_]\w*)":/g, "$1: ").replace(/,/g, ", ");
  return { array: clean, text: "[\n" + clean.map(line).join(",\n") + "\n]" };
}

// ── guarded self-test — `node tools/propmodel.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/propmodel.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const arena = buildArena({ N: 2, radius: 11 });

  // catalogue: every type makes a valid prop of the right shape with its default params
  for (const t of PROP_ORDER) {
    const p = makeProp(t, 0, -2, 11, arena);
    const def = PROP_TYPES[t];
    ok(p && p.type === t, t + ": makeProp returns a prop");
    if (def.shape === "segment") ok(p.a && p.b, t + ": segment prop has endpoints");
    else ok(typeof p.x === "number" && typeof p.r === "number" && p.r > 0, t + ": circle prop has x/y/r");
  }
  ok(makeProp("bumper", 0, -2, 11).kick === 8 && makeProp("saucer", 0, -2, 11).holdMs === 650, "default params seeded from the catalogue");
  ok(makeProp("nope", 0, 0, 11) === null, "unknown type → null (fail-open)");

  // validation: a well-placed prop is ok; a wall-hugging one is out of bounds; an overlapping pair flags both; a goal-mouth prop flags
  const good = makeProp("bumper", 0, -2, 11, arena);
  ok(validate([good], arena)[0].ok, "a centered bumper passes the gate");
  const edge = makeProp("bumper", 0, -(arena.radius - 0.1), 11, arena);
  ok(validate([edge], arena)[0].outOfBounds, "a bumper jammed against the top wall flags out-of-bounds");
  const a1 = makeProp("bumper", 0, -2, 11, arena), a2 = makeProp("bumper", 0.1, -2, 11, arena);
  const vf = validate([a1, a2], arena);
  ok(vf[0].overlap && vf[1].overlap, "two overlapping bumpers flag BOTH");
  const mouth = makeProp("bumper", arena.seats[0].edge.goal.center.x, arena.seats[0].edge.goal.center.y - 0.6, 11, arena);
  ok(validate([mouth], arena)[0].inGoalMouth, "a bumper parked in front of a goal mouth flags inGoalMouth");
  // REAL-TABLE PARITY (test-the-negative): the shipped hand-authored table must read ALL-CLEAR — the editor's gate must never
  // flag what the standing presets.checkLayout gate accepts. nearLaunch stays advisory (the real table feeds a spinner to the
  // flipper launch) and must NOT flip ok, or the editor would red-flag the shipped layout.
  { const pA = buildArena(headToHead()); const table = headToHeadObstacles(pA.radius, pA.cfg.symmetry || "flip"); const pf = validate(table, pA);
    ok(pf.every((f) => f.ok), "the shipped pinball table reads ALL-CLEAR (editor gate == checkLayout's 3 hard rules)");
    ok(pf.some((f) => f.nearLaunch) && pf.filter((f) => f.nearLaunch).every((f) => f.ok), "nearLaunch is ADVISORY on the real table (spinner near the flipper) — computed but never flips ok"); }
  // NULL CONTROL: moving the overlapping pair apart clears the overlap
  const b2 = makeProp("bumper", 3.5, -2, 11, arena);
  ok(!validate([a1, b2], arena).some((f) => f.overlap), "NULL CONTROL: well-separated bumpers do NOT flag overlap");

  // clearance matches the gate's sign convention (positive = a gap exists)
  ok(clearance(makeProp("bumper", 0, 0, 11), makeProp("bumper", 5, 0, 11)) > 0, "clearance positive when props are apart");
  ok(clearance(makeProp("bumper", 0, 0, 11), makeProp("bumper", 0.2, 0, 11)) < 0, "clearance negative when props interpenetrate");

  // symmetry: a lower-half fundamental expands to a symmetric full set (mirror doubles the count, upper twin exists)
  const fund = [makeProp("bumper", -1.5, -3, 11, arena)];
  const full = expandSymmetry(fund, arena, "mirror");
  ok(full.length === 2 && full.some((o) => o.y > 0), "mirror expands the fundamental half to a symmetric pair");
  // N-gon: one sector prop rotates to N copies, one per seat, all at the same radius (every seat faces the same table)
  const hex = buildArena({ N: 6, radius: 11 });
  const hexFull = expandSymmetry([makeProp("bumper", 2, 1, 11, hex)], hex, "rot");
  ok(hexFull.length === 6, "N=6: one sector prop → 6-fold orbit (one per seat)");
  const r0 = Math.hypot(hexFull[0].x, hexFull[0].y);
  ok(hexFull.every((o) => Math.abs(Math.hypot(o.x, o.y) - r0) < 1e-9), "N=6: every rotated copy sits at the same radius");

  // export: paste-ready text round-trips to a valid array with rounded coords
  const ex = exportObstacles([makeProp("bumper", 1.23456, -2.6789, 11, arena)]);
  ok(Array.isArray(ex.array) && ex.array[0].x === 1.235 && /type: "bumper"/.test(ex.text) && ex.text.startsWith("["), "export: rounded, paste-ready array + text");
  let threw = false; try { exportObstacles(null); validate(null, arena); expandSymmetry(null, arena, "mirror"); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null inputs never throw");

  if (fails) { console.log("propmodel.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("propmodel.mjs self-test PASSED — prop catalogue (8 types, data-driven params), makeProp factory, live gate validation (overlap/bounds/goal-mouth/launch, mirrors presets.checkLayout), symmetry expansion, paste-ready export; fail-open.");
}
