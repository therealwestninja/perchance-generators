// marble-arena/engine/probe.mjs — a PURE, headless DIAGNOSTIC harness for the sim. Observe a running sim tick-by-tick and it
// builds: an occupancy HEAT GRID (where marbles go), SPEED + ANGLE histograms, per-prop HIT + hit-angle counters, and three
// health classes the eye can't catch at 60fps — CLIP (a live marble embedded in a solid prop, classified by DWELL so a 1-tick
// graze isn't confused with real sticking), OUT-OF-BOUNDS (classified vs the sim's own containment backstop: tolerated overshoot
// vs a true escape), and STUCK (a live marble frozen-but-unsettled, with RECOVERY tracking → recovered vs an impossible position).
//
// No DOM, no imports, deterministic. The renderer (src/heatmap.mjs) draws probe.grid()/probe.report(); this file is node-proven.
// Usage:  const p = makeProbe(sim.arena, sim.cfg);  each frame → p.observe(sim.marbles, sim.step(dt), dt);  then p.report() / p.grid().

const distToSeg = (px, py, a, b) => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  let t = l2 > 1e-12 ? ((px - a.x) * dx + (py - a.y) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
};
const posKey = (x, y) => Math.round(x * 100) / 100 + "," + Math.round(y * 100) / 100;

export function makeProbe(arena, cfg, opts) {
  const o = opts || {};
  const R = (arena && arena.radius) || (cfg && cfg.radius) || 10;
  const N = (arena && arena.N) || (cfg && cfg.N) || 4;
  const lozenge = N === 2;
  const hw = lozenge ? R * ((cfg && cfg.lozengeWidthFrac) || 0.66) : R;
  const hh = lozenge ? R : R;
  const mr = (cfg && cfg.marbleRadius != null) ? cfg.marbleRadius : 0.42;
  const COLS = o.cols || 48, ROWS = o.rows || (lozenge ? 72 : 48);
  // the sim's own containment backstop radius (geometry-aware): the max wall-vertex distance × 1.12 (see sim.mjs).
  const vertR = arena && arena.edges ? Math.max(...arena.edges.flatMap((e) => [Math.hypot(e.a.x, e.a.y), Math.hypot(e.b.x, e.b.y)])) : R;
  const escapeR = o.escapeR || vertR * 1.12;
  const STUCK_MS = o.stuckMs || 1200, CLIP_MS = o.clipDwellMs || 60, STILL = o.stillEps || 0.18;

  // SOLID (reflecting) props only — matches sim.collideObstacles: bumper/post/target/slingshot/rail REFLECT; spinner/gate/
  // saucer/magnet are PASS-THROUGH (a marble inside them is normal, never a clip). A dropped target is skipped live (below).
  const SOLID_TYPES = new Set(["bumper", "post", "target", "slingshot", "rail"]);
  const solids = ((cfg && cfg.obstacles) || []).filter((p) => p && SOLID_TYPES.has(p.type || "bumper"));

  const grid = new Float64Array(COLS * ROWS);
  const stallGridArr = new Float64Array(COLS * ROWS);   // WHERE marbles loiter/stall (slow + unsettled) — the stall heat map
  const STALL_BANDS = 12; const stallBands = new Float64Array(STALL_BANDS);   // radial distribution of stalls (r/R → band)
  let stallTicks = 0, stallGridMax = 0, stallCenter = 0, stallMid = 0, stallRim = 0;
  let frames = 0, liveTicks = 0, gridMax = 0;
  const SPEED_BINS = 24, SPEED_MAX = 30; const speedHist = new Float64Array(SPEED_BINS);
  const ANGLE_BINS = 16; const angleHist = new Float64Array(ANGLE_BINS);
  let spSum = 0, spCount = 0, spPeak = 0; const spSamples = [];   // reservoir-free: keep all (bounded by caller)
  const hitTally = {}; const perProp = new Map();   // posKey → { x,y,type,count, angleHist:[8] }
  // per-marble running state
  const stillFor = new Map();   // id → consecutive still-unsettled ticks
  const clipDwell = new Map();  // id|propKey → consecutive ticks embedded
  const oobFor = new Map();     // id → ticks currently out of bounds
  const stuckState = new Map(); // id → { active, startTick }
  const health = { clipEvents: 0, clipMaxDwellMs: 0, clipByProp: {}, oobTolerated: 0, oobEscaped: 0, oobEscapeMaxR: 0, stuckEpisodes: 0, stuckRecovered: 0, stuckUnrecovered: 0 };

  const cellOf = (x, y) => {
    const cx = Math.floor(((x + hw) / (2 * hw)) * COLS), cy = Math.floor(((y + hh) / (2 * hh)) * ROWS);
    return (cx < 0 || cx >= COLS || cy < 0 || cy >= ROWS) ? -1 : cy * COLS + cx;
  };
  const insideBounds = (x, y) => lozenge ? (Math.abs(x) < hw && Math.abs(y) < hh)
    : (Math.hypot(x, y) < R * 1.02);   // N-gon: approximate by circumradius

  function observe(marbles, events, dtMs) {
    frames++;
    const dt = +dtMs || 16.7;
    for (const e of (events || [])) {
      if (!e || !e.type) continue;
      hitTally[e.type] = (hitTally[e.type] || 0) + 1;
      if (e.x != null && e.y != null && ["bumper", "slingshot", "spinner", "target", "post", "saucer", "magnet", "gate"].includes(e.type)) {
        const k = e.type + "@" + posKey(e.x, e.y);
        let rec = perProp.get(k); if (!rec) { rec = { x: e.x, y: e.y, type: e.type, count: 0 }; perProp.set(k, rec); }
        rec.count++;
      }
    }
    for (const m of (marbles || [])) {
      if (m.state !== 1) { stillFor.delete(m.id); oobFor.delete(m.id); continue; }  // only LIVE marbles
      liveTicks++;
      const c = cellOf(m.x, m.y); if (c >= 0) { grid[c] += 1; if (grid[c] > gridMax) gridMax = grid[c]; }
      const sp = Math.hypot(m.vx, m.vy); spSum += sp; spCount++; if (sp > spPeak) spPeak = sp; if (spSamples.length < 200000) spSamples.push(sp);
      speedHist[Math.min(SPEED_BINS - 1, Math.floor(sp / SPEED_MAX * SPEED_BINS))]++;
      if (sp > 0.05) { let a = Math.atan2(m.vy, m.vx); if (a < 0) a += Math.PI * 2; angleHist[Math.min(ANGLE_BINS - 1, Math.floor(a / (Math.PI * 2) * ANGLE_BINS))]++; }

      // ── CLIP: live center inside a solid prop body (dwell-classified) ──
      let embedded = null, embedKey = null;
      for (const p of solids) {
        if (p._dropped) continue;   // a dropped target is currently pass-through (sim skips it) → not a clip
        let pen;
        if (p.a && p.b) pen = (distToSeg(m.x, m.y, p.a, p.b) < mr * 0.6);
        else pen = (Math.hypot(m.x - p.x, m.y - p.y) < (p.r || 0) - mr * 0.5);
        if (pen) { embedded = p; embedKey = m.id + "|" + (p.a ? posKey((p.a.x + p.b.x) / 2, (p.a.y + p.b.y) / 2) : posKey(p.x, p.y)); break; }
      }
      if (embedded) {
        const dw = (clipDwell.get(embedKey) || 0) + dt; clipDwell.set(embedKey, dw);
        if (dw - dt < CLIP_MS && dw >= CLIP_MS) {   // crossed the dwell threshold → a REAL clip event
          health.clipEvents++; health.clipByProp[embedded.type] = (health.clipByProp[embedded.type] || 0) + 1;
        }
        if (dw > health.clipMaxDwellMs) health.clipMaxDwellMs = dw;
      } else { for (const k of [...clipDwell.keys()]) if (k.startsWith(m.id + "|")) clipDwell.delete(k); }

      // ── OUT OF BOUNDS: classify vs the backstop ──
      if (!insideBounds(m.x, m.y)) {
        const r = Math.hypot(m.x, m.y);
        if (r > escapeR) { health.oobEscaped++; if (r > health.oobEscapeMaxR) health.oobEscapeMaxR = r; }
        else health.oobTolerated++;   // beyond a wall but within the backstop's tolerance (it will pull it back)
      }

      // ── STUCK: frozen-but-unsettled, with recovery ──
      const nowStill = (sp < STILL && !m.settled);
      const sv = nowStill ? (stillFor.get(m.id) || 0) + dt : 0; stillFor.set(m.id, sv);
      let st = stuckState.get(m.id);
      if (sv >= STUCK_MS && (!st || !st.active)) { health.stuckEpisodes++; stuckState.set(m.id, { active: true, startTick: frames }); }
      else if (sv === 0 && st && st.active) { st.active = false; health.stuckRecovered++; }   // it moved again → recovered

      // ── STALL HEAT: WHERE marbles loiter (slow + unsettled) — the map the dome is supposed to prevent ──
      if (nowStill) {
        if (c >= 0) { stallGridArr[c] += 1; if (stallGridArr[c] > stallGridMax) stallGridMax = stallGridArr[c]; }
        stallTicks++;
        const rr = Math.hypot(m.x, m.y) / (R || 1);
        stallBands[Math.min(STALL_BANDS - 1, Math.floor(rr * STALL_BANDS))]++;
        if (rr < 0.33) stallCenter++; else if (rr > 0.72) stallRim++; else stallMid++;
      }
    }
    return this;
  }

  function grid_() {
    const cells = new Float64Array(COLS * ROWS);
    const mx = gridMax || 1; for (let i = 0; i < cells.length; i++) cells[i] = grid[i] / mx;
    return { cols: COLS, rows: ROWS, hw, hh, lozenge, max: gridMax, cells };
  }
  // the STALL heat map — normalized, same frame as grid(). Where marbles loiter slow+unsettled (what we want the field to prevent).
  function stallGrid_() {
    const cells = new Float64Array(COLS * ROWS);
    const mx = stallGridMax || 1; for (let i = 0; i < cells.length; i++) cells[i] = stallGridArr[i] / mx;
    // the top stall hotspots (cell center → world, with tick count), most-stalled first
    const hot = [];
    for (let cy = 0; cy < ROWS; cy++) for (let cx = 0; cx < COLS; cx++) { const v = stallGridArr[cy * COLS + cx]; if (v > 0) hot.push({ x: -hw + (cx + 0.5) / COLS * 2 * hw, y: -hh + (cy + 0.5) / ROWS * 2 * hh, ticks: v }); }
    hot.sort((a, b) => b.ticks - a.ticks);
    return { cols: COLS, rows: ROWS, hw, hh, lozenge, max: stallGridMax, cells, bands: [...stallBands], hotspots: hot.slice(0, 12) };
  }

  function pctl(p) { if (!spSamples.length) return 0; const s = spSamples.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

  function report() {
    // close out any still-active stuck episodes as unrecovered
    let unrec = 0; for (const st of stuckState.values()) if (st.active) unrec++;
    health.stuckUnrecovered = unrec;
    // center vs rim occupancy + unreachable cells
    let centerOcc = 0, rimOcc = 0, total = 0, centerCells = 0, centerSeen = 0;
    for (let cy = 0; cy < ROWS; cy++) for (let cx = 0; cx < COLS; cx++) {
      const x = -hw + (cx + 0.5) / COLS * 2 * hw, y = -hh + (cy + 0.5) / ROWS * 2 * hh;
      const v = grid[cy * COLS + cx]; total += v; const rr = Math.hypot(x, y);
      if (rr < 0.25 * R) { centerOcc += v; centerCells++; if (v > 0) centerSeen++; }
      if (rr > 0.80 * R) rimOcc += v;
    }
    const flags = [];
    if (health.clipEvents > 0) flags.push("CLIP: " + health.clipEvents + " real penetration events (dwell≥" + CLIP_MS + "ms), max dwell " + health.clipMaxDwellMs.toFixed(0) + "ms");
    if (health.oobEscaped > 0) flags.push("ESCAPE: " + health.oobEscaped + " ticks past the containment backstop (maxR=" + health.oobEscapeMaxR.toFixed(1) + " > " + escapeR.toFixed(1) + ")");
    if (health.stuckUnrecovered > 0) flags.push("STUCK: " + health.stuckUnrecovered + " marbles in an unrecovered frozen position");
    return {
      frames, liveTicks,
      speed: { mean: spCount ? spSum / spCount : 0, p50: pctl(0.5), p90: pctl(0.9), p99: pctl(0.99), max: spPeak, hist: [...speedHist], binMax: SPEED_MAX },
      angleHist: [...angleHist],
      hits: Object.assign({}, hitTally),
      props: [...perProp.values()].sort((a, b) => b.count - a.count),
      occupancy: { centerPct: total ? 100 * centerOcc / total : 0, rimPct: total ? 100 * rimOcc / total : 0, centerCellsSeen: centerSeen, centerCells },
      stall: { ticks: stallTicks, centerPct: stallTicks ? 100 * stallCenter / stallTicks : 0, midPct: stallTicks ? 100 * stallMid / stallTicks : 0, rimPct: stallTicks ? 100 * stallRim / stallTicks : 0, bands: [...stallBands], perLiveTick: liveTicks ? stallTicks / liveTicks : 0 },
      health: Object.assign({}, health),
      flags,
    };
  }

  return { observe, grid: grid_, stallGrid: stallGrid_, report, bounds: { hw, hh, lozenge, R, escapeR } };
}

// ── guarded self-test — `node engine/probe.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/probe.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const arena = { radius: 10, N: 2, edges: [{ a: { x: -6.6, y: -10 }, b: { x: 6.6, y: -10 } }, { a: { x: 6.6, y: -10 }, b: { x: 6.6, y: 10 } }, { a: { x: 6.6, y: 10 }, b: { x: -6.6, y: 10 } }, { a: { x: -6.6, y: 10 }, b: { x: -6.6, y: -10 } }] };
  const cfg = { radius: 10, N: 2, marbleRadius: 0.42, lozengeWidthFrac: 0.66, obstacles: [{ type: "bumper", x: 0, y: -3, r: 1 }, { type: "slingshot", a: { x: -3, y: -8 }, b: { x: -1, y: -7 } }] };

  // heat grid: a marble parked at a cell accumulates there; grid normalizes to 0..1 with a positive max
  { const p = makeProbe(arena, cfg); for (let i = 0; i < 50; i++) p.observe([{ id: 1, state: 1, x: 2, y: 2, vx: 0, vy: 0, settled: false }], [], 16.7);
    const g = p.grid(); ok(g.max === 50 && g.cells.some((v) => v > 0.99), "heat grid accumulates + normalizes to 1 at the peak"); }

  // speed + angle histograms + percentiles
  { const p = makeProbe(arena, cfg); for (let i = 0; i < 100; i++) p.observe([{ id: 1, state: 1, x: 0, y: 5, vx: 10, vy: 0, settled: false }], [], 16.7);
    const r = p.report(); ok(r.speed.max >= 9.9 && r.speed.p50 >= 9.9, "speed stats track a constant-10 marble");
    ok(r.angleHist[0] === 100, "angle histogram bins velocity direction (+X → bin 0)"); }

  // hit tally + per-prop counters from events
  { const p = makeProbe(arena, cfg);
    p.observe([], [{ type: "bumper", x: 0, y: -3, by: 0 }, { type: "bumper", x: 0, y: -3, by: 1 }, { type: "slingshot", x: -2, y: -7.5 }], 16.7);
    const r = p.report(); ok(r.hits.bumper === 2 && r.hits.slingshot === 1, "hit tally counts by type");
    ok(r.props[0].type === "bumper" && r.props[0].count === 2, "per-prop counter keys by position+type"); }

  // CLIP: a marble parked INSIDE the bumper for > CLIP_MS → one clip event (dwell-classified, not per-tick)
  { const p = makeProbe(arena, cfg, { clipDwellMs: 60 });
    for (let i = 0; i < 20; i++) p.observe([{ id: 9, state: 1, x: 0, y: -3, vx: 0, vy: 0, settled: false }], [], 16.7);  // dead center of the r=1 bumper
    const r = p.report(); ok(r.health.clipEvents === 1, "a sustained embed = ONE clip event (got " + r.health.clipEvents + ")");
    ok(r.health.clipByProp.bumper === 1 && r.health.clipMaxDwellMs > 60, "clip attributed to the bumper with dwell"); }
  // a 1-tick graze is NOT a clip event
  { const p = makeProbe(arena, cfg, { clipDwellMs: 60 });
    p.observe([{ id: 9, state: 1, x: 0, y: -3, vx: 0, vy: 0, settled: false }], [], 16.7);    // one tick inside
    p.observe([{ id: 9, state: 1, x: 5, y: 5, vx: 0, vy: 0, settled: false }], [], 16.7);     // moved away
    ok(p.report().health.clipEvents === 0, "a 1-tick graze is below the dwell threshold (no clip event)"); }
  // a PASS-THROUGH prop (spinner) is NEVER a clip, even parked inside it; and a DROPPED target is pass-through too
  { const pc = { radius: 10, N: 2, marbleRadius: 0.42, lozengeWidthFrac: 0.66, obstacles: [{ type: "spinner", x: 0, y: -3, r: 1 }, { type: "target", x: 2, y: -3, r: 0.6, drop: true, _dropped: true }] };
    const p = makeProbe(arena, pc, { clipDwellMs: 60 });
    for (let i = 0; i < 20; i++) p.observe([{ id: 1, state: 1, x: 0, y: -3, vx: 0, vy: 0, settled: false }, { id: 2, state: 1, x: 2, y: -3, vx: 0, vy: 0, settled: false }], [], 16.7);
    ok(p.report().health.clipEvents === 0, "pass-through spinner + dropped target are never clips"); }

  // OUT OF BOUNDS classification: tolerated (within backstop) vs escaped (beyond it)
  { const p = makeProbe(arena, cfg); const eR = p.bounds.escapeR;
    p.observe([{ id: 1, state: 1, x: 7.5, y: 0, vx: 0, vy: 0, settled: false }], [], 16.7);           // past the wall (6.6) but < escapeR
    p.observe([{ id: 2, state: 1, x: eR + 2, y: 0, vx: 0, vy: 0, settled: false }], [], 16.7);         // beyond the backstop → escape
    const r = p.report(); ok(r.health.oobTolerated === 1 && r.health.oobEscaped === 1, "oob split into tolerated vs escaped (" + r.health.oobTolerated + "/" + r.health.oobEscaped + ")"); }

  // STUCK + recovery: frozen ≥ STUCK_MS → episode; then it moves → recovered
  { const p = makeProbe(arena, cfg, { stuckMs: 500 });
    for (let i = 0; i < 40; i++) p.observe([{ id: 5, state: 1, x: 3, y: 3, vx: 0, vy: 0, settled: false }], [], 16.7);  // frozen ~668ms
    let r = p.report(); ok(r.health.stuckEpisodes === 1 && r.health.stuckUnrecovered === 1, "a long freeze = 1 stuck episode, unrecovered while it lasts");
    p.observe([{ id: 5, state: 1, x: 3, y: 3, vx: 5, vy: 0, settled: false }], [], 16.7);   // it moves → recovery
    r = p.report(); ok(r.health.stuckRecovered === 1 && r.health.stuckUnrecovered === 0, "a stuck marble that moves again is counted RECOVERED"); }

  // occupancy: center vs rim
  { const p = makeProbe(arena, cfg); for (let i = 0; i < 10; i++) p.observe([{ id: 1, state: 1, x: 0, y: 0, vx: 0, vy: 0, settled: false }], [], 16.7);
    const r = p.report(); ok(r.occupancy.centerPct === 100, "a marble sitting at origin is 100% center occupancy"); }

  // STALL heat: a slow+unsettled marble accumulates a stall map at its cell + the right radial band; a moving or settled one does NOT
  { const p = makeProbe(arena, cfg);
    for (let i = 0; i < 20; i++) p.observe([{ id: 1, state: 1, x: 0, y: 0, vx: 0, vy: 0, settled: false }], [], 16.7);   // stalled at center
    const sg = p.stallGrid(), r = p.report();
    ok(sg.max === 20 && sg.cells.some((v) => v > 0.99), "stall grid accumulates where a marble loiters");
    ok(r.stall.ticks === 20 && r.stall.centerPct === 100, "stall is classified at the CENTER for a center loiter");
    ok(sg.hotspots.length > 0 && Math.hypot(sg.hotspots[0].x, sg.hotspots[0].y) < 1, "top stall hotspot is at the loiter location"); }
  { const p = makeProbe(arena, cfg);
    for (let i = 0; i < 20; i++) p.observe([{ id: 1, state: 1, x: 0, y: 0, vx: 9, vy: 0, settled: false }], [], 16.7);   // fast → no stall
    ok(p.report().stall.ticks === 0 && p.stallGrid().max === 0, "a fast marble never registers as a stall");
    const p2 = makeProbe(arena, cfg);
    for (let i = 0; i < 20; i++) p2.observe([{ id: 1, state: 1, x: 0, y: 0, vx: 0, vy: 0, settled: true }], [], 16.7);   // settled → not a stall
    ok(p2.report().stall.ticks === 0, "a SETTLED (parked, re-flickable) marble is not a stall"); }

  // fail-open: junk args never throw
  { let threw = false; try { const p = makeProbe(null, null); p.observe(null, null); p.observe([{ id: 1, state: 1, x: NaN, y: 0, vx: 0, vy: 0 }], [{}], 0); p.report(); p.grid(); } catch (_e) { threw = true; } ok(!threw, "junk-safe: null arena/cfg/marbles/events never throw"); }

  if (fails) { console.log("probe.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("probe.mjs self-test PASSED — heat grid + speed/angle histograms + per-prop hit counters + dwell-classified CLIP + backstop-classified OOB + STUCK-with-recovery, fail-open.");
}
