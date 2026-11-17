// marble-arena/engine/rosterforbudget.mjs — assemble a MIXED bot-character roster sized to a target CHALLENGE BUDGET.
//
// A rotate-45 of the Rook Home / DLC app's `gamecatalog.rosterForBudget` (a greedy budget-fill picker). There the "creatures"
// are DLC pack entries and the "budget" is a currency; here the creatures are marble-arena's hidden personalities and the budget
// is a CHALLENGE LEVEL — a bigger budget buys a stronger mix of characters across the fixed bot seats. Same greedy-fill shape:
// a cost-sorted pool, an rng-weighted lean toward the cheaper picks (or priciest-affordable when deterministic), guard-capped.
//
// PURE: no DOM, no globals, no imports, NO Math.random (an injected rng only). Deterministic. Fail-open: junk input never throws,
// ALWAYS returns a valid roster of EXACTLY `seats` character names (pads with the cheapest allowed character if the budget runs
// out). The guarded self-test at the bottom IS the contract: `node engine/rosterforbudget.mjs` runs it.

// The six hidden personalities (verbatim from the bot-governor roster).
export const CHARACTER_NAMES = Object.freeze(["mouse", "bunny", "bear", "rat", "cow", "baseline"]);

// FROZEN strength-cost table. Basis: the shakedown difficulty ranking — `bear` is the strongest hidden personality (aggressive,
// accurate power-shots) so it costs the most; `mouse` reads/reacts well; `baseline` and `bunny` are mid; `rat` and `cow` are the
// weakest seats (timid / passive), so they are the cheapest and double as the pad character. Hand-tuned design values, not derived.
export const CHARACTER_COST = Object.freeze({ bear: 5, mouse: 4, baseline: 3, bunny: 3, rat: 2, cow: 2 });

// Tier → per-seat budget multiplier (points of challenge-budget granted per bot seat). Higher tier ⇒ higher budget ⇒ stronger mix.
// easy ≈ the cheapest characters, ace ≈ able to afford the strongest across every seat. Fail-open to the "normal" multiplier.
const TIER_PER_SEAT = Object.freeze({ easy: 2, normal: 3, hard: 4, ace: 5 });

const COST_VALUES = Object.freeze(Object.values(CHARACTER_COST));
const MIN_COST = Math.min.apply(null, COST_VALUES);   // cheapest character cost (used for pad + "still-fillable" feasibility)
const MAX_SEATS = 512;                                 // hard clamp: never build an absurd roster

function finite(n, fallback) { n = Number(n); return Number.isFinite(n) ? n : fallback; }

// The cheapest allowed character name in a given pool (the pad / floor pick). Ties break by the CHARACTER_NAMES order for determinism.
function cheapestOf(pool) {
  let best = null, bestCost = Infinity;
  for (const name of pool) {
    const c = CHARACTER_COST[name];
    if (c < bestCost) { best = name; bestCost = c; }
  }
  return best;
}

// Build the allowed, cost-sorted pool from `only`. Junk / empty / unknown-only ⇒ fall back to all six. Sorted by cost ASC
// (ties by name order) to match the HA greedy-fill shape.
function buildPool(only) {
  let names = CHARACTER_NAMES;
  if (Array.isArray(only)) {
    const filtered = only.filter((n) => typeof n === "string" && Object.prototype.hasOwnProperty.call(CHARACTER_COST, n));
    const uniq = [];
    for (const n of filtered) if (!uniq.includes(n)) uniq.push(n);
    if (uniq.length > 0) names = uniq;   // fail-open: empty / all-junk `only` ⇒ keep all six
  }
  const order = CHARACTER_NAMES;
  return names.slice().sort((a, b) => (CHARACTER_COST[a] - CHARACTER_COST[b]) || (order.indexOf(a) - order.indexOf(b)));
}

// Safely draw a unit from an injected rng; any throw / out-of-range / NaN ⇒ a neutral 0 (deterministic, cheapest-leaning fallback).
function safeRng(rng) {
  if (typeof rng !== "function") return null;
  let u;
  try { u = Number(rng()); } catch (_e) { return 0; }
  if (!Number.isFinite(u)) return 0;
  if (u < 0) return 0;
  if (u >= 1) return 0.9999999;
  return u;
}

/**
 * rosterForBudget(budget, seats, opts) → an array of EXACTLY `seats` character NAMES whose total cost best approaches `budget`
 * without egregiously exceeding it. Greedy fill to the fixed slot count: each slot picks from the characters affordable within the
 * REMAINING budget that STILL leave the remaining slots fillable by the cheapest character; rng ⇒ a weighted pick biased toward the
 * CHEAPER characters, no rng ⇒ the priciest affordable. Pads with the cheapest allowed character when the budget runs out.
 * opts: { rng, only }. Pure, deterministic, fail-open. seats 0 (or junk ⇒ 0) returns [].
 */
export function rosterForBudget(budget, seats, opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const pool = buildPool(o.only);            // cost-sorted ASC, always non-empty
  const floor = cheapestOf(pool);            // the pad / cheapest-allowed character
  const floorCost = CHARACTER_COST[floor];

  let n = Math.floor(finite(seats, 0));
  if (!(n > 0)) return [];                   // seats 0 / negative / NaN ⇒ empty roster
  if (n > MAX_SEATS) n = MAX_SEATS;

  let b = finite(budget, 0);
  if (b < 0) b = 0;

  const rng = o.rng;
  const out = [];
  let guard = 0;
  const guardMax = n + 200;                  // generous but bounded — one pick per slot plus slack

  for (let slot = 0; slot < n && guard++ < guardMax; slot++) {
    const slotsAfter = n - slot - 1;         // slots still to fill after this one
    const reserve = slotsAfter * floorCost;  // minimum cost to fill them with the cheapest character
    const spendable = b - reserve;           // what we may spend on THIS slot and still fill the rest

    // Characters affordable this slot that still leave the rest fillable. Pool is cost-sorted ASC.
    const affordable = pool.filter((name) => CHARACTER_COST[name] <= spendable);

    let pick;
    if (affordable.length === 0) {
      pick = floor;                          // budget exhausted ⇒ PAD with the cheapest allowed character (never under-fill)
    } else {
      const u = safeRng(rng);
      if (u === null) {
        // deterministic: priciest affordable (last in the cost-sorted list; ties by name order already settled by the sort)
        pick = affordable[affordable.length - 1];
      } else {
        // rng: weighted pick biased toward the CHEAPER characters. index = floor(u^2 * len) — squaring skews low (cheap) indices
        // (pool is cost-ASC) while still, over many draws, reaching the pricier tail. Clamped into range.
        let idx = Math.floor(u * u * affordable.length);
        if (idx < 0) idx = 0;
        if (idx >= affordable.length) idx = affordable.length - 1;
        pick = affordable[idx];
      }
    }
    out.push(pick);
    b -= CHARACTER_COST[pick];
    if (b < 0) b = 0;
  }
  // guard safety net: if the loop was cut short for any reason, pad to exactly n with the floor character.
  while (out.length < n) out.push(floor);
  if (out.length > n) out.length = n;
  return out;
}

/**
 * budgetForTier(tier, seats) → a sensible target challenge-budget for a difficulty tier × seats, so a caller can ask for "an
 * ace-level N-bot roster". Higher tier ⇒ higher budget. Fail-open to the normal-ish budget for an unknown / junk tier.
 */
export function budgetForTier(tier, seats) {
  const key = (typeof tier === "string") ? tier.toLowerCase().trim() : "";
  const perSeat = Object.prototype.hasOwnProperty.call(TIER_PER_SEAT, key) ? TIER_PER_SEAT[key] : TIER_PER_SEAT.normal;
  let n = Math.floor(finite(seats, 0));
  if (!(n > 0)) n = 0;
  if (n > MAX_SEATS) n = MAX_SEATS;
  return perSeat * n;
}

// ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Guarded self-test — the contract. `node engine/rosterforbudget.mjs` runs it; exits non-zero on the first failed assert.
if (typeof process !== "undefined" && process.argv && typeof process.argv[1] === "string" &&
    process.argv[1].replace(/\\/g, "/").endsWith("rosterforbudget.mjs")) {
  let passed = 0;
  const assert = (cond, msg) => { if (!cond) { console.error("FAIL: " + msg); process.exit(1); } passed++; };
  const totalCost = (r) => r.reduce((s, name) => s + (CHARACTER_COST[name] || 0), 0);
  const allValid = (r) => r.every((name) => CHARACTER_NAMES.includes(name));
  // tiny seeded rng for the rng-path tests
  const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // 1) exact count + all valid characters
  for (const seats of [1, 2, 4, 6, 8]) {
    const r = rosterForBudget(20, seats);
    assert(r.length === seats, `exact seat count ${seats} (got ${r.length})`);
    assert(allValid(r), `all valid characters for seats=${seats}`);
  }

  // 2) MONOTONIC: higher budget ⇒ total cost >= lower budget's, across several seat counts
  for (const seats of [1, 2, 3, 4, 6, 8]) {
    const lo = totalCost(rosterForBudget(4, seats));
    const mid = totalCost(rosterForBudget(8, seats));
    const hi = totalCost(rosterForBudget(40, seats));
    assert(mid >= lo, `monotonic 8>=4 seats=${seats} (${mid} vs ${lo})`);
    assert(hi >= mid, `monotonic 40>=8 seats=${seats} (${hi} vs ${mid})`);
  }

  // 3) tiny budget ⇒ all cheapest characters (pads, never under-fills)
  {
    const r = rosterForBudget(0, 5);
    assert(r.length === 5, "tiny-budget still fills all seats");
    assert(r.every((name) => CHARACTER_COST[name] === 2), "tiny budget ⇒ cheapest (cost-2) characters only");
  }

  // 4) only:["cow"] ⇒ every slot is cow
  {
    const r = rosterForBudget(100, 6, { only: ["cow"] });
    assert(r.length === 6 && r.every((n) => n === "cow"), "only:['cow'] ⇒ all cow");
  }

  // 5) deterministic WITHOUT rng: same (budget,seats,only) ⇒ identical roster
  {
    const a = rosterForBudget(17, 5, { only: ["bear", "rat", "cow", "mouse"] });
    const b = rosterForBudget(17, 5, { only: ["bear", "rat", "cow", "mouse"] });
    assert(JSON.stringify(a) === JSON.stringify(b), "deterministic without rng");
  }

  // 6) with injected seeded rng: deterministic per seed AND leans cheaper over many draws
  {
    const r1 = rosterForBudget(18, 6, { rng: mulberry32(42) });
    const r2 = rosterForBudget(18, 6, { rng: mulberry32(42) });
    assert(JSON.stringify(r1) === JSON.stringify(r2), "deterministic per rng seed");
    // over many draws the rng path must cost <= the deterministic (priciest-affordable) path on average (cheaper lean)
    let rngTotal = 0; const trials = 60;
    for (let s = 0; s < trials; s++) rngTotal += totalCost(rosterForBudget(18, 6, { rng: mulberry32(s * 2654435761) }));
    const detTotal = totalCost(rosterForBudget(18, 6)) * trials;
    assert(rngTotal < detTotal, `rng leans cheaper than deterministic (${rngTotal} < ${detTotal})`);
    // DIRECTION of the lean (catches a flipped bias that a binding budget would hide): with a LARGE, non-binding budget all six
    // are always affordable, so the pick is pure lean. Count cheap (cost<=2) vs pricey (cost>=5) picks over many draws — a genuine
    // cheaper-lean must choose the cheap tail far more often than the pricey tail. A flipped (expensive) bias fails this.
    {
      let cheap = 0, pricey = 0;
      for (let s = 0; s < 40; s++) {
        const r = rosterForBudget(1000, 8, { rng: mulberry32(s * 40503 + 1) });
        for (const name of r) { const c = CHARACTER_COST[name]; if (c <= 2) cheap++; else if (c >= 5) pricey++; }
      }
      assert(cheap > pricey * 2, `rng lean DIRECTION is toward cheaper (cheap=${cheap} > 2*pricey=${2 * pricey})`);
    }
    // and the rng roster must still respect the budget (monotonicity can't be broken by rng): cost never exceeds det cap egregiously
    assert(totalCost(r1) <= totalCost(rosterForBudget(18, 6)), "rng pick never exceeds the deterministic max-cost roster");
  }

  // 7) budgetForTier monotonic by tier
  {
    const seats = 5;
    const e = budgetForTier("easy", seats), n = budgetForTier("normal", seats), h = budgetForTier("hard", seats), a = budgetForTier("ace", seats);
    assert(e < n && n < h && h < a, `budgetForTier monotonic by tier (${e},${n},${h},${a})`);
    assert(budgetForTier("ACE", seats) === a, "budgetForTier case-insensitive");
    assert(budgetForTier("gibberish", seats) === n, "budgetForTier unknown ⇒ normal");
  }

  // 8) fail-open: junk never throws, always a safe roster
  {
    const cases = [
      [-5, 4, undefined], [NaN, 4, undefined], [Infinity, 4, undefined], [1e9, 4, undefined],
      [10, 0, undefined], [10, -3, undefined], [10, NaN, undefined], [10, 1000, undefined],
      [10, 4, { only: [] }], [10, 4, { only: ["zzz", "nope"] }], [10, 4, { only: "cow" }],
      [10, 4, { only: ["cow", 42, null, "bear"] }], [10, 4, { rng: () => { throw new Error("x"); } }],
      [10, 4, { rng: () => 9 }], [10, 4, { rng: () => -1 }], [10, 4, { rng: () => NaN }], [10, 4, "junk"],
    ];
    for (const [bud, seats, opts] of cases) {
      let r;
      try { r = rosterForBudget(bud, seats, opts); } catch (e) { assert(false, `threw on junk (${bud},${seats},${JSON.stringify(opts)}): ${e.message}`); }
      const expect = Math.max(0, Math.min(MAX_SEATS, Number.isFinite(Math.floor(Number(seats))) ? Math.floor(Number(seats)) : 0));
      assert(Array.isArray(r) && r.length === expect, `fail-open length ${expect} for (${bud},${seats}) got ${r && r.length}`);
      assert(allValid(r), `fail-open all valid for (${bud},${seats})`);
    }
  }

  // 9) rng path monotonic too: higher budget ⇒ >= cost even through the weighted picker (same seed)
  {
    for (const seats of [2, 4, 6]) {
      const lo = totalCost(rosterForBudget(6, seats, { rng: mulberry32(7) }));
      const hi = totalCost(rosterForBudget(30, seats, { rng: mulberry32(7) }));
      assert(hi >= lo, `rng-path monotonic seats=${seats} (${hi} >= ${lo})`);
    }
  }

  console.log(`rosterforbudget.mjs self-test PASSED — ${passed} asserts (budget→roster greedy fill: exact seat count, monotonic by budget, only-restrict, budgetForTier, deterministic, rng cheaper-lean, fail-open)`);
}
