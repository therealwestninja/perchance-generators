// marble-arena/engine/config.mjs — the FROZEN contracts + tunables (SPEC §4/§10). One config object the whole
// engine reads; nothing else hard-codes a constant. Pure, no imports, no DOM. `node engine/config.mjs` self-tests.
//
// Marble state enum (frozen): 0 inStock | 1 live | 2 captured. Owner is a seat index 0..N-1.
// Ownership is CONSERVED — total marbles never changes; a goal capture only moves `owner`.

export const MARBLE = Object.freeze({ inStock: 0, live: 1, captured: 2 });

// The default tunables. A match overrides any of these via ArenaConfig (SPEC §10).
export const DEFAULTS = Object.freeze({
  N: 4,                    // players / edges (even: 4 square, 6 hex, 8 oct; 2 → lozenge handled in geometry)
  radius: 10,              // arena circumradius (sim units)
  marbleRadius: 0.42,
  startStock: 7,           // marbles each seat starts owning
  k_dome: 2.2,             // outward radial accel scale (a nudge, not a slide)
  k_friction: 1.15,        // velocity damping per second
  wallRestitution: 0.72,
  marbleRestitution: 0.9,
  maxFlickPower: 26,       // clamp on |impulse|
  flickCooldownMs: 320,    // per-seat cooldown between flicks
  captureBandDepth: 0.9,   // how deep past the goal line a live marble must reach to be captured
  goalWidthFrac: 0.46,     // goal mouth width as a fraction of the edge length
  tickHz: 60,              // authoritative sim step rate
  broadcastHz: 25,         // server→client state rate (netcode only)
  restEps: 0.05,           // |v| below this for restSteps → settled
  restSteps: 30,
  reserveDelayMs: 450,     // beat between capture and re-serve into new owner's stock
  timerMs: null,           // optional match timer (null = none)
  // ── goalie paddle (opt-in; off → byte-identical to the flick-only game). Mined from Pummel Party "Pong" (mines/pummel-party-pong.md).
  paddle: false,           // enable a movable deflector on each seat's goal
  paddleHalfLenFrac: 0.30, // paddle half-length as a fraction of the goal-mouth width (full paddle ≈ 0.6 × mouth → you must POSITION it; Pummel's arcade paddle covers only ~18%)
  paddleRangeFrac: 0.55,   // how far along the edge (± from goal center) the paddle can slide, as a fraction of goal width
  paddleInset: 0.35,       // how far inside the goal line the paddle sits (sim units)
  paddleDeflectDeg: 45,    // max deflection angle off the inward normal, by where on the paddle the marble hits (Pong's ±45°)
  paddleDeflectJitter: 0.1,// small random angle (rad) added to each deflection so two good defenders can't rally forever (ArcadePaddleBall)
  paddleAccel: 60,         // input → velocity gain (units/s² per unit axis)
  paddleMaxSpeed: 13,      // clamp on paddle slide speed
  paddleFriction: 10,      // decel toward 0 when no input (per second)
  paddleImpart: 0.35,      // fraction of the paddle's lateral velocity added to the deflected marble (the "smack")
  // ── stun-on-hit (opt-in; Penguin Wars — a hard shot that strikes a goalie knocks it out for a beat) ──
  paddleStun: false,       // a fast marble hitting a paddle stuns it (frozen + can't deflect) for paddleStunMs
  paddleStunSpeed: 15,     // minimum marble speed to stun a paddle (a charged/attack shot)
  paddleStunMs: 1100,      // how long a struck paddle stays knocked out
  chargeFullMs: 600,       // hold time to a full charge (Penguin Wars charge-up throw); builds EXTRA power for a stun-capable attack
  chargeBonusPower: 12,    // extra impulse added at full charge (lets a charged shot exceed maxFlickPower)
  // ── seat occupancy + grouping ──
  closedSeats: null,       // array of seat indices whose goal is WALLED (no marbles seeded, never captures, excluded from win) — the empty-goal blocker
  fillEmptyWithBots: true,  // online: seats with no human → bots (true) OR closed/walled (false). Few players / uneven teams.
  seatGroups: null,        // length-N seat→groupId map; win is by GROUP total (default: each seat its own group). [0,1,0,1] = 2 players each owning 2 opposite goals
  // ── accelerating rally (opt-in; ArcadePaddleBall) — live marbles speed up over time instead of only damping, for escalating tension ──
  rallyAccel: 0,           // per-second fractional speed growth for live marbles (0 = off)
  rallyMaxSpeed: 22,       // cap on rally-accelerated marble speed
  // ── pinball furniture (SPEC §2): a data-driven collider list so bumpers/hazards/spinners drop in as new types. See mines/ball-arena-genre.md ──
  obstacles: null,         // e.g. [{ type:"bumper", x, y, r, kick }] — circular bumper: reflect + an outward restitution kick
});

// Build a concrete ArenaConfig by merging overrides onto DEFAULTS. Clamps N to the supported set.
export function makeConfig(over) {
  const o = over || {};
  const c = {};
  for (const k of Object.keys(DEFAULTS)) c[k] = (o[k] == null ? DEFAULTS[k] : o[k]);
  c.N = clampN(c.N);
  return c;
}

// Supported player counts: 2 (lozenge) or any even number ≥4. Odd ≥3 rounds up to the next even (keeps N-gon symmetric).
export function clampN(n) {
  n = Math.max(2, Math.floor(Number.isFinite(+n) ? +n : DEFAULTS.N));
  if (n === 2 || n === 3) return n === 3 ? 4 : 2; // 3 isn't an even N-gon; bump to square (teams-3 seats are a §1 concern, not geometry)
  if (n % 2 === 1) n += 1;
  return n;
}

// Per-seat owner colors (stable, colorblind-ish palette) — index by seat. Renderer + HUD both read this.
export const SEAT_COLORS = Object.freeze([
  0x4fc3f7, 0xff7043, 0x9ccc65, 0xffca28, 0xba68c8, 0x26a69a, 0xf06292, 0x8d6e63,
  0x5c6bc0, 0xd4e157, 0x00acc1, 0xff8a65,
]);

// ── guarded self-test — `node engine/config.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/config.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  ok(MARBLE.inStock === 0 && MARBLE.live === 1 && MARBLE.captured === 2, "marble enum frozen 0/1/2");
  ok(clampN(2) === 2 && clampN(4) === 4 && clampN(6) === 6 && clampN(8) === 8, "even counts pass through");
  ok(clampN(3) === 4 && clampN(5) === 6 && clampN(7) === 8, "odd rounds up to even");
  ok(clampN(0) === 2 && clampN(-9) === 2, "floor clamps to 2");
  const c = makeConfig({ N: 7, startStock: 5 });
  ok(c.N === 8 && c.startStock === 5 && c.radius === DEFAULTS.radius, "makeConfig merges + clamps N");
  ok(makeConfig().N === 4, "default config N=4");
  ok(SEAT_COLORS.length >= 8, "at least 8 seat colors");
  let threw = false; try { makeConfig(null); makeConfig(undefined); } catch (_e) { threw = true; } ok(!threw, "makeConfig junk-safe");
  if (fails) { console.log("config.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("config.mjs self-test PASSED — frozen marble enum, N clamp (even-only / 2-lozenge), makeConfig merge, seat palette.");
}
