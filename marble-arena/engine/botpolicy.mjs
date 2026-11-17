// marble-arena/engine/botpolicy.mjs — PURE bot decision helpers (bot-difficulty.md §4b). The bot's tick/defend call these
// INSTEAD of their inline heuristics (they generalize bots.mjs's defend/tick math). Each takes explicit args — no hidden state —
// so it's unit-testable in isolation. Deterministic: ALL randomness comes from the injected rng() (never Math.random). CSP-safe,
// imports NOTHING. FAIL-OPEN: a missing/odd sim field returns a SAFE default, never a throw into the host.
//
// The `profile` arg is a fully-normalized difficulty (from difficulty.mjs — consumed, never imported):
//   { skill, aggression, reactMul, wanderMul, whiff, abilities:{ powerShot, nudge }, speedMul, stationary, defendOnly, abilitiesOn, name }
//
// GAME RULE (bot-difficulty.md §2): ganging the weakest seat is POINTLESS — scoring INTO a goal FILLS that seat, never empties it.
// So "smart" ≠ "pick the weakest player"; smart = "pick the shot most likely to SCORE" = aim at the MOST OPEN goal mouth
// (the one whose goalie is furthest from where the shot would land). Low skill just picks nearest/random (bots.mjs's old logic).

// local, so a bad profile never crashes the bot
function num(v, d) { return Number.isFinite(+v) ? +v : d; }

// reflect point P across the infinite line through a,b (used for bank-shot aiming: aim at the goal's MIRROR and the wall bounce
// sends the ball to the real goal).
function reflectLine(P, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y; const L2 = dx * dx + dy * dy; if (L2 < 1e-9) return { x: P.x, y: P.y };
  const t = ((P.x - a.x) * dx + (P.y - a.y) * dy) / L2; const fx = a.x + t * dx, fy = a.y + t * dy;
  return { x: 2 * fx - P.x, y: 2 * fy - P.y };
}
// proper crossing point of segment p→q with segment a→b, else null (t≥0.02 so the bounce isn't on top of the shooter)
function segCross(p, q, a, b) {
  const rx = q.x - p.x, ry = q.y - p.y, sx = b.x - a.x, sy = b.y - a.y; const d = rx * sy - ry * sx; if (Math.abs(d) < 1e-9) return null;
  const t = ((a.x - p.x) * sy - (a.y - p.y) * sx) / d, u = ((a.x - p.x) * ry - (a.y - p.y) * rx) / d;
  if (t >= 0.02 && t <= 1 && u >= 0 && u <= 1) return { x: p.x + t * rx, y: p.y + t * ry };
  return null;
}

// choose which opponent goal to attack + the world point to aim at.
//   high profile.skill → the MOST OPEN mouth:
//     · sliding-paddle seat → openness = |paddleState.pos| (goalie off-center ⇒ the OPPOSITE side is wide open); aim there
//       (mirror the goalie across center: aimPoint = goalCenter − tang·pos).
//     · flippers seat → the open spot is the fixed CENTER DRAIN GAP; openness is a steady baseline; aim at goalCenter.
//     · no paddle/flipper (plain goal) → openness 0; aim at goalCenter.
//   low skill → nearest opponent (mostly) or a random one — bots.mjs's original spread logic, reused.
//   powerShot (from wantPowerShot) overrides the aim: a full-power stun shot aims AT the defender's body.
export function pickTarget(sim, seat, rng, profile, lastGoal) {
  const r = typeof rng === "function" ? rng : Math.random;   // fail-open: a bot without rng still returns something sane
  const p = profile || {};
  const TARGET_STICK = 0.6;   // target-hysteresis (lift from Home app steering.senseTarget): the goal we attacked LAST keeps the slot
                              // unless another beats it by this margin — concentrates pressure on one net instead of head-snapping each flick
  const seats = sim && sim.arena && Array.isArray(sim.arena.seats) ? sim.arena.seats : null;
  if (!seats || !seats.length) return { goalSeat: -1, powerShot: false, aimPoint: { x: 0, y: 0 } };
  const opps = seats.filter((s) => s && s.index !== seat);
  if (!opps.length) return { goalSeat: -1, powerShot: false, aimPoint: { x: 0, y: 0 } };

  const psWanted = wantPowerShot(r, p);   // "does the bot want a power-shot this flick" — gated below by the target's goalie state
  const skill = num(p.skill, 0.6);
  const cfg = (sim && sim.cfg) || {};
  // where is this shot flung FROM? the nearest own flickable marble, else the shooter's own goal — only used to rank "nearest".
  let fromX = 0, fromY = 0;
  const mine = sim && Array.isArray(sim.marbles) ? sim.marbles.filter((m) => m && m.owner === seat) : [];
  if (mine.length) { fromX = num(mine[0].x, 0); fromY = num(mine[0].y, 0); }
  else { const self = seats.find((s) => s && s.index === seat); if (self && self.goalCenter) { fromX = num(self.goalCenter.x, 0); fromY = num(self.goalCenter.y, 0); } }

  // tangent along a seat's goal edge (the mouth's sliding axis). fail-open to a zero vector → openness just reads 0.
  const tangOf = (s) => (s && s.edge && s.edge.goal && s.edge.goal.dir) ? s.edge.goal.dir : { x: 0, y: 0 };
  // the goalie's tangential offset for a seat (sliding paddle). absent (flippers / no paddle / junk) → 0.
  const paddlePos = (s) => {
    if (!sim || typeof sim.paddleState !== "function" || !cfg.paddle || cfg.flippers) return null;
    try { const ps = sim.paddleState(s.index); return ps && Number.isFinite(+ps.pos) ? +ps.pos : null; } catch (_e) { return null; }
  };

  let pick;
  if (skill >= 0.7) {
    // SMART: maximize openness. paddle seat → |pos| (big ⇒ far side open); flipper/plain → a flat baseline on the center gap.
    let best = null, bestScore = -Infinity;
    for (const s of opps) {
      const pos = paddlePos(s);
      let score = pos == null ? 0.5 : Math.abs(pos);     // flippers/plain = steady 0.5; paddle = how far off-center the goalie is
      if (lastGoal != null && s.index === lastGoal) score += TARGET_STICK;   // incumbent keeps the slot unless clearly beaten (no head-snap)
      if (score > bestScore) { bestScore = score; best = s; }
    }
    pick = best || opps[0];
  } else {
    // DUMB: bots.mjs's spread — mostly the nearest opponent goal, sometimes a random one (variety, not ganging).
    if (r() < 0.6) {
      let best = opps[0], bd = Infinity;
      for (const s of opps) { const g = s.goalCenter || { x: 0, y: 0 }; const d = Math.hypot(num(g.x, 0) - fromX, num(g.y, 0) - fromY); if (d < bd) { bd = d; best = s; } }
      pick = best;
    } else {
      pick = opps[(r() * opps.length) | 0] || opps[0];
    }
  }

  // CAPITALIZE the stun (factory-debug fix, docs/bot-difficulty.md): a power-shot aims at the goalie BODY and does NOT score, so it
  // only pays off if a follow-up exploits the opened net. Only power-shot an ACTIVE goalie; if the target's goalie is ALREADY down
  // (stunned or tilted → the net is open), never waste a body shot — take a SCORING shot at the open mouth. Un-gated, power-shots
  // spend ~40% of a hard bot's flicks not scoring and sink it below normal (the ladder inverts); gating makes the ability pay off.
  const goalieDown = !!(sim && ((sim.isStunned && sim.isStunned(pick.index)) || (sim.isTilted && sim.isTilted(pick.index))));
  // a power-shot only makes sense where a stun is POSSIBLE: a sliding paddle with paddleStun on. In FLIPPER mode (no paddle) a
  // body shot can't stun — it's pure waste — so never power-shot there. (This is the other half of the flipper-2P ladder inversion.)
  const stunPossible = !!(cfg.paddleStun && cfg.paddle && !cfg.flippers);
  const powerShot = stunPossible && !goalieDown && psWanted;

  const g = pick.goalCenter || { x: 0, y: 0 };
  const gx = num(g.x, 0), gy = num(g.y, 0);
  const tang = tangOf(pick);
  let aimPoint;
  if (powerShot) {
    // stun shot: aim AT the goalie's body (paddle at goalCenter + tang·pos, or the mouth center for flippers/plain).
    const pos = paddlePos(pick);
    aimPoint = pos == null ? { x: gx, y: gy } : { x: gx + tang.x * pos, y: gy + tang.y * pos };
  } else {
    const pos = paddlePos(pick);
    // open side = the goalie mirrored across center (aim where it ISN'T); flipper/plain → the center gap (goalCenter itself).
    aimPoint = pos == null ? { x: gx, y: gy } : { x: gx - tang.x * pos, y: gy - tang.y * pos };
  }
  return { goalSeat: pick.index, powerShot, aimPoint };
}

// should this flick be a STUN power-shot (full power aimed at the enemy goalie — sim stuns on contact at speed ≥ cfg.paddleStunSpeed,
// default 30; a NORMAL shot (cfg.maxFlickPower=26) stays below it, so only a CHARGED shot (maxFlickPower + chargeBonusPower) actually
// stuns)? gated by the master abilities toggle AND the per-flick rate. (wantPowerShot reads only the rate — the numbers are context.)
export function wantPowerShot(rng, profile) {
  const p = profile || {};
  if (!p.abilitiesOn) return false;
  const rate = num(p.abilities && p.abilities.powerShot, 0);
  if (rate <= 0) return false;
  const r = typeof rng === "function" ? rng : Math.random;
  return r() < rate;
}

// is an own-goal drain IMMINENT and should the bot NUDGE to save it? reuses bots.mjs's defend intercept/time-to-goal math.
// needs sim.cfg.nudge; gated by abilitiesOn && rng() < profile.abilities.nudge. fail-open false if nudge off or sim is junk.
export function wantNudge(sim, seat, rng, profile) {
  const p = profile || {};
  if (!sim || !sim.cfg || !sim.cfg.nudge) return false;                 // nudge mechanic off → never
  if (!p.abilitiesOn) return false;
  const rate = num(p.abilities && p.abilities.nudge, 0);
  if (rate <= 0) return false;
  const seats = sim.arena && Array.isArray(sim.arena.seats) ? sim.arena.seats : null;
  const s = seats && seats[seat];
  if (!s || !s.edge || !s.edge.goal || !s.goalCenter) return false;
  const out = s.edge.goal.outward || { x: 0, y: 0 }, ctr = s.goalCenter;
  const marbles = Array.isArray(sim.marbles) ? sim.marbles : [];
  const WINDOW = 0.5;                                                    // seconds: "imminent" look-ahead (tighter than defend's 1.2)
  let imminent = false;
  for (const m of marbles) {
    if (!m || m.state !== 1) continue;                                   // only LIVE marbles drain
    const vOut = num(m.vx, 0) * out.x + num(m.vy, 0) * out.y;            // closing speed toward OUR goal line
    if (vOut <= 0.02) continue;                                          // not heading in
    const t = ((ctr.x - num(m.x, 0)) * out.x + (ctr.y - num(m.y, 0)) * out.y) / vOut;
    if (t >= 0 && t < WINDOW) { imminent = true; break; }               // about to cross the goal line very soon
  }
  if (!imminent) return false;
  const r = typeof rng === "function" ? rng : Math.random;
  return r() < rate;
}

// inject an occasional LARGE deliberate aim error (a humanizing mistake). with probability profile.whiff, add ±(0.3..0.7) rad;
// otherwise return the angle unchanged. deterministic via rng.
export function applyWhiff(angleRad, rng, profile) {
  const a = num(angleRad, 0);
  const p = profile || {};
  const whiff = num(p.whiff, 0);
  if (whiff <= 0) return a;
  const r = typeof rng === "function" ? rng : Math.random;
  if (r() >= whiff) return a;                                            // no mistake this flick
  const mag = 0.3 + r() * 0.4;                                           // large error: 0.3..0.7 rad
  const sign = r() < 0.5 ? -1 : 1;
  return a + sign * mag;
}

// the goalie look-ahead window for this profile: baseReact · reactMul, clamped ≥ 0 (the honest difficulty lever — late vs early).
export function reactWindow(baseReact, profile) {
  const base = num(baseReact, 0);
  const mul = num(profile && profile.reactMul, 1);
  const w = base * mul;
  return w > 0 ? w : 0;
}

// BANK SHOT: find a unit aim direction that bounces off an arena wall to reach `goalPt`, so the marble arrives at the goal from a
// DIFFERENT vector (harder for a human to track multi-angle incoming). Reflects the goal across each candidate wall line and aims at
// the mirror; returns { ax, ay, bounce } for the first wall the shot actually crosses, else null (→ caller takes a direct shot).
// Pure + fail-open: skips the shooter's own goal edge and the target's edge, banks only off SIDE walls / other edges.
export function bankAim(sim, seat, targetSeat, from, goalPt) {
  if (!sim || !sim.arena || !Array.isArray(sim.arena.edges) || !from || !goalPt) return null;
  for (const e of sim.arena.edges) {
    if (!e || e.owner === seat || e.owner === targetSeat) continue;                 // not our own goal edge, not the target's
    const segs = (e.walls && e.walls.length) ? e.walls : (e.a && e.b ? [{ a: e.a, b: e.b }] : []);
    for (const w of segs) {
      if (!w || !w.a || !w.b) continue;
      const mir = reflectLine(goalPt, w.a, w.b);
      const hit = segCross(from, mir, w.a, w.b);                                    // does the aim-at-mirror ray cross this wall?
      if (!hit) continue;
      if (Math.hypot(hit.x - from.x, hit.y - from.y) < 1.5) continue;              // bounce not point-blank on the shooter
      let dx = mir.x - from.x, dy = mir.y - from.y; const L = Math.hypot(dx, dy) || 1;
      return { ax: dx / L, ay: dy / L, bounce: hit };
    }
  }
  return null;
}

// ── guarded self-test — `node engine/botpolicy.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/botpolicy.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  // a tiny fake sim: shooter seat 0 + two opponent goals. seat 1 goalie CENTERED (pos 0 → closed), seat 2 goalie FAR off-center
  // (pos 4 → its far side is wide open). a sliding-paddle config.
  const PADDLE = { 0: 0, 1: 0, 2: 4 };
  const makeFakeSim = (withPaddle) => ({
    cfg: { paddle: true, flippers: false, nudge: false, paddleStun: true, paddleStunSpeed: 30, maxFlickPower: 26, marbleRadius: 0.42 },
    arena: { N: 3, seats: [
      { index: 0, goalCenter: { x: 0, y: -10 }, inward: { x: 0, y: 1 }, edge: { goal: { outward: { x: 0, y: -1 }, dir: { x: 1, y: 0 }, center: { x: 0, y: -10 } } } },
      { index: 1, goalCenter: { x: 10, y: 0 }, inward: { x: -1, y: 0 }, edge: { goal: { outward: { x: 1, y: 0 }, dir: { x: 0, y: 1 }, center: { x: 10, y: 0 } } } },
      { index: 2, goalCenter: { x: -10, y: 0 }, inward: { x: 1, y: 0 }, edge: { goal: { outward: { x: -1, y: 0 }, dir: { x: 0, y: 1 }, center: { x: -10, y: 0 } } } },
    ] },
    marbles: [{ id: 0, owner: 0, x: 0, y: 0, vx: 0, vy: 0, state: 0, settled: true }],
    paddleState: withPaddle ? ((seat) => ({ pos: PADDLE[seat], vel: 0, norm: 0 })) : undefined,
  });

  const high = { skill: 0.9, aggression: 1, reactMul: 1.6, wanderMul: 0.1, whiff: 0, abilities: { powerShot: 0, nudge: 0 }, speedMul: 1, abilitiesOn: false, name: "ace" };
  const low = { skill: 0.35, aggression: 0.6, reactMul: 0.6, wanderMul: 2, whiff: 0.15, abilities: { powerShot: 0, nudge: 0 }, speedMul: 1, abilitiesOn: false, name: "easy" };

  // pickTarget: valid opponent + an aimPoint, for both HIGH and LOW skill.
  { const sim = makeFakeSim(true);
    const hi = pickTarget(sim, 0, mulberry32(1), high);
    ok(hi.goalSeat !== 0 && (hi.goalSeat === 1 || hi.goalSeat === 2), "high-skill pickTarget returns a valid opponent goal (≠ self)");
    ok(hi.aimPoint && Number.isFinite(hi.aimPoint.x) && Number.isFinite(hi.aimPoint.y), "high-skill pickTarget returns a finite aimPoint");
    // the MOST OPEN mouth is seat 2 (goalie off-center |pos|=4 vs seat 1 centered |pos|=0)
    ok(hi.goalSeat === 2, "high-skill targets the MORE OPEN mouth (off-center goalie → far side open)");
    // open-side aim = goalie mirrored across center: seat2 center (-10,0), tang (0,1), pos 4 → (-10,-4)
    ok(Math.abs(hi.aimPoint.x - (-10)) < 1e-9 && Math.abs(hi.aimPoint.y - (-4)) < 1e-9, "open-side aim mirrors the goalie across the mouth center");
    const lo = pickTarget(sim, 0, mulberry32(2), low);
    ok(lo.goalSeat !== 0 && (lo.goalSeat === 1 || lo.goalSeat === 2), "low-skill pickTarget still returns a valid opponent goal");
    ok(lo.aimPoint && Number.isFinite(lo.aimPoint.x), "low-skill pickTarget returns a finite aimPoint"); }

  // determinism: same rng seed → identical pickTarget.
  { const sim = makeFakeSim(true);
    const a = JSON.stringify(pickTarget(sim, 0, mulberry32(42), low));
    const b = JSON.stringify(pickTarget(sim, 0, mulberry32(42), low));
    ok(a === b, "pickTarget is deterministic (same seed → same result)"); }

  // wantPowerShot: false when abilitiesOn=false; respects the rate when on.
  ok(wantPowerShot(mulberry32(1), high) === false, "wantPowerShot false when abilitiesOn=false");
  { const on = { ...high, abilitiesOn: true, abilities: { powerShot: 0.5, nudge: 0 } };
    ok(wantPowerShot(() => 0.1, on) === true, "wantPowerShot true when rng()<rate");
    ok(wantPowerShot(() => 0.9, on) === false, "wantPowerShot false when rng()≥rate");
    ok(wantPowerShot(() => 0.1, { ...on, abilities: { powerShot: 0, nudge: 0 } }) === false, "wantPowerShot false at rate 0"); }

  // a power-shot aims AT the defender's body (seat2 goalie at goalCenter + tang·pos = (-10, 4)).
  { const sim = makeFakeSim(true);
    const ps = pickTarget(sim, 0, mulberry32(1), { ...high, abilitiesOn: true, abilities: { powerShot: 1, nudge: 0 } });
    ok(ps.powerShot === true && Math.abs(ps.aimPoint.y - 4) < 1e-9, "power-shot aims AT the goalie body (goalCenter + tang·pos)"); }

  // CAPITALIZE (factory-debug fix): if the target goalie is ALREADY down (stunned/tilted), DON'T power-shot — score the open net.
  { const sim = makeFakeSim(true); sim.isStunned = (s) => s === 2;   // seat 2's goalie is stunned (the net is open)
    const prof = { ...high, abilitiesOn: true, abilities: { powerShot: 1, nudge: 0 } };
    const r = pickTarget(sim, 0, mulberry32(1), prof);
    ok(r.goalSeat === 2, "capitalize: still targets the open seat 2");
    ok(r.powerShot === false, "capitalize: a down (stunned) goalie is NOT power-shot — the net is open");
    ok(Math.abs(r.aimPoint.y - (-4)) < 1e-9, "capitalize: aims at the OPEN side to SCORE through the stunned goalie");
    // isTilted counts as down too
    const sim2 = makeFakeSim(true); sim2.isTilted = (s) => s === 2;
    ok(pickTarget(sim2, 0, mulberry32(1), prof).powerShot === false, "capitalize: a TILTED goalie is also treated as down"); }

  // STUN-POSSIBLE gate: a power-shot can't stun where there's no sliding paddle (flipper mode / paddleStun off) → never power-shot.
  { const flip = makeFakeSim(true); flip.cfg = { ...flip.cfg, flippers: true, paddle: false };   // flippers → no stun mechanic
    ok(pickTarget(flip, 0, mulberry32(1), { ...high, abilitiesOn: true, abilities: { powerShot: 1, nudge: 0 } }).powerShot === false, "no power-shot in flipper mode (a body shot can't stun → pure waste)");
    const nos = makeFakeSim(true); nos.cfg = { ...nos.cfg, paddleStun: false };
    ok(pickTarget(nos, 0, mulberry32(1), { ...high, abilitiesOn: true, abilities: { powerShot: 1, nudge: 0 } }).powerShot === false, "no power-shot when paddleStun is off (stun impossible)"); }

  // wantNudge: false when cfg.nudge off; true path needs an imminent own-goal drain + rate.
  { const sim = makeFakeSim(true);
    ok(wantNudge(sim, 0, () => 0, { ...high, abilitiesOn: true, abilities: { powerShot: 0, nudge: 1 } }) === false, "wantNudge false when cfg.nudge off");
    // turn nudge on + launch a marble straight into seat0's goal (outward (0,-1)) → imminent drain
    const ns = makeFakeSim(true); ns.cfg.nudge = true;
    ns.marbles = [{ id: 1, owner: 1, x: 0, y: -9, vx: 0, vy: -5, state: 1, settled: false }];
    const prof = { ...high, abilitiesOn: true, abilities: { powerShot: 0, nudge: 1 } };
    ok(wantNudge(ns, 0, () => 0.1, prof) === true, "wantNudge true on imminent drain + rng<rate");
    const profHalf = { ...prof, abilities: { powerShot: 0, nudge: 0.5 } };
    ok(wantNudge(ns, 0, () => 0.9, profHalf) === false, "wantNudge false when rng≥rate even on imminent drain");
    // no imminent marble → false regardless of rate
    const ns2 = makeFakeSim(true); ns2.cfg.nudge = true; ns2.marbles = [{ id: 2, owner: 1, x: 0, y: 0, vx: 0, vy: 5, state: 1, settled: false }];
    ok(wantNudge(ns2, 0, () => 0, prof) === false, "wantNudge false when no marble is draining"); }

  // applyWhiff: whiff=0 is identity; whiff=1 perturbs the angle.
  ok(applyWhiff(1.0, () => 0, { whiff: 0 }) === 1.0, "applyWhiff identity at whiff=0");
  { const out = applyWhiff(1.0, () => 0, { whiff: 1 }); ok(out !== 1.0 && Math.abs(out - 1.0) >= 0.3, "applyWhiff adds a LARGE error at whiff=1"); }
  { const a = applyWhiff(0.5, mulberry32(7), { whiff: 1 }); const b = applyWhiff(0.5, mulberry32(7), { whiff: 1 }); ok(a === b, "applyWhiff deterministic for a fixed seed"); }

  // reactWindow: multiplies baseReact by reactMul, clamps ≥ 0.
  ok(Math.abs(reactWindow(0.5, { reactMul: 1.6 }) - 0.8) < 1e-9, "reactWindow multiplies baseReact by reactMul");
  ok(reactWindow(0.5, {}) === 0.5, "reactWindow defaults reactMul to 1");
  ok(reactWindow(0.5, { reactMul: -3 }) === 0, "reactWindow clamps ≥ 0");

  // FAIL-OPEN: a sim missing paddleState (and other oddities) must not throw — returns a safe default.
  { let threw = false; let res;
    try { res = pickTarget(makeFakeSim(false), 0, mulberry32(1), high); } catch (_e) { threw = true; }
    ok(!threw, "pickTarget fail-open: missing paddleState → no throw");
    ok(res && res.goalSeat !== 0 && res.aimPoint && Number.isFinite(res.aimPoint.x), "pickTarget fail-open: still returns a valid target + aimPoint");
    let threw2 = false; try { pickTarget(null, 0, null, null); pickTarget({}, 0, undefined, undefined); wantNudge(null, 0, null, null); applyWhiff(undefined, null, null); reactWindow(undefined, null); } catch (_e) { threw2 = true; }
    ok(!threw2, "all helpers fail-open on null/junk args (no throw)"); }

  // BANK SHOT geometry: reflect the goal across a side wall, aim at the mirror → the ray crosses that wall and bounces to the goal.
  { const arena = { edges: [
      { owner: -1, walls: [{ a: { x: 5, y: -10 }, b: { x: 5, y: 10 } }] },   // a vertical side wall at x=5
      { owner: 1, a: { x: -10, y: -10 }, b: { x: 10, y: -10 } },             // the target seat-1 edge (skipped, not banked off)
    ] };
    const r = bankAim({ arena }, 0, 1, { x: 0, y: 0 }, { x: 0, y: -10 });   // shoot from origin, target goal at (0,-10)
    ok(r !== null, "bankAim finds a wall bank to the goal");
    ok(r && Math.abs(r.bounce.x - 5) < 1e-6 && Math.abs(r.bounce.y - (-5)) < 1e-6, "bank bounce lands on the x=5 wall at (5,-5)");
    ok(r && r.ax > 0 && r.ay < 0, "bank aim points at the goal's MIRROR (+x,-y) — a bounce back to (0,-10)");
    // null when no wall can carry the bank (a tiny far wall the aim ray never crosses), and fail-open on junk
    ok(bankAim({ arena: { edges: [{ owner: -1, walls: [{ a: { x: -20, y: 5 }, b: { x: -19, y: 5 } }] }] } }, 0, 1, { x: 0, y: 0 }, { x: 0, y: -10 }) === null, "bankAim null when no wall bank reaches the goal");
    let bthrew = false; try { bankAim(null, 0, 1, null, null); bankAim({}, 0, 1, { x: 0, y: 0 }, { x: 0, y: -10 }); } catch (_e) { bthrew = true; }
    ok(!bthrew, "bankAim fail-open on junk args"); }

  // TARGET-HYSTERESIS: the incumbent goal keeps the slot unless another is CLEARLY more open (concentrates pressure, no head-snap).
  { const mk = (p1, p2) => ({
      cfg: { paddle: true, flippers: false, paddleStun: true },
      arena: { N: 3, seats: [
        { index: 0, goalCenter: { x: 0, y: -10 }, edge: { goal: { dir: { x: 1, y: 0 }, outward: { x: 0, y: -1 } } } },
        { index: 1, goalCenter: { x: 10, y: 0 }, edge: { goal: { dir: { x: 0, y: 1 }, outward: { x: 1, y: 0 } } } },
        { index: 2, goalCenter: { x: -10, y: 0 }, edge: { goal: { dir: { x: 0, y: 1 }, outward: { x: -1, y: 0 } } } },
      ] },
      marbles: [{ id: 0, owner: 0, x: 0, y: 0, state: 0 }],
      paddleState: (s) => ({ pos: s === 1 ? p1 : s === 2 ? p2 : 0 }),
    });
    ok(pickTarget(mk(0.3, 0.5), 0, mulberry32(1), high).goalSeat === 2, "no incumbent: smart-aim picks the more-open seat 2");
    ok(pickTarget(mk(0.3, 0.5), 0, mulberry32(1), high, 1).goalSeat === 1, "target-hysteresis: incumbent seat 1 HOLDS vs a within-margin challenger (no head-snap)");
    ok(pickTarget(mk(0.3, 4.0), 0, mulberry32(1), high, 1).goalSeat === 2, "target-hysteresis: a CLEARLY-more-open goal still steals the slot (not stuck)"); }

  if (fails) { console.log("botpolicy.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("botpolicy.mjs self-test PASSED — pickTarget(open-mouth smart vs nearest/random) + target-hysteresis, wantPowerShot/wantNudge gated, applyWhiff mistakes, reactWindow lever, bankAim wall-bounce geometry; deterministic + fail-open.");
}
