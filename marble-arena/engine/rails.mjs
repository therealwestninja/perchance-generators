// marble-arena/engine/rails.mjs — the pure core of a pinball RAIL / wireform: a centerline PATH a marble rides and is launched off (SPEC).
// A rail is just a polyline centerline + a capture WIDTH + a ride SPEED. We own the math only: arc-length ride + nearest-point capture.
// specgen.mjs builds specs, the renderer draws them; neither is our concern — we see sim-plane {x,y} points and give back positions + tangents.
//
// Rotate-45: the Rook Home Editor's proven pures — pathgeom.closestOnPath (clamped per-segment nearest point) + corridor.distanceTo
// (point-to-SEGMENT band). YOUR closest()/captureZone ARE those, and sample() is a path-follower integrated by ARC LENGTH, not a waypoint cursor.
//
// Frame: everything is the sim PLANE {x,y}. No z. PURE: no DOM, no THREE, no Date, no Math.random, no imports. Deterministic. Fail-open (junk → safe no-op rail, never throws, never NaN).

const _fin = (v) => typeof v === "number" && isFinite(v);                                   // finite number guard
const _pt = (p) => (p && _fin(p.x) && _fin(p.y) ? { x: p.x, y: p.y } : null);               // coerce one point, else null

// Build a rail from a FROZEN spec { id, path:[{x,y}...], width, speed, exitSpeed?, kind? }. A degenerate spec → a safe no-op rail (length 0,
// capture always false, sample → entry). Precompute the segment table once so .length/.sample/.closest are all O(segments) and allocation-free.
export function makeRail(spec) {
  const s = spec && typeof spec === "object" ? spec : {};
  const id = typeof s.id === "string" ? s.id : "";
  const kind = s.kind;
  const width = _fin(s.width) && s.width > 0 ? s.width : 0;
  const speed = _fin(s.speed) && s.speed > 0 ? s.speed : 0;
  const exitSpeed = _fin(s.exitSpeed) && s.exitSpeed > 0 ? s.exitSpeed : speed;

  // Keep only finite points, in order. A rail needs ≥2 valid points AND a positive width+speed, else it's a no-op.
  const pts = [];
  if (Array.isArray(s.path)) for (let i = 0; i < s.path.length; i++) { const q = _pt(s.path[i]); if (q) pts.push(q); }
  const degenerate = pts.length < 2 || width <= 0 || speed <= 0;

  if (degenerate) {
    const p0 = pts.length ? { x: pts[0].x, y: pts[0].y } : { x: 0, y: 0 };
    const noop = {
      id, kind, path: pts.slice(), width, speed, exitSpeed, length: 0,
      entry: { x: p0.x, y: p0.y }, exit: { x: p0.x, y: p0.y }, exitDir: { x: 1, y: 0 },
      sample: () => ({ x: p0.x, y: p0.y, dir: { x: 1, y: 0 } }),
      closest: () => ({ x: p0.x, y: p0.y, d: 0, dist: Infinity, seg: 0 }),
      captureZone: () => false,
    };
    return noop;
  }

  // Segment table: per segment store its endpoints, delta, length, unit dir, and the cumulative arc length at its START (d0).
  const segs = [];
  let length = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy), len2 = dx * dx + dy * dy;
    // Coincident points → zero-length segment: carry a prior unit dir so tangents never go NaN (fall back to +X at the head).
    const prev = segs.length ? segs[segs.length - 1].dir : { x: 1, y: 0 };
    const dir = len > 1e-12 ? { x: dx / len, y: dy / len } : { x: prev.x, y: prev.y };
    segs.push({ ax: a.x, ay: a.y, dx, dy, len, len2, dir, d0: length });
    length += len;
  }
  // exitDir = direction of the LAST non-zero segment (scan back so a trailing coincident point doesn't blank the launch dir).
  let exitDir = { x: 1, y: 0 };
  for (let i = segs.length - 1; i >= 0; i--) { if (segs[i].len > 1e-12) { exitDir = { x: segs[i].dir.x, y: segs[i].dir.y }; break; } }

  const entry = { x: pts[0].x, y: pts[0].y };
  const exit = { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };

  // sample(d): arc-length d (clamped [0,length]) → {x,y, dir} on the centerline. Walk segments by cumulative length; dir = segment unit dir.
  function sample(d) {
    let dd = _fin(d) ? d : 0; if (dd < 0) dd = 0; else if (dd > length) dd = length;
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      if (dd <= sg.d0 + sg.len || i === segs.length - 1) {
        const local = sg.len > 1e-12 ? (dd - sg.d0) / sg.len : 0;
        return { x: sg.ax + sg.dx * local, y: sg.ay + sg.dy * local, dir: { x: sg.dir.x, y: sg.dir.y } };
      }
    }
    return { x: exit.x, y: exit.y, dir: { x: exitDir.x, y: exitDir.y } };
  }

  // closest(x,y): nearest point on the centerline (per-segment projection clamped to [0,1]) → {x,y,d,dist,seg}. d = arc length of that point.
  function closest(x, y) {
    const px = _fin(x) ? x : 0, py = _fin(y) ? y : 0;
    let best = null;
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      let t = sg.len2 > 1e-12 ? ((px - sg.ax) * sg.dx + (py - sg.ay) * sg.dy) / sg.len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const cx = sg.ax + sg.dx * t, cy = sg.ay + sg.dy * t;
      const dist = Math.hypot(px - cx, py - cy);
      if (!best || dist < best.dist) best = { x: cx, y: cy, d: sg.d0 + sg.len * t, dist, seg: i };
    }
    return best;
  }

  const half = width / 2;
  const captureZone = (x, y) => closest(x, y).dist <= half;

  return { id, kind, path: pts.slice(), width, speed, exitSpeed, length, entry, exit, exitDir, sample, closest, captureZone };
}

// rideAdvance(d, rail, dt): the per-step arc-length integrator (the host stores `d` per marble). Advance d by rail.speed*dt; clamp at length
// and report done. Returns { d, x, y, dir, done } — the new d spread with rail.sample(newD). No-op rail → done immediately at its entry.
export function rideAdvance(d, rail, dt) {
  if (!rail || !(rail.length > 0)) { const p = rail ? rail.sample(0) : { x: 0, y: 0, dir: { x: 1, y: 0 } }; return { d: 0, x: p.x, y: p.y, dir: p.dir, done: true }; }
  const cur = _fin(d) ? d : 0;
  const step = _fin(rail.speed) && _fin(dt) ? rail.speed * dt : 0;
  let next = cur + step; if (next < 0) next = 0;
  const done = next >= rail.length;
  if (done) next = rail.length;
  const p = rail.sample(next);
  return { d: next, x: p.x, y: p.y, dir: p.dir, done };
}

// ── guarded self-test — `node engine/rails.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/rails.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  const spec = { id: "r0", path: [{ x: 9, y: -6 }, { x: 5, y: -3 }, { x: 0, y: 0 }], width: 1.4, speed: 22, exitSpeed: 18, kind: "rescue" };
  const rail = makeRail(spec);
  const l0 = Math.hypot(5 - 9, -3 + 6), l1 = Math.hypot(0 - 5, 0 + 3);

  ok(near(rail.length, l0 + l1), "length = sum of segment lengths");
  ok(rail.exitSpeed === 18 && rail.speed === 22, "speed/exitSpeed carried");
  ok(rail.entry.x === 9 && rail.entry.y === -6, "entry = path[0]");
  ok(rail.exit.x === 0 && rail.exit.y === 0, "exit = path[last]");

  const s0 = rail.sample(0), sL = rail.sample(rail.length), sM = rail.sample(rail.length / 2);
  ok(near(s0.x, 9) && near(s0.y, -6), "sample(0) = entry");
  ok(near(sL.x, 0) && near(sL.y, 0), "sample(length) = exit");
  ok(near(Math.hypot(sM.dir.x, sM.dir.y), 1), "sample(length/2) dir is unit");
  ok(near(rail.closest(sM.x, sM.y).dist, 0, 1e-6), "sample(length/2) lies on the centerline");

  // exitDir: unit + equals the last segment's direction
  const edx = (0 - 5) / l1, edy = (0 + 3) / l1;
  ok(near(Math.hypot(rail.exitDir.x, rail.exitDir.y), 1), "exitDir is unit");
  ok(near(rail.exitDir.x, edx) && near(rail.exitDir.y, edy), "exitDir matches the last segment");

  // closest() of a point exactly on the path → dist≈0 and the right d
  const onPath = rail.sample(l0);                 // the shared vertex, d = l0
  const c = rail.closest(onPath.x, onPath.y);
  ok(near(c.dist, 0, 1e-6) && near(c.d, l0, 1e-6), "closest() of an on-path point → dist≈0, d≈l0");

  // capture band: a point width/2 to the SIDE of a point on the path → inside; slightly more → outside
  const mid = rail.sample(rail.length * 0.3);
  const nx = -mid.dir.y, ny = mid.dir.x;          // left normal (unit)
  const half = rail.width / 2;
  ok(rail.captureZone(mid.x + nx * (half - 1e-6), mid.y + ny * (half - 1e-6)) === true, "captureZone true at width/2 to the side");
  ok(rail.captureZone(mid.x + nx * (half + 1e-3), mid.y + ny * (half + 1e-3)) === false, "captureZone false just beyond width/2");

  // rideAdvance: walk d from 0 to length, done exactly when d≥length, final position = exit
  let d = 0, r, steps = 0, doneAt = -1;
  const dt = 1 / 60;
  while (steps < 10000) { r = rideAdvance(d, rail, dt); d = r.d; steps++; if (r.done) { doneAt = steps; break; } ok(d < rail.length, "rideAdvance not done while d<length"); }
  ok(doneAt > 0 && near(d, rail.length, 1e-9), "rideAdvance reaches length and reports done");
  ok(near(r.x, 0, 1e-9) && near(r.y, 0, 1e-9), "rideAdvance lands on the exit");
  ok(near(Math.hypot(r.dir.x, r.dir.y), 1), "rideAdvance exit dir is unit");

  // FAIL-OPEN: degenerate specs never throw and never capture
  let threw = false;
  try {
    for (const bad of [null, {}, { path: [{ x: 1, y: 1 }], width: 1, speed: 1 }, { path: [{ x: NaN, y: 0 }, { x: 1, y: 1 }], width: 1, speed: 1 }, { path: [{ x: 0, y: 0 }, { x: 1, y: 1 }], width: 0, speed: 5 }, { path: [{ x: 0, y: 0 }, { x: 1, y: 1 }], width: 2, speed: -1 }]) {
      const nr = makeRail(bad);
      ok(nr.length === 0, "no-op rail has length 0");
      ok(nr.captureZone(0, 0) === false && nr.captureZone(5, 5) === false, "no-op captureZone always false");
      ok(nr.closest(3, 3).dist === Infinity, "no-op closest dist = Infinity");
      const ns = nr.sample(123); ok(_fin(ns.x) && _fin(ns.y) && near(Math.hypot(ns.dir.x, ns.dir.y), 1), "no-op sample → entry with unit dir, no NaN");
      ok(rideAdvance(0, nr, dt).done === true, "no-op rideAdvance done immediately");
    }
  } catch (_e) { threw = true; }
  ok(!threw, "degenerate specs never throw");

  // off-the-end / coincident robustness — no NaN, no throw
  const coincident = makeRail({ path: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 4, y: 0 }], width: 1, speed: 10 });
  ok(near(coincident.length, 4) && _fin(coincident.sample(0).dir.x), "coincident start point handled (no NaN tangent)");
  ok(_fin(rail.closest(1000, -1000).dist) && near(rail.sample(99999).x, 0) && near(rail.sample(99999).y, 0), "point off the end + d past the end handled");

  if (fails) { console.log("rails.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("rails.mjs self-test PASSED — rail centerline (arc-length length/sample/exitDir) + clamped-projection closest/captureZone + rideAdvance arc-length integrator, deterministic, fail-open.");
}
