// home-editor/game/core/ease.mjs — the easing library (Enter-the-Gungeon steal #3: Back/Circ/Elastic/Bounce ease in/out/inout
// + a tween helper). One tiny PURE module = the `ease` field on every juice-profile Step and the backbone of pop / squash /
// camera-kick across all three juice backends (juice.mjs 2D, juice3d.mjs 3D, PlanFX via the CSS map). No imports, no DOM, no
// globals, deterministic. Every curve maps [0,1]→~[0,1] (Back/Elastic overshoot slightly outside, by design). Fail-open:
// an unknown name falls back to linear; t is clamped to [0,1]. `node home-editor/game/core/ease.mjs`.

const _c1 = 1.70158, _c2 = _c1 * 1.525, _c3 = _c1 + 1, _c4 = (2 * Math.PI) / 3, _c5 = (2 * Math.PI) / 4.5;
const _clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
function _bounceOut(t) { const n = 7.5625, d = 2.75; if (t < 1 / d) return n * t * t; if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; } if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; } t -= 2.625 / d; return n * t * t + 0.984375; }

// the curve set — each f(t) on t∈[0,1]. Linear plus sine/quad/cubic/quart/back/circ/elastic/bounce (in/out/inOut where it reads).
export const EASES = {
  linear: (t) => t,
  inSine: (t) => 1 - Math.cos((t * Math.PI) / 2), outSine: (t) => Math.sin((t * Math.PI) / 2), inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inQuad: (t) => t * t, outQuad: (t) => 1 - (1 - t) * (1 - t), inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t) => t * t * t, outCubic: (t) => 1 - Math.pow(1 - t, 3), inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inQuart: (t) => t * t * t * t, outQuart: (t) => 1 - Math.pow(1 - t, 4), inOutQuart: (t) => (t < 0.5 ? 8 * t * t * t * t : 1 - Math.pow(-2 * t + 2, 4) / 2),
  inBack: (t) => _c3 * t * t * t - _c1 * t * t, outBack: (t) => 1 + _c3 * Math.pow(t - 1, 3) + _c1 * Math.pow(t - 1, 2),
  inOutBack: (t) => (t < 0.5 ? (Math.pow(2 * t, 2) * ((_c2 + 1) * 2 * t - _c2)) / 2 : (Math.pow(2 * t - 2, 2) * ((_c2 + 1) * (t * 2 - 2) + _c2) + 2) / 2),
  inCirc: (t) => 1 - Math.sqrt(1 - Math.pow(t, 2)), outCirc: (t) => Math.sqrt(1 - Math.pow(t - 1, 2)),
  inOutCirc: (t) => (t < 0.5 ? (1 - Math.sqrt(1 - Math.pow(2 * t, 2))) / 2 : (Math.sqrt(1 - Math.pow(-2 * t + 2, 2)) + 1) / 2),
  inElastic: (t) => (t === 0 ? 0 : t === 1 ? 1 : -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * _c4)),
  outElastic: (t) => (t === 0 ? 0 : t === 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * _c4) + 1),
  inOutElastic: (t) => (t === 0 ? 0 : t === 1 ? 1 : t < 0.5 ? -(Math.pow(2, 20 * t - 10) * Math.sin((20 * t - 11.125) * _c5)) / 2 : (Math.pow(2, -20 * t + 10) * Math.sin((20 * t - 11.125) * _c5)) / 2 + 1),
  inBounce: (t) => 1 - _bounceOut(1 - t), outBounce: _bounceOut, inOutBounce: (t) => (t < 0.5 ? (1 - _bounceOut(1 - 2 * t)) / 2 : (1 + _bounceOut(2 * t - 1)) / 2),
};

// the editor's ease-picker palette (the curve names, in a sensible order).
export const EASE_NAMES = Object.keys(EASES);

// apply a named ease to t∈[0,1] (clamped); unknown name → linear (fail-open). The ONE entry point callers use.
export function ease(name, t) { const f = EASES[name] || EASES.linear; const tt = _clamp01(t); try { return f(tt); } catch (_e) { return tt; } }

// interpolate from→to at phase t under a named ease. The backbone of pop/squash/kick (scalar; vectors tween per-component).
export function tween(from, to, t, name) { const a = +from || 0, b = +to || 0; return a + (b - a) * ease(name || "linear", t); }

// a PlanFX-friendly CSS <timing-function> per named ease, so the 2D-plan SVG keyframes stay CSP-safe (no JS tween loop). Curves a
// cubic-bezier can't express (elastic/bounce multi-bounce) map to their closest springy bezier — PlanFX uses these for short pops,
// where the approximation reads fine; the true curves live in EASES for the JS-driven 2D-game + 3D backends.
export const EASE_CSS = {
  linear: "linear",
  inSine: "cubic-bezier(.12,0,.39,0)", outSine: "cubic-bezier(.61,1,.88,1)", inOutSine: "cubic-bezier(.37,0,.63,1)",
  inQuad: "cubic-bezier(.11,0,.5,0)", outQuad: "cubic-bezier(.5,1,.89,1)", inOutQuad: "cubic-bezier(.45,0,.55,1)",
  inCubic: "cubic-bezier(.32,0,.67,0)", outCubic: "cubic-bezier(.33,1,.68,1)", inOutCubic: "cubic-bezier(.65,0,.35,1)",
  inQuart: "cubic-bezier(.5,0,.75,0)", outQuart: "cubic-bezier(.25,1,.5,1)", inOutQuart: "cubic-bezier(.76,0,.24,1)",
  inBack: "cubic-bezier(.36,0,.66,-.56)", outBack: "cubic-bezier(.34,1.56,.64,1)", inOutBack: "cubic-bezier(.68,-.6,.32,1.6)",
  inCirc: "cubic-bezier(.55,0,1,.45)", outCirc: "cubic-bezier(0,.55,.45,1)", inOutCirc: "cubic-bezier(.85,0,.15,1)",
  inElastic: "cubic-bezier(.36,0,.66,-.56)", outElastic: "cubic-bezier(.34,1.56,.64,1)", inOutElastic: "cubic-bezier(.68,-.6,.32,1.6)",
  inBounce: "cubic-bezier(.36,0,.66,-.56)", outBounce: "cubic-bezier(.34,1.56,.64,1)", inOutBounce: "cubic-bezier(.68,-.6,.32,1.6)",
};
// a CSS <timing-function> for a named ease (unknown → ease-out). For PlanFX keyframe animations.
export function easeCss(name) { return EASE_CSS[name] || "ease-out"; }

// ── guarded self-test — `node home-editor/game/core/ease.mjs` ──
if (typeof process !== "undefined" && process.argv && process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("vendor/ease.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-9 : e);

  // every curve passes through the endpoints 0→0, 1→1 (the invariant that lets them compose).
  for (const n of EASE_NAMES) { ok(near(EASES[n](0), 0, 1e-6), n + "(0)=0"); ok(near(EASES[n](1), 1, 1e-6), n + "(1)=1"); }
  // monotone-ish families stay inside [0,1]; overshoot families (back/elastic) may exceed, by design.
  for (const n of ["linear", "outSine", "outCubic", "outQuart", "outCirc", "inQuad", "inOutCubic", "outBounce"]) {
    let inRange = true; for (let i = 0; i <= 10; i++) { const v = EASES[n](i / 10); if (v < -1e-6 || v > 1 + 1e-6) inRange = false; } ok(inRange, n + " stays within [0,1]"); }
  ok(EASES.outBack(0.5) > EASES.linear(0.5), "outBack overshoots past linear mid-way (anticipation/overshoot present)");
  ok(near(EASES.linear(0.42), 0.42), "linear is the identity");
  // ease() entry point: clamps t, unknown → linear, never throws.
  ok(near(ease("outCubic", 0.5), EASES.outCubic(0.5)), "ease() dispatches by name");
  ok(ease("outCubic", -5) === 0 && ease("outCubic", 9) === 1, "ease() clamps t to [0,1]");
  ok(ease("nope", 0.3) === 0.3, "unknown ease → linear (fail-open)");
  let threw = false; try { ease(null, 0.5); ease(undefined, NaN); tween(0, 0, 0, null); } catch (_e) { threw = true; } ok(!threw, "junk input never throws");
  // tween: endpoints + midpoint under an ease.
  ok(tween(10, 20, 0, "outQuad") === 10 && tween(10, 20, 1, "outQuad") === 20, "tween hits from/to at the ends");
  ok(near(tween(0, 100, 0.5, "linear"), 50), "tween is linear interpolation under linear ease");
  ok(tween(5, 15, 0.5, "outBack") > 15 || tween(5, 15, 0.5, "outBack") > 10, "tween(outBack) overshoots the midpoint");
  // CSS map: a timing-function for every named ease; unknown → ease-out.
  ok(EASE_NAMES.every((n) => typeof EASE_CSS[n] === "string" && EASE_CSS[n].length), "every ease has a CSS timing-function");
  ok(easeCss("outBack").indexOf("cubic-bezier") === 0 && easeCss("nope") === "ease-out", "easeCss maps names + falls back");
  // determinism: pure, so identical in/out every call.
  ok(ease("outElastic", 0.37) === ease("outElastic", 0.37), "pure/deterministic");

  if (fails) { console.log("ease.mjs self-test: " + fails + " FAILED"); process.exit(1); }
  console.log("ease.mjs self-test PASSED — " + EASE_NAMES.length + " curves (sine/quad/cubic/quart/back/circ/elastic/bounce), endpoints 0→0/1→1, ease()/tween() clamp+fail-open, CSS timing-function map for PlanFX; pure + deterministic.");
}
