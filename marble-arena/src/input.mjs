// marble-arena/src/input.mjs — the flick gesture (SPEC §3): slingshot pull-back. Pointer-down picks the player's nearest
// flickable marble; drag back to aim + set power (clamped); release fires impulse in the direction FROM the drag toward the
// marble (opposite the pull). While dragging, a predicted trajectory (friction+dome, collision-free) feeds the aim arc.
//
// Pure of THREE: it takes screenToSim() + getFlickable() callbacks from the client and emits onAim(path|null) / onFlick(id,ix,iy).

export function makeInput(opts) {
  const o = opts || {};
  const el = o.el, cfg = o.cfg;
  const screenToSim = o.screenToSim, getFlickable = o.getFlickable;
  const onAim = o.onAim || (() => {}), onFlick = o.onFlick || (() => {});
  const powerScale = o.powerScale == null ? 3.2 : o.powerScale;    // sim-units of pull → impulse magnitude
  // goalie paddle (single-pointer): grab the paddle if the touch starts near it (you then can't flick until you release)
  const paddleEnabled = !!o.paddleEnabled;
  const getPaddleSeg = o.getPaddleSeg, worldToPaddle = o.worldToPaddle;
  const onPaddleTarget = o.onPaddleTarget || (() => {}), onPaddleRelease = o.onPaddleRelease || (() => {});
  const grabRadius = o.grabRadius == null ? 1.6 : o.grabRadius;
  const chargeFull = cfg.chargeFullMs || 600, chargeBonus = cfg.chargeBonusPower || 0;   // Penguin Wars charge-up throw
  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  let drag = null;                                                 // {mode:'flick'|'paddle', id, mx, my, downSim, downAt}

  function nearPaddle(sim) {
    if (!paddleEnabled || !getPaddleSeg || !sim) return false;
    const s = getPaddleSeg(); if (!s) return false;
    const dx = s.bx - s.ax, dy = s.by - s.ay; const L2 = dx * dx + dy * dy || 1e-9;
    let t = ((sim.x - s.ax) * dx + (sim.y - s.ay) * dy) / L2; t = t < 0 ? 0 : t > 1 ? 1 : t;
    const cx = s.ax + dx * t, cy = s.ay + dy * t;
    return Math.hypot(sim.x - cx, sim.y - cy) <= (grabRadius + (s.hl || 0) * 0.0);
  }

  function clientToNdc(cx, cy) { const r = el.getBoundingClientRect(); return { x: ((cx - r.left) / r.width) * 2 - 1, y: -(((cy - r.top) / r.height) * 2 - 1) }; }

  // predict where the marble goes for impulse (ix,iy) — collision-free ballistic with the sim's friction + dome nudge
  function predict(x, y, ix, iy) {
    const path = []; let vx = ix, vy = iy; const h = 1 / 60;
    for (let i = 0; i < 70; i++) {
      const r = Math.hypot(x, y) || 1e-6; const a = cfg.k_dome * Math.min(1, r / cfg.radius);
      vx += (x / r) * a * h; vy += (y / r) * a * h;
      const fr = Math.max(0, 1 - cfg.k_friction * h); vx *= fr; vy *= fr;
      x += vx * h; y += vy * h;
      if (i % 5 === 0) path.push({ x, y });
      if (Math.hypot(vx, vy) < 1.5) break;
    }
    return path.slice(0, 14);
  }

  function pickMarble(sim) {
    const list = getFlickable() || [];
    if (!list.length) return null;
    if (!sim) return list[0];
    let best = list[0], bd = Infinity;
    for (const m of list) { const d = Math.hypot(m.x - sim.x, m.y - sim.y); if (d < bd) { bd = d; best = m; } }
    return best;
  }

  function down(cx, cy) {
    const ndc = clientToNdc(cx, cy); const sim = screenToSim ? screenToSim(ndc.x, ndc.y) : null;
    // paddle takes priority: if the touch starts on/near your goalie, you're moving it (not flicking) this gesture
    if (nearPaddle(sim)) { drag = { mode: "paddle" }; if (worldToPaddle) onPaddleTarget(worldToPaddle(sim.x, sim.y)); return; }
    const m = pickMarble(sim); if (!m) return;
    drag = { mode: "flick", id: m.id, mx: m.x, my: m.y, downSim: sim || { x: m.x, y: m.y }, downAt: nowMs() };
  }
  function move(cx, cy) {
    if (!drag) return;
    const ndc = clientToNdc(cx, cy); const sim = screenToSim ? screenToSim(ndc.x, ndc.y) : null; if (!sim) return;
    if (drag.mode === "paddle") { if (worldToPaddle) onPaddleTarget(worldToPaddle(sim.x, sim.y)); return; }
    // pull vector = down → current; impulse fires opposite (slingshot)
    let ix = (drag.downSim.x - sim.x) * powerScale, iy = (drag.downSim.y - sim.y) * powerScale;
    const mag = Math.hypot(ix, iy); if (mag > cfg.maxFlickPower) { const s = cfg.maxFlickPower / mag; ix *= s; iy *= s; }
    drag.ix = ix; drag.iy = iy;
    onAim(mag < 0.4 ? null : predict(drag.mx, drag.my, ix, iy));
  }
  function up() {
    if (!drag) return; const d = drag; drag = null;
    if (d.mode === "paddle") { onPaddleRelease(); return; }
    onAim(null);
    if (d.ix == null) return; const mag = Math.hypot(d.ix, d.iy);
    if (mag < 0.6) return;   // released at (near) the marble = CANCEL / juke — no throw (the aim arc already telegraphed the fake)
    // charge-up: holding before release adds EXTRA power along the aim, letting a charged shot exceed maxFlickPower (stun-capable)
    const chargeFrac = Math.min(1, (nowMs() - (d.downAt || nowMs())) / chargeFull);
    const scale = (mag + chargeFrac * chargeBonus) / mag;
    onFlick(d.id, d.ix * scale, d.iy * scale);
  }

  const onDown = (e) => { const t = e.touches ? e.touches[0] : e; down(t.clientX, t.clientY); e.preventDefault && e.preventDefault(); };
  const onMove = (e) => { const t = e.touches ? e.touches[0] : e; if (t) move(t.clientX, t.clientY); };
  const onUp = (e) => { up(); };

  function attach() {
    el.addEventListener("pointerdown", onDown); el.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp); window.addEventListener("pointercancel", onUp);
  }
  function detach() { el.removeEventListener("pointerdown", onDown); el.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", onUp); window.removeEventListener("pointercancel", onUp); }
  return { attach, detach, _test: { predict, pickMarble } };
}
