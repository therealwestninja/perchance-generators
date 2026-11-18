// marble-arena/engine/skindamage.mjs — progressive BATTLE DAMAGE + an EXPLOSION over a scutoid-tissue skin (engine/scutoidskin.mjs).
// It owns a LIVE position buffer (a copy of the tissue soup) and deforms it PER CELL, using the tissue's per-cell addressable runs
// (vStart/vCount) so each operation is O(cell), not O(mesh). Two visual states, both asset-free and cheap:
//   • DAMAGE  — raise a per-cell `level` ∈ [0,1] near an impact (u,v): the cell's vertices lerp toward their own centroid, so the
//     cell CAVES/CRUSHES (a dent) and, at level 1, collapses to a point (a clean hole / missing piece). Progressive: hits accumulate.
//   • EXPLODE — give every live cell a seeded outward velocity + gravity + a shrink-fade; `step(dtMs)` advects the debris. One-shot.
// The static damaged state costs NOTHING per frame (cells are rewritten only when their level CHANGES); only an active explosion
// rewrites moving cells each frame — and a goalie/flipper has few cells, so even that is tiny. PURE: no DOM, no THREE, no Date, no
// Math.random (mulberry32). Deterministic. Fail-open: junk => a safe no-op controller, never throws.
//
// FROZEN CONTRACT:
//   makeSkinDamage(tissue, opts?) -> {
//     positions,                              // Float32Array — the LIVE buffer the renderer uploads (starts == tissue.positions)
//     damageAt(u, v, radius, amount) -> n,    // raise damage on cells within `radius` of (u,v); returns # cells affected
//     destroyAt(u, v, radius) -> n,           // == damageAt(...,1): punch holes
//     explode(opts?) -> void,                 // begin the one-shot explosion (opts: speed, up, gravity, ms, spin)
//     step(dtMs) -> { exploding, dirty },     // advance; writes `positions`; dirty == the buffer changed this step
//     reset() -> void,                        // restore the intact skin
//     get exploding(),
//   }
//   tissue: { positions:number[], cells:[{ u, v, layer, vStart, vCount }] }  (a buildScutoidTissue result)

const _fin = (v) => typeof v === "number" && Number.isFinite(v);
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const NOOP = {
  positions: new Float32Array(0),
  damageAt: () => 0, destroyAt: () => 0, explode: () => {}, step: () => ({ exploding: false, dirty: false }), reset: () => {},
  get exploding() { return false; },
};

export function makeSkinDamage(tissue, opts = {}) {
  try {
    if (!tissue || !Array.isArray(tissue.positions) || !Array.isArray(tissue.cells) || tissue.positions.length < 9) return NOOP;
    const o = (opts && typeof opts === "object") ? opts : {};
    const seed = (_n(o.seed, 7) >>> 0) || 1;
    const rng = mulberry32(seed);
    const maxDent = _clamp(_n(o.maxDent, 1), 0, 1);           // how far a full-level cell shrinks toward its centroid (1 = full collapse)

    const base = new Float32Array(tissue.positions);           // the intact geometry (never mutated)
    const live = new Float32Array(tissue.positions);           // the render buffer (deformed in place)
    const srcCells = tissue.cells;

    // per-cell working state: centroid (from base), damage level, and explosion kinematics. Only cells with real geometry.
    const cells = [];
    for (const c of srcCells) {
      const vStart = c.vStart | 0, vCount = c.vCount | 0;
      if (vCount <= 0) { cells.push(null); continue; }         // keep index alignment with tissue.cells
      let cx = 0, cy = 0, cz = 0;
      for (let i = vStart; i < vStart + vCount; i++) { cx += base[i * 3]; cy += base[i * 3 + 1]; cz += base[i * 3 + 2]; }
      const inv = 1 / vCount; cx *= inv; cy *= inv; cz *= inv;
      cells.push({ u: _n(c.u, 0), v: _n(c.v, 0), vStart, vCount, cx, cy, cz, level: 0, ox: 0, oy: 0, oz: 0, vx: 0, vy: 0, vz: 0, scale: 1, gone: false });
    }

    // object centre (centroid of all cell centroids) — the explosion blasts cells radially away from it.
    let ocx = 0, ocy = 0, ocz = 0, nc = 0;
    for (const c of cells) { if (c) { ocx += c.cx; ocy += c.cy; ocz += c.cz; nc++; } }
    if (nc) { ocx /= nc; ocy /= nc; ocz /= nc; }

    let exploding = false, exT = 0, exMs = 900, grav = 26, spin = 0;

    // write ONE cell's run into `live` from its base verts, applying: shrink toward centroid (crush, factor s<1) + a translate offset.
    function writeCell(c) {
      const s = c.scale, ox = c.ox, oy = c.oy, oz = c.oz;
      for (let i = c.vStart; i < c.vStart + c.vCount; i++) {
        const bx = base[i * 3], by = base[i * 3 + 1], bz = base[i * 3 + 2];
        live[i * 3] = c.cx + (bx - c.cx) * s + ox;
        live[i * 3 + 1] = c.cy + (by - c.cy) * s + oy;
        live[i * 3 + 2] = c.cz + (bz - c.cz) * s + oz;
      }
    }
    // the shrink factor for a given damage level: level 0 -> 1 (intact), level 1 -> (1-maxDent) (collapsed at maxDent 1).
    const shrinkFor = (level) => 1 - level * maxDent;

    function damageAt(u, v, radius, amount) {
      const r = _pos(radius, 0.2), amt = _n(amount, 0.5);
      if (!(r > 0)) return 0;
      let n = 0;
      for (const c of cells) {
        if (!c || c.gone) continue;
        const d = Math.hypot(c.u - u, c.v - v);
        if (d > r) continue;
        const add = amt * (1 - d / r);                         // linear falloff from the impact point
        const nl = _clamp(c.level + add, 0, 1);
        if (nl === c.level) continue;
        c.level = nl; c.scale = shrinkFor(nl);
        if (c.level >= 0.999) { c.gone = true; c.scale = 0; }   // fully crushed == a hole
        writeCell(c); n++;
      }
      return n;
    }
    const _pos = (v2, d) => { const x = +v2; return (Number.isFinite(x) && x > 0) ? x : d; };

    function destroyAt(u, v, radius) { return damageAt(u, v, radius, 1); }

    function explode(eo = {}) {
      const e = (eo && typeof eo === "object") ? eo : {};
      const speed = _pos(e.speed, 9), up = _n(e.up, 5), gravity = _pos(e.gravity, 26), ms = _pos(e.ms, 900), sp = _n(e.spin, 0);
      exploding = true; exT = 0; exMs = ms; grav = gravity; spin = sp;
      for (const c of cells) {
        if (!c || c.gone) continue;
        let dx = c.cx - ocx, dy = c.cy - ocy, dz = c.cz - ocz;
        const dl = Math.hypot(dx, dy, dz) || 1e-6; dx /= dl; dy /= dl; dz /= dl;
        const j = 0.6 + 0.8 * rng();                           // per-cell speed jitter (seeded)
        c.vx = dx * speed * j + (rng() - 0.5) * speed * 0.3;
        c.vy = dy * speed * j + up * (0.5 + rng());            // a consistent upward kick so debris arcs
        c.vz = dz * speed * j + (rng() - 0.5) * speed * 0.3;
      }
    }

    function step(dtMs) {
      if (!exploding) return { exploding: false, dirty: false };
      const dt = _clamp(_n(dtMs, 16.7), 0, 100) / 1000;        // clamp a long frame so a tab-switch can't fling debris to infinity
      exT += dt * 1000;
      const frac = _clamp(exT / exMs, 0, 1);
      const fade = 1 - frac;                                   // debris shrinks away over the explosion lifetime
      for (const c of cells) {
        if (!c || c.gone) continue;
        c.ox += c.vx * dt; c.oy += c.vy * dt; c.oz += c.vz * dt;
        c.vy -= grav * dt;                                     // gravity
        c.scale = shrinkFor(c.level) * fade;                  // honor any prior crush, then fade to nothing
        writeCell(c);
      }
      if (frac >= 1) { for (const c of cells) { if (c && !c.gone) { c.gone = true; c.scale = 0; writeCell(c); } } exploding = false; }
      return { exploding, dirty: true };
    }

    function reset() {
      exploding = false; exT = 0;
      live.set(base);
      for (const c of cells) { if (c) { c.level = 0; c.scale = 1; c.ox = c.oy = c.oz = 0; c.vx = c.vy = c.vz = 0; c.gone = false; } }
    }

    return { positions: live, damageAt, destroyAt, explode, step, reset, get exploding() { return exploding; } };
  } catch (_e) {
    return NOOP;
  }
}

// ── guarded self-test — `node engine/skindamage.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/skindamage.mjs")) {
  const { buildScutoidTissue } = await import("./scutoidskin.mjs");
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  const flat = { at: (u, v) => ({ p: [u * 20, 0, v * 4], up: [0, 1, 0] }), uWraps: false };
  const tissue = buildScutoidTissue(flat, { seed: 7, nU: 24, nV: 6, inset: 0.1 });
  const nDrawn = tissue.cells.filter((c) => c.vCount > 0).length;

  // (1) starts intact: live buffer == tissue positions (at float32 precision — the live buffer is a Float32Array for the GPU).
  { const d = makeSkinDamage(tissue, { seed: 7 });
    ok(d.positions.length === tissue.positions.length && d.positions instanceof Float32Array, "live buffer matches tissue length + is a Float32Array");
    const ref = new Float32Array(tissue.positions);           // the same float32 truncation the controller applies
    let same = true; for (let i = 0; i < ref.length; i++) if (d.positions[i] !== ref[i]) same = false;
    ok(same, "intact: live buffer == base geometry (float32-exact)");
  }

  // (2) damageAt near a point CRUSHES nearby cells (shrinks their extent) and leaves far cells untouched; progressive (accumulates).
  { const d = makeSkinDamage(tissue, { seed: 7 });
    const extentOf = (cellIdx) => { const c = tissue.cells[cellIdx]; let mn = Infinity, mx = -Infinity; for (let i = c.vStart; i < c.vStart + c.vCount; i++) { const x = d.positions[i * 3]; if (x < mn) mn = x; if (x > mx) mx = x; } return mx - mn; };
    const near = tissue.cells.findIndex((c) => c.vCount > 0 && c.u < 0.2);
    const far = tissue.cells.findIndex((c) => c.vCount > 0 && c.u > 0.8);
    const e0 = extentOf(near), f0 = extentOf(far);
    const hit = d.damageAt(tissue.cells[near].u, tissue.cells[near].v, 0.12, 0.5);
    ok(hit > 0, `damageAt hits nearby cells (${hit})`);
    ok(extentOf(near) < e0 - 1e-6, `the struck cell CRUSHED (extent ${extentOf(near).toFixed(3)} < ${e0.toFixed(3)})`);
    ok(Math.abs(extentOf(far) - f0) < 1e-9, "a FAR cell is untouched (localized damage)");
    // ★ NULL CONTROL: a zero-amount hit changes nothing.
    const d2 = makeSkinDamage(tissue, { seed: 7 }); const before = d2.positions.slice();
    d2.damageAt(0.5, 0, 0.12, 0);
    let moved = 0; for (let i = 0; i < before.length; i++) if (before[i] !== d2.positions[i]) moved++;
    ok(moved === 0, "NULL CONTROL: amount 0 deforms nothing");
    // progressive: a second hit crushes further (toward a hole).
    const mid = extentOf(near); d.damageAt(tissue.cells[near].u, tissue.cells[near].v, 0.12, 0.6);
    ok(extentOf(near) < mid + 1e-9, "progressive: a second hit crushes further");
  }

  // (3) destroyAt => a hole: the cell collapses to ~zero extent (missing piece).
  { const d = makeSkinDamage(tissue, { seed: 7 });
    const idx = tissue.cells.findIndex((c) => c.vCount > 0);
    d.destroyAt(tissue.cells[idx].u, tissue.cells[idx].v, 0.08);
    const c = tissue.cells[idx]; let mn = Infinity, mx = -Infinity; for (let i = c.vStart; i < c.vStart + c.vCount; i++) { const x = d.positions[i * 3]; if (x < mn) mn = x; if (x > mx) mx = x; }
    ok(mx - mn < 1e-5, `destroyAt collapses the cell to a hole (extent ${(mx - mn).toExponential(1)})`);
  }

  // (4) explode: cells fly OUTWARD from the object centre over time, then vanish; deterministic; a long frame can't explode to Infinity.
  { const d = makeSkinDamage(tissue, { seed: 7 });
    const spread = (buf) => { let mn = Infinity, mx = -Infinity; for (let i = 0; i < buf.length; i += 3) { const x = buf[i]; if (x < mn) mn = x; if (x > mx) mx = x; } return mx - mn; };
    const s0 = spread(d.positions);
    d.explode({ speed: 10, up: 4 });
    let anyDirty = false; for (let f = 0; f < 10; f++) { const r = d.step(16.7); anyDirty = anyDirty || r.dirty; }
    ok(anyDirty && d.exploding, "explode: steps are dirty while the explosion runs");
    ok(spread(d.positions) > s0, `explode: debris spreads WIDER than the intact skin (${spread(d.positions).toFixed(1)} > ${s0.toFixed(1)})`);
    ok(d.positions.every(Number.isFinite), "explode: geometry stays finite");
    // run to completion: it ends (exploding false) and the debris has collapsed away.
    for (let f = 0; f < 120; f++) d.step(16.7);
    ok(!d.exploding, "explode: ends after its lifetime");
    // ★ a giant dt (tab-switch) is clamped — no NaN/Infinity.
    const d2 = makeSkinDamage(tissue, { seed: 7 }); d2.explode(); d2.step(1e9);
    ok(d2.positions.every(Number.isFinite), "explode: a huge dt is clamped (no Infinity)");
    // DETERMINISM: same seed => identical debris trajectory.
    const a = makeSkinDamage(tissue, { seed: 9 }); a.explode({ speed: 8 }); for (let f = 0; f < 5; f++) a.step(16.7);
    const b = makeSkinDamage(tissue, { seed: 9 }); b.explode({ speed: 8 }); for (let f = 0; f < 5; f++) b.step(16.7);
    let det = true; for (let i = 0; i < a.positions.length; i++) if (a.positions[i] !== b.positions[i]) det = false;
    ok(det, "explode: deterministic per seed");
  }

  // (5) reset restores the intact skin.
  { const d = makeSkinDamage(tissue, { seed: 7 }); const base = d.positions.slice();
    d.destroyAt(0.5, 0, 0.3); d.explode(); d.step(50); d.reset();
    let same = true; for (let i = 0; i < base.length; i++) if (Math.abs(d.positions[i] - base[i]) > 1e-9) same = false;
    ok(same, "reset: restores the intact geometry");
  }

  // (6) static damage is FREE per frame: step() with no explosion is a no-op (dirty false) and writes nothing.
  { const d = makeSkinDamage(tissue, { seed: 7 }); d.damageAt(0.5, 0, 0.2, 0.5); const after = d.positions.slice();
    const r = d.step(16.7);
    ok(r.dirty === false && r.exploding === false, "static damage: step is a no-op (dirty false) — zero per-frame cost");
    let moved = 0; for (let i = 0; i < after.length; i++) if (after[i] !== d.positions[i]) moved++;
    ok(moved === 0, "static damage: step writes nothing");
  }

  // (7) fail-open: junk tissue / opts => a safe no-op controller, never throws.
  { let threw = false;
    try { makeSkinDamage(null).step(16); makeSkinDamage({}).damageAt(0, 0, 1, 1); makeSkinDamage({ positions: [], cells: [] }).explode(); makeSkinDamage(tissue, null).destroyAt(0, 0, 1); } catch (_e) { threw = true; }
    ok(!threw, "fail-open: junk never throws");
    ok(makeSkinDamage(null).positions.length === 0, "fail-open: a no-op controller has an empty buffer");
  }

  if (fails) { console.log("skindamage.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log(`skindamage.mjs self-test PASSED — per-cell battle damage (crush->hole, localized + progressive, null-control proven) + a seeded explosion (radial debris + gravity + fade, finite under a huge dt, deterministic) over ${nDrawn} drawn cells; static damage is zero-cost per frame; reset restores; fail-open.`);
}
