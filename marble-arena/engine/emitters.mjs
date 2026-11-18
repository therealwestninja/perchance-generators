// marble-arena/engine/emitters.mjs — persistent DECORATIVE particle emitters for the table (fountains / sparks / smoke / jets).
// Pure, no THREE/DOM/RNG-global, node-testable. src/render.mjs is the consumer (build-perchance.mjs auto-bundles it).
//
// Rotate-45: the sim snapshot stays untouched — emitters are RENDER-ONLY eye-candy, never gameplay state. But "visual" must
// not mean "noisy": a given cfg must render the SAME every time (net-sync, replays, byte-identical shakedown), so the particle
// motion is DETERMINISTIC — a mulberry32 seeded per-emitter (opts.seed + index), no Math.random. The renderer owns the world:
// particles live in the emitter's LOCAL frame (emitter at origin, UP = +Y) and render adds the emitter world position + floor
// height. resolveEmitters deep-merges + clamps a partial cfg.emitters array over DEFAULT_EMITTER and FAILS OPEN on junk; a junk
// emitter no-ops (defaults in, zero NaN out) rather than throwing.
//
// Frame: x,y = sim-plane position (render maps sim x→local X, sim y→local Z); up = 3D +Y. A particle launches in a cone of
// half-angle `spread` about +Y; the whole cone is LEANED by `tilt` from vertical toward azimuth `aim` (rad) in the X/Z plane;
// `gravity` accelerates it -Y. Position is analytic in the particle's age (p = v0·t + ½·(-g)·t²·ŷ) so it's exactly reproducible.

const TAU = Math.PI * 2;

// deterministic PRNG — mulberry32 (same family used across the game's seeded systems; copied from engine/procgen.mjs).
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The baseline emitter: every field the renderer reads, at a sane fountain default.
export const DEFAULT_EMITTER = { kind: "fountain", x: 0, y: 0, rate: 40, speed: 6, spread: 0.5, tilt: 0, aim: 0, life: 1.2, size: 0.18, color: 0x4fc3f7, gravity: 9 };

const KINDS = ["fountain", "spark", "smoke", "jet"];

// Clamp a single numeric OVERRIDE field: NaN / non-number falls back to the default; else clamp to [lo,hi]. Defaults are valid.
function clampNum(v, def, lo, hi) {
  if (typeof v !== "number" || !Number.isFinite(v)) return def;
  return v < lo ? lo : (v > hi ? hi : v);
}

// A finite passthrough (no range) field: accept any finite number, else the default. (aim: angle, wraps naturally downstream.)
function finiteOr(v, def) { return (typeof v === "number" && Number.isFinite(v)) ? v : def; }

// Deep-merge ONE raw emitter entry over DEFAULT_EMITTER, clamp every field to a sane range, fail OPEN to the default on junk,
// and return a NEW plain object (never mutates the input). A non-object entry → a pure default (with its index id).
function clampEmitter(raw, index) {
  const o = (raw && typeof raw === "object") ? raw : {};
  const d = DEFAULT_EMITTER;
  const kind = (typeof o.kind === "string" && KINDS.indexOf(o.kind) >= 0) ? o.kind : d.kind;
  const id = (typeof o.id === "string") ? o.id : String(index);
  return {
    id,
    kind,
    x: finiteOr(o.x, d.x),
    y: finiteOr(o.y, d.y),
    rate: clampNum(o.rate, d.rate, 0, 200),
    speed: clampNum(o.speed, d.speed, 0, 30),
    spread: clampNum(o.spread, d.spread, 0, Math.PI),
    tilt: clampNum(o.tilt, d.tilt, -Math.PI / 2, Math.PI / 2),
    aim: finiteOr(o.aim, d.aim),
    life: clampNum(o.life, d.life, 0.1, 6),
    size: clampNum(o.size, d.size, 0.02, 1.5),
    color: finiteOr(o.color, d.color),
    gravity: clampNum(o.gravity, d.gravity, -5, 40),   // negative = ANTI-gravity (particles RISE) — the smoke preset is -1; floor matches the editor slider (-5)
  };
}

// Resolve cfg.emitters (undefined / null / non-array / junk → []) into a clamped array of emitter specs. Never mutates cfg.
export function resolveEmitters(cfg) {
  const arr = (cfg && typeof cfg === "object" && Array.isArray(cfg.emitters)) ? cfg.emitters : null;
  if (!arr) return [];
  return arr.map((e, i) => clampEmitter(e, i));
}

// Rodrigues-rotate direction d by `tilt` about the axis k=(sin aim, 0, -cos aim) — this is the up(+Y)→leaned-up rotation, so
// the WHOLE cone leans toward azimuth `aim` in the X/Z plane. tilt=0 → identity (cone points straight up).
function leanDir(dx, dy, dz, tilt, aim) {
  if (!tilt) return { x: dx, y: dy, z: dz };
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const kx = Math.sin(aim), ky = 0, kz = -Math.cos(aim);     // unit rotation axis (up × aimHoriz)
  const dot = kx * dx + ky * dy + kz * dz;                   // k·d
  const cx = ky * dz - kz * dy, cy = kz * dx - kx * dz, cz = kx * dy - ky * dx;   // k×d
  return {
    x: dx * ct + cx * st + kx * dot * (1 - ct),
    y: dy * ct + cy * st + ky * dot * (1 - ct),
    z: dz * ct + cz * st + kz * dot * (1 - ct),
  };
}

// Build a DETERMINISTIC simulator for a set of emitters. opts.seed (int, default 1). Returns { step(dtMs), reset() }.
// step advances every emitter and returns one draw record per emitter; reset re-seeds + clears (reproducible from frame 0).
export function makeEmitterSim(emitters, opts) {
  const seed = (opts && Number.isFinite(opts.seed)) ? (opts.seed | 0) : 1;
  const src = Array.isArray(emitters) ? emitters : [];
  // each emitter gets its own clamped spec + its own rng stream (seed + index) + a fractional spawn accumulator + live particles.
  const mk = () => src.map((e, i) => {
    const spec = clampEmitter(e, i);
    return { spec, rng: mulberry32((seed + i) | 0), acc: 0, parts: [] };
  });
  let states = mk();

  // spawn one particle in the emitter's local frame: a cone dir about +Y, leaned by tilt→aim, scaled by speed. All-finite.
  const spawn = (st) => {
    const s = st.spec;
    const u1 = st.rng(), u2 = st.rng();                      // fixed consumption order → determinism
    const phi = u1 * TAU;
    const cosMax = Math.cos(s.spread);                       // uniform on the cone cap: cosθ ∈ [cos(spread), 1]
    const cosT = 1 - u2 * (1 - cosMax);
    const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
    const d = leanDir(sinT * Math.cos(phi), cosT, sinT * Math.sin(phi), s.tilt, s.aim);
    let vx = d.x * s.speed, vy = d.y * s.speed, vz = d.z * s.speed;
    if (!Number.isFinite(vx)) vx = 0;
    if (!Number.isFinite(vy)) vy = 0;
    if (!Number.isFinite(vz)) vz = 0;
    return { age: 0, vx, vy, vz };
  };

  const step = (dtMs) => {
    const dt = (typeof dtMs === "number" && Number.isFinite(dtMs) && dtMs > 0) ? dtMs / 1000 : 0;
    const out = [];
    for (const st of states) {
      const s = st.spec, g = s.gravity, life = s.life;
      // age existing particles, cull the retired (keep order → stable, byte-identical arrays)
      const alive = [];
      for (const p of st.parts) { p.age += dt; if (p.age < life) alive.push(p); }
      // spawn at `rate`/sec via the fractional accumulator (so rate<1 still emits over time); cap per-step as a safety rail.
      st.acc += s.rate * dt;
      let guard = 0;
      while (st.acc >= 1 && guard++ < 100000) { st.acc -= 1; alive.push(spawn(st)); }
      st.parts = alive;

      const count = alive.length;
      const positions = new Float32Array(count * 3);
      const alphas = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const p = alive[i], t = p.age;
        let x = p.vx * t, y = p.vy * t - 0.5 * g * t * t, z = p.vz * t;
        if (!Number.isFinite(x)) x = 0;
        if (!Number.isFinite(y)) y = 0;
        if (!Number.isFinite(z)) z = 0;
        positions[i * 3] = x; positions[i * 3 + 1] = y; positions[i * 3 + 2] = z;
        let a = 1 - t / life;
        alphas[i] = a < 0 ? 0 : (a > 1 ? 1 : a);
      }
      out.push({ id: s.id, color: s.color, size: s.size, count, positions, alphas });
    }
    return out;
  };

  const reset = () => { states = mk(); };

  return { step, reset };
}

// ── guarded self-test — `node engine/emitters.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/emitters.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const allFinite = (arr) => { for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) return false; return true; };

  // resolveEmitters fail-open on junk → []
  ok(deepEq(resolveEmitters(undefined), []), "resolveEmitters(undefined) deep-equals []");
  ok(deepEq(resolveEmitters(null), []), "resolveEmitters(null) → []");
  ok(deepEq(resolveEmitters({ emitters: "junk" }), []), "resolveEmitters(non-array emitters) → []");
  ok(deepEq(resolveEmitters({}), []), "resolveEmitters(no emitters key) → []");

  // one emitter: clamp extreme rate/speed, keep a valid kind, default the rest, string id
  const r = resolveEmitters({ emitters: [{ kind: "jet", rate: 1e9, speed: -5 }] });
  ok(r.length === 1, "one-emitter cfg → length 1");
  ok(r[0].rate <= 200, "rate clamped ≤ 200 (was 1e9) → " + r[0].rate);
  ok(r[0].speed >= 0, "speed clamped ≥ 0 (was -5) → " + r[0].speed);
  ok(r[0].kind === "jet", "valid kind 'jet' kept");
  ok(r[0].life === DEFAULT_EMITTER.life && r[0].size === DEFAULT_EMITTER.size && r[0].color === DEFAULT_EMITTER.color, "unset fields defaulted");
  ok(typeof r[0].id === "string", "id is a string (index-derived)");

  // bad kind falls back to fountain; aim passthrough-finite
  const r2 = resolveEmitters({ emitters: [{ kind: "sparkle", aim: 123.5 }] });
  ok(r2[0].kind === "fountain", "unknown kind → 'fountain'");
  ok(r2[0].aim === 123.5, "finite aim passes through");

  // never mutates cfg
  const cfg = { emitters: [{ kind: "smoke", rate: 10 }] };
  const snap = JSON.stringify(cfg);
  resolveEmitters(cfg);
  ok(JSON.stringify(cfg) === snap, "resolveEmitters never mutates cfg");

  // a default emitter stepped ~60×16ms grows count toward ~rate*life, all values finite, alpha in [0,1]
  const simA = makeEmitterSim(resolveEmitters({ emitters: [{}] }), { seed: 7 });
  let frames = null;
  for (let i = 0; i < 200; i++) frames = simA.step(16);
  const f = frames[0];
  const steady = DEFAULT_EMITTER.rate * DEFAULT_EMITTER.life;   // ≈ 48
  ok(f.count > steady * 0.6 && f.count < steady * 1.4, "count → ~rate*life (" + f.count + " vs ~" + steady + ")");
  ok(allFinite(f.positions) && allFinite(f.alphas), "all positions/alphas finite");
  ok(f.positions.length === f.count * 3 && f.alphas.length === f.count, "array lengths match count");
  let alphaOk = true; for (let i = 0; i < f.alphas.length; i++) if (f.alphas[i] < 0 || f.alphas[i] > 1) alphaOk = false;
  ok(alphaOk, "every alpha in [0,1]");

  // DETERMINISM: two sims, same seed + same step sequence → byte-identical positions Float32Array
  const e = resolveEmitters({ emitters: [{ kind: "spark", spread: 0.8, tilt: 0.3, aim: 1.2 }] });
  const s1 = makeEmitterSim(e, { seed: 42 }), s2 = makeEmitterSim(e, { seed: 42 });
  let last1 = null, last2 = null;
  for (let i = 0; i < 80; i++) { last1 = s1.step(16); last2 = s2.step(16); }
  ok(deepEq(Array.from(last1[0].positions), Array.from(last2[0].positions)), "same seed + steps → byte-identical positions");
  ok(deepEq(Array.from(last1[0].alphas), Array.from(last2[0].alphas)), "same seed + steps → byte-identical alphas");
  // reset() reproduces frame-0 determinism
  s1.reset();
  let re = null; for (let i = 0; i < 80; i++) re = s1.step(16);
  ok(deepEq(Array.from(re[0].positions), Array.from(last1[0].positions)), "reset() → reproducible from frame 0");

  // GRAVITY: a high-gravity emitter's particles sit lower than a zero-gravity control (the -Y pull; a null-control, not golden-only)
  const meanY = (sim) => { let fr = null; for (let i = 0; i < 160; i++) fr = sim.step(16); const p = fr[0].positions; let sum = 0; for (let i = 0; i < fr[0].count; i++) sum += p[i * 3 + 1]; return fr[0].count ? sum / fr[0].count : 0; };
  const hi = makeEmitterSim(resolveEmitters({ emitters: [{ gravity: 40, speed: 4, spread: 0.3 }] }), { seed: 3 });
  const lo = makeEmitterSim(resolveEmitters({ emitters: [{ gravity: 0, speed: 4, spread: 0.3 }] }), { seed: 3 });
  ok(meanY(hi) < meanY(lo), "high-gravity mean Y is lower than the zero-gravity control (gravity pulls -Y)");

  // REGRESSION (factory-debug): NEGATIVE gravity (anti-gravity) must be HONORED, not silently zeroed. The editor's gravity slider
  // goes to -5 and the SMOKE preset is -1 (smoke should RISE); the old [0,40] clamp forced all of it to 0 — a preview-vs-real lie.
  const rg = resolveEmitters({ emitters: [{ gravity: -1 }, { gravity: -10 }] });
  ok(rg[0].gravity === -1, "negative gravity -1 is HONORED (smoke rises; was silently zeroed by the old [0,40] clamp)");
  ok(rg[1].gravity === -5, "gravity below the -5 floor clamps to -5 (matches the editor slider min)");
  // causal null-control: a RISING emitter (negative gravity) ends HIGHER than a zero-gravity one (the fix actually reaches the sim)
  const rise = makeEmitterSim(resolveEmitters({ emitters: [{ gravity: -4, speed: 4, spread: 0.3 }] }), { seed: 3 });
  ok(meanY(rise) > meanY(makeEmitterSim(resolveEmitters({ emitters: [{ gravity: 0, speed: 4, spread: 0.3 }] }), { seed: 3 })), "anti-gravity emitter's mean Y is HIGHER than the zero-gravity control (it rises)");

  // FAIL-OPEN: a sim from junk never throws on step and emits no NaN
  let threw = false, nanSeen = false;
  try {
    const junk = makeEmitterSim([{ kind: "nope", rate: NaN }, "garbage", null, { speed: Infinity, spread: NaN, tilt: NaN }], { seed: 5 });
    for (let i = 0; i < 50; i++) { const fr = junk.step(16); for (const rec of fr) { if (!allFinite(rec.positions) || !allFinite(rec.alphas)) nanSeen = true; } }
    junk.step(NaN); junk.step(-1); junk.step(undefined);     // junk dt too
  } catch (_e) { threw = true; }
  ok(!threw, "junk sim never throws on step");
  ok(!nanSeen, "junk sim emits no NaN into positions/alphas");

  if (fails) { console.log("emitters.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("emitters.mjs self-test PASSED — resolveEmitters clamps+fails-open, deterministic seeded sim (byte-identical), gravity pulls -Y, junk no-ops NaN-free.");
}
