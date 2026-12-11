// marble-arena/engine/config.mjs — the FROZEN contracts + tunables (SPEC §4/§10). One config object the whole
// engine reads; nothing else hard-codes a constant. Pure, no imports, no DOM. `node engine/config.mjs` self-tests.
//
// Marble state enum (frozen): 0 inStock | 1 live | 2 captured. Owner is a seat index 0..N-1.
// Ownership is CONSERVED — total marbles never changes; a goal capture only moves `owner`.

export const MARBLE = Object.freeze({ inStock: 0, live: 1, captured: 2 });

// The 2-player LOZENGE half-width as a fraction of the radius (the tall head-to-head table's narrowness). Single source of
// truth — geometry builds the arena from it, presets/procgen author furniture against it, the containment self-test reads it.
// Widened 0.62 → 0.66 so the pinball furniture breathes (no prop overlap in the hand-authored head-to-head layout).
export const LOZENGE_WIDTH_FRAC = 0.66;

// The default tunables. A match overrides any of these via ArenaConfig (SPEC §10).
export const DEFAULTS = Object.freeze({
  N: 4,                    // players / edges (even: 4 square, 6 hex, 8 oct; 2 → lozenge handled in geometry)
  radius: 10,              // arena circumradius (sim units)
  lozengeWidthFrac: LOZENGE_WIDTH_FRAC,  // N=2 lozenge half-width = radius × this (overridable per match; see LOZENGE_WIDTH_FRAC)
  marbleRadius: 0.42,
  startStock: 7,           // marbles each seat starts owning
  k_dome: 2.2,             // field accel scale (a nudge, not a slide): + = dome (expels to rim), 0 = flat floor; for "tilt" = the downhill slope
  domeProfile: "paraboloid", // floor shape: "paraboloid" (whole floor slopes out, starves center) | "flatbay" | "lipbay" | "tilt"
  //   "tilt": NOT radial. A faceted pyramid/tent — apex at center, each seat's wedge a flat face draining toward THAT seat's GOAL
  //   edge (direction = the face's outward normal, toward the goal MOUTH, never a vertex → no corner-pinning). 2P = a tent folded
  //   on the midline ridge, 4P = a 4-face pyramid, N = an N-face cone. A persistent gentle downhill EVERYWHERE → nothing stalls in
  //   open space (the dome's original intent, done faceted so balls drain to goals not walls). Magnitude = k_dome.
  domeFlatFrac: 0.45,      // flatbay/lipbay: inner fraction of the radius with ZERO radial accel (a flat center play bay)
  domeRimLip: 0.4,         // lipbay only: how hard the RIM LIP pulls a ball back inward at the wall (anti-pin proactive lever)
  tiltCoreFrac: 0.06,      // "tilt" only: a tiny apex core (fraction of radius) over which the slope eases 0→full, so the exact
                           //   center isn't a razor-point impulse discontinuity (the facet direction is ambiguous at r=0)
  tiltOuterFlatFrac: 1,    // "tilt" only: beyond this fraction of the radius the slope eases back to 0 → a FLAT, parkable rim bay
                           //   (a center-only TENT: sheds open-space/center loiterers outward but lets balls settle + be defended
                           //   near the goals instead of creeping into the mouth). 1 = slope all the way to the rim (pure pyramid).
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
  paddleStunSpeed: 30,     // min marble speed to stun a paddle. ABOVE maxFlickPower(26) so a NORMAL shot can't stun — only a
                           // CHARGED shot (maxFlickPower + chargeBonusPower = 38) can (Penguin Wars: the stun is an earned charge,
                           // not incidental). Humans charge by holding (src/input.mjs); bots fire a charged power-shot.
  paddleStunMs: 1100,      // base duration a struck paddle stays knocked out (the FIRST knockdown of an episode)
  paddleStunFalloff: 0.55, // DIMINISHING RETURNS: each repeat stun/keep-down in the same episode adds this fraction of the previous
                           // extension (1100→605→333→…), so a pile-on can't stun-LOCK the goalie — the extensions self-bound (~2.2× base)
  paddleKeepdown: false,   // KEEP-DOWN (Penguin Wars "keep them knocked down"): re-hitting an ALREADY-stunned goalie EXTENDS the stun
  paddleKeepdownSpeed: 15, // a re-hit this fast keeps a DOWNED goalie down (lower than the stun threshold — the first knockdown needs
                           // a charge, but any decent follow-up ball keeps them there) — rewards the alpha-strike (Mouse personality)
  paddleStunMaxMs: 3300,   // hard safety ceiling on total time-down per episode (diminishing returns usually bounds well under this)
                           // NOTE: a stunned goalie can't DEFLECT but is still MOVABLE — slide it out of the line of fire to recover.
  chargeFullMs: 600,       // hold time to a full charge (Penguin Wars charge-up throw); builds EXTRA power for a stun-capable attack
  chargeBonusPower: 12,    // extra impulse added at full charge (lets a charged shot exceed maxFlickPower)
  // ── pivoting flippers (opt-in; REPLACES the sliding goalie with two classic pinball flippers per goal that the player FLIPS.
  //    Mined from js_flipper_redux_tree / js_pinball / JensonChoi + FarSight geometry: a segment pivoting about a fixed base,
  //    snapping between a rest and active angle; the launch is the tip velocity ω·r at the contact — hardest at the tip.) ──
  flippers: false,          // enable pivoting flippers (off → the sliding goalie paddle is used instead)
  flipperLenFrac: 0.40,     // flipper arm length as a fraction of the goal-mouth width
  flipperPivotFrac: 0.46,   // each flipper's pivot offset from goal center (± along the edge); with the length above this leaves a
                            // real CENTER DRAIN GAP at rest (~1 marble-plus wide) — you flip to bat balls off the flippers, and a
                            // ball through the center gap drains into the goal (gets captured), exactly like a real table.
  flipperRestDeg: -24,      // rest elevation of the arm above the goal line (tips angled DOWN toward the drain)
  flipperActiveDeg: 32,     // flipped elevation (tips swing UP); sweep = active − rest ≈ 56° (mined ~35–60°)
  flipperSpeedDps: 1100,    // angular slew toward the target angle (deg/s) — a snappy flip
  flipperInset: 0.5,        // how far inside the goal line the pivots sit (sim units)
  flipperRestitution: 0.85, // bounce off a flipper face
  flipperTipImpart: 0.55,   // extra punch: fraction of the flipper's tip velocity (ω·r) added to a struck marble on the flip
  // ── nudge / tilt (opt-in; the third anti-stalemate skill layer: NUDGE the table to save a drain, but over-nudge TILTS —
  //    your defense (flippers/paddle) freezes briefly, so you can't just nudge forever). Mined from js_pinball physics.nudge*. ──
  nudge: false,            // enable sim.nudge(seat, dx, dy)
  nudgeImpulse: 6,         // speed delta applied to every live marble per nudge
  nudgeCooldownMs: 550,    // per-seat minimum time between nudges
  tiltWarnings: 3,         // nudges by one seat within tiltWindowMs before a TILT fires
  tiltWindowMs: 2500,      // sliding window over which a seat's nudges count toward a tilt
  tiltFreezeMs: 1500,      // how long a tilted seat's flippers/paddle stay frozen (the penalty)
  // ── seat occupancy + grouping ──
  closedSeats: null,       // array of seat indices whose goal is WALLED (no marbles seeded, never captures, excluded from win) — the empty-goal blocker
  fillEmptyWithBots: true,  // online: seats with no human → bots (true) OR closed/walled (false). Few players / uneven teams.
  seatGroups: null,        // length-N seat→groupId map; win is by GROUP total (default: each seat its own group). [0,1,0,1] = 2 players each owning 2 opposite goals
  // ── accelerating rally (opt-in; ArcadePaddleBall) — live marbles speed up over time instead of only damping, for escalating tension ──
  rallyAccel: 0,           // per-second approach-rate toward rallyMaxSpeed for live marbles (0 = off; eases in, no hard snap)
  rallyMaxSpeed: 22,       // cap on rally-accelerated marble speed
  // ── physics pass (ALL opt-in; each 0/off → byte-identical to the base billiard model). Refines how balls move + bounce. ──
  spin: 0,                 // enable ball ENGLISH/spin: a per-marble angular scalar that curves flight + kicks off surfaces (0 = off)
  spinCurve: 0.9,          // Magnus: sideways curve applied to velocity per unit spin per second
  spinDecay: 1.1,          // spin damping per second (how fast english bleeds off)
  spinGrip: 0.3,           // contact friction that trades tangential slip ↔ spin on every wall/obstacle/paddle bounce
  spinMax: 40,             // clamp on |spin| so a scrape can't runaway
  restitutionCurve: 0,     // speed-dependent restitution slope (0 = constant e): effective e = e0 − curve·|vn|, floored at restitutionMin
  restitutionMin: 0.45,    // floor for the restitution curve (hard hits stay bouncy enough)
  stopEps: 0,              // hard-stop deadzone (0 = off): a near-still marble the dome is too weak to push parks EXACTLY (no creep)
  maxBallSpeed: 0,         // global speed clamp (0 = off): tames charge + slingshot-kick + rally stacking into absurd speeds
  // ── reactive anti-stuck (opt-in; 0 = off → byte-identical). The field is SUPPOSED to shed a stalled ball toward a wall/goal;
  //    when it doesn't (a ball pinned slow+unsettled against the rim), give it a gentle nudge toward the nearest OPEN goal so it
  //    rejoins play instead of dying in place. Deterministic (direction from geometry, no RNG). Pairs with the diagnostics' stall map.
  unstickMs: 0,            // how long a marble must loiter (slow + unsettled + live) before the nudge fires
  unstickSpeed: 7,         // the nudge speed (toward the nearest open goal)
  unstickEps: 0.4,         // "loitering" speed threshold for the stall timer (a bit above restEps so a slow creeper still counts)
  // ── RIM GUTTER (opt-in; proactive anti-pin, like a bowling-alley gutter). A SLOW ball that reaches the rim band (where it
  //    would otherwise pin + stall) is channelled ALONG the wall toward the nearest OPEN goal at a CAPPED speed — a slow
  //    consolation drain the goalie can still defend (the cap prevents wall-chucking abuse). Fast shots pass through untouched. ──
  gutterSpeed: 0,          // 0 = off. the capped speed the gutter slides a caught ball toward the goal
  gutterBandFrac: 0.90,    // the rim band (r > this × radius) where the gutter acts (tight → only near-pinned balls, not in-play shots)
  gutterCatchEps: 0.8,     // only CATCH balls slower than this (a fast/mid shot bounces off the wall normally — no free drain)
  // ── pinball furniture (SPEC §2): a data-driven collider list so bumpers/hazards/spinners drop in as new types. See mines/ball-arena-genre.md ──
  obstacles: null,         // e.g. [{ type:"bumper", x, y, r, kick }] — circular bumper: reflect + an outward restitution kick
  //   TIME-MIRROR (a rotate-45 of the optical time-reflection, mines/time-reflection.md): { type:"timemirror", x, y, r, owner, speedShift }
  //   — RETRO-reflects a marble back along its ARRIVAL vector (v′ = −v, regardless of hit angle, unlike a bumper's normal-reflect),
  //   scales speed by speedShift (the "frequency shift" analog, default 1), PRESERVES spin (handedness kept), and STAMPS ownership to
  //   `owner` (a seat; Smash-style "reflect a projectile → it's yours"). owner omitted/invalid = a NEUTRAL mirror (bounces, claims nothing).
  // ── last-toucher attribution (opt-in; off → byte-identical: no marble field in the snapshot, no `by` on capture) ──
  trackLastToucher: false, // stamp each marble with the LAST seat to impart momentum (flick / marble-marble / paddle / flipper / time-mirror);
                           //   the `capture` event then carries `by` = who propelled it in (scoring/KO credit, decoupled from the CONSERVED owner).
                           //   A single overwritten integer, seat-validated — no reflection CHAIN to corrupt (the robust answer to Smash's crashy owner).
  rails: null,             // pinball RAIL/wireform tracks (opt-in). A spec array [{id,path:[{x,y}],width,speed,exitSpeed,kind}], OR `true` to
                           // auto-generate RESCUE rails (one per open seat → drop at center): an escaped marble is ridden back in, not conceded.
  railOpts: null,          // options for the `rails:true` auto-generator (railgen.railsForArena): { width, speed, exitSpeed, bow, drop }
  goalieSkin: false,       // RENDER-ONLY (opt-in): wrap each goalie paddle in a destructible scutoid-tissue skin (scutoidskin/skindamage) —
                           // paddle/stun hits CRUSH cells into dents + holes (progressive battle damage). Off = the plain capsule (no sim effect).
  goalieExplode: true,     // RENDER-ONLY: when goalieSkin is on, a CONCEDE (a marble captured through that goalie) blows its skin apart, then it reforms.
  goalieMaterial: null,    // RENDER-ONLY: a skinmaterial preset name for the goalie skin ("foil" = a crumpled tin-foil ball). null = owner-coloured default.
  wallMaterial: null,      // RENDER-ONLY: "copper" = walls get a copper PLAY face (baked patina-WEAR texture) + PLASTIC backs/tips + env reflections. null = the plain lit walls.
  wallSideHeight: null,    // RENDER-ONLY: raise the SIDE (non-goal / closed) walls to this world height, easing back down to the base (1.0) where they
                           // meet a player's goal field so sight-lines over other fields stay open. null = every wall at the base height (byte-identical).
  wallDent: false,         // RENDER-ONLY: the copper play-face accumulates progressive DENTS where the ball strikes (walldents) — a wall gets more
                           // battered as the match wears on. Drive is render-side marble proximity (works local + net), no sim coupling. Needs wallMaterial:"copper".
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
  ok(DEFAULTS.spin === 0 && DEFAULTS.restitutionCurve === 0 && DEFAULTS.stopEps === 0 && DEFAULTS.maxBallSpeed === 0, "physics pass is off by default (byte-identical base model)");
  ok(DEFAULTS.domeProfile === "paraboloid" && DEFAULTS.tiltCoreFrac === 0.06, "default field is paraboloid (tilt is opt-in; byte-identical base)");
  ok(DEFAULTS.trackLastToucher === false && DEFAULTS.obstacles === null, "last-toucher + obstacles off by default (byte-identical base)");
  ok(DEFAULTS.paddleStunSpeed > DEFAULTS.maxFlickPower, "stun requires a CHARGED shot (threshold above the normal max — Penguin Wars: earned, not incidental)");
  ok(DEFAULTS.lozengeWidthFrac === LOZENGE_WIDTH_FRAC && makeConfig({ lozengeWidthFrac: 0.7 }).lozengeWidthFrac === 0.7, "lozenge width is a single-source overridable knob");
  let threw = false; try { makeConfig(null); makeConfig(undefined); } catch (_e) { threw = true; } ok(!threw, "makeConfig junk-safe");
  if (fails) { console.log("config.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("config.mjs self-test PASSED — frozen marble enum, N clamp (even-only / 2-lozenge), makeConfig merge, seat palette.");
}
