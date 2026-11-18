// marble-arena/engine/railkinds.mjs — two PROCEDURAL pinball RAIL kinds, siblings to railgen.rescueRail. Emits plain rail SPEC
// objects (the frozen shape below) consumed by makeRail (engine/rails.mjs) + the sim. Data/shape ONLY; the catch/meter/route
// logic is wired separately. Marbles-on-Stream taxonomy: a FUNNEL is a capture CONE that converges a wide mouth to a single
// metered drop (a feed-lane that drips marbles out one at a time); a SPLIT is one entry → N exits (the 1→3 "trident" fork).
//
// Rotate-45 (reusing railgen's substrate at an offset): same bowed-cubic-bezier centerline (control handles 33%/66% along the
// CHORD, each offset PERPENDICULAR by bow·chordLength, flattened to even-arc-length samples, endpoints exact). A funnel is a
// short converging bowl to ONE drop + a wide capture `width` + a `meterMs` release interval. A split is ONE entry rail whose
// exit point fans out into N `feed` exit rails, carrying `exits` (the exit ids) + `pick` (how the sim chooses) as pass-through.
//
// Coordinate convention: EVERYTHING is the sim PLANE {x, y}. No z. PURE: no DOM, no THREE, no Date, no Math.random — any
// variation is a seeded deterministic hash. Deterministic (same opts ⇒ byte-identical specs). Fail-open: junk ⇒ a safe path /
// []/ entry-only, never a throw.
//
// THE FROZEN RAIL SPEC (match railgen exactly, plus the new optional fields):
//   { id:string, path:[{x,y},...], width:number, speed:number, exitSpeed:number, kind:string, ...extra }
//   funnel extra: meterMs:number ; split entry extra: exits:[ids], pick:string ; exit rail: kind:"feed"

// ── finite-number + point guards (fail-open) ──
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _pos = (v, d) => { const x = +v; return (Number.isFinite(x) && x > 0) ? x : d; };   // width/speed/exitSpeed must be finite > 0
const _pt = (p, dx, dy) => ({ x: _n(p && p.x, dx), y: _n(p && p.y, dy) });

// cubic bezier p0→p3 (controls c1,c2) evaluated at t∈[0,1].
function _cubicAt(p0, c1, c2, p3, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + e * p3.x, y: a * p0.y + b * c1.y + c * c2.y + e * p3.y };
}

// ── a BOWED cubic-bezier centerline from `from` to `to`, flattened to even-arc-length `samples` points (endpoints exact). ──
// The railgen substrate, reconstructed here so this module imports nothing. bow=0 ⇒ (near) straight. Coincident / bad numbers ⇒
// a safe 2-point straight path. Always ≥2 finite points.
function _bowedPath(from, to, bow, samples) {
  const straight = () => [{ x: from.x, y: from.y }, { x: to.x, y: to.y }];
  const b = Math.max(-8, Math.min(8, _n(bow, 0)));
  const ns = Math.max(2, Math.min(256, Math.round(_n(samples, 14))));   // clamp: the resampler is O(samples²); unbounded hangs
  const dx = to.x - from.x, dy = to.y - from.y, L = Math.hypot(dx, dy);
  if (!(L > 1e-9) || !Number.isFinite(b)) return straight();

  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux, off = b * L;
  const c1 = { x: from.x + ux * 0.33 * L + nx * off, y: from.y + uy * 0.33 * L + ny * off };
  const c2 = { x: from.x + ux * 0.66 * L + nx * off, y: from.y + uy * 0.66 * L + ny * off };

  const fine = Math.max(32, ns * 8);
  const pts = [{ x: from.x, y: from.y }], cum = [0];
  let total = 0, prev = pts[0];
  for (let i = 1; i <= fine; i++) {
    const p = (i === fine) ? { x: to.x, y: to.y } : _cubicAt(from, c1, c2, to, i / fine);
    total += Math.hypot(p.x - prev.x, p.y - prev.y);
    pts.push(p); cum.push(total); prev = p;
  }
  if (!(total > 1e-9)) return straight();

  const path = [];
  for (let k = 0; k < ns; k++) {
    if (k === 0) { path.push({ x: from.x, y: from.y }); continue; }         // endpoints exact
    if (k === ns - 1) { path.push({ x: to.x, y: to.y }); continue; }
    const target = total * k / (ns - 1);
    let j = 1; while (j < cum.length && cum[j] < target) j++;
    const seg0 = cum[j - 1], seg1 = j < cum.length ? cum[j] : total;
    const t = (seg1 - seg0) > 1e-12 ? (target - seg0) / (seg1 - seg0) : 0;
    const a = pts[j - 1], bb = pts[j] || pts[pts.length - 1];
    path.push({ x: a.x + (bb.x - a.x) * t, y: a.y + (bb.y - a.y) * t });
  }
  return path;
}

// ── funnelRail(opts) → ONE spec, kind:"funnel". A capture CONE: a wide mouth converging to a single metered drop. ──
// opts: { mouth:{x,y}, drop:{x,y}, mouthWidth=4, speed=18, exitSpeed=14, meterMs=350, samples=14, id="funnel" }
// width = mouthWidth (the wide capture zone); meterMs = the release interval the sim uses to drip marbles out one at a time.
// A short bowl: bow the converging path a little so it reads as a cone, not a straight chute. Deterministic, fail-open.
export function funnelRail(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const id = (o.id != null) ? String(o.id) : "funnel";
  const width = _pos(o.mouthWidth, 4);
  const speed = _pos(o.speed, 18);
  const exitSpeed = _pos(o.exitSpeed, 14);
  const meterMs = _pos(o.meterMs, 350);
  const samples = Math.max(2, Math.min(256, Math.round(_n(o.samples, 14))));
  const mouth = _pt(o.mouth, 0, 0);
  const drop = _pt(o.drop, 0, 0);

  // a gentle fixed bow so the bowl curves (a cone), independent of inputs → deterministic + no rng.
  const path = _bowedPath(mouth, drop, 0.22, samples);
  return { id, path, width, speed, exitSpeed, kind: "funnel", meterMs };
}

// ── splitRail(opts) → [entry, ...exitRails]. ONE entry rail → N exit `feed` rails forking from the entry's exit point. ──
// opts: { from:{x,y}, to:{x,y}, exits:[{x,y},...] (2–4), width=1.4, speed=22, exitSpeed=16, id="split", pick="balance" }
// entry: kind:"split", path from→to (the fork point), carries exits:[exit ids] + pick (pass-through — the sim chooses). Each
// exit rail: id `${id}_e{k}`, kind:"feed", path STARTS at `to` (the fork point) bowing out to that exit's drop. Clamp 2..4
// exits. Fail-open: no/empty exits → just the entry; junk → [], never throw.
export function splitRail(opts) {
  try {
    if (!opts || typeof opts !== "object") return [];   // junk (non-object) → [] ; a {} with no exits → entry-only below
    const o = opts;
    const id = (o.id != null) ? String(o.id) : "split";
    const width = _pos(o.width, 1.4);
    const speed = _pos(o.speed, 22);
    const exitSpeed = _pos(o.exitSpeed, 16);
    const pick = (o.pick === "lane" || o.pick === "random" || o.pick === "balance") ? o.pick : "balance";
    const from = _pt(o.from, 0, 0);
    const to = _pt(o.to, 0, 0);

    const rawExits = Array.isArray(o.exits) ? o.exits : [];
    // keep only well-formed exit points, then clamp to 2..4 (default from exits.length). <2 valid ⇒ no fork.
    const valid = rawExits.filter((e) => e && Number.isFinite(+e.x) && Number.isFinite(+e.y)).map((e) => ({ x: +e.x, y: +e.y }));
    const exits = valid.slice(0, 4);

    // entry rail: a straight run from the mouth to the fork point.
    const entryPath = _bowedPath(from, to, 0, Math.max(2, Math.min(256, Math.round(_n(o.samples, 2)))));

    if (exits.length < 2) {
      // no (usable) fork → just the entry, carrying an empty exits list. (empty input array ⇒ entry-only too.)
      return [{ id, path: entryPath, width, speed, exitSpeed, kind: "split", exits: [], pick }];
    }

    const exitIds = exits.map((_e, k) => `${id}_e${k}`);
    const entry = { id, path: entryPath, width, speed, exitSpeed, kind: "split", exits: exitIds, pick };

    const out = [entry];
    const n = exits.length;
    for (let k = 0; k < n; k++) {
      // deterministic bow: fan the lanes out symmetrically around straight (ends bow more, center stays straight).
      const spread = (n > 1) ? (k / (n - 1)) * 2 - 1 : 0;   // -1..+1 across the fan
      const bow = spread * 0.3;
      const path = _bowedPath(to, exits[k], bow, Math.max(2, Math.min(256, Math.round(_n(o.samples, 14)))));
      out.push({ id: exitIds[k], path, width, speed, exitSpeed, kind: "feed" });
    }
    return out;
  } catch (_e) { return []; }
}

// ── guarded self-test — `node engine/railkinds.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/railkinds.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const allFinite = (path) => path.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const perpDist = (p, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1; return Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / L; };

  // ── funnelRail: a capture cone from the mouth to the drop, wide mouth + metered release. ──
  const fMouth = { x: -6, y: 8 }, fDrop = { x: 0, y: 0 };
  const f = funnelRail({ mouth: fMouth, drop: fDrop, mouthWidth: 5, meterMs: 300 });
  ok(f.kind === "funnel", "funnelRail kind 'funnel'");
  ok(f.width === 5, "funnelRail width = mouthWidth (5), got " + f.width);
  ok(f.meterMs === 300, "funnelRail meterMs carried (300), got " + f.meterMs);
  ok(f.path.length >= 2, "funnelRail path has ≥2 points, got " + f.path.length);
  ok(allFinite(f.path), "funnelRail path all finite");
  ok(f.path[0].x === fMouth.x && f.path[0].y === fMouth.y, "funnelRail path starts at the mouth");
  const fLast = f.path[f.path.length - 1];
  ok(fLast.x === fDrop.x && fLast.y === fDrop.y, "funnelRail path ends at the drop");
  const fMid = f.path[Math.floor(f.path.length / 2)];
  ok(perpDist(fMid, fMouth, fDrop) > 1e-3, "★ funnel curves: a mid point is OFF the straight chord (perp " + perpDist(fMid, fMouth, fDrop).toFixed(3) + ")");
  ok(f.speed > 0 && f.exitSpeed > 0 && f.width > 0 && f.meterMs > 0, "funnel fields finite > 0");

  // ── splitRail: 1 entry + 3 exits forking from the fork point. ──
  const sFrom = { x: 0, y: 8 }, sTo = { x: 0, y: 3 };
  const sExits = [{ x: -6, y: -6 }, { x: 0, y: -7 }, { x: 6, y: -6 }];
  const sp = splitRail({ from: sFrom, to: sTo, exits: sExits, pick: "balance" });
  ok(Array.isArray(sp) && sp.length === 4, "splitRail → 4 specs (1 entry + 3 exits), got " + (Array.isArray(sp) ? sp.length : typeof sp));
  const entry = sp[0];
  ok(entry.kind === "split", "entry.kind 'split'");
  ok(entry.pick === "balance", "entry.pick 'balance'");
  ok(Array.isArray(entry.exits) && entry.exits.length === 3, "entry.exits has 3 ids, got " + (entry.exits && entry.exits.length));
  const exitRails = sp.slice(1);
  ok(entry.exits.every((idv, k) => idv === exitRails[k].id), "★ entry.exits = the 3 exit rail ids (in order)");
  ok(exitRails.every((r) => r.kind === "feed"), "each exit rail kind 'feed'");
  ok(exitRails.every((r) => r.path[0].x === sTo.x && r.path[0].y === sTo.y), "★ each exit path[0] == the fork point `to`");
  ok(exitRails.every((r, k) => { const l = r.path[r.path.length - 1]; return l.x === sExits[k].x && l.y === sExits[k].y; }), "★ each exit path[last] == its drop point");
  ok(exitRails.every((r) => r.path.length >= 2 && allFinite(r.path) && r.width > 0 && r.speed > 0 && r.exitSpeed > 0), "every exit rail: ≥2 finite points, fields > 0");
  ok(entry.path.length >= 2 && allFinite(entry.path), "entry path ≥2 finite points");

  // ── DETERMINISM: same opts → byte-identical JSON. ──
  const fj1 = JSON.stringify(funnelRail({ mouth: fMouth, drop: fDrop, mouthWidth: 5, meterMs: 300 }));
  const fj2 = JSON.stringify(funnelRail({ mouth: fMouth, drop: fDrop, mouthWidth: 5, meterMs: 300 }));
  ok(fj1 === fj2, "★★ determinism: funnelRail same opts twice → byte-identical JSON");
  const sj1 = JSON.stringify(splitRail({ from: sFrom, to: sTo, exits: sExits, pick: "balance" }));
  const sj2 = JSON.stringify(splitRail({ from: sFrom, to: sTo, exits: sExits, pick: "balance" }));
  ok(sj1 === sj2, "★★ determinism: splitRail same opts twice → byte-identical JSON");

  // ── clamp: 5 exits → 4. ──
  const clamped = splitRail({ from: sFrom, to: sTo, exits: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }, { x: 4, y: 4 }, { x: 5, y: 5 }] });
  ok(clamped.length === 5, "★ 5 exits clamped to 4 (1 entry + 4 exits), got " + clamped.length);

  // ── FAIL-OPEN: never throw on junk; safe shapes out. ──
  let threw = false;
  try {
    funnelRail({}); funnelRail(); funnelRail(null); funnelRail("nope");
    splitRail({}); splitRail(); splitRail(null); splitRail("nope");
    splitRail({ from: sFrom, to: sTo, exits: [] });
    splitRail({ from: sFrom, to: sTo });
  } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: funnelRail/splitRail on junk never throw");
  const fEmpty = funnelRail({});
  ok(fEmpty.kind === "funnel" && fEmpty.path.length >= 2 && allFinite(fEmpty.path) && fEmpty.width > 0 && fEmpty.speed > 0 && fEmpty.exitSpeed > 0 && fEmpty.meterMs > 0, "funnelRail({}) → a safe funnel spec");
  const sNo = splitRail({ from: sFrom, to: sTo, exits: [] });
  ok(Array.isArray(sNo) && sNo.length === 1 && sNo[0].kind === "split" && sNo[0].exits.length === 0, "★ splitRail with empty exits → just the entry (no fork)");
  const sJunk = splitRail("nope");
  ok(Array.isArray(sJunk) && sJunk.length === 0, "splitRail(junk) → [] (array, empty)");
  const sBadExits = splitRail({ from: sFrom, to: sTo, exits: [{ x: NaN, y: 0 }, { x: 1 }, "x"] });
  ok(Array.isArray(sBadExits) && sBadExits.length === 1 && sBadExits[0].exits.length === 0, "splitRail: all-bad exit points → entry-only");

  if (fails) { console.log("railkinds.mjs self-test — " + fails + " FAIL(s)"); process.exit(1); }
  console.log("railkinds.mjs self-test PASSED — two procedural pinball RAIL kinds: funnelRail emits a capture-cone spec (wide `mouthWidth` capture zone, bowed bowl mouth→drop, `meterMs` drip interval, kind 'funnel'); splitRail emits [entry 'split' + N 'feed' exit rails] forking from the entry's exit point (entry carries the exit ids + `pick`, each exit bows from the fork point to its drop, 2..4 clamped); byte-deterministic per opts; fail-open on all junk.");
}
