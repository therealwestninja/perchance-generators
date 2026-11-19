// marble-arena/src/flash.mjs — a tiny "one-scalar hit-flash" manager (no sim coupling, no event knowledge).
//   Each named key holds a scalar in [0..1] that you bump to 1 on a hit and which DECAYS to 0 over time.
//   render.mjs owns the mapping events→keys→meshes; this helper only stores the scalar and turns it into
//   a glow (emissive boost) + a small scale "pop". Pure math; the only THREE dependency is THREE.Color in
//   applyEmissive (and if THREE is null, applyEmissive is a safe no-op — fail-open).
//
// THREE is INJECTED (esm.sh in the browser, null/stub in node). CSP-safe: no DOM/network/eval, no globals,
// importing the module does nothing. `node src/flash.mjs` self-tests the pure parts without a WebGL context.

import { num } from "./renderutil.mjs";   // the finite guard (W4: was the local `function num` copy)

/**
 * makeFlash(THREE, { decayPerSec=4, popScale=0.35, emissiveBoost=1.6 })
 *   .hit(key, amount=1)                    — re-light a key: scalar = min(1, max(current, amount))
 *   .tick(dtMs)                            — decay every live scalar toward 0; prune keys that reach ~0
 *   .get(key)                              — current scalar (0 if unknown). Pure.
 *   .scaleOf(key)                          — 1 + get(key)*popScale (a pop multiplier). Pure.
 *   .applyEmissive(mesh, key, baseHex, baseMul) — set mesh emissive to baseHex*(baseMul + flash*emissiveBoost)
 *   .clear()                               — forget all keys
 * Fail-open everywhere: tolerant of null THREE / null mesh / unknown key; never throws into the host.
 */
export function makeFlash(THREE, opts) {
  const o = opts || {};
  const decayPerSec = num(o.decayPerSec, 4);
  const popScale = num(o.popScale, 0.35);
  const emissiveBoost = num(o.emissiveBoost, 1.6);
  const EPS = 1e-4;

  const live = new Map(); // key → scalar in (0..1]

  function hit(key, amount) {
    let a = amount == null ? 1 : +amount;
    if (!(a > 0)) a = 0;
    if (a > 1) a = 1;
    const cur = live.get(key) || 0;
    const v = Math.max(cur, a);
    if (v > EPS) live.set(key, Math.min(1, v));
    return v;
  }

  function tick(dtMs) {
    const dt = +dtMs;
    if (!(dt > 0)) return;
    const drop = decayPerSec * (dt / 1000);
    for (const [k, v] of live) {
      const nv = v - drop;
      if (nv <= EPS) live.delete(k);
      else live.set(k, nv);
    }
  }

  function get(key) {
    const v = live.get(key);
    return v > 0 ? v : 0;
  }

  function scaleOf(key) {
    return 1 + get(key) * popScale;
  }

  function applyEmissive(mesh, key, baseHex, baseMul) {
    // fail-open: nothing to colour, or no THREE.Color to build — just leave it alone.
    const emissive = mesh && mesh.material && mesh.material.emissive;
    if (!emissive || !THREE || !THREE.Color) return;
    try {
      const mul = num(baseMul, 1) + get(key) * emissiveBoost;
      const c = new THREE.Color(baseHex).multiplyScalar(mul);
      if (typeof emissive.copy === "function") emissive.copy(c);
      else { emissive.r = c.r; emissive.g = c.g; emissive.b = c.b; }
    } catch (_e) { /* fail-open: never throw into the render loop */ }
  }

  function clear() { live.clear(); }

  return { hit, tick, get, scaleOf, applyEmissive, clear };
}

// ── guarded self-test — `node src/flash.mjs` (pure decay/pop/emissive math; glow proven in the browser pane) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/flash.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // construct fine with null THREE and with empty/absent opts
  const f0 = makeFlash(null);
  const f1 = makeFlash(null, {});
  ok(f0 && typeof f0.hit === "function", "makeFlash(null) constructs");
  ok(f1 && typeof f1.hit === "function", "makeFlash(null,{}) constructs");

  const f = makeFlash(null, { decayPerSec: 4, popScale: 0.35, emissiveBoost: 1.6 });
  const k = "obstacle:7";

  ok(f.get("nope") === 0, "unknown key → 0");
  f.hit(k);
  ok(Math.abs(f.get(k) - 1) < 1e-9, "hit(k) → get(k) ≈ 1");
  ok(f.scaleOf(k) > 1, "scaleOf(k) > 1 after a hit");
  ok(Math.abs(f.scaleOf(k) - 1.35) < 1e-9, "scaleOf(k) == 1 + 1*popScale");

  // a second weaker hit must not lower a live flash (re-light, don't stack past 1)
  f.hit(k, 0.3);
  ok(Math.abs(f.get(k) - 1) < 1e-9, "weaker hit does not reduce a live flash");
  f.hit(k, 5);
  ok(f.get(k) <= 1, "amount clamps to 1");

  // big dt decays toward 0 and PRUNES the key (no Map leak)
  f.tick(10000);
  ok(f.get(k) === 0, "big tick decays to 0");
  ok(f.scaleOf(k) === 1, "scaleOf back to 1 after full decay");

  // partial decay is deterministic: hit=1, decayPerSec=4, 250ms → 1 - 4*0.25 = 0
  const g = makeFlash(null); g.hit("a"); g.tick(100); // 1 - 4*0.1 = 0.6
  ok(Math.abs(g.get("a") - 0.6) < 1e-9, "partial decay is deterministic (0.6)");

  // applyEmissive is fail-open: null THREE, null mesh, missing material/emissive — never throw
  let threw = false;
  try {
    f.hit(k);
    f.applyEmissive(null, k, 0x334455, 1);                       // null mesh
    f.applyEmissive({}, k, 0x334455, 1);                          // no material
    f.applyEmissive({ material: {} }, k, 0x334455, 1);            // no emissive
    f.applyEmissive({ material: { emissive: { copy() {}, setHex() {}, multiplyScalar() { return this; } } } }, k, 0x334455, 1); // THREE=null → no-op
  } catch (_e) { threw = true; }
  ok(!threw, "applyEmissive(THREE=null / null mesh / no material) does not throw");

  // with a minimal FAKE THREE stub, applyEmissive builds a Color and copies it onto the emissive
  const FakeTHREE = { Color: class { constructor(h) { this.h = h; this.m = 1; this.r = 1; this.g = 1; this.b = 1; } multiplyScalar(s) { this.m *= s; this.r *= s; this.g *= s; this.b *= s; return this; } } };
  const fx = makeFlash(FakeTHREE, { emissiveBoost: 1.6 });
  let copied = null;
  const mesh = { material: { emissive: { copy(c) { copied = c; }, r: 0, g: 0, b: 0 } } };
  fx.hit("z");                                   // flash = 1
  let threw2 = false;
  try { fx.applyEmissive(mesh, "z", 0x808080, 1); } catch (_e) { threw2 = true; }
  ok(!threw2, "applyEmissive with FAKE THREE does not throw");
  ok(copied && Math.abs(copied.m - (1 + 1 * 1.6)) < 1e-9, "emissive multiplier == baseMul + flash*emissiveBoost (2.6)");
  fx.clear();
  copied = null;
  fx.applyEmissive(mesh, "z", 0x808080, 1);      // key cleared → flash 0 → mul == baseMul
  ok(copied && Math.abs(copied.m - 1) < 1e-9, "after clear, emissive multiplier == baseMul");

  // clear() forgets all keys
  const h = makeFlash(null); h.hit("x"); h.hit("y"); h.clear();
  ok(h.get("x") === 0 && h.get("y") === 0, "clear() forgets all keys");

  if (fails) { console.log("flash.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("flash.mjs self-test PASSED — per-key scalar bumps to 1 on hit, decays at decayPerSec toward 0 (keys pruned at ~0); scaleOf = 1+flash*popScale pop, applyEmissive = baseHex*(baseMul+flash*emissiveBoost) glow; fail-open on null THREE / null mesh / unknown key.");
}
