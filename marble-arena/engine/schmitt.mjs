// marble-arena/engine/schmitt.mjs — a SCHMITT-TRIGGER latch: a boolean state driven by a scalar through TWO thresholds, so it
// resists chatter at a boundary (Penguin Wars "commit" feel). ENTER when the signal rises to `enter`; stay latched until it
// falls to `exit` (< enter); hold the current state in the gap between. Used by the bot governor's alphaStrike latch so a stun
// window that flickers near its edge doesn't make the strategy thrash on/off — and the bot keeps pressing a beat after it closes.
//
// Pure + deterministic (no rng, no clock); fail-open: bad params degrade to a single-threshold compare, junk input holds state.
// `node engine/schmitt.mjs` self-tests. Importing is silent.

export function makeSchmitt(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  let enter = +o.enter, exit = +o.exit;
  // guard: both finite and enter > exit (a real hysteresis gap). Otherwise degrade safely to a single threshold (enter===exit)
  // at whichever finite value we have — never throw, never invert (an inverted gap would latch backwards).
  if (!Number.isFinite(enter) && !Number.isFinite(exit)) { enter = exit = 0.5; }
  else if (!Number.isFinite(enter)) { enter = exit; }
  else if (!Number.isFinite(exit)) { exit = enter; }
  if (exit > enter) { const t = enter; enter = exit; exit = t; }   // never allow exit above enter (would flip the hysteresis)

  let state = !!o.init;

  return {
    // feed the scalar; returns the (possibly updated) boolean. Rising through `enter` sets it; falling through `exit` clears it.
    update(x) {
      const v = +x;
      if (!Number.isFinite(v)) return state;          // junk input → hold (fail-open, no spurious flip)
      if (!state) { if (v >= enter) state = true; }
      else { if (v <= exit) state = false; }
      return state;
    },
    get state() { return state; },
    reset(init) { state = !!init; },
    thresholds() { return { enter, exit }; },
  };
}

// ── guarded self-test — `node engine/schmitt.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/schmitt.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // basic two-threshold behavior: enter at 0.6, exit at 0.3
  const s = makeSchmitt({ enter: 0.6, exit: 0.3 });
  ok(s.state === false, "starts OFF by default");
  ok(s.update(0.5) === false, "0.5 < enter(0.6) → stays OFF");
  ok(s.update(0.6) === true, "0.6 ≥ enter → turns ON");
  ok(s.update(0.4) === true, "0.4 is in the gap (exit<0.4<enter) → HOLDS ON (no chatter)");
  ok(s.update(0.35) === true, "0.35 still > exit(0.3) → holds ON");
  ok(s.update(0.3) === false, "0.3 ≤ exit → turns OFF");
  ok(s.update(0.5) === false, "0.5 is in the gap but we're OFF → HOLDS OFF (needs ≥enter to re-arm)");
  ok(s.update(0.6) === true, "0.6 ≥ enter → re-arms ON");

  // the HYSTERESIS kills chatter: a signal oscillating inside the gap never flips the state
  { const h = makeSchmitt({ enter: 0.6, exit: 0.3, init: true }); let flips = 0, prev = h.state;
    for (const x of [0.4, 0.5, 0.35, 0.45, 0.4, 0.5, 0.31, 0.59]) { const n = h.update(x); if (n !== prev) flips++; prev = n; }
    ok(flips === 0, "a signal oscillating inside the gap produces ZERO flips (anti-chatter), got " + flips); }

  // a SINGLE-threshold compare (the naive latch) WOULD chatter on the same stream — proves the gap is doing the work
  { let flips = 0, st = true; for (const x of [0.4, 0.5, 0.35, 0.45, 0.4, 0.5, 0.31, 0.59]) { const n = x >= 0.45; if (n !== st) flips++; st = n; }
    ok(flips > 0, "CONTROL: a single-threshold compare chatters on the same stream (" + flips + " flips) — the Schmitt gap is what prevents it"); }

  // init:true starts ON and needs to fall to exit to clear
  { const o = makeSchmitt({ enter: 0.6, exit: 0.3, init: true }); ok(o.state === true, "init:true starts ON"); ok(o.update(0.5) === true, "holds ON in the gap"); ok(o.update(0.2) === false, "falls below exit → OFF"); }

  // reset
  { const r = makeSchmitt({ enter: 0.6, exit: 0.3 }); r.update(0.9); ok(r.state === true, "ON before reset"); r.reset(false); ok(r.state === false, "reset(false) clears"); r.reset(true); ok(r.state === true, "reset(true) sets"); }

  // FAIL-OPEN: junk input holds state (no spurious flip), never throws
  { const j = makeSchmitt({ enter: 0.6, exit: 0.3, init: true }); ok(j.update(NaN) === true && j.update(Infinity) === true && j.update(undefined) === true && j.update("x") === true, "junk input (NaN/Inf/undefined/str) HOLDS state"); }

  // bad params degrade safely, never invert the hysteresis
  { const bad = makeSchmitt({ enter: 0.2, exit: 0.8 }); const th = bad.thresholds(); ok(th.enter >= th.exit, "an inverted (exit>enter) gap is corrected so enter≥exit, got enter=" + th.enter + " exit=" + th.exit);
    ok(bad.update(0.9) === true && bad.update(0.1) === false, "corrected latch still enters high / exits low"); }
  { const b2 = makeSchmitt({}); ok(b2.thresholds().enter === 0.5 && b2.thresholds().exit === 0.5, "no params → safe single-threshold at 0.5 (no throw)"); }
  try { makeSchmitt(null); makeSchmitt(undefined); ok(true, "makeSchmitt(null/undefined) is safe"); } catch (e) { ok(false, "makeSchmitt(null) threw: " + e); }

  if (fails) { console.log("schmitt.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("schmitt.mjs self-test PASSED — two-threshold hysteresis latch (enter high / exit low / hold in the gap), anti-chatter vs a single compare, fail-open on junk + bad params.");
}
