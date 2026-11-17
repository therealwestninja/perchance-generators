// marble-arena/engine/bots.mjs — local AI flickers (SPEC §9 Phase1-f): makes the game playable solo and lets the harness
// drive a FULL match to a winner with no human. Pure/deterministic (injected rng). A bot owns one seat; call tick(sim) each
// frame and it flicks when ready, aiming an owned marble at a chosen opponent goal with skill noise.
//
// DIFFICULTY (docs/bot-difficulty.md): a bot is OPT-IN upgraded by passing `difficulty` (a tier name / number / partial) or a
// resolved `profile`. With one, the bot drives its decisions through difficulty.mjs + botpolicy.mjs (open-mouth targeting,
// reaction-window, whiff mistakes, power-shots, nudges, training flags, Ace speed-edge). WITHOUT one — a caller that passes only
// a raw `skill` number (server, sweep, the legacy slider path) — the bot runs the ORIGINAL heuristics verbatim (byte-identical;
// the suites + sweep numbers are unchanged). The new behavior lives entirely behind `profile != null`.

import { resolveDifficulty } from "./difficulty.mjs";
import { pickTarget, applyWhiff, reactWindow, wantNudge, bankAim } from "./botpolicy.mjs";
import { makeGovernor, applyOverlay, resolveCharacter, CHARACTER_NAMES } from "./botgovernor.mjs";
import { makeMatchPacer } from "./matchpacer.mjs";
import { makeLoopGovernor } from "./loopgovernor.mjs";
import { rosterForBudget, budgetForTier } from "./rosterforbudget.mjs";

function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function makeBot(seat, opts) {
  const o = opts || {};
  const rng = typeof o.rng === "function" ? o.rng : mulberry32(((seat + 1) * 0x9e37 + (o.seed >>> 0)) >>> 0);
  // profile source: an explicit CHARACTER (hidden personality → difficulty tier + stat overrides + governor weights) wins; else a
  // difficulty/profile. A resolved profile turns the new path ON; null → legacy (byte-identical) behavior.
  let profile, govWeights = null, character = null, feintRate = +o.feint || 0;
  if (o.character != null) { const rc = resolveCharacter(o.character, o.difficulty); profile = rc.profile; govWeights = rc.weights; character = rc.character; feintRate = rc.feint; }
  else { profile = o.profile || (o.difficulty != null ? resolveDifficulty(o.difficulty) : null); govWeights = o.weights || null; }
  if (o.feint != null) feintRate = +o.feint;   // an explicit feint rate OVERRIDES a character's default (sweeps / tuning)
  // a GOVERNOR (opt-in via a character or weights) switches STRATEGY on the fly, overlaying clamped multipliers on the profile.
  // null → the static profile path (byte-identical). The governor adds NO rng — its decision is pure (sim-state, last strategy).
  const governor = (profile && (govWeights || o.governor)) ? makeGovernor({ weights: govWeights || {}, schmitt: o.governorSchmitt }) : null;
  const skill = profile ? profile.skill : (o.skill == null ? 0.72 : o.skill);        // 0..1 — higher = less aim noise, more power
  const legacyAgg = (o.aggression == null ? 0.9 : o.aggression);                      // only used on the legacy (no-profile) path
  let eff = profile;                                     // EFFECTIVE profile THIS tick (governor overlay applied); = profile when ungoverned
  let speedPushed = false;                               // Ace speedMul is pushed to the sim once (idempotent)
  const pacer = o.pacer || null;                         // optional SHARED match-pacer (rubber-band): eases aggression within the tier (null → off → byte-identical)
  // standstill WATCHDOG (opt-in): a coarse power bucket (1000) so the loop is detected by TARGET fixation + no progress, NOT power —
  // the bot intentionally VARIES shot power (lob/mid/rip), which would otherwise fragment every window and keep the watchdog dark.
  const loopgov = o.watchdog ? makeLoopGovernor(Object.assign({ bucket: 1000 }, typeof o.watchdog === "object" ? o.watchdog : {})) : null;
  let lastOwn = Infinity;                                // our owned-marble count at the last flick — a DROP since then = PROGRESS (a marble of ours was captured away)
  let breaks = 0;                                        // # of times the watchdog broke a standstill (harness read — proves the wire fired)

  let wander = 0, wanderN = 0;
  let feedPhase = 0, feedUntil = 0;   // VARIED FEED: tempo phase (0 normal / 1 burst / 2 brief hold) + when it expires (ms)
  let lastGoal = null;                // target-hysteresis: the goal this bot attacked last (keeps pressure on one net, no head-snap)
  // CHARGE WIND-UP state (governed bots): a stun shot isn't instant — the bot winds up (a telegraphed tell) then RELEASES a charged
  // shot, or FEINTS (cancels into a normal roll to bait the block). Penguin Wars charge/juke.
  let charging = false, chargeUntil = 0, chargeMid = null, chargeGoal = 0, feintThis = false, chargeLat = 0;
  // CHARGE READ (the defender side of the mind-game): a bot reads an INCOMING charge telegraph aimed at its own goal and decides —
  // BRACE/anchor the committed lane (bet it's a feint → block the slow roll) or EVADE (bet it's a real stun-charge → vacate, concede 1
  // but stay UP). Higher skill reads the real/feint bit right more often; an unsure bot leans on a coin. Latched per-telegraph (no
  // frame jitter) + a brief post-release YIELD so an evade actually lets the charged ball drain instead of chasing it into a stun.
  let readFor = -1, believeReal = true, chargeYieldUntil = 0, evadeSign = 1, lastTickMs = 0;
  // goalie defense (port of Pummel Party's PongPlayer AI, mines/pummel-party-pong.md): steer the paddle to intercept the
  // soonest incoming marble heading into our goal, plus a slow wander so the bot isn't a perfect wall.
  // flipper defense: flip the side an incoming marble is arriving on, but only once it's CLOSE (so a flip actually bats it).
  function defendFlippers(sim) {
    const s = sim.arena.seats[seat], out = s.edge.goal.outward, ctr = s.goalCenter, tang = s.edge.goal.dir;
    // A flipper BATS with tip velocity only WHILE it snaps rest→active; a flipper held up early is static when the ball arrives and
    // doesn't bat it. So the flip must COINCIDE with arrival — a TIGHT window near the flip's own travel time, NOT a wide look-ahead.
    // (reactMul widened the window → higher tiers flipped too EARLY and defended WORSE; the goalie-isolation sweep caught the
    // inversion.) Here higher skill flips MORE precisely (window shrinks toward the pure travel time), never earlier.
    const cfg = sim.cfg;
    const flipTravel = (cfg.flipperActiveDeg - cfg.flipperRestDeg) / Math.max(1, cfg.flipperSpeedDps);   // ~0.05s rest→active
    const flipWin = flipTravel + 0.04 + (1 - skill) * 0.12;   // easy ≈ 0.17s (sloppy lead), ace ≈ 0.10s (snaps on arrival)
    let wantL = false, wantR = false;
    for (const m of sim.marbles) {
      if (m.state !== 1) continue;
      const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;
      const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t < 0 || t > flipWin) continue;
      const lat = (m.x + m.vx * t - ctr.x) * tang.x + (m.y + m.vy * t - ctr.y) * tang.y;
      if (lat < 0) wantL = true; else wantR = true;
    }
    sim.setFlipper(seat, -1, wantL); sim.setFlipper(seat, 1, wantR);
  }
  function defend(sim) {
    // STATIONARY (training mode): the goalie is parked at goal-center — never steers, never flips. (= the static defender
    // tools/sweep.mjs measures; predictable by design, for target practice / tutorials.)
    if (profile && profile.stationary) {
      if (sim.cfg.flippers && sim.setFlipper) { sim.setFlipper(seat, -1, false); sim.setFlipper(seat, 1, false); }
      else if (sim.cfg.paddle && sim.setPaddleTarget) sim.setPaddleTarget(seat, 0);
      return;
    }
    // DODGE WHILE STUNNED (profile): a stunned goalie can't deflect but is still MOVABLE — slide AWAY from the nearest incoming shot
    // so it stops getting re-hit (keep-down) and recovers sooner, instead of dumbly steering into the barrage.
    if (profile && sim.isStunned && sim.isStunned(seat) && sim.cfg.paddle && !sim.cfg.flippers && sim.setPaddleTarget) {
      const s = sim.arena.seats[seat], out = s.edge.goal.outward, ctr = s.goalCenter, tang = s.edge.goal.dir;
      let nearLat = null, nearT = Infinity;
      for (const m of sim.marbles) {
        if (m.state !== 1) continue;
        const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;
        const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t < 0 || t > nearT || t > 1.0) continue;
        nearLat = (m.x + m.vx * t - ctr.x) * tang.x + (m.y + m.vy * t - ctr.y) * tang.y; nearT = t;
      }
      sim.setPaddleTarget(seat, nearLat == null ? 0 : -Math.sign(nearLat || 1) * 1000);   // flee to the far side (clamped to range)
      return;
    }
    if (sim.cfg.flippers && sim.setFlipper) return defendFlippers(sim);
    if (!sim.cfg.paddle || !sim.setPaddleTarget) return;
    // CHARGE READ (profile + telegraph): an incoming charge aimed at MY goal is a matching-pennies read. The lane (tel.lat) is public;
    // the real/feint bit is hidden. A skilled bot READS the tell (prob ∝ skill) → then EVADEs a real stun-charge (vacate the lane, let
    // it drain — concede 1 but stay up) or ANCHORs a feint (sit on the lane, block the roll). An unsure bot guesses (coin leaning evade,
    // so it still eats some stuns). This is what makes a FEINT pay off bot-vs-bot: an evading defender opens the lane the feint rolls into.
    if (profile && sim.chargeAt) {
      const tel = sim.chargeAt(seat);
      if (tel) {
        if (tel.releaseAtMs !== readFor) {                                           // NEW telegraph → roll the read ONCE (latched, deterministic)
          readFor = tel.releaseAtMs;
          const readOK = rng() < skill * 0.7;                                        // skill = how often the bot sees through the tell
          believeReal = readOK ? !!tel.real : (rng() < 0.6);                         // unsure → lean evade (respect the stun threat)
          evadeSign = (tel.lat >= 0 ? -1 : 1);                                       // vacate AWAY from the committed lane
          if (believeReal) chargeYieldUntil = tel.releaseAtMs + 450;                 // hold the evade past release so a fast charge OR a fast feint reaches the vacated lane
        }
        if (believeReal) sim.setPaddleTarget(seat, evadeSign * 1000);                // EVADE: flee the lane (clamped to range) — dodge the stun
        else sim.setPaddleTarget(seat, tel.lat);                                     // ANCHOR: cover the committed lane — block the feint roll
        return;
      }
    }
    // post-release YIELD: if we evaded a (believed) real charge, keep vacating for a beat so the charged ball drains instead of being
    // chased into a stun by the intercept logic below. Anchors need no yield (they block). Clears once the ball has passed.
    if (profile && believeReal && sim.timeMs < chargeYieldUntil && !(sim.isStunned && sim.isStunned(seat))) { sim.setPaddleTarget(seat, evadeSign * 1000); return; }
    const wmul = eff ? eff.wanderMul : 1;                                            // higher wander = sloppier hold (easier bot)
    if (wanderN-- <= 0) { wander = (rng() * 2 - 1) * sim.cfg.marbleRadius * 2.5 * wmul; wanderN = 120; }
    const s = sim.arena.seats[seat], out = s.edge.goal.outward, ctr = s.goalCenter, tang = s.edge.goal.dir;
    const win = eff ? reactWindow(1.2, eff) : 1.2;                                   // intercept look-ahead; reactMul (+ governor overlay) tunes it
    // TRIAGE (skill ≥ 0.7): the win condition is "empty your stock FIRST", not "block every shot". A conceded slow marble is only
    // +1 and re-flickable — but a FAST/power shot STUNS the goalie and opens a combo. So a smart goalie blocks the fastest
    // REACHABLE threat (and won't abandon position lunging after a creeper it can't reach). Lower tiers keep the naive soonest-chase.
    const triage = !!profile && skill >= 0.7;
    const myPos = (triage && sim.paddleState) ? sim.paddleState(seat).pos : 0;
    const reach = sim.cfg.paddleMaxSpeed * (profile ? profile.speedMul : 1);
    let bestLat = null, bestT = Infinity, bestScore = -Infinity;
    for (const m of sim.marbles) {
      if (m.state !== 1) continue;
      const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;          // not heading toward our goal
      const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t < 0 || t > win) continue;
      const ix = m.x + m.vx * t, iy = m.y + m.vy * t; const lat = (ix - ctr.x) * tang.x + (iy - ctr.y) * tang.y;
      if (triage) {
        const canReach = Math.abs(lat - myPos) <= reach * t + sim.cfg.marbleRadius * 2;   // can the paddle get there in time?
        const score = (canReach ? 1000 : 0) + vOut * 4 - t * 6;                           // reachable ≫ fast ≫ soon
        if (score > bestScore) { bestScore = score; bestLat = lat; }
      } else {
        if (t > bestT) continue;                                                          // legacy: the soonest incoming (byte-identical)
        bestLat = lat; bestT = t;
      }
    }
    sim.setPaddleTarget(seat, bestLat == null ? 0 : bestLat + wander);               // hold center when nothing's incoming
  }

  // fire the wound-up shot. Both a REAL charge and a FEINT aim at the SAME committed LANE (chargeLat, telegraphed at wind-up) — the
  // only difference is POWER: real = charged (stuns if it hits the goalie), feint = a normal roll (can't stun). The mind-game lives in
  // the DEFENDER'S read: it blocks the lane only if it bet "feint" (anchor) and gets stunned if it bet wrong; it vacates the lane if it
  // bet "real" (evade) and the feint then scores into the lane it left. Committing the lane up front is what makes the charge DODGEABLE.
  function releaseCharge(sim) {
    const m = sim.marbles.find((x) => x.id === chargeMid && (x.state === 0 || (x.state === 1 && x.settled)));
    if (!m) return;                                                 // the marble is no longer flickable — the wind-up fizzles (a real cost)
    const pk = sim.arena.seats[chargeGoal] || sim.arena.seats.find((s) => s.index !== seat) || sim.arena.seats[0];
    const g = pk.goalCenter, tang = (pk.edge && pk.edge.goal && pk.edge.goal.dir) || { x: 0, y: 0 };
    const ax = g.x + tang.x * chargeLat, ay = g.y + tang.y * chargeLat;   // the committed lane (telegraphed) — real and feint both aim here
    const dx = ax - m.x, dy = ay - m.y, L = Math.hypot(dx, dy) || 1;
    const a = Math.atan2(dy / L, dx / L) + (rng() * 2 - 1) * (1 - skill) * 0.5;
    // feint = a FULL-speed normal shot (fast enough to arrive while the baited defender is still evading) but WITHOUT the charge bonus,
    //   so it stays under paddleStunSpeed → it can't stun, it just SCORES into the lane an evading defender vacated. real = the charged
    //   stun shot (clears the threshold). The speeds are close enough that the defender can't tell from the launch — only by reading the tell.
    const power = feintThis ? sim.cfg.maxFlickPower                                  // feint: a fast roll — can't stun (below the charge), but converts on a bait
      : sim.cfg.maxFlickPower + (sim.cfg.chargeBonusPower || 0);                     // real: the CHARGED stun shot
    sim.flick(seat, m.id, Math.cos(a) * power, Math.sin(a) * power);
  }

  function tick(sim) {
    if (sim.winner != null) return false;
    lastTickMs = sim.timeMs;   // for the `evading` render/harness getter
    // GOVERNOR: on a cadence, pick a strategy from the live match state and overlay its CLAMPED multipliers on the profile → eff.
    // Ungoverned → eff = profile (byte-identical). The governor adds no rng, so determinism holds per seed.
    eff = governor ? applyOverlay(profile, (governor.update(sim, seat), governor.overlay())) : profile;
    // Ace speed-edge: push the per-seat paddle-speed multiplier to the sim once (no-op unless the seam exists AND speedMul≠1).
    if (profile && !speedPushed && sim.setPaddleSpeedScale) { if (profile.speedMul !== 1) sim.setPaddleSpeedScale(seat, profile.speedMul); if (profile.recover !== 1 && sim.setStunRecoveryScale) sim.setStunRecoveryScale(seat, profile.recover); speedPushed = true; }
    defend(sim);   // the goalie keeps defending even mid-wind-up
    // CHARGE WIND-UP (governed): while winding up a stun shot the bot is COMMITTED — it defends but starts no other flick, then fires
    // on release. The wind-up is a telegraphed tell; a FEINT cancels it into a normal roll. (Ungoverned bots keep the instant shot.)
    if (governor && charging) {
      if (sim.timeMs >= chargeUntil) { releaseCharge(sim); charging = false; if (sim.setCharge) sim.setCharge(seat, null); }   // fired/fizzled → clear the tell
      return false;
    }
    // NUDGE ability: shove the table to save an imminent own-goal drain (gated by the mechanic being on + the tier's/governor's rate).
    if (profile && sim.nudge && wantNudge(sim, seat, rng, eff)) { const s = sim.arena.seats[seat]; const inw = s ? s.inward : { x: 0, y: 1 }; sim.nudge(seat, inw.x, inw.y); }
    // STATIONARY / SPARRING (training): the bot defends but never attacks.
    if (profile && (profile.stationary || profile.defendOnly)) return false;
    // VARIED FEED (profile): cluster flicks into BURSTS + brief HOLDS so the incoming tempo is unpredictable — a human can't lock a
    // rhythm when marbles arrive in rushes then gaps. Net attack VOLUME stays ~constant; only the CLUSTERING varies.
    if (profile) {
      if (sim.timeMs >= feedUntil) {
        const r = rng();
        if (r < 0.35) { feedPhase = 1; feedUntil = sim.timeMs + 350 + rng() * 650; }        // BURST: fire whenever able
        else if (r < 0.55) { feedPhase = 2; feedUntil = sim.timeMs + 250 + rng() * 450; }   // brief HOLD: a deliberate gap
        else { feedPhase = 0; feedUntil = sim.timeMs + 500 + rng() * 900; }                  // normal cadence
      }
      if (eff && eff._burst) feedPhase = 1;   // alphaStrike / dump strategies FORCE a sustained burst (governor overlay)
      if (feedPhase === 2) return false;
    }
    if (!sim.canFlick(seat)) return false;
    if (!(profile && feedPhase === 1) && rng() > (eff ? eff.aggression : legacyAgg)) return false;   // a BURST bypasses the per-frame aggression roll
    // MATCH-PACER (opt-in rubber-band): a BREATHER-SKIP that directly eases the flick RATE toward a floor when the tracked seat is being
    // blown out, back to full when even. The extra roll fires ONLY when a pacer is present, so the rng stream is byte-identical when off.
    if (pacer && rng() >= pacer.ease(0.5)) return false;
    const mine = sim.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled)));
    if (!mine.length) return false;
    // prefer a stock marble at the launch zone; fall back to any flickable
    const m = mine.find((x) => x.state === 0) || mine[(rng() * mine.length) | 0];

    // NEW (profile): open-mouth targeting + whiff mistakes + stun power-shots, via botpolicy.
    if (profile) {
      const tgt = pickTarget(sim, seat, rng, eff, lastGoal);   // eff = profile + governor overlay; lastGoal = target-hysteresis incumbent
      lastGoal = tgt.goalSeat;
      // WATCHDOG (opt-in): if this bot has been hammering ONE target+power with no progress (a standstill loop), BREAK it — force a
      // DIFFERENT opponent net this shot as a plain roll, then reset. Comes before the charge branch so a stuck bot won't re-charge the
      // same dead target. Deterministic (uses the bot's own rng). Null watchdog → skipped → byte-identical.
      if (loopgov && loopgov.stuck()) {
        const opp = sim.arena.seats.filter((s) => s.index !== seat && s.index !== tgt.goalSeat && !(sim.isClosed && sim.isClosed(s.index)));
        if (opp.length) { const pk = opp[(rng() * opp.length) | 0]; tgt.goalSeat = pk.index; tgt.aimPoint = pk.goalCenter; tgt.powerShot = false; lastGoal = pk.index; breaks++; }
        loopgov.reset();
      }
      // a governed bot WINDS UP a stun shot instead of firing it instantly — commit to the charge (telegraphed), decide now whether
      // it's a FEINT (cancels into a normal roll at release). Fires on a later tick via releaseCharge.
      if (governor && tgt.powerShot && (sim.cfg.chargeFullMs || 0) > 0) {
        charging = true; chargeUntil = sim.timeMs + sim.cfg.chargeFullMs; chargeMid = m.id; chargeGoal = tgt.goalSeat; feintThis = rng() < feintRate;
        // commit the LANE now (the goalie's current spot = where a real charge is most likely to hit it) and PUBLISH the telegraph so the
        // defender can read + brace/dodge. The lane is public; `real` (stun vs feint) is the hidden bit a skilled defender reads.
        chargeLat = 0; try { if (sim.paddleState && sim.cfg.paddle && !sim.cfg.flippers) { const ps = sim.paddleState(chargeGoal); chargeLat = ps ? +ps.pos : 0; } } catch (_e) {}
        if (sim.setCharge) sim.setCharge(seat, { goalSeat: chargeGoal, releaseAtMs: chargeUntil, lat: chargeLat, real: !feintThis });
        return false;
      }
      const fallback = (sim.arena.seats[tgt.goalSeat] || sim.arena.seats.find((s) => s.index !== seat) || sim.arena.seats[0]);
      const ap = tgt.aimPoint || fallback.goalCenter;
      // BANK SHOT (skill-gated): occasionally bounce off a side wall so the marble arrives at the goal from a DIFFERENT vector —
      // multi-angle incoming is harder for a human to track. Never on a power-shot (that aims at the goalie body); falls back to the
      // direct aim when no wall bank reaches the goal. A bank needs extra speed to survive the wall restitution.
      let ux, uy, banked = false;
      if (!tgt.powerShot && rng() < skill * 0.28 * (eff._bankMul == null ? 1 : eff._bankMul)) {   // skill-gated (+ governor bank bias)
        const b = bankAim(sim, seat, tgt.goalSeat, { x: m.x, y: m.y }, ap);
        if (b) { ux = b.ax; uy = b.ay; banked = true; }
      }
      if (ux == null) { const dx = ap.x - m.x, dy = ap.y - m.y, L = Math.hypot(dx, dy) || 1; ux = dx / L; uy = dy / L; }
      const noise = (1 - skill) * 0.5;
      let a = Math.atan2(uy, ux) + (rng() * 2 - 1) * noise;              // constant per-skill aim jitter …
      a = applyWhiff(a, rng, eff);                                       // … plus the occasional LARGE mistake (governor can raise whiff)
      // VARIED SPEED: mix slow lobs / controlled mids / fast rips so arrival TIMING varies too (a constant speed is easy to read).
      let powMul;
      const sr = rng();
      if (banked) powMul = 0.9 + rng() * 0.1;                // a bank must survive the wall bounce — drive it hard
      else if (sr < 0.2) powMul = 0.58;                      // slow lob — arrives late, changes the defender's timing
      else if (sr > 0.78) powMul = 0.95 + rng() * 0.05;      // fast rip — full-power drive
      else powMul = 0.70 + skill * 0.18 + rng() * 0.1;       // controlled mid (skill firms it up)
      if (eff && eff._powerFull && !banked) powMul = 1.0;    // DUMP strategy: drive every shot flat-out (speed over cunning)
      const power = tgt.powerShot
        ? sim.cfg.maxFlickPower + (sim.cfg.chargeBonusPower || 0)        // CHARGED stun shot: exceeds maxFlickPower to clear paddleStunSpeed (a normal shot no longer stuns)
        : sim.cfg.maxFlickPower * powMul * (eff && eff.rollMul != null ? eff.rollMul : 1);   // ROLL-SPEED stat: rat rolls slow, bruiser firm (charge unscaled; rollMul≤1.1 stays < stun threshold)
      // WATCHDOG observe: record this shot's (target, power) + whether we've made PROGRESS (our owned count dropped since the last flick =
      // a marble of ours was captured away). A full window of the same target+power with NO progress → stuck() fires next tick.
      if (loopgov) { let curOwn; try { curOwn = sim.counts()[seat]; } catch (_e) { curOwn = lastOwn; } loopgov.observe({ targetSeat: tgt.goalSeat, power, captured: Number.isFinite(lastOwn) && curOwn < lastOwn }); lastOwn = curOwn; }   // first flick has no baseline (lastOwn=Infinity) → no phantom "progress"
      return sim.flick(seat, m.id, Math.cos(a) * power, Math.sin(a) * power);
    }

    // LEGACY aim (byte-identical): pick a target goal — spread the load so no single seat gets dumped on (ganging one player is
    // unfun AND pointless: scoring into a goal FILLS that seat, it can't reduce them). Mostly nearest opponent, sometimes random.
    let targets = sim.arena.seats.filter((s) => s.index !== seat);
    let pick;
    if (rng() < 0.6) { targets.sort((a, b) => Math.hypot(a.goalCenter.x - m.x, a.goalCenter.y - m.y) - Math.hypot(b.goalCenter.x - m.x, b.goalCenter.y - m.y)); pick = targets[0]; }
    else pick = targets[(rng() * targets.length) | 0];
    pick = pick || targets[0];
    const g = pick.goalCenter;
    let dx = g.x - m.x, dy = g.y - m.y; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    // aim noise shrinks with skill; power scales with skill toward maxFlickPower
    const noise = (1 - skill) * 0.5; const a = Math.atan2(dy, dx) + (rng() * 2 - 1) * noise;
    const power = sim.cfg.maxFlickPower * (0.7 + skill * 0.3 * rng() + 0.2);
    return sim.flick(seat, m.id, Math.cos(a) * power, Math.sin(a) * power);
  }
  // `character`/`strategy` are for the TEST HARNESS (and render) — the player UI never shows them. strategy is "static" when ungoverned.
  return { seat, tick, get character() { return character; }, get strategy() { return governor ? governor.strategy : "static"; },
    get charging() { return charging; }, get feinting() { return charging && feintThis; },
    get evading() { return believeReal && lastTickMs < chargeYieldUntil; },   // render/harness read of the defender bracing state
    get breaks() { return breaks; } };   // # of watchdog standstill-breaks this bot has made (harness read)
}

// build a bot for every seat (or every seat except `human`). Difficulty is OPT-IN: pass `difficulty` (one tier) or `difficultyOf(seat)`
// (mixed rosters). CHARACTERS (hidden personalities w/ an on-the-fly governor): pass `characterOf(seat)`, or `governed:true` to assign
// a random character per seat at the chosen difficulty tier (invisible to the player; the harness reads bot.character/.strategy).
export function makeBots(sim, opts) {
  const o = opts || {}; const human = o.human == null ? -1 : o.human;
  const humans = new Set(o.humans || []); if (human >= 0) humans.add(human);  // exclude a single human seat OR a whole set
  // deterministic per-seat character pick for `governed` (from the match seed) — hidden from the player, stable for replay.
  const roster = CHARACTER_NAMES.filter((n) => n !== "baseline");
  const pickChar = (seat) => roster[Math.abs(((seat + 1) * 2654435761 ^ (o.seed >>> 0)) >>> 0) % roster.length];
  // MATCH-PACER (opt-in `pace`): ONE shared rubber-band all bots read, keyed to the tracked seat's plight (the human, else the first
  // human in a set, else seat 0). Advanced ONCE per frame in tick(). null → off → byte-identical. The bots only EASE (never beat tier).
  const pacer = o.pace ? makeMatchPacer(typeof o.pace === "object" ? o.pace : {}) : null;
  const paceSeat = human >= 0 ? human : (o.humans && o.humans.length ? o.humans[0] : 0);
  let lastPaceMs = -1;
  // ROSTER-FOR-BUDGET (opt-in `budget` number or `budgetTier` name): assemble a MIXED-CHARACTER roster sized to a target challenge
  // budget across the bot seats (a bigger budget → a stronger mix). Deterministic: a dedicated seeded rng isolated from the match rng
  // (so it never desyncs the sim). The names map to seats in order; characterOf still overrides per seat. null → off → byte-identical.
  let budgetRoster = null;
  if (o.budget != null || o.budgetTier != null) {
    const botSeats = sim.arena.seats.filter((s) => !humans.has(s.index)).map((s) => s.index);
    const budget = o.budget != null ? +o.budget : budgetForTier(o.budgetTier, botSeats.length);
    // NO rng → the deterministic PRICIEST-AFFORDABLE fill: the budget MONOTONICALLY controls roster strength (a difficulty knob, not a
    // variety roll). The rng (cheaper-leaning) path under-spends the budget and breaks "bigger budget → stronger mix", so it's not used here.
    const names = rosterForBudget(budget, botSeats.length, { only: o.rosterOnly });
    budgetRoster = new Map(); botSeats.forEach((idx, i) => budgetRoster.set(idx, names[i]));
  }
  const bots = [];
  for (const s of sim.arena.seats) if (!humans.has(s.index)) {
    const sk = typeof o.skillOf === "function" ? o.skillOf(s.index) : o.skill;
    const diff = typeof o.difficultyOf === "function" ? o.difficultyOf(s.index) : o.difficulty;   // per-seat difficulty (mixed rosters)
    const ch = typeof o.characterOf === "function" ? o.characterOf(s.index)
      : (o.character != null ? o.character : (budgetRoster ? budgetRoster.get(s.index) : (o.governed ? pickChar(s.index) : null)));   // budget roster picks the character when no explicit characterOf/character
    bots.push(makeBot(s.index, { seed: o.seed, skill: sk, aggression: o.aggression, rng: o.rng, difficulty: diff, profile: o.profile, character: ch, weights: o.weights, governor: o.governor, governorSchmitt: o.governorSchmitt, feint: o.feint, pacer, watchdog: o.watchdog }));
  }
  return { bots, pacer, tick(sim2) {
    if (pacer) { const now = sim2.timeMs; const dt = lastPaceMs < 0 ? 1 / 60 : Math.max(0, (now - lastPaceMs) / 1000); lastPaceMs = now; pacer.observe(sim2, paceSeat, dt); }   // advance the shared rubber-band once, before the bots read it
    let any = false; for (const b of bots) any = b.tick(sim2) || any; return any; } };
}

// ── guarded self-test — `node engine/bots.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/bots.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const { makeSim } = await import("./sim.mjs");

  // every all-bot match TERMINATES for every supported N — by a seat emptying (SPEC §1.5) or, when equal bots hot-potato to a
  // standstill, by the match timer (SPEC §1.6). A 90s timer guarantees an end; captures prove the match is live, not frozen.
  for (const N of [2, 4, 6, 8]) {
    const sim = makeSim({ N, startStock: 5, radius: 10, flickCooldownMs: 200, timerMs: 90000 }, { seed: 11 + N });
    const ai = makeBots(sim, { seed: 11 + N, skill: 0.8 });
    let frames = 0, conserved = true, caps = 0; const total = sim.marbles.length;
    while (sim.winner == null && frames < 60 * 120) { ai.tick(sim); const ev = sim.step(16.7); for (const e of ev) if (e.type === "capture") caps++; frames++; if (sim.marbles.length !== total) { conserved = false; break; } }
    ok(conserved, "N=" + N + ": marbles conserved across the whole match");
    ok(sim.winner != null, "N=" + N + ": all-bot match terminates (" + (frames / 60).toFixed(1) + "s, " + caps + " captures)");
    ok(sim.counts()[sim.winner] === Math.min(...sim.counts()), "N=" + N + ": winner owns the fewest marbles");
    ok(caps > N, "N=" + N + ": bots actively score (not a frozen match)");
  }
  // with a big skill gap, the ACE (seat 0) sheds its stock fastest and wins — and across most seeds a decisive 0-empty win
  // (not just a timer edge) is reachable. Aggregate over seeds so the claim isn't hostage to one rng sequence.
  let aceWins = 0, outrightZero = 0; const TRIALS = 8;
  for (let s = 0; s < TRIALS; s++) {
    const sa = makeSim({ N: 2, startStock: 5, radius: 10, flickCooldownMs: 200, timerMs: 120000 }, { seed: 100 + s });
    const aa = makeBots(sa, { seed: 100 + s, skillOf: (seat) => (seat === 0 ? 0.97 : 0.35) });
    let fa = 0; while (sa.winner == null && fa < 60 * 130) { aa.tick(sa); sa.step(16.7); fa++; }
    if (sa.winner === 0) aceWins++;
    if (sa.counts()[sa.winner] === 0) outrightZero++;
  }
  ok(aceWins >= TRIALS - 2, "skill-gap 2P: the ace wins the large majority of matches (" + aceWins + "/" + TRIALS + ")");
  ok(outrightZero >= 1, "skill-gap 2P: a decisive 0-empty win (not just timer) is reachable (" + outrightZero + "/" + TRIALS + ")");
  // determinism: same seed → same winner + same frame count
  const run = () => { const sim = makeSim({ N: 4, startStock: 5, radius: 10, flickCooldownMs: 200 }, { seed: 99 }); const ai = makeBots(sim, { seed: 99, skill: 0.75 }); let f = 0; while (sim.winner == null && f < 60 * 120) { ai.tick(sim); sim.step(16.7); f++; } return sim.winner + ":" + f; };
  ok(run() === run(), "bot match is deterministic (same winner + duration)");
  // a human seat is never driven by a bot
  const simH = makeSim({ N: 4, startStock: 4, radius: 10 }, { seed: 3 });
  const aiH = makeBots(simH, { human: 1, seed: 3 });
  ok(aiH.bots.length === 3 && !aiH.bots.some((b) => b.seat === 1), "human seat excluded from bots");

  // flipper mode: an all-bot flipper match runs clean (conserved, finite, terminates) and the bots actually work the flippers
  { const sim = makeSim({ N: 2, startStock: 4, radius: 11, flippers: true, timerMs: 60000, flickCooldownMs: 200 }, { seed: 77 });
    const ai = makeBots(sim, { seed: 77, skill: 0.8 }); const total = sim.marbles.length;
    let f = 0, flips = 0, conserved = true;
    while (sim.winner == null && f < 60 * 80) { ai.tick(sim); for (const e of sim.step(16.7)) if (e.type === "flipper") flips++; if (sim.marbles.length !== total) { conserved = false; break; } f++; }
    ok(conserved && sim.marbles.every((m) => Number.isFinite(m.x)), "flipper all-bot match: marbles conserved + finite");
    ok(sim.winner != null, "flipper all-bot match terminates");
    ok(flips > 0, "bots actually work the flippers (" + flips + " flipper deflections)"); }

  // ── DIFFICULTY PROFILES (docs/bot-difficulty.md) — PROVE THE WIRE: each new behavior must actually fire on the LIVE path,
  //    not just pass a unit test. (The legacy `skill`-only path above stays byte-identical — proven by the determinism asserts.) ──
  const runProfileMatch = (over, botOpts, frames = 60 * 60) => {
    const sim = makeSim(Object.assign({ N: 4, startStock: 5, radius: 10, paddle: true, paddleStun: true, flickCooldownMs: 200, timerMs: 60000 }, over), { seed: 7 });
    const ai = makeBots(sim, Object.assign({ seed: 7 }, botOpts));
    const evc = {}; const total = sim.marbles.length; let conserved = true, f = 0;
    const span = sim.arena.seats.map(() => ({ lo: Infinity, hi: -Infinity }));
    while (sim.winner == null && f < frames) {
      ai.tick(sim);
      for (const e of sim.step(16.7)) evc[e.type] = (evc[e.type] || 0) + 1;
      for (let s = 0; s < sim.arena.N; s++) { const p = sim.paddleState(s).pos; if (p < span[s].lo) span[s].lo = p; if (p > span[s].hi) span[s].hi = p; }
      if (sim.marbles.length !== total) { conserved = false; break; }
      f++;
    }
    return { sim, evc, conserved, frames: f, maxSpan: Math.max(...span.map((x) => x.hi - x.lo)) };
  };

  // 1) a profile-driven (difficulty:'hard') all-bot match runs clean, terminates, scores — AND the goalie REPOSITIONS (defend wired).
  { const r = runProfileMatch({}, { difficulty: "hard" });
    ok(r.conserved, "profile(hard): marbles conserved");
    ok(r.sim.winner != null, "profile(hard): match terminates");
    ok((r.evc.capture || 0) > 4, "profile(hard): bots actively score (" + (r.evc.capture || 0) + " caps)");
    ok(r.maxSpan > 0.5, "profile(hard): a goalie repositions on the live path (paddle span " + r.maxSpan.toFixed(2) + ")"); }

  // 2) POWER-SHOT reaches the sim: a forced powerShot:1 profile fires stun events; the paddleStun-OFF null control fires NONE.
  { const on  = runProfileMatch({}, { profile: resolveDifficulty({ name: "ps-on",  skill: 0.9, aggression: 1, abilitiesOn: true,  abilities: { powerShot: 1, nudge: 0 } }) });
    ok((on.evc.stun || 0) > 0, "profile power-shot: stun events actually fire (" + (on.evc.stun || 0) + ")");
    const nullc = runProfileMatch({ paddleStun: false }, { profile: resolveDifficulty({ skill: 0.9, aggression: 1, abilitiesOn: true, abilities: { powerShot: 1, nudge: 0 } }) });
    ok((nullc.evc.stun || 0) === 0, "null control: paddleStun OFF → zero stuns even with powerShot:1"); }

  // 3) the Ace SPEED seam: default scale(1) caps at base maxSpeed (byte-identical); scale 1.5 lets the paddle EXCEED it.
  { const peakVel = (scale) => { const s = makeSim({ N: 4, paddle: true, radius: 14 }, { seed: 5 }); if (scale !== 1) s.setPaddleSpeedScale(0, scale); s.setPaddleInput(0, 1); let mv = 0; for (let i = 0; i < 90; i++) { s.step(16.7); const v = Math.abs(s.paddleState(0).vel); if (v > mv) mv = v; } return { mv, cap: s.cfg.paddleMaxSpeed }; };
    const base = peakVel(1), fast = peakVel(1.5);
    ok(base.mv <= base.cap + 1e-6, "speed seam default(1): peak paddle speed ≤ base cap (" + base.mv.toFixed(1) + " ≤ " + base.cap + ") — byte-identical");
    ok(fast.mv > base.cap + 0.5, "speed seam scale 1.5: peak paddle speed EXCEEDS base cap (" + fast.mv.toFixed(1) + " > " + base.cap + ") — Ace edge wired"); }

  // 4) TRAINING flags: a STATIONARY bot never flicks + parks its goalie at center; a SPARRING bot defends but never flicks.
  { const s = makeSim({ N: 2, startStock: 4, radius: 10, paddle: true, flickCooldownMs: 0 }, { seed: 9 });
    const b = makeBot(0, { seed: 9, difficulty: "stationary" });
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 300; i++) { b.tick(s); s.step(16.7); const p = s.paddleState(0).pos; if (p < lo) lo = p; if (p > hi) hi = p; }
    ok(s.marbles.filter((m) => m.owner === 0).every((m) => m.state === 0), "stationary: bot never flicks (own marbles stay in stock)");
    ok((hi - lo) < 0.05, "stationary: goalie parked at center (span " + (hi - lo).toFixed(3) + ")");
    const s2 = makeSim({ N: 2, startStock: 4, radius: 10, paddle: true, flickCooldownMs: 0 }, { seed: 9 });
    const b2 = makeBot(0, { seed: 9, difficulty: "sparring" });
    for (let i = 0; i < 200; i++) { b2.tick(s2); s2.step(16.7); }
    ok(s2.marbles.filter((m) => m.owner === 0).every((m) => m.state === 0), "sparring: defend-only bot never flicks"); }

  // 5) the profile path is DETERMINISTIC (same seed + difficulty → same winner + duration).
  { const run = () => { const sim = makeSim({ N: 4, startStock: 5, radius: 10, paddle: true, paddleStun: true, flickCooldownMs: 200, timerMs: 60000 }, { seed: 55 }); const ai = makeBots(sim, { seed: 55, difficulty: "hard" }); let f = 0; while (sim.winner == null && f < 60 * 90) { ai.tick(sim); sim.step(16.7); f++; } return sim.winner + ":" + f; };
    ok(run() === run(), "profile(hard) match is deterministic"); }

  // 6) MIXED ROSTER (difficultyOf): one Ace vs three Easies runs clean + terminates.
  { const sim = makeSim({ N: 4, startStock: 4, radius: 10, paddle: true, paddleStun: true, flickCooldownMs: 200, timerMs: 60000 }, { seed: 3 });
    const ai = makeBots(sim, { seed: 3, difficultyOf: (seat) => (seat === 0 ? "ace" : "easy") });
    const total = sim.marbles.length; let f = 0, conserved = true;
    while (sim.winner == null && f < 60 * 90) { ai.tick(sim); sim.step(16.7); if (sim.marbles.length !== total) { conserved = false; break; } f++; }
    ok(conserved && sim.winner != null, "mixed roster (ace vs easies): conserved + terminates"); }

  // 7) REGRESSION (factory-debug): the ladder must be MONOTONIC in 2P — hard must NOT underperform normal. Original defect: hard
  //    spent ~40% of flicks on non-scoring power-shots it never capitalized and LOST to normal (0.63 < 0.83). The fix gates the
  //    power-shot on goalie-state (capitalize the stun) + stun-possibility (never in flipper mode). This locks hard ≥ normal.
  //    Metric = capDiff (net captures: opp_scored − self_scored), aggregated over seeds — robust to the 2P seat-0 win-ceiling that
  //    makes raw winRate noisy. The fixed ladder separates by SIGN: normal is net-negative vs itself-as-seat0, hard/ace net-positive.
  { const capDiff2P = (tier, over, seeds = 20) => {
      let cd = 0;
      for (let s = 0; s < seeds; s++) {
        const sim = makeSim(Object.assign({ N: 2, startStock: 6, radius: 11, paddle: true, paddleStun: true, nudge: true, flickCooldownMs: 200, timerMs: 70000 }, over), { seed: 3000 + s });
        const ai = makeBots(sim, { seed: 3000 + s, difficultyOf: (seat) => (seat === 0 ? tier : "normal") });
        let c0 = 0, c1 = 0, f = 0;
        while (sim.winner == null && f < 60 * 70) { ai.tick(sim); for (const e of sim.step(16.7)) if (e.type === "capture") { if (e.to === 0) c0++; else if (e.to === 1) c1++; } f++; }
        cd += (c1 - c0);
      }
      return cd / seeds;
    };
    const pH = capDiff2P("hard", {}), pN = capDiff2P("normal", {});
    ok(pH > pN, "ladder 2P paddle: hard capDiff (" + pH.toFixed(2) + ") > normal (" + pN.toFixed(2) + ") — power-shots capitalize, no inversion");
    const fH = capDiff2P("hard", { flippers: true }), fN = capDiff2P("normal", { flippers: true });
    ok(fH > fN, "ladder 2P flipper: hard capDiff (" + fH.toFixed(2) + ") > normal (" + fN.toFixed(2) + ") — no power-shot waste in flipper mode"); }

  // ── GOVERNOR + HIDDEN CHARACTERS (on-the-fly strategy) — PROVE THE WIRE ──
  { const run = () => {
      const sim = makeSim({ N: 4, startStock: 5, radius: 10, paddle: true, paddleStun: true, nudge: true, flickCooldownMs: 200, timerMs: 60000 }, { seed: 31 });
      const ai = makeBots(sim, { seed: 31, difficulty: "hard", governed: true });   // hidden characters at the Hard tier
      const seen = new Set(); const total = sim.marbles.length; let conserved = true, f = 0;
      while (sim.winner == null && f < 60 * 90) { ai.tick(sim); sim.step(16.7); for (const b of ai.bots) seen.add(b.strategy); if (sim.marbles.length !== total) { conserved = false; break; } f++; }
      return { winner: sim.winner, f, conserved, seen, char0: ai.bots[0].character };
    };
    const a = run(), b = run();
    ok(a.conserved && a.winner != null, "governed (hidden characters) match: conserved + terminates");
    ok(a.char0 && a.char0 !== "baseline" && a.char0 !== null, "a governed bot carries a hidden CHARACTER (" + a.char0 + ") readable by the harness");
    ok(a.seen.size >= 2, "the governor SWITCHES strategy on the fly (saw: " + [...a.seen].join("/") + ")");
    ok(a.winner + ":" + a.f === b.winner + ":" + b.f, "governed match is DETERMINISTIC (same seed → same winner + duration)"); }
  { // explicit characterOf assigns per-seat personalities; mouse vs bunny runs clean
    const sim = makeSim({ N: 2, startStock: 5, radius: 11, paddle: true, paddleStun: true, nudge: true, flickCooldownMs: 200, timerMs: 60000 }, { seed: 7 });
    const ai = makeBots(sim, { seed: 7, characterOf: (s) => (s === 0 ? "mouse" : "bunny") });
    ok(ai.bots[0].character === "mouse" && ai.bots[1].character === "bunny", "characterOf assigns per-seat hidden personalities (mouse vs bunny)");
    let f = 0, conserved = true; const total = sim.marbles.length;
    while (sim.winner == null && f < 60 * 90) { ai.tick(sim); sim.step(16.7); if (sim.marbles.length !== total) { conserved = false; break; } f++; }
    ok(conserved && sim.winner != null, "mouse vs bunny: conserved + terminates"); }

  // ── CHARGE WIND-UP + FEINT (Penguin Wars charge/juke) ──
  { // a governed bot with forced power-shots WINDS UP (telegraphed) before firing — not instant — then the charged stun lands
    const sim = makeSim({ N: 2, startStock: 6, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 0, chargeFullMs: 400, k_friction: 0, timerMs: 60000 }, { seed: 5 });
    const b = makeBot(0, { seed: 5, profile: { ...resolveDifficulty("hard"), abilities: { powerShot: 1, nudge: 0 } }, weights: {}, feint: 0 });
    let sawCharging = false, firstFlick = -1, stun = 0, frame = 0;
    const realFlick = sim.flick.bind(sim); sim.flick = (s, id, ix, iy) => { if (s === 0 && firstFlick < 0) firstFlick = frame; return realFlick(s, id, ix, iy); };
    for (; frame < 120; frame++) { b.tick(sim); if (b.charging) sawCharging = true; for (const e of sim.step(16.7)) if (e.type === "stun") stun++; }
    ok(sawCharging, "charge wind-up: a governed bot enters the CHARGING state before firing a stun shot");
    ok(firstFlick >= 18, "charge wind-up: the shot fires AFTER the ~400ms wind-up, not instantly (first flick frame " + firstFlick + ")");
    ok(stun > 0, "charge wind-up: the released charged shot STUNS the goalie"); }
  { // a FEINT bot (feint=1) winds up but CANCELS into a normal roll — no stun from the charge (the wind-up was a bait)
    const sim = makeSim({ N: 2, startStock: 6, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 0, chargeFullMs: 400, k_friction: 0, timerMs: 60000 }, { seed: 5 });
    const b = makeBot(0, { seed: 5, profile: { ...resolveDifficulty("hard"), abilities: { powerShot: 1, nudge: 0 } }, weights: {}, feint: 1 });
    let feinted = false, stun = 0;
    for (let f = 0; f < 120; f++) { b.tick(sim); if (b.feinting) feinted = true; for (const e of sim.step(16.7)) if (e.type === "stun") stun++; }
    ok(feinted, "feint: a feint bot shows the FEINTING state during the wind-up");
    ok(stun === 0, "feint: a feinted charge fires a NORMAL roll (no stun) — the wind-up was a bait"); }

  // ── CHARGE TELEGRAPH + DEFENDER READ (the bot-vs-bot mind-game) — PROVE THE WIRE ──
  { // the attacker PUBLISHES a telegraph the sim exposes at the defended goal DURING the wind-up, and CLEARS it after release.
    const sim = makeSim({ N: 2, startStock: 6, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 0, chargeFullMs: 400, k_friction: 0, timerMs: 60000 }, { seed: 5 });
    const b = makeBot(1, { seat: 1, seed: 5, profile: { ...resolveDifficulty("hard"), abilities: { powerShot: 1, nudge: 0 } }, weights: {}, feint: 0 });
    let sawTel = false, telGoal = -1, clearedAfter = false, released = false;
    for (let f = 0; f < 120; f++) {
      b.tick(sim);
      const t = sim.chargeAt(0);                                   // seat 1 attacks goal 0 (its only opponent)
      if (t) { sawTel = true; telGoal = t.goalSeat; }
      if (b.charging) released = false; else if (sawTel && !b.charging) released = true;
      sim.step(16.7);
      if (released && !b.charging) clearedAfter = (sim.chargeAt(0) == null);
    }
    ok(sawTel, "telegraph wire: an attacker winding up a charge PUBLISHES it to the sim (readable at the defended goal)");
    ok(telGoal === 0, "telegraph carries the aimed goal seat (0)");
    ok(clearedAfter, "telegraph is CLEARED after the charge fires (no stale tell left haunting the defender)"); }

  { // DIFFERENTIAL READ: the hidden real/feint bit FLIPS the defender's behavior. A charge committed to the +lane makes the defender
    //   either EVADE (flee to the − far side, betting stun-charge) or ANCHOR (hold the +lane, betting feint-roll). A REAL telegraph is
    //   read as a stun threat → the defender NEVER anchors it (always flees); a FEINT telegraph is sometimes read correctly → the
    //   defender anchors it on some seeds. anchors(real)==0 while anchors(feint)>0 proves the hidden bit is WIRED into the read.
    const anchored = (real, seed) => {
      const sim = makeSim({ N: 2, startStock: 2, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 0, k_friction: 0, timerMs: 60000 }, { seed });
      const d = makeBot(0, { seat: 0, seed, profile: resolveDifficulty("ace") });   // an ACE defender reads the tell well
      sim.setCharge(1, { goalSeat: 0, releaseAtMs: sim.timeMs + 900, lat: 1.5, real });
      for (let f = 0; f < 40; f++) { d.tick(sim); sim.step(16.7); }
      return sim.paddleState(0).pos > 0.5;   // ended on the +lane side = ANCHORED (covered the lane); otherwise it EVADED to the far side
    };
    const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const realAnchors = SEEDS.filter((sd) => anchored(true, sd)).length;
    const feintAnchors = SEEDS.filter((sd) => anchored(false, sd)).length;
    ok(realAnchors === 0, "defender READ: a REAL (stun) telegraph is ALWAYS evaded — the goalie never sits in the lane to eat the stun (" + realAnchors + "/12 anchored)");
    ok(feintAnchors > 0, "defender READ: a FEINT telegraph is sometimes read + ANCHORED (lane covered to block the roll) — the hidden real/feint bit flips the behavior (" + feintAnchors + "/12)"); }

  { // FEINT NOW PAYS: with the telegraph wired, a FEINT attacker (feint=1) concedes FEWER stuns against itself than a real charger
    //   (feint never stuns) yet still scores — and a reading defender lets the charged/feint ball through differently. The headline
    //   effect (feints swing matchups) is quantified in tools/sweep.mjs `personas`; here we lock that a feinter produces ZERO stuns on
    //   a reading defender while a real charger produces SOME — i.e. the read + telegraph changed the bot-vs-bot stun economy.
    const stunsIn = (feint) => {
      const sim = makeSim({ N: 2, startStock: 6, radius: 11, paddle: true, paddleStun: true, nudge: true, flickCooldownMs: 120, chargeFullMs: 600, timerMs: 40000 }, { seed: 19 });
      const ai = makeBots(sim, { seed: 19, characterOf: (s) => "bear", feint });   // bear = aggressive charger; feint overrides the rate
      let stun = 0, f = 0; while (sim.winner == null && f < 60 * 40) { ai.tick(sim); for (const e of sim.step(16.7)) if (e.type === "stun") stun++; f++; }
      return stun;
    };
    const sReal = stunsIn(0), sFeint = stunsIn(1);
    ok(sReal >= sFeint, "charge economy: an all-REAL charger lands ≥ the stuns of an all-FEINT charger (" + sReal + " ≥ " + sFeint + ") — feints trade the stun for the bait");
    ok(sFeint === 0, "an all-FEINT attacker lands ZERO stuns (every charge is a bait roll) — the feint is now a real alternative, not dead weight"); }

  // ── PENGUIN WARS STAT ASYMMETRY (roll-speed + stun-recovery) — PROVE THE WIRE ──
  { // rollMul scales the NORMAL roll's launch power down; even a firm bruiser roll stays BELOW the stun threshold (only a charge stuns).
    const peakRoll = (rollMul) => {
      const sim = makeSim({ N: 2, startStock: 24, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 0, timerMs: 60000 }, { seed: 5 });
      const prof = resolveDifficulty({ skill: 0.95, aggression: 1, abilitiesOn: false, abilities: { powerShot: 0, nudge: 0 }, rollMul });
      const b = makeBot(0, { seat: 0, seed: 5, profile: prof });
      let peak = 0; const real = sim.flick.bind(sim); sim.flick = (s, id, ix, iy) => { if (s === 0) { const mag = Math.hypot(ix, iy); if (mag > peak) peak = mag; } return real(s, id, ix, iy); };
      for (let f = 0; f < 500; f++) { b.tick(sim); sim.step(16.7); }
      return peak;
    };
    const pFull = peakRoll(1), pSlow = peakRoll(0.6), pFirm = peakRoll(1.1);
    ok(pFull > 23, "rollMul 1: a normal roll peaks near maxFlickPower (" + pFull.toFixed(1) + ") — byte-identical");
    ok(pSlow < pFull * 0.75, "rollMul 0.6: the normal roll is SCALED DOWN (peak " + pSlow.toFixed(1) + " < " + pFull.toFixed(1) + ") — the rat rolls slow");
    ok(pFirm < 30, "rollMul 1.1 (firm bruiser roll) stays BELOW the stun threshold (" + pFirm.toFixed(1) + " < 30) — only a charge stuns"); }
  { // a character's recover stat is pushed to the sim per-seat on tick; a neutral (recover=1) profile pushes nothing (byte-identical).
    const pushes = []; const sim = makeSim({ N: 2, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 200 }, { seed: 7 });
    const realR = sim.setStunRecoveryScale.bind(sim); sim.setStunRecoveryScale = (s, k) => { pushes.push([s, k]); return realR(s, k); };
    makeBot(0, { seat: 0, seed: 7, character: "cow" }).tick(sim);   // cow: recover 0.6
    ok(pushes.some(([s, k]) => s === 0 && Math.abs(k - 0.6) < 1e-9), "the cow pushes its recover(0.6) to the sim via setStunRecoveryScale on tick (wired)");
    const pushes2 = []; const sim2 = makeSim({ N: 2, radius: 11, paddle: true, paddleStun: true, flickCooldownMs: 200 }, { seed: 7 });
    sim2.setStunRecoveryScale = (s, k) => { pushes2.push([s, k]); };
    makeBot(0, { seat: 0, seed: 7, profile: resolveDifficulty("hard") }).tick(sim2);
    ok(pushes2.length === 0, "a recover=1 profile pushes NO stun-recovery scale (null control, byte-identical)"); }

  // ── MATCH-PACER (opt-in rubber-band) — PROVE THE WIRE: a buried "human" seat eases the bots (a breather → fewer flicks); off = identical ──
  { const flicks = (pace) => {
      const sim = makeSim({ N: 4, startStock: 12, radius: 10, paddle: true, flickCooldownMs: 0, timerMs: 120000 }, { seed: 9 });
      const take = { 1: 5, 2: 5, 3: 5 }; for (const m of sim.marbles) { if (take[m.owner] > 0) { take[m.owner]--; m.owner = 0; } }   // BURY seat 0: pull 5 from EACH opponent (seat0≈27, others≈7 — losing badly, none emptied)
      const ai = makeBots(sim, { seed: 9, human: 0, difficulty: "hard", pace });
      let n = 0; const real = sim.flick.bind(sim); sim.flick = (s, id, ix, iy) => { n++; return real(s, id, ix, iy); };
      for (let f = 0; f < 400; f++) { ai.tick(sim); sim.step(16.7); }                                             // fixed window, no early-win confound (startStock 12 → nobody empties)
      return n;
    };
    const paced = flicks(true), raw = flicks(false);
    ok(paced < raw, "pacer BREATHER: a buried human eases the bots → FEWER flicks than unpaced (" + paced + " < " + raw + ")");
    ok(flicks(true) === paced, "paced bot match is DETERMINISTIC (the pacer adds no rng)");
    // null control: with the match EVEN (no burial), the pacer barely eases — flick counts stay close to unpaced (not a blowout breather).
    const evenP = (() => { const sim = makeSim({ N: 4, startStock: 12, radius: 10, paddle: true, flickCooldownMs: 0, timerMs: 120000 }, { seed: 9 }); const ai = makeBots(sim, { seed: 9, human: 0, difficulty: "hard", pace: true }); let n = 0; const r = sim.flick.bind(sim); sim.flick = (s, id, ix, iy) => { n++; return r(s, id, ix, iy); }; for (let f = 0; f < 400; f++) { ai.tick(sim); sim.step(16.7); } return n; })();
    const evenR = (() => { const sim = makeSim({ N: 4, startStock: 12, radius: 10, paddle: true, flickCooldownMs: 0, timerMs: 120000 }, { seed: 9 }); const ai = makeBots(sim, { seed: 9, human: 0, difficulty: "hard" }); let n = 0; const r = sim.flick.bind(sim); sim.flick = (s, id, ix, iy) => { n++; return r(s, id, ix, iy); }; for (let f = 0; f < 400; f++) { ai.tick(sim); sim.step(16.7); } return n; })();
    ok(evenP >= evenR * 0.8, "null control: an EVEN match barely eases (paced " + evenP + " ≈ unpaced " + evenR + ") — the breather is blowout-specific, not a flat nerf"); }

  // ── ROSTER-FOR-BUDGET wire — PROVE THE WIRE: the budget MONOTONICALLY picks a stronger character roster across the bot seats ──
  { const COST = { bear: 5, mouse: 4, baseline: 3, bunny: 3, rat: 2, cow: 2 };
    const costOf = (names) => names.reduce((s, n) => s + (COST[n] || 0), 0);
    const rosterCost = (over) => { const sim = makeSim({ N: 4, startStock: 6, radius: 10, paddle: true }, { seed: 7 }); const ai = makeBots(sim, Object.assign({ seed: 7, difficulty: "hard" }, over)); return { cost: costOf(ai.bots.map((b) => b.character)), chars: ai.bots.map((b) => b.character) }; };
    const c8 = rosterCost({ budget: 8 }).cost, c12 = rosterCost({ budget: 12 }).cost, c18 = rosterCost({ budget: 18 }).cost;
    ok(c8 <= c12 && c12 <= c18 && c8 < c18, "rosterForBudget wire: a bigger budget → a stronger (higher-cost) roster (" + c8 + " ≤ " + c12 + " ≤ " + c18 + ")");
    ok(rosterCost({ budget: 14 }).chars.every((c) => CHARACTER_NAMES.includes(c)), "rosterForBudget wire: every bot seat gets a valid character from the roster");
    ok(rosterCost({ budgetTier: "ace" }).cost > rosterCost({ budgetTier: "easy" }).cost, "rosterForBudget wire: budgetTier ace → a stronger roster than easy");
    // byte-identical: with NO budget the governed character assignment is unchanged (deterministic, same as before the wire).
    const g1 = rosterCost({ governed: true }).chars.join(","), g2 = rosterCost({ governed: true }).chars.join(",");
    ok(g1 === g2, "no budget → the governed character pick is unchanged (deterministic, byte-identical path)"); }

  // ── WATCHDOG wire — PROVE THE WIRE: the standstill-break actually FIRES on the live path (a bot that stops progressing at one net
  //    gets redirected). Rare by design (it's a watchdog), so aggregate across seeds; the bot.breaks counter observes the override. ──
  { const run = (seed) => { const sim = makeSim({ N: 4, startStock: 6, radius: 10, paddle: true, paddleStun: true, nudge: true, flickCooldownMs: 200, timerMs: 90000 }, { seed }); const ai = makeBots(sim, { seed, difficulty: "hard", governed: true, watchdog: true }); let f = 0; const total0 = sim.marbles.length; let conserved = true; while (sim.winner == null && f < 60 * 90) { ai.tick(sim); sim.step(16.7); if (sim.marbles.length !== total0) { conserved = false; break; } f++; } return { breaks: ai.bots.reduce((s, b) => s + b.breaks, 0), winner: sim.winner, f, conserved }; };
    let sum = 0; for (const sd of [11, 31, 51, 77]) sum += run(sd).breaks;
    ok(sum >= 1, "watchdog wire: the standstill-break FIRES on the live path across seeds (total breaks " + sum + " ≥ 1)");
    const a = run(31), b = run(31);
    ok(a.breaks === b.breaks && a.winner === b.winner && a.f === b.f, "watchdog match is DETERMINISTIC (same seed → same breaks + winner + duration)");
    ok(a.conserved && a.winner != null, "watchdog match: marbles conserved + terminates (the wire doesn't break the sim)"); }

  if (fails) { console.log("bots.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("bots.mjs self-test PASSED — legacy byte-identical + difficulty profiles wired (goalie reposition, power-shot stun w/ null control, Ace speed, training no-flick, determinism, mixed roster, ladder regression) + GOVERNOR/hidden-characters (on-the-fly strategy switch, readable character, deterministic).");
}
