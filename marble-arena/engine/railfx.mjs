// marble-arena/engine/railfx.mjs — the pure SEGMENT-EFFECTS layer for a pinball RAIL. A rail (rails.mjs) is a centerline a
// marble rides by ARC LENGTH `d` ∈ [0,length]; this module lets that rail carry EFFECT ZONES along its length — BOOSTER /
// BRAKE (speed multipliers), LAUNCHER (fling off the exit harder), and SURFACE class (restitution/friction). The sim consults
// it during the ride (speedMulAt/surfaceAt/launchMul); the renderer cues the zones (`.zones`). We own the effect math only.
//
// SURFACE tiers mined from Marbles on Stream: discrete NAMED classes (normal/bouncy/ultrabouncy/slippery/absorbant), not free
// floats — each a {rest,fric} pair. Rotate-45 on rails.mjs: rails.mjs made `speed` a scalar baked into the rail; here we turn
// it into a FIELD over the 1D arc-length domain (speedMulAt(d) = product of active zones), the same fail-open / no-NaN idiom.
//
// Units: `d` is ARC LENGTH (0 = entry, length = exit), same as rails.mjs. No x/y/z. PURE: no DOM, no THREE, no Date, no
// Math.random, no imports. Deterministic. Fail-open: junk fx / bad length → a NEUTRAL fx (mul 1, surface "normal"), never throws, never NaN.

const _fin = (v) => typeof v === "number" && isFinite(v);                                   // finite number guard
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ── SURFACE tiers — frozen name → { rest, fric }. "normal" is the default/fallback. ──
export const SURFACES = Object.freeze({
  normal:      Object.freeze({ rest: 0.60, fric: 1.00 }),
  bouncy:      Object.freeze({ rest: 0.90, fric: 0.85 }),
  ultrabouncy: Object.freeze({ rest: 1.00, fric: 0.80 }),
  slippery:    Object.freeze({ rest: 0.60, fric: 0.40 }),
  absorbant:   Object.freeze({ rest: 0.35, fric: 1.50 }),
});

// ── makeRailFx(fx, length) → the effect accessor for one rail. ──
// fx = the zone array (may be undefined/null/non-array/junk). length = the rail's arc length (clamps `at`, resolves an at-less launch).
// A zone: { at:[d0,d1], kind:"boost"|"brake"|"launch"|"surface", power?, surface? }. Fail-open on every bad input.
export function makeRailFx(fx, length) {
  const L = _fin(length) && length >= 0 ? length : null;

  // NEUTRAL fx: returned whenever fx/length is unusable. Also the base all accessors fall back to.
  const neutral = {
    hasFx: false,
    speedMulAt: () => 1,
    surfaceAt: () => "normal",
    surfaceInfoAt: () => SURFACES.normal,
    launchMul: 1,
    zones: [],
  };
  if (L === null || !Array.isArray(fx)) return neutral;

  // ── normalize + sanitize: keep only well-formed zones; clamp `at` into [0,L]; drop inverted/non-finite. ──
  const zones = [];
  for (let i = 0; i < fx.length; i++) {
    const z = fx[i];
    if (!z || typeof z !== "object") continue;
    const kind = z.kind;
    if (kind !== "boost" && kind !== "brake" && kind !== "launch" && kind !== "surface") continue;

    // resolve `at`. launch may omit it (active at the exit). others REQUIRE a finite, non-inverted pair.
    let d0, d1, atOmitted = false;
    if (z.at == null && kind === "launch") {
      atOmitted = true; d0 = L; d1 = L;
    } else {
      if (!Array.isArray(z.at) || z.at.length < 2) continue;
      d0 = +z.at[0]; d1 = +z.at[1];
      if (!_fin(d0) || !_fin(d1)) continue;
      if (d1 < d0) continue;                                        // inverted → drop
      d0 = _clamp(d0, 0, L); d1 = _clamp(d1, 0, L);                 // clamp into the rail
    }

    if (kind === "surface") {
      const name = typeof z.surface === "string" && SURFACES[z.surface] ? z.surface : null;
      if (!name) continue;                                          // unknown/missing class → drop
      zones.push({ at: [d0, d1], kind, surface: name });
    } else {
      // boost/brake/launch carry a `power`. Missing/non-finite → drop (can't apply a NaN multiplier).
      if (!_fin(z.power)) continue;
      const entry = { at: [d0, d1], kind, power: z.power };
      if (atOmitted) entry.atOmitted = true;
      zones.push(entry);
    }
  }

  if (!zones.length) return neutral;

  // ── launchMul: product of every launch zone whose span includes the exit (L), or that is at-less. ──
  let launchMul = 1, sawLaunch = false;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    if (z.kind !== "launch") continue;
    if (z.atOmitted || (z.at[0] <= L && L <= z.at[1])) { launchMul *= z.power; sawLaunch = true; }
  }
  launchMul = sawLaunch ? _clamp(launchMul, 0.1, 8) : 1;

  // active test: d within [d0,d1] inclusive.
  const activeAt = (z, d) => d >= z.at[0] && d <= z.at[1];

  // speedMulAt(d): product of every active boost/brake power at d, clamped [0.1,6]. No active → 1.
  const speedMulAt = (d) => {
    if (!_fin(d)) return 1;
    let m = 1, any = false;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if ((z.kind === "boost" || z.kind === "brake") && activeAt(z, d)) { m *= z.power; any = true; }
    }
    return any ? _clamp(m, 0.1, 6) : 1;
  };

  // surfaceAt(d): class of the LAST (latest in the array = highest priority) active surface zone, else "normal".
  const surfaceAt = (d) => {
    if (!_fin(d)) return "normal";
    let name = "normal";
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      if (z.kind === "surface" && activeAt(z, d)) name = z.surface;   // later overrides earlier
    }
    return name;
  };

  const surfaceInfoAt = (d) => SURFACES[surfaceAt(d)] || SURFACES.normal;

  // zones copy for the renderer (strip the internal atOmitted marker; keep a plain, sanitized shape).
  const zonesOut = zones.map((z) => (
    z.kind === "surface"
      ? { at: [z.at[0], z.at[1]], kind: "surface", surface: z.surface }
      : { at: [z.at[0], z.at[1]], kind: z.kind, power: z.power }
  ));

  return { hasFx: true, speedMulAt, surfaceAt, surfaceInfoAt, launchMul, zones: zonesOut };
}

// ── guarded self-test — `node engine/railfx.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/railfx.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // ── boost zone [2,6] power 2 ──
  const boost = makeRailFx([{ at: [2, 6], kind: "boost", power: 2 }], 14);
  ok(boost.hasFx === true, "boost fx hasFx true");
  ok(boost.speedMulAt(4) === 2, "boost active mid-zone → 2");
  ok(boost.speedMulAt(2) === 2 && boost.speedMulAt(6) === 2, "boost active at inclusive endpoints");
  ok(boost.speedMulAt(0) === 1, "boost inactive before zone → 1");
  ok(boost.speedMulAt(10) === 1, "boost inactive after zone → 1");

  // ── overlapping boost 2 + brake 0.5 over the same range → product 1.0 ──
  const over = makeRailFx([{ at: [0, 10], kind: "boost", power: 2 }, { at: [0, 10], kind: "brake", power: 0.5 }], 10);
  ok(near(over.speedMulAt(5), 1.0), "overlapping boost·brake product = 1.0");

  // ── speed clamp: power 100 → 6, power 0 → 0.1 ──
  ok(makeRailFx([{ at: [0, 10], kind: "boost", power: 100 }], 10).speedMulAt(5) === 6, "speed clamp hi → 6");
  ok(makeRailFx([{ at: [0, 10], kind: "brake", power: 0 }], 10).speedMulAt(5) === 0.1, "speed clamp lo → 0.1");

  // ── surface "slippery" over [0,14] ──
  const surf = makeRailFx([{ at: [0, 14], kind: "surface", surface: "slippery" }], 14);
  ok(surf.surfaceAt(7) === "slippery", "surface in range → slippery");
  ok(near(surf.surfaceInfoAt(7).fric, 0.4), "slippery fric 0.4");
  ok(surf.surfaceAt(20) === "normal" && near(surf.surfaceInfoAt(20).fric, 1.0), "surface out of range → normal fric 1.0");

  // ── a later surface zone overrides an earlier one in their overlap ──
  const surf2 = makeRailFx([
    { at: [0, 10], kind: "surface", surface: "bouncy" },
    { at: [4, 10], kind: "surface", surface: "absorbant" },
  ], 10);
  ok(surf2.surfaceAt(2) === "bouncy", "no overlap → earlier surface");
  ok(surf2.surfaceAt(6) === "absorbant", "overlap → later surface overrides");

  // ── launch zone power 3 → launchMul 3; at-less launch still counts ──
  ok(makeRailFx([{ at: [10, 14], kind: "launch", power: 3 }], 14).launchMul === 3, "launch spanning exit → 3");
  ok(makeRailFx([{ kind: "launch", power: 3 }], 14).launchMul === 3, "at-less launch → 3");
  ok(makeRailFx([{ at: [0, 5], kind: "launch", power: 3 }], 14).launchMul === 1, "launch not at exit → ignored (1)");
  // launch clamp [0.1,8]
  ok(makeRailFx([{ kind: "launch", power: 100 }], 14).launchMul === 8, "launch clamp hi → 8");
  ok(makeRailFx([{ kind: "launch", power: 0 }], 14).launchMul === 0.1, "launch clamp lo → 0.1");

  // ── zones drops malformed entries ──
  const z = makeRailFx([
    { at: [2, 6], kind: "boost", power: 2 },            // good
    { at: [6, 2], kind: "boost", power: 2 },            // inverted → drop
    { at: [0, 5], kind: "boost" },                      // no power → drop
    { kind: "nope", power: 2 },                         // bad kind → drop
    { at: [0, 5], kind: "surface", surface: "madeup" }, // unknown class → drop
    null, 42, "junk",                                   // non-objects → drop
    { at: [0, 5], kind: "surface", surface: "bouncy" }, // good
  ], 10);
  ok(z.zones.length === 2, "malformed zones dropped (kept 2), got " + z.zones.length);
  ok(z.zones[0].kind === "boost" && z.zones[1].surface === "bouncy", "surviving zones intact");

  // ── `at` clamped into [0,length] ──
  const clamped = makeRailFx([{ at: [-5, 99], kind: "boost", power: 2 }], 10);
  ok(clamped.zones[0].at[0] === 0 && clamped.zones[0].at[1] === 10, "at clamped into [0,length]");

  // ── zero-length zone (d0==d1) handled: active only exactly at that point ──
  const pt = makeRailFx([{ at: [5, 5], kind: "boost", power: 2 }], 10);
  ok(pt.speedMulAt(5) === 2 && pt.speedMulAt(4) === 1, "zero-length zone active only at its point");

  // ── negative power (a 'reverse' brake) is numerically handled (no NaN, clamped) ──
  const neg = makeRailFx([{ at: [0, 10], kind: "brake", power: -3 }], 10);
  ok(_fin(neg.speedMulAt(5)) && neg.speedMulAt(5) === 0.1, "negative power clamped to 0.1, no NaN");

  // ── FAIL-OPEN: null / {} / NaN length / [junk] → neutral, no throw ──
  let threw = false;
  try {
    for (const bad of [makeRailFx(null), makeRailFx(undefined), makeRailFx({}), makeRailFx("nope"),
                       makeRailFx([{ at: [0, 1], kind: "boost", power: 2 }], NaN),
                       makeRailFx([1, 2, "x", null], 10), makeRailFx(42, 10)]) {
      ok(bad.hasFx === false, "fail-open: hasFx false");
      ok(bad.speedMulAt(5) === 1, "fail-open: speedMulAt → 1");
      ok(bad.surfaceAt(5) === "normal", "fail-open: surfaceAt → normal");
      ok(near(bad.surfaceInfoAt(5).fric, 1.0), "fail-open: surfaceInfoAt → normal");
      ok(bad.launchMul === 1, "fail-open: launchMul → 1");
      ok(Array.isArray(bad.zones) && bad.zones.length === 0, "fail-open: zones []");
    }
    // non-finite d into a real fx → safe defaults, no NaN
    ok(boost.speedMulAt(NaN) === 1 && boost.surfaceAt(NaN) === "normal", "non-finite d → safe defaults");
  } catch (_e) { threw = true; }
  ok(!threw, "fail-open: junk inputs never throw");

  // ── SURFACES table shape ──
  ok(SURFACES.normal.rest === 0.60 && SURFACES.absorbant.fric === 1.50 && SURFACES.ultrabouncy.rest === 1.00, "SURFACES tiers correct");

  if (fails) { console.log("railfx.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("railfx.mjs self-test PASSED — rail SEGMENT EFFECTS over the 1D arc-length domain: speedMulAt (product of active boost/brake, clamp [0.1,6]) + surfaceAt/surfaceInfoAt (last active surface class → {rest,fric}) + launchMul (product of exit launches, clamp [0.1,8]) + sanitized zones for the renderer, deterministic, fail-open.");
}
