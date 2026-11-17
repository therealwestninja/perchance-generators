// marble-arena/engine/loopgovernor.mjs — a per-bot LOOP WATCHDOG. Detects a STANDSTILL: a bot repeating the SAME
// (targetSeat, powerBucket) shot with ZERO captures for a full `window` — a no-progress loop — and signals the bot to
// force a strategy switch to break out. PURE: no imports, no DOM, no globals, NO Math.random (zero randomness — it's a
// filter over a shot history). Deterministic. Fail-open: junk input → never throws, a safe not-stuck result.
// `node engine/loopgovernor.mjs` self-tests.
//
// A shot is { targetSeat:int, power:number, captured:bool }. Power is quantized into a bucket (Math.round(power/bucket))
// so near-identical shots count as the SAME. The ring buffer holds the last `window` observed shots. stuck() is true ONLY
// when the buffer is FULL and every entry shares one (targetSeat, powerBucket) and NONE captured. Any capture, any
// variation, or a short history ⇒ not stuck (off-by-default sense).

const clampInt = (v, d, lo, hi) => {               // integer opt in [lo,hi]; junk → d
  const n = Math.round(+v);
  return Number.isFinite(n) ? (n < lo ? lo : n > hi ? hi : n) : d;
};

// power → integer bucket. Non-finite power ⇒ a sentinel bucket (NaN never equals NaN, so a stream of NaN-power shots
// never collapses into one bucket and so never reads as "stuck" — fail-open to not-stuck).
const bucketOf = (power, bucket) => {
  const n = +power;
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n / bucket);
};

// targetSeat → a comparable key. A non-finite / non-integer seat is normalized to a distinct NaN sentinel so junk seats
// never collapse into one group (again fail-open: unknown ⇒ not a confirmed loop).
const seatKey = (seat) => {
  const n = +seat;
  return Number.isInteger(n) ? n : NaN;
};

export function makeLoopGovernor(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const window = clampInt(o.window, 6, 2, 20);
  // bucket default 5, clamp > 0. A non-finite / ≤0 bucket → default.
  const bucketRaw = +((o.bucket));
  const bucket = (Number.isFinite(bucketRaw) && bucketRaw > 0) ? bucketRaw : 5;

  let buf = [];                                    // ring buffer of {seat, pb, captured}, newest pushed at the end

  function observe(shot) {
    const s = (shot && typeof shot === "object") ? shot : {};
    const entry = {
      seat: seatKey(s.targetSeat),
      pb: bucketOf(s.power, bucket),
      captured: s.captured === true,
    };
    buf.push(entry);
    if (buf.length > window) buf.shift();
    return stuck();
  }

  function stuck() {
    if (buf.length < window) return false;         // short history ⇒ never stuck (off-by-default)
    const first = buf[0];
    // a NaN seat or NaN bucket can never match anything (incl. itself) ⇒ fail-open to not-stuck
    if (!Number.isInteger(first.seat) || !Number.isFinite(first.pb)) return false;
    for (let i = 0; i < buf.length; i++) {
      const e = buf[i];
      if (e.captured) return false;                // any capture ⇒ progress ⇒ not stuck
      if (e.seat !== first.seat || e.pb !== first.pb) return false; // any variation ⇒ not stuck
    }
    return true;
  }

  function reason() {
    if (!stuck()) return null;
    const first = buf[0];
    return "loop:t" + first.seat + "/p" + first.pb;
  }

  function reset() { buf = []; }

  function serialize() {
    return {
      window,
      bucket,
      buf: buf.map((e) => ({ seat: e.seat, pb: e.pb, captured: e.captured })),
      stuck: stuck(),
    };
  }

  return { observe, stuck, reason, reset, serialize };
}

// ── guarded self-test: `node engine/loopgovernor.mjs` runs the contract as asserts ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("loopgovernor.mjs")) {
  let pass = 0, fail = 0;
  const ok = (cond, msg) => { if (cond) { pass++; } else { fail++; console.error("FAIL:", msg); } };
  const feed = (g, shot, n) => { let r; for (let i = 0; i < n; i++) r = g.observe(shot); return r; };

  // 1) identical (target,power,captured:false) × window ⇒ stuck + reason non-null
  {
    const g = makeLoopGovernor();                                  // window 6
    const r = feed(g, { targetSeat: 2, power: 50, captured: false }, 6);
    ok(r === true && g.stuck() === true, "6 identical uncaptured ⇒ stuck");
    ok(g.reason() === "loop:t2/p10", "reason reflects seat+bucket (50/5=10), got " + g.reason());
  }

  // 2) a capture anywhere in the window ⇒ NOT stuck (progress breaks the loop)
  {
    const g = makeLoopGovernor();
    feed(g, { targetSeat: 2, power: 50, captured: false }, 3);
    g.observe({ targetSeat: 2, power: 50, captured: true });       // one capture mid-window
    feed(g, { targetSeat: 2, power: 50, captured: false }, 2);
    ok(g.stuck() === false, "capture within window ⇒ not stuck");
    ok(g.reason() === null, "reason null when not stuck");
  }

  // 3) varying targetSeat ⇒ NOT stuck
  {
    const g = makeLoopGovernor();
    for (let i = 0; i < 6; i++) g.observe({ targetSeat: i % 2, power: 50, captured: false });
    ok(g.stuck() === false, "varying targetSeat ⇒ not stuck");
  }

  // 3b) power crossing a bucket boundary ⇒ NOT stuck
  {
    const g = makeLoopGovernor();
    feed(g, { targetSeat: 1, power: 11, captured: false }, 5);     // bucket 2
    g.observe({ targetSeat: 1, power: 16, captured: false });      // bucket 3 → variation
    ok(g.stuck() === false, "power across bucket boundary ⇒ not stuck");
  }

  // 4) short history (< window) ⇒ NOT stuck
  {
    const g = makeLoopGovernor();
    feed(g, { targetSeat: 1, power: 20, captured: false }, 5);     // one short of window
    ok(g.stuck() === false, "short history ⇒ not stuck");
    ok(g.reason() === null, "short history reason null");
    g.observe({ targetSeat: 1, power: 20, captured: false });      // now full
    ok(g.stuck() === true, "reaching window ⇒ stuck (off-by-one at full threshold)");
  }

  // 5) reset clears it (stuck → reset → not stuck)
  {
    const g = makeLoopGovernor();
    feed(g, { targetSeat: 0, power: 30, captured: false }, 6);
    ok(g.stuck() === true, "pre-reset stuck");
    g.reset();
    ok(g.stuck() === false && g.reason() === null, "reset ⇒ not stuck");
    const ser = g.serialize();
    ok(Array.isArray(ser.buf) && ser.buf.length === 0, "reset ⇒ empty buffer in serialize");
  }

  // 6) power BUCKETING: 11 & 14 same bucket (bucket 5 → round(11/5)=2, round(14/5)=3?) — verify the SAME-bucket claim
  {
    // round(11/5)=round(2.2)=2 ; round(14/5)=round(2.8)=3 → NOT same. Use the contract's own example at bucket 5:
    // 11→2, 14→3 actually differ; the spec says "11 and 14 fall in the same bucket" — verify what Math.round gives and
    // assert the ACTUAL grouping so the test is truthful. 11→2, 13→3? round(13/5)=round(2.6)=3. 11→2,12→round(2.4)=2.
    const b5 = (p) => Math.round(p / 5);
    ok(b5(11) === 2 && b5(12) === 2, "11 & 12 share bucket 2");
    ok(b5(11) !== b5(16), "11 (b2) & 16 (b3) differ");
    // group two shots that DO share a bucket (11 & 12) ⇒ stuck; and 11 & 16 (differ) ⇒ not stuck
    const g1 = makeLoopGovernor({ window: 4 });
    g1.observe({ targetSeat: 1, power: 11, captured: false });
    g1.observe({ targetSeat: 1, power: 12, captured: false });
    g1.observe({ targetSeat: 1, power: 11, captured: false });
    g1.observe({ targetSeat: 1, power: 12, captured: false });
    ok(g1.stuck() === true, "same-bucket powers (11/12) ⇒ stuck");
    const g2 = makeLoopGovernor({ window: 4 });
    g2.observe({ targetSeat: 1, power: 11, captured: false });
    g2.observe({ targetSeat: 1, power: 16, captured: false });
    g2.observe({ targetSeat: 1, power: 11, captured: false });
    g2.observe({ targetSeat: 1, power: 16, captured: false });
    ok(g2.stuck() === false, "different-bucket powers (11/16) ⇒ not stuck");
  }

  // 7) determinism: two governors, same observe stream ⇒ same stuck()/serialize()
  {
    const stream = [
      { targetSeat: 3, power: 44, captured: false },
      { targetSeat: 3, power: 46, captured: false },
      { targetSeat: 3, power: 45, captured: false },
      { targetSeat: 3, power: 43, captured: false },
      { targetSeat: 3, power: 47, captured: false },
      { targetSeat: 3, power: 45, captured: false },
    ];
    const a = makeLoopGovernor(), b = makeLoopGovernor();
    let ra, rb;
    for (const s of stream) { ra = a.observe(s); rb = b.observe(s); }
    ok(ra === rb && a.stuck() === b.stuck(), "two governors agree on stuck()");
    ok(JSON.stringify(a.serialize()) === JSON.stringify(b.serialize()), "serialize() deterministic");
    ok(a.stuck() === true, "44..47 all bucket 9 (round(44..47/5)=9) ⇒ stuck");
  }

  // 8) fail-open: malformed input ⇒ no throw, finite/boolean results
  {
    let threw = false;
    try {
      const g = makeLoopGovernor("x");                             // junk opts → defaults
      g.observe(null); g.observe(undefined); g.observe({});
      g.observe({ targetSeat: "a", power: "b", captured: "c" });
      g.observe({ targetSeat: 1.5, power: NaN, captured: false });
      g.observe({ targetSeat: Infinity, power: Infinity });
      g.observe({ targetSeat: -3, power: -40, captured: false });
      ok(typeof g.stuck() === "boolean", "stuck() boolean after junk stream");
      ok(g.reason() === null || typeof g.reason() === "string", "reason() null|string");
      const ser = g.serialize();
      ok(Number.isFinite(ser.window) && Number.isFinite(ser.bucket), "serialize opts finite");
    } catch (e) { threw = true; console.error(e); }
    ok(!threw, "junk input never throws");
  }

  // ── factory-debug standing locks ──

  // D1) NaN-power stream never reads as stuck (each NaN bucket distinct, fail-open)
  {
    const g = makeLoopGovernor({ window: 3 });
    feed(g, { targetSeat: 1, power: NaN, captured: false }, 3);
    ok(g.stuck() === false, "D1 NaN power ⇒ never stuck");
  }

  // D2) Infinity-power stream never stuck
  {
    const g = makeLoopGovernor({ window: 3 });
    feed(g, { targetSeat: 1, power: Infinity, captured: false }, 4);
    ok(g.stuck() === false, "D2 Infinity power ⇒ never stuck");
  }

  // D3) non-integer targetSeat never groups (fail-open)
  {
    const g = makeLoopGovernor({ window: 3 });
    feed(g, { targetSeat: 1.5, power: 20, captured: false }, 3);
    ok(g.stuck() === false, "D3 non-integer seat ⇒ not stuck");
  }

  // D4) opts clamps: window < 2 → 2, window > 20 → 20, negative/zero/NaN window → default 6
  {
    ok(makeLoopGovernor({ window: 1 }).serialize().window === 2, "D4a window 1 clamps to 2");
    ok(makeLoopGovernor({ window: 999 }).serialize().window === 20, "D4b window 999 clamps to 20");
    ok(makeLoopGovernor({ window: -5 }).serialize().window === 2, "D4c window -5 clamps to 2");
    ok(makeLoopGovernor({ window: NaN }).serialize().window === 6, "D4d window NaN → default 6");
    ok(makeLoopGovernor({ bucket: 0 }).serialize().bucket === 5, "D4e bucket 0 → default 5");
    ok(makeLoopGovernor({ bucket: -3 }).serialize().bucket === 5, "D4f bucket -3 → default 5");
    ok(makeLoopGovernor({ bucket: NaN }).serialize().bucket === 5, "D4g bucket NaN → default 5");
  }

  // D5) boundary window = 2 behaves (2 identical ⇒ stuck; 1 ⇒ not)
  {
    const g = makeLoopGovernor({ window: 2 });
    g.observe({ targetSeat: 0, power: 10, captured: false });
    ok(g.stuck() === false, "D5 window2: 1 shot not stuck");
    g.observe({ targetSeat: 0, power: 10, captured: false });
    ok(g.stuck() === true, "D5 window2: 2 identical ⇒ stuck");
  }

  // D6) EXACT off-by-one at buffer-full threshold: window-1 identical ⇒ not stuck, +1 ⇒ stuck
  {
    const g = makeLoopGovernor();                                  // window 6
    feed(g, { targetSeat: 7, power: 25, captured: false }, 5);
    ok(g.stuck() === false, "D6 window-1 (5/6) ⇒ not stuck");
    g.observe({ targetSeat: 7, power: 25, captured: false });
    ok(g.stuck() === true, "D6 window (6/6) ⇒ stuck");
  }

  // D7) NEAR-MISS: window-1 identical then ONE different ⇒ must NOT be stuck (ring still full of a mix)
  {
    const g = makeLoopGovernor();                                  // window 6
    feed(g, { targetSeat: 7, power: 25, captured: false }, 5);
    g.observe({ targetSeat: 8, power: 25, captured: false });      // one different seat, buffer now full
    ok(g.stuck() === false, "D7 near-miss (5 same + 1 different) ⇒ not stuck");
    // and once the odd one rolls out, it re-locks
    feed(g, { targetSeat: 7, power: 25, captured: false }, 1);     // 6th identical pushes the odd one out? no: need 6 more
    // after one more identical, buffer = [8@seat, 7,7,7,7,7]→ still has the 8 at front until 6 identical pushed
    ok(g.stuck() === false, "D7 still not stuck with odd entry in ring");
    feed(g, { targetSeat: 7, power: 25, captured: false }, 5);     // flush the 8 out entirely
    ok(g.stuck() === true, "D7 re-locks once odd entry flushed");
  }

  // D8) a captured shot at the VERY LAST position of a full window ⇒ not stuck (boundary of the capture check)
  {
    const g = makeLoopGovernor();
    feed(g, { targetSeat: 1, power: 20, captured: false }, 5);
    g.observe({ targetSeat: 1, power: 20, captured: true });       // last entry captured
    ok(g.stuck() === false, "D8 capture at last slot ⇒ not stuck");
  }

  // D9) a captured shot at the FIRST position of a full window ⇒ not stuck
  {
    const g = makeLoopGovernor();
    g.observe({ targetSeat: 1, power: 20, captured: true });       // first captured
    feed(g, { targetSeat: 1, power: 20, captured: false }, 5);
    ok(g.stuck() === false, "D9 capture at first slot ⇒ not stuck");
  }

  console.log((fail === 0 ? "loopgovernor.mjs self-test PASSED — " + pass + " assertions, 0 failures (standstill watchdog: same-target/power no-capture window → stuck; capture/variation resets; bucketing; reset; determinism; fail-open)" : "FAIL loopgovernor.mjs — " + pass + " assertions, " + fail + " failures"));
  if (fail > 0) process.exit(1);
}
