// marble-arena/engine/matchpacer.mjs — a GLOBAL MATCH-PACER that rubber-bands all bots to keep a blowout from running flat.
// A rotate-45 of the Rook Home / DLC app's L4D2-style AI Director (home-editor/game/core/director.mjs `makeReactivePacer`): a
// closed-loop STRESS INTEGRATOR with an oscillator carrier. There the stress is the PLAYER's measured danger (damage/threat); here
// the stress is the MATCH SPREAD — how badly the tracked (usually the human) seat is LOSING. Same loop, different sense: high stress
// → high intensity → the carrier dwells + the pressure is DAMPED → the bots EASE (a breather so the human can recover); the human
// cruising → intensity decays → pressure returns to the full carrier → the bots press at full tier. It NEVER raises a bot above its
// tier (the wave-director persona law: a breather eases, it does not cheat-buff) — the only lever is how much to ease.
//
// PURE + DETERMINISTIC: no DOM, no imports, NO Math.random (zero randomness — it's a filter over the match state). Fail-open: a junk
// sim / seat / opts → finite pressure, never throws. Off-by-default: a match with no pacer behaves exactly as today (bots.mjs gates it
// behind an opt-in `pace`). `node engine/matchpacer.mjs`.

const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ── matchStress(sim, seat) → 0..1: how badly `seat` is LOSING right now. 0 = it is the leader (fewest marbles → closest to the
//    empty-first win); 1 = a full startStock behind the best opponent. Spikes when an opponent is about to EMPTY (win) and we aren't. ──
export function matchStress(sim, seat) {
  let counts; try { counts = sim && typeof sim.counts === "function" ? sim.counts() : null; } catch (_e) { counts = null; }
  if (!Array.isArray(counts) || !counts.length) return 0;
  const s0 = Math.floor(_n(seat, 0));
  if (s0 < 0 || s0 >= counts.length) return 0;
  const isClosed = (s) => { try { return !!(sim.isClosed && sim.isClosed(s)); } catch (_e) { return false; } };
  const startStock = Math.max(1, _n(sim && sim.cfg && sim.cfg.startStock, 7));
  const my = Math.max(0, _n(counts[s0], 0));
  let minOther = Infinity;
  for (let s = 0; s < counts.length; s++) { if (s === s0 || isClosed(s)) continue; const c = _n(counts[s], 0); if (c < minOther) minOther = c; }
  if (!Number.isFinite(minOther)) return 0;                       // no live opponents → no stress
  let stress = _c01((my - minOther) / startStock);               // our deficit behind the leader, normalized
  if (minOther <= 2 && my > minOther + 1) stress = stress > 0.75 ? stress : 0.75;   // an opponent is one step from winning → spike
  return stress;
}

// ── the pacer: a closed-loop integrator (intensity climbs with stress, decays when safe) over a gentle sine carrier whose climb is
//    braked by intensity. pressure() in 0..1 is the global ease dial the bots read. opts (all optional, with L4D2-ish defaults):
//    rate (carrier advance /s), climb (intensity gained per stress /s), decay (intensity bled /s when safe), brake (how hard stress
//    holds the trough), ampDamp (how hard stress damps the crest), amplitude (carrier depth), seed state via intensity/phase. ──
export function makeMatchPacer(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const rate     = Math.max(0, _n(o.rate, 0.10));
  const climb    = Math.max(0, _n(o.climb, 0.9));                 // stress 1 sustained ⇒ intensity saturates in ~1.1s
  const decay    = Math.max(0, _n(o.decay, 0.6));                 // recovers in ~1.7s once the match evens out
  const brake    = _c01(_n(o.brake, 0.9));
  const ampDamp  = _c01(_n(o.ampDamp, 0.75));                     // at full intensity the crest is cut to a quarter → a real breather
  const amp      = _c01(_n(o.amplitude, 0.5));                    // carrier swings in [0.5-amp/2 .. 0.5+amp/2]·… → a gentle breathing
  const S = { intensity: _c01(_n(o.intensity, 0)), phase: _n(o.phase, 0) };

  // carrier: a sine in [1-amp .. 1] (never below 1-amp, so the baseline stays lively); then damped by intensity.
  const carrier = (ph) => (1 - amp) + amp * (0.5 + 0.5 * Math.sin(2 * Math.PI * ph));
  const pressure = () => _c01(carrier(S.phase) * (1 - ampDamp * S.intensity));

  // observe one step: read the match stress for `seat`, integrate intensity, advance the braked carrier, return the new pressure.
  function observe(sim, seat, dt) {
    const d = Math.max(0, _n(dt, 0));
    const stress = _c01(matchStress(sim, seat));
    S.intensity = _c01(S.intensity + climb * stress * d - decay * d);
    const cur = carrier(S.phase), nxt = carrier(S.phase + 1e-3);
    const speed = (nxt > cur) ? (1 - brake * S.intensity) : 1;    // climbing the crest is braked by stress; falling runs free
    S.phase = (((S.phase + rate * d * Math.max(0, speed)) % 1) + 1) % 1;
    return pressure();
  }
  const phaseName = () => { const p = pressure(); return p < 0.3 ? "relax" : p < 0.7 ? "build" : "peak"; };
  // the bot-facing lever: ease aggression to `floor`·tier at zero pressure, up to full tier at pressure 1. NEVER exceeds 1 (tier cap).
  const ease = (floor) => { const f = _c01(_n(floor, 0.5)); return f + (1 - f) * pressure(); };
  return { observe, pressure, ease, intensity: () => S.intensity, phase: () => S.phase, phaseName,
    get: () => ({ ...S }), serialize: () => ({ v: 1, intensity: S.intensity, phase: S.phase }) };
}

// ── guarded self-test — `node engine/matchpacer.mjs` ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("matchpacer.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  // a stub sim: counts() fixed, startStock + optional closed seats.
  const stub = (counts, startStock, closed) => ({ cfg: { startStock: startStock || 7 }, counts: () => counts.slice(), isClosed: (s) => !!(closed && closed.includes(s)) });

  // ── matchStress: 0 when we lead, climbs with the deficit, spikes when an opponent is about to win ──
  ok(matchStress(stub([2, 6], 7), 0) === 0, "stress 0 when `seat` is the leader (fewest marbles)");
  ok(matchStress(stub([6, 2], 7), 0) > 0.5, "stress HIGH when `seat` trails the leader by most of a startStock");
  const sMid = matchStress(stub([5, 3], 7), 0); ok(sMid > 0 && sMid < 0.5, "stress mid for a moderate deficit (got " + sMid.toFixed(2) + ")");
  ok(matchStress(stub([5, 1], 7), 0) >= 0.75, "stress SPIKES when an opponent is one step from emptying (winning)");
  ok(matchStress(stub([6, 2, 6, 6], 7), 0) > 0.5 && matchStress(stub([2, 6, 6, 6], 7), 0) === 0, "4P: stress reads the deficit behind the BEST opponent");
  ok(matchStress(stub([9, 2], 7, [1]), 0) === 0, "a CLOSED opponent is excluded (no live opponent → no stress)");

  // ── the loop: sustained LOSING stress saturates intensity and HOLDS pressure LOW (the breather); an even match keeps pressure lively ──
  const feed = (pacer, sim, n, dt) => { let last = 1; for (let i = 0; i < n; i++) last = pacer.observe(sim, 0, dt); return last; };
  const even = makeMatchPacer(); const losing = makeMatchPacer();
  let evenMax = 0; for (let i = 0; i < 300; i++) { const p = even.observe(stub([3, 3], 7), 0, 1 / 60); if (p > evenMax) evenMax = p; }
  feed(losing, stub([12, 2], 7), 300, 1 / 60);   // a true blowout: a full-startStock deficit → stress 1
  ok(losing.intensity() > 0.9, "sustained losing-stress SATURATES intensity (" + losing.intensity().toFixed(2) + " > 0.9)");
  ok(losing.pressure() < 0.4 && losing.pressure() < evenMax - 0.2, "★ breather: a blowout HOLDS pressure LOW (" + losing.pressure().toFixed(2) + " ≪ even-match max " + evenMax.toFixed(2) + ") — the bots ease off");
  ok(evenMax > 0.6, "an even match keeps pressure lively (carrier breathes, max " + evenMax.toFixed(2) + ")");

  // ── recovery: once the match evens out, intensity bleeds back down → pressure returns (the breather ends, bots resume) ──
  for (let i = 0; i < 300; i++) losing.observe(stub([3, 3], 7), 0, 1 / 60);
  ok(losing.intensity() < 0.2, "★ recovery: stress gone ⇒ intensity bleeds down (" + losing.intensity().toFixed(2) + ") — the bots press again");

  // ── ease(floor): maps pressure → a WITHIN-TIER aggression factor in [floor .. 1] (never above 1 → never beats the tier) ──
  const hi = makeMatchPacer({ intensity: 0, phase: 0.25 });   // phase 0.25 → carrier at its crest → pressure ~1
  const lo = makeMatchPacer({ intensity: 1, phase: 0.25 });   // max intensity → pressure heavily damped
  ok(hi.ease(0.5) > 0.9 && hi.ease(0.5) <= 1, "ease at full pressure ≈ 1 (full tier aggression), never > 1");
  ok(lo.ease(0.5) >= 0.5 && lo.ease(0.5) < 0.75, "ease at max stress ≈ the floor (bots eased, " + lo.ease(0.5).toFixed(2) + ")");

  // ── DETERMINISTIC: identical input stream ⇒ identical pressure stream (replay-safe, no RNG) ──
  const seq = (p) => { let s = ""; for (let i = 0; i < 50; i++) s += p.observe(stub([6, 2], 7), 0, 1 / 60).toFixed(4) + ","; return s; };
  ok(seq(makeMatchPacer()) === seq(makeMatchPacer()), "deterministic: same input stream ⇒ same pressure stream");

  // ── FAIL-OPEN: junk opts / sim / seat ⇒ finite pressure, never throws ──
  let threw = false;
  try {
    const p = makeMatchPacer("x");
    ok(Number.isFinite(p.observe(null, 0, 1 / 60)), "junk sim → finite pressure");
    ok(Number.isFinite(p.observe({ counts: () => { throw new Error("boom"); } }, 0, 1 / 60)), "a throwing counts() → finite pressure");
    matchStress(null, 0); matchStress({}, 99); matchStress(stub([], 7), 0); matchStress(stub([5], 7), 5);
    p.observe(stub([6, 2], 7), -1, NaN); p.observe(stub([6, 2], 7), "x", "y");
  } catch (_e) { threw = true; }
  ok(!threw, "junk opts / sim / seat / dt never throw (fail-open)");

  if (fails) { console.log("matchpacer.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("matchpacer.mjs self-test PASSED — matchStress reads the losing-deficit (leader=0, spikes on an about-to-win opponent, excludes closed/4P), the closed-loop breather saturates + HOLDS pressure low under a blowout then recovers, ease() maps to a within-tier factor (never > tier), deterministic + fail-open.");
}
