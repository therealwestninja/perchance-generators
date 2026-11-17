// marble-arena/engine/difficulty.mjs — the bot DIFFICULTY PROFILE TABLE + resolver (docs/bot-difficulty.md §4a). One
// named preset of bot knobs per rung (exactly like config presets), plus two training-flag overlays. PURE: no imports,
// no DOM, NO Math.random (this file has zero randomness — it's config). Fail-open: bad input → `normal`, never throws.
// `node engine/difficulty.mjs` self-tests.
//
// A profile is the FULLY-NORMALIZED shape the bot consumes — every field always present + clamped so no `undefined`
// reaches the AI: { skill, aggression, reactMul, wanderMul, whiff, abilities:{ powerShot, nudge }, speedMul,
//                   stationary, defendOnly, abilitiesOn, name }.

// ── the ladder (§2 provisional tier table, verbatim) + the two training overlays (§2: flags on top of `normal`) ──
export const DIFFICULTY = Object.freeze({
  // Axis B — the four rungs (Easy < Normal < Hard < Ace), monotonic by how good the opponent is.
  easy:   { skill: .35, aggression: .6,  reactMul: .6,  wanderMul: 2.0, whiff: .15, abilities: { powerShot: 0,   nudge: 0  }, speedMul: 1    },
  normal: { skill: .6,  aggression: .85, reactMul: 1.0, wanderMul: 1.0, whiff: .06, abilities: { powerShot: .15, nudge: .2 }, speedMul: 1    },
  hard:   { skill: .82, aggression: .95, reactMul: 1.3, wanderMul: .4,  whiff: .02, abilities: { powerShot: .4,  nudge: .4 }, speedMul: 1    },
  ace:    { skill: .92, aggression: 1.0, reactMul: 1.6, wanderMul: .1,  whiff: .0,  abilities: { powerShot: .6,  nudge: .5 }, speedMul: 1.15 },
  // Axis A — training/style flags layered over `normal` (NOT rungs). `stationary` parks the goalie + kills abilities;
  // `sparring` defends but never flicks. Defined below once `normal`'s object literal exists.
  stationary: { skill: .6, aggression: .85, reactMul: 1.0, wanderMul: 1.0, whiff: .06, abilities: { powerShot: .15, nudge: .2 }, speedMul: 1, stationary: true, abilitiesOn: false },
  sparring:   { skill: .6, aggression: .85, reactMul: 1.0, wanderMul: 1.0, whiff: .06, abilities: { powerShot: .15, nudge: .2 }, speedMul: 1, defendOnly: true },
});

// Number→rung anchors for the legacy `botSkill` slider (game.html: Chill .5 / Normal .7 / Sharp .9). Ace has no slider
// label — we give it an implied anchor of .95 so a >.925 custom value snaps to Ace (else to Hard). Nearest by |distance|.
const RUNGS = [["easy", 0.5], ["normal", 0.7], ["hard", 0.9], ["ace", 0.95]];

const clamp01 = (v, d) => { const n = +v; return Number.isFinite(n) ? (n < 0 ? 0 : n > 1 ? 1 : n) : d; };
const clampMul = (v, d, lo, hi) => { const n = +v; return Number.isFinite(n) ? (n < lo ? lo : n > hi ? hi : n) : d; };

// name (string) | partial profile (object) | number (legacy 0..1 skill → nearest rung) → a fresh, fully-normalized profile.
// Never mutates a DIFFICULTY entry; always returns a NEW object with every field present + clamped. Fail-open to `normal`.
export function resolveDifficulty(spec) {
  const N = DIFFICULTY.normal;                             // the fallback base + the merge floor for partial objects
  let base = N, name = "normal", over = null;

  if (typeof spec === "string") {
    const t = DIFFICULTY[spec];                            // a tier name → that tier (unknown name falls through to normal)
    if (t) { base = t; name = spec; }
  } else if (typeof spec === "number" && Number.isFinite(spec)) {
    let best = RUNGS[0];                                   // map the legacy slider value to the NEAREST rung anchor
    for (const r of RUNGS) if (Math.abs(spec - r[1]) < Math.abs(spec - best[1])) best = r;
    base = DIFFICULTY[best[0]]; name = best[0];
  } else if (spec && typeof spec === "object") {
    base = N; name = typeof spec.name === "string" ? spec.name : "custom"; over = spec;  // merge OVER normal (missing → normal)
  }
  // else: null / undefined / NaN / boolean → base stays `normal`.

  const ab = (over && over.abilities) || base.abilities || N.abilities;  // abilities merges as a block; both keys always set
  const g = (k) => (over && over[k] != null ? over[k] : base[k]);        // partial field wins, else the chosen base's value

  return {
    skill:      clamp01(g("skill"),      N.skill),
    aggression: clamp01(g("aggression"), N.aggression),
    reactMul:   clampMul(g("reactMul"),  N.reactMul,  0, 4),
    wanderMul:  clampMul(g("wanderMul"), N.wanderMul, 0, 8),
    whiff:      clamp01(g("whiff"),      N.whiff),
    abilities: {
      powerShot: clamp01(ab.powerShot, N.abilities.powerShot),
      nudge:     clamp01(ab.nudge,     N.abilities.nudge),
    },
    speedMul:    clampMul(g("speedMul"), N.speedMul, 0.5, 2),  // sane paddle-speed range; Ace's 1.15 sits inside it
    // Penguin Wars character STAT ASYMMETRY (move ↔ roll ↔ recover). Default 1 ⇒ byte-identical; only hidden characters override.
    rollMul:     clampMul(g("rollMul"),  1, 0.5, 1.1),         // the bot's NORMAL-roll flick-power scale (rat rolls slow, bruiser firm). Capped at
                                                               //   1.1 so a rolled shot can NEVER reach paddleStunSpeed (26·1.1·~1.0 < 30) — only a charge stuns.
    recover:     clampMul(g("recover"),  1, 0.3, 1.5),         // this goalie's stun-DURATION scale (cow recovers fast <1; sluggish >1). Applied per-seat in sim.
    stationary:  !!g("stationary"),
    defendOnly:  !!g("defendOnly"),
    abilitiesOn: (over && over.abilitiesOn != null) ? !!over.abilitiesOn
                 : (base.abilitiesOn != null ? !!base.abilitiesOn : true),  // master gate defaults ON (tutorials turn it off)
    name,
  };
}

// ── guarded self-test — `node engine/difficulty.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/difficulty.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const FIELDS = ["skill", "aggression", "reactMul", "wanderMul", "whiff", "speedMul", "rollMul", "recover", "stationary", "defendOnly", "abilitiesOn", "name"];
  const inRange = (p) => p.skill >= 0 && p.skill <= 1 && p.aggression >= 0 && p.aggression <= 1 && p.whiff >= 0 && p.whiff <= 1 &&
    p.reactMul >= 0 && p.reactMul <= 4 && p.wanderMul >= 0 && p.wanderMul <= 8 && p.speedMul >= 0.5 && p.speedMul <= 2 &&
    p.rollMul >= 0.5 && p.rollMul <= 1.1 && p.recover >= 0.3 && p.recover <= 1.5 &&
    p.abilities.powerShot >= 0 && p.abilities.powerShot <= 1 && p.abilities.nudge >= 0 && p.abilities.nudge <= 1;

  // every named tier resolves with all fields present + in range, and abilities carries both keys.
  for (const name of Object.keys(DIFFICULTY)) {
    const p = resolveDifficulty(name);
    ok(FIELDS.every((f) => p[f] !== undefined), name + ": all scalar/flag fields present");
    ok("powerShot" in p.abilities && "nudge" in p.abilities, name + ": abilities has both keys");
    ok(inRange(p), name + ": every field in range");
    ok(p.name === name, name + ": name echoed");
  }
  // overlays carry their flags.
  ok(resolveDifficulty("stationary").stationary === true && resolveDifficulty("stationary").abilitiesOn === false, "stationary: frozen goalie, abilities off");
  ok(resolveDifficulty("sparring").defendOnly === true, "sparring: defend-only flag set");

  // a NUMBER resolves to the nearest rung (the legacy slider must keep working).
  ok(resolveDifficulty(0.5).name === "easy",   "0.5 → easy");
  ok(resolveDifficulty(0.7).name === "normal", "0.7 → normal");
  ok(resolveDifficulty(0.9).name === "hard",   "0.9 → hard");
  ok(resolveDifficulty(0.95).name === "ace",   "0.95 → ace (implied ~.95 anchor)");
  ok(resolveDifficulty(0.0).name === "easy",   "0.0 → easy (nearest)");

  // a PARTIAL object merges OVER normal: a set field wins, an unset field equals normal's.
  const part = resolveDifficulty({ aggression: 0.1, abilities: { powerShot: 0.9 } });
  ok(part.aggression === 0.1, "partial: set field wins");
  ok(part.skill === DIFFICULTY.normal.skill, "partial: unset field inherits normal");
  ok(part.abilities.powerShot === 0.9 && part.abilities.nudge === DIFFICULTY.normal.abilities.nudge, "partial: abilities merge keeps both keys");

  // clamping actually clamps an out-of-range partial.
  ok(resolveDifficulty({ skill: 5 }).skill === 1, "clamp: skill 5 → 1");
  ok(resolveDifficulty({ skill: -3 }).skill === 0, "clamp: skill -3 → 0");
  ok(resolveDifficulty({ speedMul: 99 }).speedMul === 2, "clamp: speedMul 99 → 2");
  ok(resolveDifficulty({ abilities: { nudge: 2 } }).abilities.nudge === 1, "clamp: nudge 2 → 1");
  // STAT ASYMMETRY: rollMul + recover default to 1 (byte-identical), clamp to safe ranges, and merge from a partial/character `over`.
  ok(resolveDifficulty("normal").rollMul === 1 && resolveDifficulty("normal").recover === 1, "default rollMul + recover = 1 (byte-identical base)");
  ok(resolveDifficulty({ rollMul: 2 }).rollMul === 1.1, "clamp: rollMul 2 → 1.1 (a rolled shot can't reach the stun threshold)");
  ok(resolveDifficulty({ rollMul: 0.1 }).rollMul === 0.5 && resolveDifficulty({ recover: 0.1 }).recover === 0.3 && resolveDifficulty({ recover: 9 }).recover === 1.5, "clamp: rollMul/recover floor + ceil");
  ok(resolveDifficulty({ rollMul: 0.8, recover: 0.6 }).rollMul === 0.8 && resolveDifficulty({ rollMul: 0.8, recover: 0.6 }).recover === 0.6, "partial: rollMul + recover pass through the merge");

  // unknown name, null, undefined → normal; never throws; always a fresh object.
  ok(resolveDifficulty("bogus").name === "normal", "unknown name → normal");
  ok(resolveDifficulty(null).name === "normal", "null → normal");
  ok(resolveDifficulty(undefined).name === "normal", "undefined → normal");
  ok(resolveDifficulty("ace") !== DIFFICULTY.ace, "returns a NEW object (not the frozen entry)");

  if (fails) { console.log("difficulty.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("difficulty.mjs self-test PASSED — 6 profiles resolve, number→nearest-rung, partial-merge-over-normal, clamping, fail-open to normal.");
}
