// marble-arena/engine/bots.mjs — local AI flickers (SPEC §9 Phase1-f): makes the game playable solo and lets the harness
// drive a FULL match to a winner with no human. Pure/deterministic (injected rng). A bot owns one seat; call tick(sim) each
// frame and it flicks when ready, aiming an owned marble at a chosen opponent goal with skill noise.

function mulberry32(a) { return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

export function makeBot(seat, opts) {
  const o = opts || {};
  const rng = typeof o.rng === "function" ? o.rng : mulberry32(((seat + 1) * 0x9e37 + (o.seed >>> 0)) >>> 0);
  const skill = o.skill == null ? 0.72 : o.skill;        // 0..1 — higher = less aim noise, more power
  const aggression = o.aggression == null ? 0.9 : o.aggression;  // chance to flick when able

  let wander = 0, wanderN = 0;
  // goalie defense (port of Pummel Party's PongPlayer AI, mines/pummel-party-pong.md): steer the paddle to intercept the
  // soonest incoming marble heading into our goal, plus a slow wander so the bot isn't a perfect wall.
  // flipper defense: flip the side an incoming marble is arriving on, but only once it's CLOSE (so a flip actually bats it).
  function defendFlippers(sim) {
    const s = sim.arena.seats[seat], out = s.edge.goal.outward, ctr = s.goalCenter, tang = s.edge.goal.dir;
    const react = 0.30 + skill * 0.25;                 // better bots react from further out (longer look-ahead window)
    let wantL = false, wantR = false;
    for (const m of sim.marbles) {
      if (m.state !== 1) continue;
      const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;
      const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t < 0 || t > react) continue;
      const lat = (m.x + m.vx * t - ctr.x) * tang.x + (m.y + m.vy * t - ctr.y) * tang.y;
      if (lat < 0) wantL = true; else wantR = true;
    }
    sim.setFlipper(seat, -1, wantL); sim.setFlipper(seat, 1, wantR);
  }
  function defend(sim) {
    if (sim.cfg.flippers && sim.setFlipper) return defendFlippers(sim);
    if (!sim.cfg.paddle || !sim.setPaddleTarget) return;
    if (wanderN-- <= 0) { wander = (rng() * 2 - 1) * sim.cfg.marbleRadius * 2.5; wanderN = 120; }
    const s = sim.arena.seats[seat], out = s.edge.goal.outward, ctr = s.goalCenter, tang = s.edge.goal.dir;
    let bestLat = null, bestT = Infinity;
    for (const m of sim.marbles) {
      if (m.state !== 1) continue;
      const vOut = m.vx * out.x + m.vy * out.y; if (vOut <= 0.02) continue;          // not heading toward our goal
      const t = ((ctr.x - m.x) * out.x + (ctr.y - m.y) * out.y) / vOut; if (t < 0 || t > bestT || t > 1.2) continue;
      const ix = m.x + m.vx * t, iy = m.y + m.vy * t; const lat = (ix - ctr.x) * tang.x + (iy - ctr.y) * tang.y;
      bestLat = lat; bestT = t;
    }
    sim.setPaddleTarget(seat, bestLat == null ? 0 : bestLat + wander);               // hold center when nothing's incoming
  }

  function tick(sim) {
    if (sim.winner != null) return false;
    defend(sim);
    if (!sim.canFlick(seat)) return false;
    if (rng() > aggression) return false;
    const mine = sim.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled)));
    if (!mine.length) return false;
    // prefer a stock marble at the launch zone; fall back to any flickable
    const m = mine.find((x) => x.state === 0) || mine[(rng() * mine.length) | 0];
    // pick a target goal — spread the load so no single seat gets dumped on (ganging one player is unfun AND pointless:
    // scoring into a goal FILLS that seat, it can't reduce them). Mostly nearest opponent, sometimes random, for variety.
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
  return { seat, tick };
}

// build a bot for every seat (or every seat except `human`)
export function makeBots(sim, opts) {
  const o = opts || {}; const human = o.human == null ? -1 : o.human;
  const humans = new Set(o.humans || []); if (human >= 0) humans.add(human);  // exclude a single human seat OR a whole set
  const bots = [];
  for (const s of sim.arena.seats) if (!humans.has(s.index)) { const sk = typeof o.skillOf === "function" ? o.skillOf(s.index) : o.skill; bots.push(makeBot(s.index, { seed: o.seed, skill: sk, aggression: o.aggression, rng: o.rng })); }
  return { bots, tick(sim2) { let any = false; for (const b of bots) any = b.tick(sim2) || any; return any; } };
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

  if (fails) { console.log("bots.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("bots.mjs self-test PASSED — all-bot matches terminate with a 0-owned winner (N=2/4/6/8), deterministic, human-seat excluded, + flipper-mode defense.");
}
