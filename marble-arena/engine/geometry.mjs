// marble-arena/engine/geometry.mjs — the arena: seats → edges → goal mouths + walls, and the dome field (SPEC §2).
// Pure, no imports beyond config, node-testable. The sim (sim.mjs) and the renderer both read what this returns.
//
// Rotate-45 (RULE_O): an EDGE optionally has an `owner` seat + a goal mouth; a wall is just an owner-less edge. The regular
// N-gon gives every edge an owner (edge i ↔ seat i). The 2-player case is a LOZENGE rectangle: 4 edges, 2 of them goals
// (opposite short ends), 2 plain walls — the same edge/goal/wall machinery, no special sim path.
//
// Frame: sim plane is XY, center at origin. Seat i's goal faces OUTWARD; each client rotates presentation so its own seat
// sits at the bottom (SPEC §3) — the sim itself is seat-agnostic.

import { makeConfig, clampN } from "./config.mjs";

const TAU = Math.PI * 2;

// unit vector + helpers
const sub = (p, q) => ({ x: p.x - q.x, y: p.y - q.y });
const len = (v) => Math.hypot(v.x, v.y);
const norm = (v) => { const l = len(v) || 1; return { x: v.x / l, y: v.y / l }; };
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

// Build one edge record from endpoints a→b (CCW around the arena so the OUTWARD normal is the right-hand perpendicular of a→b).
function makeEdge(a, b, owner, cfg) {
  const dir = norm(sub(b, a));
  const outward = { x: dir.y, y: -dir.x };   // right-hand perpendicular → points away from center for CCW winding
  const mid = lerp(a, b, 0.5);
  const edgeLen = len(sub(b, a));
  const e = { a, b, dir, outward, mid, length: edgeLen, owner: (owner == null ? -1 : owner), goal: null, walls: [{ a, b }] };
  if (owner != null && owner >= 0) {
    const half = (cfg.goalWidthFrac * edgeLen) / 2;
    const t0 = 0.5 - half / edgeLen, t1 = 0.5 + half / edgeLen;
    const gA = lerp(a, b, t0), gB = lerp(a, b, t1);
    e.goal = { a: gA, b: gB, center: mid, width: half * 2, owner, outward, dir };
    e.walls = [{ a, b: gA }, { a: gB, b }];    // the edge minus the goal gap = two wall segments
  }
  return e;
}

// Build the arena for a given ArenaConfig (or override object). Returns a frozen-ish descriptor.
export function buildArena(cfgIn) {
  const cfg = makeConfig(cfgIn);   // idempotent merge onto defaults (never trust a partial override object)
  const N = clampN(cfg.N);
  const R = cfg.radius;
  const edges = [];
  const seats = [];

  if (N === 2) {
    // Lozenge: a tall rounded rectangle, goals on the two short ends (top & bottom), long sides are walls.
    const hw = R * cfg.lozengeWidthFrac, hh = R;         // half-width / half-height (lozengeWidthFrac = the single-source knob)
    const c0 = { x: -hw, y: -hh }, c1 = { x: hw, y: -hh }, c2 = { x: hw, y: hh }, c3 = { x: -hw, y: hh };
    // CCW winding (interior on the left) so outward = right-hand perpendicular, same convention as the N-gon:
    edges.push(makeEdge(c0, c1, 0, cfg));    // bottom goal (seat 0), outward -Y (down)
    edges.push(makeEdge(c1, c2, null, cfg)); // right wall, outward +X
    edges.push(makeEdge(c2, c3, 1, cfg));    // top goal (seat 1), outward +Y
    edges.push(makeEdge(c3, c0, null, cfg)); // left wall, outward -X
  } else {
    const step = TAU / N;
    const verts = [];
    for (let i = 0; i < N; i++) verts.push({ x: R * Math.cos(i * step), y: R * Math.sin(i * step) });
    for (let i = 0; i < N; i++) edges.push(makeEdge(verts[i], verts[(i + 1) % N], i, cfg));
  }

  // Seats: one per goal-owning edge, in owner order.
  const goalEdges = edges.filter((e) => e.owner >= 0).sort((a, b) => a.owner - b.owner);
  for (const e of goalEdges) {
    const inward = { x: -e.outward.x, y: -e.outward.y };
    // launch zone: just inside the wall, where the seat's stock sits / where it flicks from
    const launch = { x: e.goal.center.x + inward.x * cfg.marbleRadius * 3.2, y: e.goal.center.y + inward.y * cfg.marbleRadius * 3.2 };
    seats.push({
      index: e.owner,
      edgeAngle: Math.atan2(e.outward.y, e.outward.x),   // the direction this seat's goal faces (for camera rotation)
      goalCenter: { x: e.goal.center.x, y: e.goal.center.y },
      inward, launch, edge: e,
    });
  }

  return { N: seats.length, radius: R, edges, seats, cfg };
}

// Dome height field (SPEC §2): high at center, low at rim. Normalized 1→0 over r∈[0,radius]. For the 3D mesh. Shape follows
// the domeProfile so the rendered mesh matches the physics: "paraboloid" = classic dome; "flatbay" = a flat center plateau
// that only falls away past domeFlatFrac of the radius (a flat play area with a rim lip).
export function domeHeight(arena, r) {
  const t = Math.min(1, Math.abs(r) / arena.radius), cfg = (arena && arena.cfg) || {};
  if ((cfg.domeProfile || "paraboloid") === "flatbay") { const f = cfg.domeFlatFrac == null ? 0.45 : cfg.domeFlatFrac; const u = t <= f ? 0 : (t - f) / (1 - f); return 1 - u * u; }
  return 1 - t * t;
}

// Outward radial acceleration MAGNITUDE at radius r (the dome's downhill nudge). The sim multiplies this by the OUTWARD unit
// vector, so +k_dome pushes marbles toward the rim (feeds the goals) and the SHAPE decides where that push bites:
//   "paraboloid" (default, byte-identical): a = k_dome · (r/radius) — zero at center, max at rim; the whole floor slopes out,
//                 which STARVES the center (balls flee to the rim). This is the geometry the diagnostics flagged.
//   "flatbay":    a = 0 for r ≤ domeFlatFrac·radius, then ramps to k_dome at the rim — a FLAT center bay (free center play,
//                 balls travel straight there) with only a rim slope to still feed the goals.
export function domeAccel(arena, r, k_dome) {
  const t = Math.min(1, Math.abs(r) / arena.radius), cfg = (arena && arena.cfg) || {};
  const prof = cfg.domeProfile || "paraboloid";
  let shape = t;
  if (prof === "flatbay") { const f = cfg.domeFlatFrac == null ? 0.45 : cfg.domeFlatFrac; shape = t <= f ? 0 : (t - f) / (1 - f); }
  else if (prof === "lipbay") {
    // a flat center BAY, an outward ramp, then a RIM LIP: the push REVERSES to inward in the last stretch before the wall, so a
    // ball that reaches the rim is nudged back toward play instead of PINNING against it (the stall the diagnostics found at r≈0.95R).
    const f = cfg.domeFlatFrac == null ? 0.45 : cfg.domeFlatFrac, tp = 0.82, lip = cfg.domeRimLip == null ? 0.4 : cfg.domeRimLip;
    if (t <= f) shape = 0; else if (t <= tp) shape = (t - f) / (tp - f); else shape = 1 - (1 + lip) * (t - tp) / (1 - tp);   // 1 at tp → −lip at the wall
  }
  return k_dome * shape;
}

// ── guarded self-test — `node engine/geometry.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/geometry.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-6 : e);

  for (const N of [2, 4, 6, 8]) {
    const ar = buildArena({ N, radius: 10 });
    ok(ar.seats.length === N, `N=${N}: ${N} seats`);
    ok(ar.seats.every((s, i) => s.index === i), `N=${N}: seats indexed 0..N-1 in order`);
    // every seat's goal faces outward: goalCenter should point roughly along edgeAngle from origin
    for (const s of ar.seats) {
      const gr = Math.hypot(s.goalCenter.x, s.goalCenter.y);
      const facing = Math.cos(s.edgeAngle) * (s.goalCenter.x / (gr || 1)) + Math.sin(s.edgeAngle) * (s.goalCenter.y / (gr || 1));
      ok(facing > 0.9, `N=${N} seat ${s.index}: goal faces outward`);
      // launch point is INSIDE the goal center (closer to origin)
      ok(Math.hypot(s.launch.x, s.launch.y) < gr, `N=${N} seat ${s.index}: launch inside goal`);
    }
    // every goal-owning edge has exactly two wall sub-segments; outward normal is unit
    for (const e of ar.edges) {
      ok(near(Math.hypot(e.outward.x, e.outward.y), 1), `N=${N}: outward normal unit`);
      if (e.owner >= 0) ok(e.walls.length === 2 && e.goal, `N=${N}: goal edge has 2 walls + a mouth`);
    }
  }
  // N-gon outward normals really point away from center (dot of outward with midpoint > 0)
  const hex = buildArena({ N: 6, radius: 10 });
  for (const e of hex.edges) ok(e.outward.x * e.mid.x + e.outward.y * e.mid.y > 0, "hex: outward·mid > 0 (points out)");
  // lozenge: exactly 4 edges, 2 goals / 2 walls, goals on opposite ends
  const loz = buildArena({ N: 2, radius: 10 });
  ok(loz.edges.length === 4, "lozenge has 4 edges");
  ok(loz.edges.filter((e) => e.owner >= 0).length === 2, "lozenge has 2 goals");
  ok(loz.edges.filter((e) => e.owner < 0).length === 2, "lozenge has 2 walls");
  const g = loz.edges.filter((e) => e.owner >= 0).map((e) => e.outward);
  ok(near(g[0].x + g[1].x, 0, 1e-6) && near(g[0].y + g[1].y, 0, 1e-6), "lozenge goals face opposite directions");
  // dome: 1 at center, 0 at rim, monotone down; accel 0 at center, k at rim
  ok(near(domeHeight(hex, 0), 1) && near(domeHeight(hex, 10), 0), "dome height 1→0 center→rim");
  ok(domeHeight(hex, 3) > domeHeight(hex, 7), "dome height monotone down");
  ok(near(domeAccel(hex, 0, 2), 0) && near(domeAccel(hex, 10, 2), 2), "dome accel 0 at center, k at rim");
  // flatbay profile: a flat center bay (no accel within domeFlatFrac) then a rim ramp — the center-geometry lever
  const bay = buildArena({ N: 6, radius: 10, domeProfile: "flatbay", domeFlatFrac: 0.5 });
  ok(near(domeAccel(bay, 4, 2), 0) && domeAccel(bay, 8, 2) > 0 && near(domeAccel(bay, 10, 2), 2), "flatbay: 0 accel in the center bay, ramps to k at the rim");
  ok(near(domeHeight(bay, 4), 1) && domeHeight(bay, 10) < 0.01, "flatbay height: flat plateau in the bay, falls to 0 at rim");
  ok(near(domeAccel(hex, 5, 2), 1), "paraboloid default unchanged (linear accel ramp)");
  // lipbay profile: flat center, outward ramp, then the RIM LIP reverses to INWARD (negative accel) at the wall → anti-pin
  const lip = buildArena({ N: 6, radius: 10, domeProfile: "lipbay", domeFlatFrac: 0.45, domeRimLip: 0.4 });
  ok(near(domeAccel(lip, 3, 2), 0) && domeAccel(lip, 7, 2) > 0 && domeAccel(lip, 10, 2) < 0, "lipbay: 0 in the bay, outward mid, INWARD at the wall (the rim lip)");
  let threw = false; try { buildArena(); buildArena({ N: 3 }); } catch (_e) { threw = true; } ok(!threw, "buildArena junk-safe (N=3→square)");
  ok(buildArena({ N: 3 }).seats.length === 4, "N=3 bumps to square (4 seats)");

  if (fails) { console.log("geometry.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("geometry.mjs self-test PASSED — N-gon (4/6/8) + 2-player lozenge, seats/goals/walls, outward normals, dome field.");
}
