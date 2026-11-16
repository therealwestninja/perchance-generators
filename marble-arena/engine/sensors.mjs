// marble-arena/engine/sensors.mjs — PURE collision-response for three PASS-THROUGH / TRIGGER "sensor" furniture types
// (SPEC: pinball sensors). The authoritative sim (sim.mjs) owns the obstacle loop + the saucer's timed release; this file
// owns the per-contact math. No DOM, no imports, deterministic (no Math.random / Date.now — timing comes from the passed `now`).
//
// Rotate-45: the existing solid obstacles REFLECT; these three reuse the same contact test but branch on effect —
//   gate   — a one-way segment: passes when velocity is on the `pass` side of the normal, else REFLECT.
//   saucer — capture-hold-eject: zero velocity, stamp `_held*` + precomputed `_eject*` for the sim to fire on release.
//   magnet — attract: add velocity toward center ∝ strength·(1−d/r)·dt (frame-rate independent), throttled event.
//
// The function returns { reflect, event }: the sim does the bounce when reflect, and pushes event (or null) to its FX/score
// stream. Fields this file MAY mutate on the marble: vx, vy, _heldUntil, _heldX, _heldY, _ejectVx, _ejectVy, _magCd. Never `o`.

// unit perpendicular (right-hand normal) of a→b; zero-length-safe.
function segNormal(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1e-9;
  return { x: dy / l, y: -dx / l };
}

// squared distance from point p to segment a→b (avoid a sqrt when only comparing to a radius).
function distToSeg(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 1e-18 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = a.x + t * dx, cy = a.y + t * dy;
  return Math.hypot(px - cx, py - cy);
}

const sign = (v) => (v > 0 ? 1 : v < 0 ? -1 : 0);

/**
 * sensorEffect(o, m, cfg, dt, now) → { reflect:boolean, event:(object|null) }
 * PURE per-contact response for a "gate" | "saucer" | "magnet" obstacle. Unknown type → no-op.
 */
export function sensorEffect(o, m, cfg, dt, now) {
  const NONE = { reflect: false, event: null };
  if (!o || !m) return NONE;
  const rad = (cfg && cfg.marbleRadius != null) ? cfg.marbleRadius : 0.42;

  if (o.type === "gate") {
    // only acts when the marble actually overlaps the segment
    if (distToSeg(m.x, m.y, o.a, o.b) >= rad) return NONE;
    const n = segNormal(o.a, o.b);
    const pass = (o.pass === 1 || o.pass === -1) ? o.pass : 1;   // default pass side
    const s = sign(m.vx * n.x + m.vy * n.y);
    // moving along the pass side of the normal → free pass; the other side (or edge-on) → reflect.
    if (s === pass) return NONE;
    return { reflect: true, event: null };
  }

  if (o.type === "saucer") {
    const r = o.r != null ? o.r : 0;
    const d = Math.hypot(m.x - o.x, m.y - o.y);
    if (d >= r) return NONE;
    // already held → don't re-trigger
    if (m._heldUntil && now < m._heldUntil) return NONE;
    const holdMs = o.holdMs != null ? o.holdMs : 700;
    const ejectSpeed = o.ejectSpeed != null ? o.ejectSpeed : 14;
    let ex, ey;
    if (o.ejectAngle != null) {
      ex = Math.cos(o.ejectAngle) * ejectSpeed;
      ey = Math.sin(o.ejectAngle) * ejectSpeed;
    } else {
      // toward arena center (origin): direction (-o.x, -o.y) normalized
      const l = Math.hypot(o.x, o.y) || 1e-9;
      ex = (-o.x / l) * ejectSpeed;
      ey = (-o.y / l) * ejectSpeed;
    }
    m.vx = 0; m.vy = 0;
    m._heldUntil = now + holdMs;
    m._heldX = o.x; m._heldY = o.y; m._heldR = r;   // _heldR lets the sim eject to the saucer EDGE (no instant re-capture)
    m._ejectVx = ex; m._ejectVy = ey;
    return {
      reflect: false,
      event: { type: "saucer", id: m.id, x: o.x, y: o.y, by: m.owner, points: (o.points != null ? o.points : 150) },
    };
  }

  if (o.type === "magnet") {
    const r = o.r != null ? o.r : 0;
    const dx = o.x - m.x, dy = o.y - m.y;
    const d = Math.hypot(dx, dy);
    if (d >= r || d <= 1e-9) return NONE;            // outside range, or AT center → no pull
    const strength = o.strength != null ? o.strength : 20;
    const nx = dx / d, ny = dy / d;
    const a = strength * (1 - d / r) * dt;           // dt → frame-rate independent
    m.vx += nx * a; m.vy += ny * a;
    // throttle the event to ~once / 250ms per marble
    let event = null;
    if (!m._magCd || now >= m._magCd) {
      m._magCd = now + 250;
      event = { type: "magnet", id: m.id, x: o.x, y: o.y };
    }
    return { reflect: false, event };
  }

  return NONE;
}

// ── guarded self-test — `node engine/sensors.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/sensors.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const cfg = { marbleRadius: 0.42 };
  const mk = (p) => Object.assign({ id: 1, owner: 0, x: 0, y: 0, vx: 0, vy: 0, spin: 0, state: "live", settled: false }, p);

  // ── GATE ── horizontal segment on the x-axis from (-1,0) to (1,0). normal of a→b = (dy,-dx)/l = (0,-1) → points -Y.
  const gate = { type: "gate", a: { x: -1, y: 0 }, b: { x: 1, y: 0 }, pass: -1 };
  // overlapping, moving -Y (dot with normal (0,-1) = +vy·-1... let's just compute): vy=-5 → dot = (-5)*(-1)=+5 → sign +1.
  // pass side is where sign === o.pass. Choose a marble whose velocity sign matches pass=-1 → passes.
  {
    const pass = sensorEffect(gate, mk({ x: 0, y: 0, vy: 5 }), cfg, 0.016, 1000);   // dot=(5)*(-1)=-5 → sign -1 === pass
    ok(pass.reflect === false && pass.event === null, "GATE: pass-side marble is not reflected");
    const block = sensorEffect(gate, mk({ x: 0, y: 0, vy: -5 }), cfg, 0.016, 1000); // dot=+5 → sign +1 ≠ pass(-1)
    ok(block.reflect === true, "GATE: blocked-side marble reflects");
    const away = sensorEffect(gate, mk({ x: 0, y: 5, vy: -5 }), cfg, 0.016, 1000);  // far from segment → no overlap
    ok(away.reflect === false && away.event === null, "GATE: only acts when overlapping the segment");
  }

  // ── SAUCER ── at (3,0), r=1. entering zeroes velocity, sets _held* + _eject* toward center (−X here), event with by+points.
  {
    const sauc = { type: "saucer", x: 3, y: 0, r: 1, holdMs: 700, ejectSpeed: 14 };
    const m = mk({ id: 7, owner: 2, x: 3, y: 0, vx: 9, vy: 2 });
    const res = sensorEffect(sauc, m, cfg, 0.016, 5000);
    ok(m.vx === 0 && m.vy === 0, "SAUCER: capture zeroes velocity");
    ok(m._heldUntil === 5700, "SAUCER: _heldUntil = now + holdMs");
    ok(m._heldX === 3 && m._heldY === 0, "SAUCER: stamps _heldX/_heldY");
    ok(m._ejectVx < 0 && Math.abs(m._ejectVx) > 1e-6 && Math.abs(m._ejectVy) < 1e-6,
      "SAUCER: eject velocity points toward center (−X), nonzero");
    ok(Math.hypot(m._ejectVx, m._ejectVy) > 13.9 && Math.hypot(m._ejectVx, m._ejectVy) < 14.1, "SAUCER: eject speed = ejectSpeed");
    ok(res.event && res.event.type === "saucer" && res.event.by === 2 && res.event.points === 150, "SAUCER: event has by + default points");
    // already held → no re-trigger
    const res2 = sensorEffect(sauc, m, cfg, 0.016, 5400);   // now < _heldUntil(5700)
    ok(res2.reflect === false && res2.event === null, "SAUCER: already-held marble does not re-trigger");
    // junk-safe defaults (missing holdMs/ejectSpeed) + ejectAngle path
    const m2 = mk({ x: 0, y: 2, vx: 1 });
    const sauc2 = { type: "saucer", x: 0, y: 2, r: 1, ejectAngle: 0 };
    sensorEffect(sauc2, m2, cfg, 0.016, 0);
    ok(m2._heldUntil === 700 && m2._ejectVx > 13.9 && Math.abs(m2._ejectVy) < 1e-6, "SAUCER: default holdMs + ejectAngle=0 eject");
  }

  // ── MAGNET ── at (0,5), r=3. a marble inside gains velocity TOWARD center; scales with dt; event throttled; outside untouched.
  {
    const mag = { type: "magnet", x: 0, y: 5, r: 3, strength: 20 };
    const m = mk({ x: 0, y: 3.5 });                          // d=1.5 < r → inside, below the magnet → pull is +Y
    const before = m.vy;
    const res = sensorEffect(mag, m, cfg, 0.016, 1000);
    ok(m.vy > before, "MAGNET: inside-range marble gains velocity toward center");
    ok(res.event && res.event.type === "magnet" && res.event.id === m.id, "MAGNET: first contact emits throttled event");
    // dt scaling: double dt → double the impulse
    const mA = mk({ x: 0, y: 3.5 }); sensorEffect(mag, mA, cfg, 0.01, 2000);
    const mB = mk({ x: 0, y: 3.5 }); sensorEffect(mag, mB, cfg, 0.02, 2000);
    ok(Math.abs((mB.vy - 2 * mA.vy)) < 1e-9, "MAGNET: impulse scales linearly with dt");
    // throttle: a second hit within 250ms → no event
    const res2 = sensorEffect(mag, m, cfg, 0.016, 1100);
    ok(res2.event === null, "MAGNET: event throttled within 250ms");
    const res3 = sensorEffect(mag, m, cfg, 0.016, 1300);    // > 250ms later → event again
    ok(res3.event && res3.event.type === "magnet", "MAGNET: event fires again after 250ms");
    // outside r → untouched
    const out = mk({ x: 0, y: -5 }); const ov = out.vx, ow = out.vy;
    const resO = sensorEffect(mag, out, cfg, 0.016, 1000);
    ok(resO.reflect === false && resO.event === null && out.vx === ov && out.vy === ow, "MAGNET: outside range is untouched");
  }

  // ── unknown type ──
  ok(JSON.stringify(sensorEffect({ type: "bumper", x: 0, y: 0, r: 1 }, mk({}), cfg, 0.016, 0)) === JSON.stringify({ reflect: false, event: null }),
    "UNKNOWN type → { reflect:false, event:null }");
  // junk-safe: missing optionals / nulls never throw
  let threw = false;
  try {
    sensorEffect({ type: "gate", a: { x: -1, y: 0 }, b: { x: 1, y: 0 } }, mk({ x: 0, y: 0, vy: -1 }), cfg, 0.016, 0);
    sensorEffect({ type: "saucer", x: 1, y: 1, r: 2 }, mk({ x: 1, y: 1 }), cfg, 0.016, 0);
    sensorEffect({ type: "magnet", x: 1, y: 1, r: 2 }, mk({ x: 1, y: 1.1 }), cfg, 0.016, 0);
    sensorEffect(null, null, undefined, 0.016, 0);
  } catch (_e) { threw = true; }
  ok(!threw, "junk-safe: missing optionals / null args never throw");

  if (fails) { console.log("sensors.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("sensors.mjs self-test PASSED — gate (one-way reflect) + saucer (capture→_held*/_eject*→timed release) + magnet (attract, throttled).");
}
