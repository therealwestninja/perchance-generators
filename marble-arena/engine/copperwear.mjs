// marble-arena/engine/copperwear.mjs — simulate the NATURAL WEAR of a copper patina (play rubs the green verdigris OFF to reveal
// bright copper beneath) and BAKE it as a reusable colour gradient + a play-surface texture, so a worn play field is a cheap lookup,
// not a per-frame sim (the "simulate once, bake, reuse" discipline, like the Frucht interior atlas).
//
// THE WEAR MODEL: a wall's play face is struck by the ball in a horizontal BAND at ball height; high-traffic zones wear to bright
// copper, the quiet edges/corners stay patina'd. `wearField(u,v)` returns a wear amount ∈[0,1] over the play surface (u along, v up
// the height ∈[0,1]); `copperRamp(w)` maps wear → colour (patina → copper → polished). `bakeWearTexture(w,h)` bakes the ramp over the
// field into a flat RGB byte grid the renderer uploads once as a DataTexture (the baked, reusable artifact).
//
// `matchWear(age)` gives the whole-surface baseline wear from match progress (a fresh table is less worn; over a match the play band
// polishes up) — so a wall can age its wear over time off one scalar. PURE: no DOM, no THREE, no Date, no Math.random (mulberry32).
// Deterministic (same opts ⇒ byte-identical bytes). CSP-safe. Fail-open: junk ⇒ a safe value, never a throw.

const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const _01 = (v, d) => _clamp(_n(v, d), 0, 1);

function mulberry32(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// a cheap value-noise in (u,v) — a seeded per-cell hash bilinearly blended, for the mottled wear variation (not perlin, but enough).
function _noise(u, v, seed) {
  const hash = (ix, iy) => { let h = (seed ^ Math.imul(ix + 1, 0x9e3779b1) ^ Math.imul(iy + 1, 0x85ebca6b)) >>> 0; h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; return ((h >>> 8) & 0xffff) / 0xffff; };
  const S = 6;                                     // cells across
  const x = u * S, y = v * S, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);   // smoothstep
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

// ── the colour RAMP: wear 0 = dark verdigris patina → ~0.55 warm copper → 1 = bright polished copper. Stops lerped in byte space. ──
const _STOPS = [
  [0.00, [0x34, 0x6b, 0x55]],   // deep verdigris (unworn, oxidised)
  [0.35, [0x6f, 0x7e, 0x55]],   // patina thinning, olive
  [0.60, [0xb0, 0x6e, 0x38]],   // copper showing through
  [0.85, [0xc8, 0x84, 0x44]],   // bright copper
  [1.00, [0xe6, 0xa8, 0x64]],   // polished / high-traffic sheen
];
export function copperRamp(w) {
  const t = _01(w, 0);
  let i = 0; while (i < _STOPS.length - 2 && t > _STOPS[i + 1][0]) i++;
  const [t0, c0] = _STOPS[i], [t1, c1] = _STOPS[i + 1];
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
  return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];   // rgb 0..255
}

// ── the WEAR FIELD over a play surface. u along ∈[0,1], v height ∈[0,1]. A raised-cosine band at `bandCenter` (ball height) wears
// most; falls off toward the edges; `age` lifts the whole field (match progress); a seeded mottle breaks up the band. 0..1. ──
export function wearField(u, v, opts = {}) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const center = _01(o.bandCenter, 0.42);      // ball-height band centre
  const width = _clamp(_n(o.bandWidth, 0.5), 0.01, 2);
  const age = _01(o.age, 0.5);                 // match progress baseline
  const mottle = _01(o.mottle, 0.3);
  const seed = (_n(o.seed, 7) >>> 0) || 1;
  const d = Math.abs(_01(v, 0.5) - center) / (width * 0.5);
  const band = d >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * d));   // raised cosine: 1 at centre → 0 at ±width/2
  const base = 0.12 + age * 0.55;              // age lifts the whole surface; even quiet zones wear a little over a match
  const w = base + band * (0.45 + age * 0.35) - mottle * 0.5 + mottle * _noise(_01(u, 0.5), _01(v, 0.5), seed);
  return _01(w, 0);
}

// ── matchWear(age): the whole-surface baseline wear from match progress (0 fresh → 1 end-game). Drives a wall's wear over time. ──
export function matchWear(age) { return _01(age, 0); }

// ── BAKE the play-surface wear to a reusable RGB byte texture (width×height). The renderer uploads this ONCE as a DataTexture. ──
// Returns { data:Uint8Array(w*h*3), width, height }. Row 0 = bottom (v=0). Fail-open: a bad size ⇒ a 1×1 patina pixel.
export function bakeWearTexture(width, height, opts = {}) {
  let w = Math.round(_n(width, 64)), h = Math.round(_n(height, 32));
  if (!(w >= 1) || !(h >= 1)) return { data: new Uint8Array(copperRamp(0).map((c) => c | 0)), width: 1, height: 1 };
  w = Math.min(512, w); h = Math.min(512, h);     // cap (a texture, not a mesh — but keep it bounded)
  const data = new Uint8Array(w * h * 3);
  for (let iy = 0; iy < h; iy++) {
    const v = h > 1 ? iy / (h - 1) : 0.5;
    for (let ix = 0; ix < w; ix++) {
      const u = w > 1 ? ix / (w - 1) : 0.5;
      const c = copperRamp(wearField(u, v, opts));
      const k = (iy * w + ix) * 3;
      data[k] = c[0] & 255; data[k + 1] = c[1] & 255; data[k + 2] = c[2] & 255;
    }
  }
  return { data, width: w, height: h };
}

// ── guarded self-test — `node engine/copperwear.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/copperwear.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const fin = (v) => typeof v === "number" && Number.isFinite(v);

  // RAMP: endpoints are patina (green-dominant) vs polished copper (red-dominant); monotone warming; in [0,255].
  const p0 = copperRamp(0), p1 = copperRamp(1);
  ok(p0[1] > p0[0] && p0[1] > p0[2], `ramp(0) is verdigris green (g ${p0[1]|0} dominant)`);
  ok(p1[0] > p1[2] && p1[0] > 180, `ramp(1) is bright copper (r ${p1[0]|0} dominant)`);
  ok(copperRamp(1)[0] > copperRamp(0)[0], "★ wear WARMS the colour: red rises patina→polished (reveals copper beneath)");
  ok([0, 0.25, 0.5, 0.75, 1].every((w) => copperRamp(w).every((c) => c >= 0 && c <= 255 && fin(c))), "ramp stays in [0,255] across the sweep");
  // monotone red channel (patina→copper is a one-way warming).
  let mono = true; let pr = -1; for (let w = 0; w <= 1.0001; w += 0.1) { const r = copperRamp(w)[0]; if (r < pr - 1e-6) mono = false; pr = r; }
  ok(mono, "ramp red channel is monotone non-decreasing (one-way wear)");

  // WEAR FIELD: the ball-height band is MORE worn than the top/bottom edges; age lifts the whole field; in [0,1]; deterministic.
  const mid = wearField(0.5, 0.42, { age: 0.5, mottle: 0 }), top = wearField(0.5, 1.0, { age: 0.5, mottle: 0 }), bot = wearField(0.5, 0.0, { age: 0.5, mottle: 0 });
  ok(mid > top && mid > bot, `★ the ball-height band wears MORE than the edges (mid ${mid.toFixed(2)} > top ${top.toFixed(2)}, bot ${bot.toFixed(2)})`);
  ok(wearField(0.5, 0.42, { age: 0.9 }) > wearField(0.5, 0.42, { age: 0.1 }), "★ a worn (late) match is MORE worn than a fresh one (age lifts wear)");
  { let inRange = true; for (let v = 0; v <= 1; v += 0.1) for (let u = 0; u <= 1; u += 0.25) { const x = wearField(u, v, { age: 0.5, mottle: 0.4, seed: 3 }); if (!(x >= 0 && x <= 1 && fin(x))) inRange = false; } ok(inRange, "wearField in [0,1] over the whole surface"); }
  ok(wearField(0.3, 0.6, { seed: 5 }) === wearField(0.3, 0.6, { seed: 5 }), "wearField deterministic");
  // ★ NULL CONTROL: mottle 0 => the field is smooth (same u gives the same value along v-constant); mottle adds seeded variation.
  ok(wearField(0.2, 0.42, { mottle: 0 }) === wearField(0.8, 0.42, { mottle: 0 }), "★ mottle 0 => no along-u variation (pure band)");
  // probe OFF the ball-height band (v=0.7, low age) where wear isn't saturated, so the mottle actually shows (the band centre clamps to 1).
  ok(wearField(0.2, 0.7, { mottle: 0.5, age: 0.3, seed: 1 }) !== wearField(0.8, 0.7, { mottle: 0.5, age: 0.3, seed: 1 }), "mottle > 0 => seeded along-u variation (off the saturated band)");

  // BAKE: a w×h texture of the right size, bytes in [0,255], the mid band brighter (worn) than the top edge; deterministic; bounded.
  const tex = bakeWearTexture(32, 24, { age: 0.6, mottle: 0.3, seed: 7 });
  ok(tex.width === 32 && tex.height === 24 && tex.data.length === 32 * 24 * 3, "bake: correct size + rgb byte length");
  ok(tex.data.every((b) => b >= 0 && b <= 255), "bake: all bytes in [0,255]");
  // mean red of the mid-band row vs the top row: worn band is warmer (more red).
  const rowRed = (iy) => { let s = 0; for (let ix = 0; ix < tex.width; ix++) s += tex.data[(iy * tex.width + ix) * 3]; return s / tex.width; };
  const midRow = Math.round(0.42 * (tex.height - 1));
  ok(rowRed(midRow) > rowRed(tex.height - 1), `★ baked: the worn ball-height row is warmer/coppery than the top edge (${rowRed(midRow).toFixed(0)} > ${rowRed(tex.height - 1).toFixed(0)})`);
  const tex2 = bakeWearTexture(32, 24, { age: 0.6, mottle: 0.3, seed: 7 });
  ok(tex.data.every((b, i) => b === tex2.data[i]), "bake: deterministic (same opts => identical bytes)");
  // bounded: a huge size is capped (not unbounded).
  const big = bakeWearTexture(100000, 100000, {}); ok(big.width <= 512 && big.height <= 512 && big.data.length <= 512 * 512 * 3, "bake: huge size capped (bounded)");

  // fail-open: junk never throws; a bad size => a safe 1×1 pixel.
  let threw = false; try { copperRamp(NaN); copperRamp("x"); wearField(NaN, NaN, null); wearField(0.5, 0.5, "x"); bakeWearTexture(0, -3); bakeWearTexture(NaN, NaN); matchWear(NaN); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: junk never throws");
  ok(bakeWearTexture(0, 0).width === 1 && bakeWearTexture(0, 0).data.length === 3, "fail-open: a zero size => a safe 1×1 patina pixel");

  if (fails) { console.log("copperwear.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("copperwear.mjs self-test PASSED — simulate copper-patina WEAR (a ball-height band wears the verdigris off to bright copper; age lifts the whole field; seeded mottle) + BAKE it to a reusable RGB texture: copperRamp patina→copper→polished (monotone warming, [0,255]), wearField band>edges + age-driven + [0,1] + mottle null-control, bakeWearTexture correct-size/deterministic/bounded; fail-open.");
}
