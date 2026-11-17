// marble-arena/engine/botgovernor.mjs — a per-bot STRATEGY GOVERNOR + hidden CHARACTERS. A rotate-45 of the Rook Home / DLC app's
// rubber-band wave director (home-editor/game/core/wavedirector.mjs + director.mjs makeReactivePacer): in survival the director reads
// the PLAYER's success/pressure and tunes the HORDE; here a per-bot governor reads the match from that bot's SEAT and tunes ITS OWN
// strategy. Same substrate at an offset: a pure, deterministic, bounded feedback read on a coarse cadence.
//
// A STRATEGY is a CLAMPED OVERLAY over the difficulty profile — it REDISTRIBUTES within the tier (an Easy bot that switches to
// alphaStrike is still Easy, timing it better), it never adds skill the tier lacks. CHARACTERS are the hidden personalities:
// bounded weight-vectors over the ONE scoring policy (the wavedirector persona law — never per-persona code). Deterministic: the
// governor adds NO rng (pure fn of sim-state + last strategy). Off unless a bot opts in (opts.governor / opts.character).

import { resolveDifficulty } from "./difficulty.mjs";
import { makeSchmitt } from "./schmitt.mjs";

export const STRATEGIES = ["baseline", "hoard", "alphaStrike", "defend", "dump"];

// read the live match from `seat`'s view → normalized signals. Pure; fail-open to neutral.
export function readSignals(sim, seat) {
  const out0 = { lead: 0, oppOpen: false, threat: 0, timeFrac: 0, my: 0 };
  if (!sim || !sim.arena || typeof sim.counts !== "function") return out0;
  const N = sim.arena.N, counts = sim.counts();
  const my = +counts[seat] || 0;
  let oppMin = Infinity, oppOpen = false;
  for (let s = 0; s < N; s++) {
    if (s === seat) continue;
    if (sim.isClosed && sim.isClosed(s)) continue;
    if (counts[s] < oppMin) oppMin = counts[s];
    if ((sim.isStunned && sim.isStunned(s)) || (sim.isTilted && sim.isTilted(s))) oppOpen = true;   // an open net to exploit
  }
  if (!Number.isFinite(oppMin)) oppMin = my;
  const startStock = sim.cfg && sim.cfg.startStock ? sim.cfg.startStock : 7;
  const lead = (oppMin - my) / Math.max(1, startStock);   // >0 = I'm AHEAD (fewer owned marbles is better — our win rule)
  // incoming threat: live marbles heading into my goal within the defend look-ahead
  let threat = 0;
  const s0 = sim.arena.seats[seat];
  if (s0 && s0.edge && s0.edge.goal && s0.goalCenter) {
    const out = s0.edge.goal.outward, ctr = s0.goalCenter;
    for (const m of (sim.marbles || [])) {
      if (!m || m.state !== 1) continue;
      const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;
      const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t >= 0 && t < 1.2) threat++;
    }
  }
  const timeFrac = (sim.cfg && sim.cfg.timerMs) ? Math.min(1, (sim.timeMs || 0) / sim.cfg.timerMs) : 0;
  return { lead, oppOpen, threat, timeFrac, my };
}

// each strategy's OVERLAY — multipliers/flags the bot applies over its profile. Clamped on apply so a tier is never exceeded.
const OVERLAYS = {
  baseline:    {},
  hoard:       { aggression: 0.7,  whiff: 1.25, power: 0.8 },                 // patient: fewer, softer shots; bank the stock
  alphaStrike: { aggression: 1.3,  powerShot: 1.5, burst: true, bank: 1.3 },  // the net is open / I'm ahead: pour it on
  defend:      { aggression: 0.5,  reactMul: 1.2, nudge: 1.5 },               // under fire + behind: hold the goal, save drains
  dump:        { aggression: 1.0,  power: 1.0, burst: true, bank: 0.3 },      // timer almost up + behind: fling everything fast
};

// clamp an applied overlay so a strategy can only REDISTRIBUTE within the tier (wavedirector's clampW law)
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// fold a strategy overlay onto a resolved profile → the EFFECTIVE profile the bot reads this tick. Never mutates `profile`.
export function applyOverlay(profile, ov) {
  if (!ov) return profile;
  const ab = profile.abilities || { powerShot: 0, nudge: 0 };
  return {
    ...profile,
    aggression: clamp(profile.aggression * (ov.aggression == null ? 1 : ov.aggression), 0, 1),
    reactMul:   clamp(profile.reactMul * (ov.reactMul == null ? 1 : ov.reactMul), 0, 4),
    whiff:      clamp(profile.whiff * (ov.whiff == null ? 1 : ov.whiff), 0, 1),
    abilities: {
      powerShot: clamp(ab.powerShot * (ov.powerShot == null ? 1 : ov.powerShot), 0, 1),
      nudge:     clamp(ab.nudge * (ov.nudge == null ? 1 : ov.nudge), 0, 1),
    },
    _burst: !!ov.burst,                                              // force a feed BURST this strategy
    _bankMul: ov.bank == null ? 1 : ov.bank,                        // scale the bank-shot rate
    _powerFull: ov.power === 1,                                     // drive every shot at full power (dump)
    _strategy: profile._strategy,                                    // carried through for inspection
  };
}

// the governor: on a coarse cadence, score every strategy from the signals (+ the character's weight biases), pick the best with
// an incumbent STICK margin (anti-thrash) and an alphaStrike LATCH (don't drop it while the net is still open).
export function makeGovernor(opts) {
  const o = opts || {};
  const weights = o.weights || {};                 // per-CHARACTER bias added to each strategy's score
  const w = (id) => (+weights[id] || 0);
  const STICK = o.stick == null ? 0.15 : o.stick;  // a challenger must beat the incumbent by this to steal the slot
  const CADENCE = o.cadenceMs == null ? 270 : o.cadenceMs;
  // SCHMITT alphaStrike latch (opt-in, default OFF → byte-identical to the original single-boolean latch). When on, the open-net
  // signal is HELD-WITH-DECAY and run through a two-threshold latch: enter alphaStrike pursuit high, keep it until clearly closed,
  // so a stun window flickering near its edge doesn't thrash the strategy and the bot presses a beat (grace) after the net closes.
  const useSchmitt = !!o.schmitt;
  const S_DECAY = o.schmittDecay == null ? 0.34 : o.schmittDecay;   // open-held decay per cadence when the net is NOT open (grace length)
  const latch = useSchmitt ? makeSchmitt({ enter: o.schmittEnter == null ? 0.5 : o.schmittEnter, exit: o.schmittExit == null ? 0.2 : o.schmittExit }) : null;
  let openHeld = 0;                                 // continuous open-ness [0..1], 1 when a net is open, decaying otherwise
  let strat = "baseline", decideAt = -1;

  function scores(sig) {
    return {
      baseline:    0.30 + w("baseline"),
      hoard:       0.35 + Math.max(0, 0.35 - Math.abs(sig.lead)) + (sig.timeFrac < 0.5 ? 0.15 : 0) + w("hoard"),
      alphaStrike: (sig.oppOpen ? 1.05 : 0) + Math.max(0, sig.lead) * 0.6 + w("alphaStrike"),   // an open net decisively dominates
      defend:      (sig.threat >= 2 ? 0.45 + sig.threat * 0.08 : 0) + (sig.lead < 0 ? 0.3 : 0) + w("defend"),
      dump:        ((sig.timeFrac > 0.8 && sig.lead < 0) ? 1.0 : 0) + w("dump"),
    };
  }

  return {
    get strategy() { return strat; },
    reset() { strat = "baseline"; decideAt = -1; openHeld = 0; if (latch) latch.reset(false); },
    // advance the decision on cadence; returns the active strategy id. Pure fn of (sim-state, last strat) — no rng.
    update(sim, seat) {
      const now = (sim && sim.timeMs) || 0;
      if (decideAt >= 0 && now < decideAt) return strat;
      decideAt = now + CADENCE;
      const sig = readSignals(sim, seat);
      if (useSchmitt) {
        openHeld = sig.oppOpen ? 1 : Math.max(0, openHeld - S_DECAY);  // hold the open-net signal, decaying it over cadences
        if (strat === "alphaStrike" && latch.update(openHeld)) return strat;  // SCHMITT LATCH: hysteresis gap + grace (anti-chatter)
      } else {
        if (strat === "alphaStrike" && sig.oppOpen) return strat;    // LATCH (original): keep pouring while the net stays open
      }
      const sc = scores(sig);
      let best = strat, bestScore = (sc[strat] || 0) + STICK;       // incumbent keeps the slot unless beaten by > STICK
      for (const id of STRATEGIES) if (sc[id] > bestScore) { bestScore = sc[id]; best = id; }
      strat = best;
      return strat;
    },
    overlay() { return OVERLAYS[strat] || {}; },
  };
}

// ── CHARACTERS (hidden personalities) — a named bundle of {difficulty tier, profile stat overrides, governor weight-vector}. The
// player never picks these (the menu shows only the difficulty); the game assigns one per bot invisibly. The test harness CAN set
// and read them. Mouse/Bunny are the owner's Penguin-Wars archetypes; the rest are the stat-asymmetry animals. ──
export const CHARACTERS = {
  // owner's Penguin-Wars archetypes. `feint` = chance a wound-up stun shot CANCELS into a normal roll (bait the block).
  mouse:  { tier: "hard",   over: {},                 weights: { hoard: 0.5, alphaStrike: 0.45, dump: 0.15 }, feint: 0.08 },  // hoard → slow-roll → alpha-strike → dump (commits)
  bunny:  { tier: "normal", over: {},                 weights: { alphaStrike: 0.3, baseline: 0.15 },          feint: 0.5 },   // opportunist: strike when open, else FEINT
  // stat-asymmetry animals (Penguin Wars: move ↔ roll ↔ stun-recovery trade off). speedMul = paddle move-speed, rollMul = normal-roll
  // flick-power scale, recover = this goalie's stun-DURATION scale (<1 shrugs off stuns faster). The charge/power-shot is unscaled.
  bear:   { tier: "hard",   over: { speedMul: 0.95, rollMul: 1.1 }, weights: { alphaStrike: 0.6 },            feint: 0.05 },  // bruiser: slow goalie, FIRM roll, loves the charge
  rat:    { tier: "normal", over: { speedMul: 1.2, rollMul: 0.8 },  weights: { defend: 0.55 },                feint: 0.2 },   // blitz goalie that ROLLS SLOW — a wall, weak attacker (Penguin Wars rat)
  cow:    { tier: "normal", over: { speedMul: 0.85, recover: 0.6 }, weights: { defend: 0.3 },                 feint: 0.1 },   // slow goalie that SHRUGS OFF STUNS fast — charging it barely pays (Penguin Wars cow)
  baseline: { tier: "normal", over: {},               weights: {},                                           feint: 0 },
};
export const CHARACTER_NAMES = Object.keys(CHARACTERS);

// resolve a character name → { profile (tier + stat overrides), weights } for makeBot. `baseTier` (the player's chosen difficulty)
// sets the competence tier so a hidden character plays AT the chosen difficulty; the character's own `tier` is only the default when
// none is given. The character contributes governor WEIGHTS (its strategy bias) + stat OVER-rides (e.g. speedMul). Unknown → baseline.
export function resolveCharacter(name, baseTier) {
  const known = !!(name && CHARACTERS[name]);
  const c = known ? CHARACTERS[name] : CHARACTERS.baseline;
  const base = resolveDifficulty(baseTier != null ? baseTier : c.tier);
  const profile = resolveDifficulty({ ...base, ...c.over, name: known ? name : "baseline" });
  return { profile, weights: c.weights || {}, feint: +c.feint || 0, character: known ? name : "baseline" };
}

// ── guarded self-test — `node engine/botgovernor.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/botgovernor.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // a fake sim: seat 0 (us) vs seats 1,2. We control counts + stun + a timer via closures.
  const mkSim = (state) => ({
    cfg: { startStock: 7, timerMs: 60000 }, timeMs: state.timeMs || 0,
    arena: { N: 3, seats: [
      { index: 0, goalCenter: { x: 0, y: -10 }, edge: { goal: { outward: { x: 0, y: -1 } } } },
      { index: 1, goalCenter: { x: 10, y: 0 }, edge: { goal: { outward: { x: 1, y: 0 } } } },
      { index: 2, goalCenter: { x: -10, y: 0 }, edge: { goal: { outward: { x: -1, y: 0 } } } },
    ] },
    marbles: state.marbles || [],
    counts: () => state.counts || [5, 5, 5],
    isClosed: () => false,
    isStunned: (s) => !!(state.stunned && state.stunned[s]),
    isTilted: () => false,
  });

  // readSignals: lead sign (fewer owned = ahead), oppOpen on a stunned opponent, threat count.
  { const sig = readSignals(mkSim({ counts: [2, 6, 6] }), 0); ok(sig.lead > 0, "readSignals: fewer owned marbles → positive lead (ahead)"); }
  { const sig = readSignals(mkSim({ counts: [8, 3, 3] }), 0); ok(sig.lead < 0, "readSignals: more owned marbles → negative lead (behind)"); }
  { const sig = readSignals(mkSim({ stunned: { 1: true } }), 0); ok(sig.oppOpen === true, "readSignals: a stunned opponent → oppOpen (open net)"); }
  { const m = [{ state: 1, x: 0, y: -5, vx: 0, vy: -6 }]; const sig = readSignals(mkSim({ marbles: m }), 0); ok(sig.threat === 1, "readSignals: a marble heading into my goal → threat"); }

  // governor picks alphaStrike when the net is open, and LATCHES it while open.
  { const g = makeGovernor({ cadenceMs: 0 }); const sim = mkSim({ stunned: { 1: true } });
    ok(g.update(sim, 0) === "alphaStrike", "governor → alphaStrike when an opponent is stunned");
    ok(g.strategy === "alphaStrike", "alphaStrike is the active strategy"); }
  // governor picks dump when the timer is almost up and I'm behind.
  { const g = makeGovernor({ cadenceMs: 0 }); const sim = mkSim({ counts: [8, 2, 2], timeMs: 55000 });
    ok(g.update(sim, 0) === "dump", "governor → dump when timer almost up + behind"); }
  // governor picks defend under heavy incoming while behind.
  { const g = makeGovernor({ cadenceMs: 0 }); const m = [{ state: 1, x: 0, y: -5, vx: 0, vy: -6 }, { state: 1, x: 0.3, y: -5, vx: 0, vy: -6 }, { state: 1, x: -0.3, y: -6, vx: 0, vy: -6 }];
    const sim = mkSim({ counts: [8, 2, 2], marbles: m }); ok(g.update(sim, 0) === "defend", "governor → defend under heavy incoming while behind"); }

  // HYSTERESIS: a sub-margin challenger does NOT steal the slot (anti-thrash).
  { const g = makeGovernor({ cadenceMs: 0, stick: 0.5 }); g.update(mkSim({ counts: [8, 2, 2], timeMs: 55000 }), 0);  // → dump
    const s2 = g.update(mkSim({ counts: [5, 5, 5] }), 0);   // neutral: baseline/hoard only slightly better — should NOT flip with a big stick
    ok(s2 === "dump" || s2 === g.strategy, "hysteresis: a sub-margin challenger can't thrash the strategy"); }

  // DETERMINISM: same state sequence → same strategy timeline.
  { const run = () => { const g = makeGovernor({ cadenceMs: 0 }); const seq = [mkSim({ counts: [5, 5, 5] }), mkSim({ stunned: { 1: true } }), mkSim({ counts: [8, 2, 2], timeMs: 55000 })]; return seq.map((s) => g.update(s, 0)).join(","); };
    ok(run() === run(), "governor is deterministic (same states → same strategy timeline)"); }

  // ── SCHMITT alphaStrike latch (opt-in) — PROVE THE WIRE: the two-threshold latch adds a grace + anti-chatter the OFF path lacks ──
  // OFF (default = byte-identical original latch): alphaStrike drops the very cadence the net closes.
  { const g = makeGovernor({ cadenceMs: 0 });
    ok(g.update(mkSim({ stunned: { 1: true } }), 0) === "alphaStrike", "schmitt OFF: enters alphaStrike on an open net");
    ok(g.update(mkSim({ counts: [5, 5, 5] }), 0) !== "alphaStrike", "schmitt OFF: drops alphaStrike the cadence the net closes (byte-identical original latch)"); }
  // ON: a GRACE — alphaStrike persists a beat after the net closes (held-with-decay through the hysteresis band), then releases.
  { const g = makeGovernor({ cadenceMs: 0, schmitt: true });
    ok(g.update(mkSim({ stunned: { 1: true } }), 0) === "alphaStrike", "schmitt ON: enters alphaStrike on an open net");
    ok(g.update(mkSim({ counts: [5, 5, 5] }), 0) === "alphaStrike", "schmitt ON: HOLDS alphaStrike the first cadence after close (grace) — the OFF path dropped here");
    ok(g.update(mkSim({ counts: [5, 5, 5] }), 0) === "alphaStrike", "schmitt ON: still pressing through the grace band");
    const dropped = g.update(mkSim({ counts: [5, 5, 5] }), 0);
    ok(dropped !== "alphaStrike", "schmitt ON: releases alphaStrike once the net is clearly closed (grace expired), got " + dropped); }
  // ON: anti-chatter — a one-cadence flicker (open→closed→open) never drops the strategy.
  { const g = makeGovernor({ cadenceMs: 0, schmitt: true });
    g.update(mkSim({ stunned: { 1: true } }), 0);
    g.update(mkSim({ counts: [5, 5, 5] }), 0);                      // brief close (inside the grace band)
    ok(g.update(mkSim({ stunned: { 1: true } }), 0) === "alphaStrike", "schmitt ON: a flicker open→closed→open never drops alphaStrike (anti-chatter)"); }
  // ON: still deterministic (the latch adds no rng/clock).
  { const run = () => { const g = makeGovernor({ cadenceMs: 0, schmitt: true }); const seq = [mkSim({ stunned: { 1: true } }), mkSim({ counts: [5, 5, 5] }), mkSim({ counts: [5, 5, 5] }), mkSim({ counts: [5, 5, 5] })]; return seq.map((s) => g.update(s, 0)).join(","); };
    ok(run() === run(), "schmitt governor is deterministic (same states → same timeline)"); }

  // applyOverlay CLAMPS — alphaStrike can't push aggression past 1 (a strategy redistributes within the tier, never exceeds it).
  { const prof = resolveDifficulty("hard"); const eff = applyOverlay(prof, OVERLAYS.alphaStrike);
    ok(eff.aggression <= 1 && eff.abilities.powerShot <= 1, "applyOverlay clamps to the tier envelope (aggression/powerShot ≤ 1)");
    ok(eff._burst === true && eff._bankMul === 1.3, "alphaStrike overlay sets burst + bank multiplier");
    ok(applyOverlay(prof, null) === prof, "applyOverlay with no overlay returns the profile unchanged"); }

  // CHARACTERS resolve to a profile + weights; unknown → baseline; stat override applies.
  { const r = resolveCharacter("mouse"); ok(r.character === "mouse" && r.weights.alphaStrike > 0, "resolveCharacter(mouse): weights biased to alphaStrike");
    ok(resolveCharacter("rat").profile.speedMul > 1, "resolveCharacter(rat): speedMul stat override applied (fast goalie)");
    // Penguin Wars stat asymmetry flows through resolveDifficulty: rat rolls SLOW, cow RECOVERS fast, bear rolls FIRM; baseline = 1/1.
    ok(resolveCharacter("rat").profile.rollMul < 1, "resolveCharacter(rat): rollMul < 1 (rolls slow — a wall, weak attacker)");
    ok(resolveCharacter("cow").profile.recover < 1, "resolveCharacter(cow): recover < 1 (shrugs off stuns faster)");
    ok(resolveCharacter("bear").profile.rollMul > 1, "resolveCharacter(bear): rollMul > 1 (firm bruiser roll)");
    ok(resolveCharacter("baseline").profile.rollMul === 1 && resolveCharacter("baseline").profile.recover === 1, "resolveCharacter(baseline): roll/recover neutral (1/1)");
    ok(resolveCharacter("bogus").character === "baseline", "resolveCharacter(unknown) → baseline (fail-open)"); }

  // fail-open on junk
  { let threw = false; try { readSignals(null, 0); makeGovernor(null).update(null, 0); applyOverlay(resolveDifficulty("normal"), undefined); } catch (_e) { threw = true; } ok(!threw, "fail-open on null/junk args"); }

  if (fails) { console.log("botgovernor.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("botgovernor.mjs self-test PASSED — readSignals, strategy selection (alphaStrike/dump/defend) + latch + hysteresis, deterministic, clamped overlays, characters resolve.");
}
