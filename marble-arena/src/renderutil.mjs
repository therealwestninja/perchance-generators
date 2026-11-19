// marble-arena/src/renderutil.mjs — the shared RENDER-LAYER primitives (consolidation wave W4). Pure math + palette + the
// sim→world coordinate mapping, extracted from the 5-copy finite guard + the open-coded hex/seat/segment/toThree duplicates
// that had accreted across the src/ render modules. Behavior-preserving: every helper reproduces its call-sites' EXACT ops in
// the EXACT order, so no rendered position shifts by even one ULP.
//
// PURITY CONTRACT: THREE is NEVER imported here; any helper that needs it takes it as a parameter (none here do — these are
// pure number/string/array helpers). `document` is never referenced (DOM helpers live in src/domutil.mjs). The only import is the
// frozen SEAT_COLORS palette (pure data, side-effect-free), exactly as render.mjs + hud.mjs already read it. So importing this
// module does nothing — `node src/<x>.mjs` self-tests of the consumers stay headless + side-effect-free.

import { SEAT_COLORS } from "../engine/config.mjs";

// ── the finite guard (THE 5-copy duplicate) — two shapes, kept distinct because the sites use them differently ──
// num(v,d): "coerce to a finite number or fall back to d" — chargetell.mjs:39, railrender.mjs:17, flash.mjs:76, fxlab.mjs:22 (_num).
export const num = (v, d) => (typeof v === "number" && isFinite(v)) ? v : d;
// fin(v): the bare PREDICATE "is v a finite number?" — scutoidrender.mjs:43 (fin). Distinct from num (no fallback value).
export const fin = (v) => typeof v === "number" && isFinite(v);

// ── color helpers ──
// hex(n): int → "#rrggbb". hud.mjs:7 + render.mjs:879 (hexs) use exactly this form; score.mjs:11 open-codes an equivalent
// ((n>>>0)&0xffffff).toString(16).padStart(6,"0") — byte-identical output for all inputs (the self-test proves it across a
// battery incl. n > 0xffffff and negative n), so all three collapse onto this one.
export const hex = (n) => "#" + (n >>> 0).toString(16).padStart(6, "0").slice(-6);
// hexToRgb01(n): int → {r,g,b} each in [0,1]. render.mjs:537's open-coded ((col>>16)&255)/255,… (signed >> matches the original).
export const hexToRgb01 = (n) => ({ r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 });

// ── palette ──
// seatColor(i): the owner color for seat/owner index i, wrapping. SEAT_COLORS[i % SEAT_COLORS.length] — ~14 sites (render + hud).
export const seatColor = (i) => SEAT_COLORS[i % SEAT_COLORS.length];

// ── 2D segment helpers (sim plane {x,y}) ──
// segMid(a,b): midpoint + length + delta of the segment a→b. len = raw Math.hypot(dx,dy) (NO "|| fallback" — a site that needs a
// degenerate-length floor keeps its own `|| 0.1` and stays inline, so this never changes a guarded length).
export const segMid = (a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, len: Math.hypot(dx, dy), dx, dy };
};
// segAngle(a,b): the world-Y rotation that aligns +X with the segment a→b. Preserves the leading MINUS sign exactly.
export const segAngle = (a, b) => -Math.atan2(b.y - a.y, b.x - a.x);

// ── THE sim→world coordinate mapping (THE headline) ──
// toThree(hAt, x, y, lift): sim (x,y) → world [x, hAt(hypot(x,y)) + lift, y], with +Y up. `hAt` (the floor-height-at-radius
// function) is INJECTED — never a global. Operation-identical to the inline `[x, hAt(Math.hypot(x,y)) + Δ, y]` it replaces:
// same hypot, same hAt call, same add, same order. Spread into a .set()/compose()/burst()/push() argument list at each site.
// NOTE: a site that wraps the height in a num()-guard, caches the hypot, adds a per-point z-offset, or returns a THREE.Vector3
// (railrender's worldPt, chargetell's position) is NOT this exact op sequence and is deliberately left inline.
export const toThree = (hAt, x, y, lift = 0) => [x, hAt(Math.hypot(x, y)) + lift, y];

// ── guarded self-test — `node src/renderutil.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/renderutil.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b, e) => Math.abs(a - b) <= (e == null ? 1e-12 : e);

  // num — coerce-or-fallback
  ok(num(5, 9) === 5 && num(-2.5, 9) === -2.5 && num(0, 9) === 0, "num passes a finite number through");
  ok(num(NaN, 9) === 9 && num(Infinity, 9) === 9 && num(-Infinity, 9) === 9, "num falls back on NaN/±Infinity");
  ok(num("5", 9) === 9 && num(undefined, 9) === 9 && num(null, 9) === 9 && num({}, 9) === 9, "num falls back on non-numbers");
  // fin — bare predicate
  ok(fin(0) === true && fin(-3.1) === true, "fin true for finite numbers");
  ok(fin(NaN) === false && fin(Infinity) === false && fin("5") === false && fin(undefined) === false, "fin false for non-finite / non-number");

  // hex — matches hud/render form AND score's masked form for a wide battery (incl. > 0xffffff and negative)
  const hexHud = (n) => "#" + (n >>> 0).toString(16).padStart(6, "0").slice(-6);
  const hexScore = (n) => "#" + ((n >>> 0) & 0xffffff).toString(16).padStart(6, "0");
  ok(hex(0xff0000) === "#ff0000" && hex(0x00ff00) === "#00ff00" && hex(0x0000ff) === "#0000ff", "hex of pure channels");
  ok(hex(0) === "#000000" && hex(0xffffff) === "#ffffff", "hex of black + white");
  let hexOk = true;
  for (const n of [0, 1, 0x4fc3f7, 0xffca28, 0xffffff, 0x1000000, 0x1abcdef, 0xdeadbeef, -1, -256, 2 ** 31, 2 ** 32 - 1, ...SEAT_COLORS]) {
    if (hex(n) !== hexHud(n) || hex(n) !== hexScore(n)) { hexOk = false; }
  }
  ok(hexOk, "hex == hud/render form == score masked form across the full battery (byte-identical output)");

  // hexToRgb01 — matches the open-coded form
  const rgbRef = (n) => ({ r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 });
  for (const n of [0xff0000, 0x00ff00, 0x0000ff, 0x808080, 0x000000, 0xffffff, ...SEAT_COLORS]) {
    const a = hexToRgb01(n), b = rgbRef(n);
    ok(near(a.r, b.r) && near(a.g, b.g) && near(a.b, b.b), "hexToRgb01 matches open-coded ((n>>16)&255)/255,… for " + n);
  }
  ok(near(hexToRgb01(0xff0000).r, 1) && hexToRgb01(0xff0000).g === 0 && hexToRgb01(0xff0000).b === 0, "hexToRgb01(red) = {1,0,0}");

  // seatColor — wraps like the inline SEAT_COLORS[i % len]
  const L = SEAT_COLORS.length;
  let seatOk = true;
  for (let i = 0; i < L + 5; i++) if (seatColor(i) !== SEAT_COLORS[i % L]) seatOk = false;
  ok(seatOk, "seatColor(i) == SEAT_COLORS[i % len] (wraps)");
  ok(seatColor(0) === SEAT_COLORS[0] && seatColor(L) === SEAT_COLORS[0], "seatColor wraps at the palette length");

  // segMid / segAngle
  const m = segMid({ x: 0, y: 0 }, { x: 4, y: 3 });
  ok(m.mx === 2 && m.my === 1.5 && m.len === 5 && m.dx === 4 && m.dy === 3, "segMid midpoint/len/delta");
  ok(segAngle({ x: 0, y: 0 }, { x: 1, y: 0 }) === -0 || segAngle({ x: 0, y: 0 }, { x: 1, y: 0 }) === 0, "segAngle along +X = 0");
  ok(near(segAngle({ x: 0, y: 0 }, { x: 0, y: 1 }), -Math.PI / 2), "segAngle along +Y = -PI/2 (minus sign preserved)");
  ok(near(segAngle({ x: 1, y: 2 }, { x: 4, y: 6 }), -Math.atan2(4, 3)), "segAngle == -atan2(b.y-a.y, b.x-a.x) verbatim");

  // toThree — the sim→world map; operation-identical to [x, hAt(hypot(x,y)) + lift, y]
  const hAt = (r) => r * 2 + 1;   // an arbitrary injected floor profile
  const t1 = toThree(hAt, 3, 4, 0.1);
  ok(t1[0] === 3 && t1[2] === 4 && t1[1] === hAt(Math.hypot(3, 4)) + 0.1, "toThree maps (3,4) → [3, hAt(5)+0.1, 4]");
  const t0 = toThree(hAt, -2, 5);
  ok(t0[0] === -2 && t0[2] === 5 && t0[1] === hAt(Math.hypot(-2, 5)) + 0, "toThree default lift = 0");
  // byte-exact vs the inline form it replaces, across many points + lifts
  let tOk = true;
  for (const [x, y, lift] of [[0, 0, 0], [1.5, -2.25, 0.3], [-7, 11, 0.62], [100, -100, 0.04]]) {
    const got = toThree(hAt, x, y, lift), want = [x, hAt(Math.hypot(x, y)) + lift, y];
    if (got[0] !== want[0] || got[1] !== want[1] || got[2] !== want[2]) tOk = false;
  }
  ok(tOk, "toThree is bit-for-bit the inline [x, hAt(Math.hypot(x,y)) + Δ, y]");

  if (fails) { console.log("renderutil.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("renderutil.mjs self-test PASSED — num/fin finite guards, hex (== hud/render AND score masked form, byte-identical), hexToRgb01, seatColor wrap, segMid/segAngle (minus preserved), toThree == inline [x, hAt(hypot)+Δ, y] bit-for-bit.");
}
