// marble-arena/engine/rng.mjs — the canonical seeded PRNG (mulberry32), extracted from the ~14 byte-identical copies
// scattered across the sim, bots, procgen, emitters and the skin decorators. ONE source for the DETERMINISM ANCHOR: the
// sim's snapshot() hash depends on this exact stream, and the eventual Rust port has ONE PRNG to golden-test instead of
// 14 hand-verifications. The math is character-identical to every prior copy (multiplier 0x6d2b79f5, shifts 15/7/14,
// OR-constants 1|a and 61|t, divisor 4294967296) — reformatting whitespace does not change the stream. The prior copies
// came in two forms: `mulberry32(a){…a|=0…}` (Form A) and `mulberry32(seed){let a=seed>>>0;…}` (Form B); because
// `(seed>>>0)|0 === seed|0` for every numeric seed, the first `a|=0` collapses both to the same value, so Form A here
// reproduces every call site's stream verbatim (each site keeps its own seed expression). Pure: no DOM/THREE/Date/Math.random.

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/rng.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  // same seed → identical stream, outputs in [0,1)
  const a = mulberry32(123), b = mulberry32(123); const seqA = []; let same = true, inRange = true;
  for (let i = 0; i < 2000; i++) { const x = a(), y = b(); seqA.push(x); if (x !== y) same = false; if (!(x >= 0 && x < 1)) inRange = false; }
  ok(same, "same seed → identical stream");
  ok(inRange, "every output in [0,1)");
  // different seed → different stream
  const c = mulberry32(124); let diff = false; for (let i = 0; i < 2000; i++) if (c() !== seqA[i]) { diff = true; break; }
  ok(diff, "different seed → different stream");
  // Form A/B equivalence proven for a negative seed (the one case where >>>0 vs |0 could differ — it doesn't):
  const s = -42, fa = mulberry32(s), fb = mulberry32(s >>> 0); let eq = true; for (let i = 0; i < 2000; i++) if (fa() !== fb()) { eq = false; break; }
  ok(eq, "mulberry32(seed) === mulberry32(seed>>>0) — Form A/B stream-identical");
  if (fails) { console.log("rng.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("rng.mjs self-test PASSED — mulberry32 deterministic, in [0,1), seed-sensitive; Form A/B equivalent.");
}
