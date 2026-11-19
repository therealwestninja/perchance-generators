// marble-arena/engine/num.mjs — the canonical numeric guards (clamp + finite coercion), extracted from ~36 byte-identical
// copies scattered across the engine. Each export reproduces the EXACT expression every copy used, so consolidation moves
// the DEFINITION, not the math — the determinism snapshot hash is untouched (proven by the fingerprint gate). Consumers
// import these ALIASED to their local names (`clamp3 as _clamp`, …) so every call site stays verbatim. Pure: no DOM/THREE/Date/RNG.

// clamp v into [lo,hi] — the 11-copy `_clamp`/`clamp`.
export const clamp3 = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// coerce v to a number (+v), fall open to d on non-finite — the 10-copy `_n`.
export const numOr = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };

// finite-NUMBER guard — the 9-copy `_fin`. Typeof-gated, so `isFinite(v)` ≡ `Number.isFinite(v)` here (the non-trap):
// the global/strict split only differs for non-numbers, which the `typeof` already excludes.
export const isFiniteNum = (v) => typeof v === "number" && Number.isFinite(v);

// pass a finite number through, else the default (NO coercion — distinct from numOr) — the 2-copy `finiteOr`.
export const finiteOr = (v, def) => (typeof v === "number" && Number.isFinite(v)) ? v : def;

// clamp a finite number into [lo,hi], junk→def, optional integer rounding — the 4-copy `clampNum`. The 4-arg call sites
// pass no `int` (undefined→falsy→no rounding), so this single 5-arg form is identical to both local shapes.
export function clampNum(v, def, lo, hi, int) {
  if (typeof v !== "number" || !Number.isFinite(v)) return def;
  let x = v < lo ? lo : (v > hi ? hi : v);
  return int ? Math.round(x) : x;
}

if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/num.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  ok(clamp3(5, 0, 1) === 1 && clamp3(-2, 0, 1) === 0 && clamp3(0.5, 0, 1) === 0.5, "clamp3");
  ok(numOr("3", 9) === 3 && Number.isNaN(+"x") && numOr(NaN, 9) === 9 && numOr(undefined, 7) === 7 && numOr(Infinity, 2) === 2, "numOr coerces + fails open");
  ok(isFiniteNum(3) === true && isFiniteNum(NaN) === false && isFiniteNum("3") === false && isFiniteNum(Infinity) === false, "isFiniteNum strict");
  ok(finiteOr(3, 9) === 3 && finiteOr("3", 9) === 9 && finiteOr(NaN, 9) === 9, "finiteOr passthrough (no coercion)");
  ok(clampNum(5, 0, 0, 1) === 1 && clampNum(NaN, 7, 0, 10) === 7 && clampNum(3.6, 0, 0, 10, true) === 4 && clampNum(3.6, 0, 0, 10) === 3.6, "clampN with + without int");
  ok((typeof 3 === "number" && isFinite(3)) === (typeof 3 === "number" && Number.isFinite(3)), "typeof-gated isFinite ≡ Number.isFinite (the non-trap)");
  if (fails) { console.log("num.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("num.mjs self-test PASSED — clamp3/numOr/isFiniteNum/finiteOr/clampN reproduce the scattered engine guards exactly.");
}
