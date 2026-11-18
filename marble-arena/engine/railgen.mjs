// marble-arena/engine/railgen.mjs — the PROCEDURAL generator of pinball RAIL specs. It emits plain rail SPEC objects (the
// frozen shape below); another module consumes them to draw/ride the rails. The headline use is the RESCUE rail: a smooth
// bowed centerline from a CATCH point (near a seat's rim) to a DROP point (the arena center), so an out-of-bounds marble can
// be caught and dropped back into play.
//
// Rotate-45 (the Rook Home Editor's procedural path gen, drlg._curvedCenterline + pathgeom.flattenPath, reconstructed in this
// project's sim-plane idiom): a rail centerline is a cubic bezier whose two control handles sit ~33% and ~66% along the CHORD,
// each offset PERPENDICULAR to the chord by `bow · chordLength` — so the rail arcs instead of running straight. We flatten the
// bezier to an even-arc-length polyline (endpoints included). The seeded per-seat bow is the editor's `_bendFor` integer hash.
//
// Coordinate convention: EVERYTHING is the sim PLANE {x, y}. No z. Pure: no DOM, no THREE, no Date, no Math.random — any
// variation is a seeded deterministic hash (same arena+seed ⇒ byte-identical specs). Fail-open: junk ⇒ a safe path / [], never
// a throw. No imports — this module only produces data.
//
// THE FROZEN RAIL SPEC (match exactly — a consumer reads this shape):
//   { id:string, path:[{x,y},...], width:number, speed:number, exitSpeed:number, kind:"rescue"|"feed" }

// ── finite-number + point guards (fail-open) ──
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _pos = (v, d) => { const x = +v; return (Number.isFinite(x) && x > 0) ? x : d; };   // width/speed/exitSpeed must be finite > 0
const _finite = (v) => Number.isFinite(+v);
const _pt = (p, dx, dy) => ({ x: _n(p && p.x, dx), y: _n(p && p.y, dy) });

// cubic bezier p0→p3 (controls c1,c2) evaluated at t∈[0,1].
function _cubicAt(p0, c1, c2, p3, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + e * p3.x, y: a * p0.y + b * c1.y + c * c2.y + e * p3.y };
}

// deterministic per-seat BOW from (seed, index) — the editor's `_bendFor` integer hash, reconstructed. Returns a signed
// multiple of `base` (magnitude 0.5..1.5 × base, side varies per seat) so rails curve reproducibly AND differ between seats
// and between seeds. base=0 ⇒ 0 (a straight rail), so this never breaks the straight special case.
function _bowFor(seed, i, base) {
  let h = ((seed >>> 0) ^ Math.imul((i | 0) + 1, 0x9e3779b9)) >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  const u = (h >>> 0) / 4294967296;               // [0,1)
  const sign = (h & 1) ? 1 : -1;
  const b = Number.isFinite(base) ? Math.abs(base) : 0.35;
  return sign * b * (0.5 + u);
}

// is this seat flagged closed? Fail-open to OPEN if the arena exposes nothing we recognize (spec: emit for all seats then).
function _isClosed(arena, seat, idx) {
  if (seat && (seat.closed === true || seat.isClosed === true)) return true;
  const c = arena && arena.closed;
  if (c) {
    if (typeof c.has === "function") { try { if (c.has(idx)) return true; } catch (_e) {} }
    else if (Array.isArray(c) && c.includes(idx)) return true;
  }
  if (arena && typeof arena.isClosed === "function") { try { if (arena.isClosed(idx)) return true; } catch (_e) {} }
  if (arena && typeof arena.isClosedIndex === "function") { try { if (arena.isClosedIndex(idx)) return true; } catch (_e) {} }
  return false;
}

// ── rescueRail(opts) → ONE spec. A smooth BOWED centerline from `from` to `to`. ──
// opts: { from:{x,y}, to:{x,y}, bow=0.35, width=1.4, speed=22, exitSpeed=16, id="rescue", samples=12 }
// Deterministic (no rng — the bow is a fixed function of the inputs). Fail-open: coincident from/to or bad numbers → a safe
// 2-point straight path.
export function rescueRail(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const id = (o.id != null) ? String(o.id) : "rescue";
  const width = _pos(o.width, 1.4);
  const speed = _pos(o.speed, 22);
  const exitSpeed = _pos(o.exitSpeed, 16);
  const bow = Math.max(-8, Math.min(8, _n(o.bow, 0.35)));                     // clamp: an astronomical bow would fling the catch point to infinity
  const samples = Math.max(2, Math.min(256, Math.round(_n(o.samples, 12))));   // clamp: the resampler is O(samples²); an unbounded value hangs (fail-open promise)
  const from = _pt(o.from, 0, 0);
  const to = _pt(o.to, 0, 0);

  const spec = (path) => ({ id, path, width, speed, exitSpeed, kind: "rescue" });
  const straight = () => spec([{ x: from.x, y: from.y }, { x: to.x, y: to.y }]);

  const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy);
  if (!(L > 1e-9) || !Number.isFinite(bow)) return straight();   // coincident / bad → safe straight 2-pointer

  // control handles 33% & 66% along the chord, each bowed perpendicular by bow·chordLength → the arc.
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux, off = bow * L;
  const c1 = { x: from.x + ux * 0.33 * L + nx * off, y: from.y + uy * 0.33 * L + ny * off };
  const c2 = { x: from.x + ux * 0.66 * L + nx * off, y: from.y + uy * 0.66 * L + ny * off };

  // flatten the bezier to a FINE polyline with cumulative arc length, then resample at even arc-length.
  const fine = Math.max(32, samples * 8);
  const pts = [{ x: from.x, y: from.y }], cum = [0];
  let total = 0, prev = pts[0];
  for (let i = 1; i <= fine; i++) {
    const p = (i === fine) ? { x: to.x, y: to.y } : _cubicAt(from, c1, c2, to, i / fine);
    total += Math.hypot(p.x - prev.x, p.y - prev.y);
    pts.push(p); cum.push(total); prev = p;
  }
  if (!(total > 1e-9)) return straight();

  const path = [];
  for (let k = 0; k < samples; k++) {
    if (k === 0) { path.push({ x: from.x, y: from.y }); continue; }         // endpoints exact
    if (k === samples - 1) { path.push({ x: to.x, y: to.y }); continue; }
    const target = total * k / (samples - 1);
    let j = 1; while (j < cum.length && cum[j] < target) j++;
    const seg0 = cum[j - 1], seg1 = j < cum.length ? cum[j] : total;
    const t = (seg1 - seg0) > 1e-12 ? (target - seg0) / (seg1 - seg0) : 0;
    const a = pts[j - 1], b = pts[j] || pts[pts.length - 1];
    path.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  return spec(path);
}

// ── railsForArena(arena, opts) → [spec]. One rescue rail per OPEN seat: CATCH near the seat's rim, DROP at the center. ──
// opts: { seed=1, width=1.4, speed=22, exitSpeed=16, bow=0.35, drop="center" }
// Catch point = goalCenter nudged toward center (·0.92, clamped inside radius). Drop = (0,0) unless opts.drop is {x,y}. Each
// rail gets a unique id (rescue{index}) and a bow varied deterministically per seat from `seed`. Skips closed seats if the
// arena exposes that; else emits for all. Returns the array (possibly empty), never throws.
export function railsForArena(arena, opts) {
  try {
    const a = (arena && typeof arena === "object") ? arena : null;
    if (!a) return [];
    const seats = Array.isArray(a.seats) ? a.seats : [];
    const o = (opts && typeof opts === "object") ? opts : {};
    const seed = (_n(o.seed, 1) >>> 0) || 1;
    const width = _pos(o.width, 1.4);
    const speed = _pos(o.speed, 22);
    const exitSpeed = _pos(o.exitSpeed, 16);
    const baseBow = _n(o.bow, 0.35);
    const radius = _pos(a.radius, Infinity);   // for clamping the catch inside the rim; unknown ⇒ no clamp
    const drop = (o.drop && typeof o.drop === "object" && _finite(o.drop.x) && _finite(o.drop.y))
      ? { x: +o.drop.x, y: +o.drop.y } : { x: 0, y: 0 };

    const out = [];
    for (const s of seats) {
      if (!s || typeof s !== "object") continue;
      const idx = _n(s.index, out.length) | 0;
      if (_isClosed(a, s, idx)) continue;
      const gc = s.goalCenter || (s.edge && s.edge.goal && s.edge.goal.center);
      if (!gc || !_finite(gc.x) || !_finite(gc.y)) continue;
      let cx = (+gc.x) * 0.92, cy = (+gc.y) * 0.92;   // just inside the rim, toward center
      if (Number.isFinite(radius)) {
        const rr = Math.hypot(cx, cy);
        if (rr > radius * 0.98) { const k = (radius * 0.95) / (rr || 1); cx *= k; cy *= k; }   // keep it inside
      }
      out.push(rescueRail({
        from: { x: cx, y: cy }, to: { x: drop.x, y: drop.y },
        bow: _bowFor(seed, idx, baseBow), width, speed, exitSpeed, id: "rescue" + idx,
      }));
    }
    return out;
  } catch (_e) { return []; }
}

// ── guarded self-test — `node engine/railgen.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/railgen.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  // signed perpendicular distance of p from the straight chord a→b (0 ⇒ on the chord).
  const perpDist = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1; return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / L; };

  // ── rescueRail: a BOWED rail from (9,-6) to (0,0). ──
  const from = { x: 9, y: -6 }, to = { x: 0, y: 0 };
  const r = rescueRail({ from, to, bow: 0.35, samples: 12 });
  ok(r.path.length === 12, "rescueRail yields `samples` points, got " + r.path.length);
  ok(r.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), "all path points finite");
  ok(r.path[0].x === from.x && r.path[0].y === from.y, "path starts at `from`");
  const last = r.path[r.path.length - 1];
  ok(last.x === to.x && last.y === to.y, "path ends at `to`");
  const mid = r.path[Math.floor(r.path.length / 2)];
  ok(perpDist(mid, from, to) > 0.1, "★ bow worked: a MIDDLE point is OFF the straight chord (perp dist " + perpDist(mid, from, to).toFixed(3) + " > 0)");
  ok(r.width > 0 && r.speed > 0 && r.exitSpeed > 0 && r.kind === "rescue", "spec fields finite > 0, kind 'rescue'");

  // ── null control: bow=0 → the path is (near) straight. ──
  const rs = rescueRail({ from, to, bow: 0, samples: 12 });
  ok(rs.path.every((p) => perpDist(p, from, to) < 1e-6), "★ null control: bow=0 → every point lies on the chord (straight)");

  // ── railsForArena on a fake 4-seat arena. ──
  const arena = { N: 4, radius: 10, seats: [
    { index: 0, goalCenter: { x: 0, y: -10 }, edge: { goal: { center: { x: 0, y: -10 }, dir: { x: 1, y: 0 }, outward: { x: 0, y: -1 }, width: 3 } } },
    { index: 1, goalCenter: { x: 10, y: 0 },  edge: { goal: { center: { x: 10, y: 0 },  dir: { x: 0, y: 1 }, outward: { x: 1, y: 0 },  width: 3 } } },
    { index: 2, goalCenter: { x: 0, y: 10 },  edge: { goal: { center: { x: 0, y: 10 },  dir: { x: -1, y: 0 }, outward: { x: 0, y: 1 }, width: 3 } } },
    { index: 3, goalCenter: { x: -10, y: 0 }, edge: { goal: { center: { x: -10, y: 0 }, dir: { x: 0, y: -1 }, outward: { x: -1, y: 0 }, width: 3 } } },
  ] };
  const rails = railsForArena(arena, { seed: 7 });
  ok(rails.length === 4, "railsForArena → 4 specs (one per open seat), got " + rails.length);
  ok(rails.every((s) => { const e = s.path[s.path.length - 1]; return Math.abs(e.x) < 1e-9 && Math.abs(e.y) < 1e-9; }), "★ every rail path ENDS at the center (0,0)");
  ok(new Set(rails.map((s) => s.id)).size === 4 && rails.every((s) => /^rescue\d+$/.test(s.id)), "ids unique (rescue{index})");
  ok(rails.every((s) => s.path.length >= 2 && s.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) && s.width > 0 && s.speed > 0 && s.exitSpeed > 0), "every rail: ≥2 finite points, width/speed/exitSpeed > 0");

  // ── DETERMINISM: same arena+seed → byte-identical; a different seed → different bows. ──
  const j1 = JSON.stringify(railsForArena(arena, { seed: 7 }));
  const j2 = JSON.stringify(railsForArena(arena, { seed: 7 }));
  ok(j1 === j2, "★★ determinism: same arena+seed twice → byte-identical JSON");
  const j3 = JSON.stringify(railsForArena(arena, { seed: 99 }));
  ok(j3 !== j1, "★ a different seed → different bows (not identical)");

  // ── FAIL-OPEN: never throw on junk; safe shapes out. ──
  let threw = false;
  try { rescueRail({}); rescueRail(); rescueRail(null); railsForArena(null); railsForArena(undefined); railsForArena({}); railsForArena("nope"); } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: rescueRail({}) / railsForArena(null) never throw");
  // BOUNDED: a junk samples/bow is CLAMPED (the resampler is O(samples²) — an unbounded value would hang the whole sim)
  const t0 = Date.now(); const big = rescueRail({ from: { x: 9, y: -6 }, to: { x: 0, y: 0 }, samples: 1e6, bow: 1e9 });
  ok(big.path.length <= 256 && (Date.now() - t0) < 500, "★ samples clamped (≤256) → no O(n²) hang (" + big.path.length + " pts, " + (Date.now() - t0) + "ms)");
  ok(big.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 1e6 && Math.abs(p.y) < 1e6), "★ astronomical bow clamped → the catch path stays finite + sane");
  const empty = rescueRail({});
  ok(empty.path.length >= 2 && empty.path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), "rescueRail({}) → a safe ≥2-point path");
  ok(Array.isArray(railsForArena(null)) && railsForArena(null).length === 0, "railsForArena(null) → [] (array, empty)");

  if (fails) { console.log("railgen.mjs self-test — " + fails + " FAIL(s)"); process.exit(1); }
  console.log("railgen.mjs self-test PASSED — procedural pinball RAIL specs: rescueRail builds a BOWED cubic-bezier centerline (handles 33%/66% along the chord, perpendicular bow·chordLength) flattened to even-arc-length samples (endpoints exact); railsForArena emits one rescue rail per OPEN seat (catch near the rim → drop at center) with a seeded per-seat bow; byte-deterministic per arena+seed; fail-open on junk.");
}
