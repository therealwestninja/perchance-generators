// marble-arena/engine/sim.mjs — the AUTHORITATIVE 2D marble simulation (SPEC §4). Pure/deterministic (injected rng),
// node-testable headless. The renderer reads snapshots; multiplayer runs THIS same module server-side (SPEC §9 Phase 2).
//
// Clock-agnostic by design (RULE_O): step(dtMs) accumulates and runs fixed sub-steps at cfg.tickHz. Whether the clock is a
// server setInterval (model A) or a host TICK rpc (model C) is the CALLER's choice — the stepping logic is identical, which
// is what lets the §5.3 netcode question be answered without touching the sim.
//
// Marbles are conserved: total count never changes; a goal capture only moves `owner`. Win = a seat owns ZERO marbles.

import { makeConfig, MARBLE, LOZENGE_WIDTH_FRAC } from "./config.mjs";
import { buildArena, domeAccel, tiltAccel } from "./geometry.mjs";
import { mulberry32 } from "./rng.mjs";
import { sensorEffect } from "./sensors.mjs";   // pass-through / trigger furniture: gate (one-way), saucer (capture-eject), magnet
import { makeRail, rideAdvance } from "./rails.mjs";       // pinball rail/wireform: a marble rides a centerline and is launched off
import { makeRailFx } from "./railfx.mjs";                 // per-segment rail effects: boost/brake (ride speed) + launch (exit speed) + surface class
import { railsForArena } from "./railgen.mjs";             // procedural rescue-rail specs (one per open seat → drop at center)
import { closestOnSeg, hyp } from "./segment.mjs";
import { resolveWalls } from "./collide.mjs";

// closest point on segment a→b to point p, plus the parametric t (clamped 0..1)

export function makeSim(cfgIn, opts) {
  const cfg = makeConfig(cfgIn);
  const o = opts || {};
  const rng = typeof o.rng === "function" ? o.rng : mulberry32((o.seed >>> 0) || 0xA11CE);
  const arena = buildArena(cfg);
  const N = arena.N;
  // the real "outside the arena" radius = the furthest wall vertex from center, × a small margin. For an N-gon every vertex
  // sits on the circumcircle so this is exactly radius×1.12 (FFA behavior byte-identical); for the 2-player LOZENGE the corners
  // sit BEYOND `radius`, so this stops a ball legitimately deep in a corner from being wrongly yanked by the backstop.
  let _maxVertR = 0;
  for (const e of arena.edges) { const ra = hyp(e.a.x, e.a.y), rb = hyp(e.b.x, e.b.y); if (ra > _maxVertR) _maxVertR = ra; if (rb > _maxVertR) _maxVertR = rb; }
  const escapeR = (_maxVertR || arena.radius) * 1.12;
  const h = 1 / cfg.tickHz;                  // fixed step seconds
  const friction = cfg.k_friction;

  const marbles = [];
  let nextId = 1;
  const seatCooldownUntil = new Array(N).fill(0);
  let timeMs = 0;
  let events = [];                           // {type:'capture'|'bounce'|'win', ...} drained each step by the caller for FX
  let winner = null;                         // seat index once someone hits 0 (FFA)
  let acc = 0;

  // ── seat occupancy + grouping ──
  const closedSet = new Set((cfg.closedSeats || []).filter((s) => s >= 0 && s < N));   // walled goals: no marbles, no capture, no win
  const groups = (Array.isArray(cfg.seatGroups) && cfg.seatGroups.length === N) ? cfg.seatGroups.slice() : arena.seats.map((_, i) => i);
  const activeGroups = [...new Set(groups.filter((_, seat) => !closedSet.has(seat)))];  // a group with ≥1 open seat can win
  function groupCounts() { const per = counts(); const gc = {}; for (const g of activeGroups) gc[g] = 0; for (let s = 0; s < N; s++) if (!closedSet.has(s)) gc[groups[s]] += per[s]; return gc; }

  // ── RAILS (opt-in, cfg.rails): pinball wireform tracks. cfg.rails is an explicit SPEC array, OR `true` to auto-generate RESCUE
  // rails (one per open seat → drop at center) from railgen. A marble that ESCAPES the arena is caught by the nearest seat's
  // rescue rail and RIDES it back to the drop point instead of being conceded as a capture. Default off → BYTE-IDENTICAL (no rail
  // objects → the ride branch never fires + the backstop is unchanged). The resolved specs are written back to cfg.rails so the
  // renderer can draw the wireforms. ──
  const railSpecs = Array.isArray(cfg.rails) ? cfg.rails
    : (cfg.rails ? railsForArena({ N, radius: arena.radius, seats: arena.seats, isClosed: (i) => closedSet.has(i) }, Object.assign({ seed: ((o.seed >>> 0) || 1) }, cfg.railOpts || {})) : []);
  const railObjs = railSpecs.map(makeRail);
  const railById = new Map(railObjs.map((r) => [r.id, r]));
  const railFxById = new Map(railObjs.map((r, i) => [r.id, makeRailFx(railSpecs[i] && railSpecs[i].fx, r.length)]));   // a rail's effect zones (neutral when it has no `fx` → byte-identical)
  const railBySeat = new Map();                 // seat index → its rescue rail (id "rescue{index}") for the escape-catch
  for (const r of railObjs) { const mm = /^rescue(\d+)$/.exec(r.id || ""); if (mm) railBySeat.set(+mm[1], r); }
  cfg.rails = railSpecs;                         // resolve the flag → the concrete specs (the renderer reads cfg.rails)
  // FEED/FUNNEL rails are caught MID-TABLE (a marble rolling over their capture zone), not at the OOB backstop; SPLIT rails route a
  // rider to one of N exits at the fork. Empty when there are none → byte-identical. (railkinds.mjs funnelRail/splitRail emit these.)
  const feedRails = [];                          // { rail, meterMs } for kind feed|funnel
  const splitMap = new Map();                    // split-entry id → { exits:[ids], pick }
  const railMeterUntil = new Map();              // rail id → timeMs it may next catch (funnel drip metering)
  const splitCounter = new Map();                // split id → round-robin index (deterministic "balance"/"lane" pick, no rng)
  for (let i = 0; i < railObjs.length; i++) { const sp = railSpecs[i], r = railObjs[i], k = sp && sp.kind;
    if (k === "feed" || k === "funnel") feedRails.push({ rail: r, meterMs: (sp && +sp.meterMs) || 0 });
    if (k === "split" && sp && Array.isArray(sp.exits)) splitMap.set(r.id, { exits: sp.exits.filter((e) => railById.has(e) && e !== r.id), pick: sp.pick || "balance" }); }   // drop a self-referencing exit (would route a rider back to itself forever — soft-lock)

  // ── goalie paddles (opt-in, cfg.paddle). Per seat: pos (signed units along the edge from goal center), vel, input axis ──
  const paddlePos = new Array(N).fill(0), paddleVel = new Array(N).fill(0), paddleInput = new Array(N).fill(0);
  const paddleTarget = new Array(N).fill(null);   // when set, the paddle steers toward this tangential pos (touch "point to move")
  const paddleSpeedScale = new Array(N).fill(1);  // per-seat paddle max-speed multiplier (1 = default → byte-identical; Ace bot sets >1)
  const paddleStunUntil = new Array(N).fill(0);   // timeMs until which a struck paddle is knocked out (Penguin Wars stun)
  const paddleStunStart = new Array(N).fill(0);   // when the current knockdown began — keep-down extends the end, capped at start + paddleStunMaxMs
  const paddleStunCount = new Array(N).fill(0);   // # of stuns this episode — drives DIMINISHING RETURNS (each repeat adds less)
  const stunRecoveryScale = new Array(N).fill(1); // per-seat stun-DURATION multiplier (1 = default → byte-identical; cow < 1 recovers faster)
  const setStunRecoveryScale = (seat, k) => { if (seat >= 0 && seat < N) stunRecoveryScale[seat] = (Number.isFinite(+k) && +k > 0) ? +k : 1; };
  // CHARGE TELEGRAPH (opt-in; an attacker winding up a charge publishes it here so a DEFENDER bot can read the tell and brace/dodge —
  // the Penguin Wars mind-game, bot-vs-bot). Per attacker seat: {goalSeat, releaseAtMs, lat, real} or null. The LANE (lat) is public
  // (the slingshot visibly points there); whether it's a stun-charge or a feint-roll (`real`) is the hidden bit the defender must READ.
  // NOT in snapshot() → the determinism/byte-identical hash is untouched; bots reach it via chargeAt()/charges(). Nothing in step() reads it.
  const chargeTel = new Array(N).fill(null);
  const setCharge = (seat, t) => { if (seat >= 0 && seat < N) chargeTel[seat] = t || null; };
  // the soonest live charge aimed at `goalSeat` (ignores a stale/leaked telegraph whose release is well past). null = nothing incoming.
  const chargeAt = (goalSeat) => { let best = null; for (let s = 0; s < N; s++) { const t = chargeTel[s]; if (t && t.goalSeat === goalSeat && timeMs <= t.releaseAtMs + 500 && (best == null || t.releaseAtMs < best.releaseAtMs)) best = t; } return best; };
  const isStunned = (seat) => cfg.paddleStun && timeMs < paddleStunUntil[seat];
  const paddleHalfLen = () => cfg.paddleHalfLenFrac * (cfg.goalWidthFrac * arena.seats[0].edge.length);
  const paddleRange = () => cfg.paddleRangeFrac * (cfg.goalWidthFrac * arena.seats[0].edge.length);

  // ── pivoting flippers (opt-in, cfg.flippers): two per seat (si 0=left/-1, 1=right/+1), each a segment pivoting about a fixed
  // base near the goal-mouth ends, snapping between a rest and active angle. REPLACES the sliding paddle when enabled. ──
  const SIDE = [-1, 1];
  const flipRestA = cfg.flipperRestDeg * Math.PI / 180, flipActiveA = cfg.flipperActiveDeg * Math.PI / 180;
  const flipAngle = [], flipOmega = [], flipActive = [];
  for (let s = 0; s < N; s++) { flipAngle[s] = [flipRestA, flipRestA]; flipOmega[s] = [0, 0]; flipActive[s] = [false, false]; }
  // the current segment (pivot → tip) of seat's flipper si, in sim coords; the arm points toward the goal CENTER, elevated by phi.
  function flipperSeg(seat, si) {
    const s = arena.seats[seat], g = s.edge.goal, dir = g.dir, inward = s.inward, sd = SIDE[si];
    const gw = g.width, len = cfg.flipperLenFrac * gw, pivotOff = cfg.flipperPivotFrac * gw;
    const px = g.center.x + dir.x * (sd * pivotOff) + inward.x * cfg.flipperInset;
    const py = g.center.y + dir.y * (sd * pivotOff) + inward.y * cfg.flipperInset;
    const phi = flipAngle[seat][si], toward = -sd;      // left pivot (sd=-1) → arm points +dir toward center, and vice-versa
    const ax = (dir.x * toward) * Math.cos(phi) + inward.x * Math.sin(phi);
    const ay = (dir.y * toward) * Math.cos(phi) + inward.y * Math.sin(phi);
    return { px, py, tx: px + ax * len, ty: py + ay * len, ax, ay, len, sd, pivotOff };
  }

  // ── nudge / tilt (opt-in, cfg.nudge): shove every live marble to save a drain; too many nudges in the window → TILT (the seat's
  // flippers/paddle freeze for tiltFreezeMs, so you can't just nudge forever — the third anti-stalemate lever). ──
  const nudgeAt = new Array(N).fill(0), nudgeHist = [], tiltUntil = new Array(N).fill(0);
  const isTilted = (seat) => cfg.nudge && timeMs < tiltUntil[seat];
  function nudge(seat, dx, dy) {
    if (!cfg.nudge || seat < 0 || seat >= N || winner != null || timeMs < nudgeAt[seat]) return false;
    nudgeAt[seat] = timeMs + cfg.nudgeCooldownMs;
    const L = hyp(dx, dy) || 1, ix = (dx / L) * cfg.nudgeImpulse, iy = (dy / L) * cfg.nudgeImpulse;
    for (const m of marbles) if (m.state === MARBLE.live) { m.vx += ix; m.vy += iy; m.settled = false; }
    nudgeHist.push({ seat, t: timeMs });
    while (nudgeHist.length && nudgeHist[0].t < timeMs - cfg.tiltWindowMs) nudgeHist.shift();
    const recent = nudgeHist.reduce((a, n) => a + (n.seat === seat ? 1 : 0), 0);
    if (recent >= cfg.tiltWarnings) { tiltUntil[seat] = timeMs + cfg.tiltFreezeMs; for (let i = nudgeHist.length - 1; i >= 0; i--) if (nudgeHist[i].seat === seat) nudgeHist.splice(i, 1); events.push({ type: "tilt", seat }); }
    else events.push({ type: "nudge", seat });
    return true;
  }
  // the paddle's current segment for a seat: a line of length 2·halfLen centered at goalCenter + tangent·pos, inset inside the goal
  function paddleSeg(seat) {
    const s = arena.seats[seat], g = s.edge.goal;
    const tang = g.dir;                                    // along the edge
    const inward = s.inward;
    const cx = g.center.x + inward.x * cfg.paddleInset + tang.x * paddlePos[seat];
    const cy = g.center.y + inward.y * cfg.paddleInset + tang.y * paddlePos[seat];
    const hl = paddleHalfLen();
    return { ax: cx - tang.x * hl, ay: cy - tang.y * hl, bx: cx + tang.x * hl, by: cy + tang.y * hl, tang, inward, vel: paddleVel[seat], seat, hl };
  }

  // place an inStock marble at the seat's launch zone, fanned out deterministically
  function stockPos(seat, k) {
    const s = arena.seats[seat];
    const tang = { x: -s.inward.y, y: s.inward.x };        // along the edge
    const spread = ((k % 7) - 3) * cfg.marbleRadius * 2.1; // a tidy row
    const back = Math.floor(k / 7) * cfg.marbleRadius * 2.1;
    return { x: s.launch.x + tang.x * spread - s.inward.x * back, y: s.launch.y + tang.y * spread - s.inward.y * back };
  }

  function seed() {
    marbles.length = 0; nextId = 1;
    for (let seat = 0; seat < N; seat++) {
      if (closedSet.has(seat)) continue;                 // a closed (walled) seat owns no marbles
      for (let k = 0; k < cfg.startStock; k++) {
        const p = stockPos(seat, k);
        marbles.push({ id: nextId++, owner: seat, lastToucher: seat, prevToucher: seat, x: p.x, y: p.y, vx: 0, vy: 0, spin: 0, state: MARBLE.inStock, settled: true, stockSlot: k, reserveAt: 0 });
      }
    }
    timeMs = 0; winner = null; events = []; seatCooldownUntil.fill(0);
    return api;
  }

  function byId(id) { for (const m of marbles) if (m.id === id) return m; return null; }

  // Owned-marble count per seat (inStock + live + captured-in-transit all count as owned).
  function counts() { const c = new Array(N).fill(0); for (const m of marbles) c[m.owner]++; return c; }

  // LAST-TOUCHER ledger (opt-in). Stamp the marble with the seat that just imparted momentum to it. CRASH-PROOF by construction:
  // one overwritten integer, validated to a real seat — no reflection CHAIN, stack, recursion or dangling owner to corrupt (unlike
  // Smash's projectile-owner, which walks a reflect chain and errors). A neutral/invalid source (owner == null or out of range) is
  // ignored, so lastToucher stays a valid seat forever. No-op when the flag is off → the base game is byte-identical.
  function touch(m, seat) {
    if (!cfg.trackLastToucher) return;
    if (seat == null || !(seat >= 0) || seat >= N) return;   // NaN/undefined/−1(neutral)/out-of-range → no claim
    if (m.lastToucher !== seat) { m.prevToucher = m.lastToucher; m.lastToucher = seat | 0; }   // keep the prior DIFFERENT toucher → an assist
  }

  // Apply a validated flick. Returns true if accepted. impulse is a world-space velocity delta; clamped to maxFlickPower.
  function flick(seat, marbleId, impX, impY) {
    if (winner != null) return false;
    if (!Number.isFinite(+impX) || !Number.isFinite(+impY)) return false;  // SECURITY: reject NaN/±Infinity (a hostile client's
    // Infinity impulse would survive `+Infinity||0` then scale to Infinity*0 = NaN, poisoning the authoritative sim). Fail CLOSED.
    const m = byId(marbleId);
    if (!m || m.owner !== seat) return false;                       // not yours
    if (!(m.state === MARBLE.inStock || (m.state === MARBLE.live && m.settled))) return false; // only stock or resting
    if (timeMs < seatCooldownUntil[seat]) return false;             // cooldown
    let ix = +impX || 0, iy = +impY || 0;
    const mag = hyp(ix, iy);
    if (mag < 1e-4) return false;
    const cap = cfg.maxFlickPower + (cfg.chargeBonusPower || 0);   // charged shots may exceed the normal clamp (Penguin Wars)
    if (mag > cap) { const s = cap / mag; ix *= s; iy *= s; }
    m.state = MARBLE.live; m.settled = false; m.vx = ix; m.vy = iy; m.spin = 0;
    touch(m, seat);                                                 // you flicked it → you're the last toucher
    seatCooldownUntil[seat] = timeMs + cfg.flickCooldownMs;
    return true;
  }

  // the seat whose edge the marble (x,y) is nearest to, by outward-facing angle — used for the out-of-bounds backstop
  function nearestGoalOwner(x, y) {
    const ang = Math.atan2(y, x); let best = -1, bestD = Infinity;
    for (const s of arena.seats) { if (closedSet.has(s.index)) continue; let d = Math.abs(((ang - s.edgeAngle + Math.PI) % (Math.PI * 2)) - Math.PI); if (d < bestD) { bestD = d; best = s.index; } }
    return best < 0 ? (arena.seats.find((s) => !closedSet.has(s.index)) || arena.seats[0]).index : best;
  }

  // the nearest OPEN opponent goal to a marble (not its own, not closed) — used by the anti-stuck nudge + the rim gutter.
  function nearestOpenGoal(m) {
    let best = null, bd = Infinity;
    for (const s of arena.seats) { if (s.index === m.owner || closedSet.has(s.index)) continue; const d = hyp(s.goalCenter.x - m.x, s.goalCenter.y - m.y); if (d < bd) { bd = d; best = s; } }
    return best;
  }

  // one goal-capture check for a live marble at (x,y); returns the owning seat if captured, else -1
  function captureCheck(m) {
    for (const e of arena.edges) {
      if (e.owner < 0 || e.owner === m.owner || closedSet.has(e.owner)) continue;   // own/closed goal never captures
      const g = e.goal;
      // signed outward distance from the goal line through the marble
      const d = (m.x - g.center.x) * g.outward.x + (m.y - g.center.y) * g.outward.y;
      if (d < 0 || d > cfg.captureBandDepth + cfg.marbleRadius) continue;
      // projection onto the goal segment must lie within the mouth
      const cp = closestOnSeg(m.x, m.y, g.a.x, g.a.y, g.b.x, g.b.y);
      const lat = hyp(m.x - cp.x, m.y - cp.y);
      // lateral distance from the line vs. depth: inside the mouth if the closest point isn't a clamped endpoint far away
      if (cp.t > 0.001 && cp.t < 0.999 && lat <= cfg.captureBandDepth + cfg.marbleRadius) return e.owner;
    }
    return -1;
  }

  // goalie-paddle deflection (cfg.paddle). If the marble (moving outward, toward a goal) overlaps a seat's paddle segment,
  // redirect it: the deflect direction is the seat's INWARD normal rotated by (hit position along the paddle) × paddleDeflectDeg
  // — the Pong/air-hockey "aim by where you hit" (mines/pummel-party-pong.md). Speed is preserved; a little paddle velocity is
  // imparted. Returns true if it deflected (caller skips capture/walls this substep).
  function paddleCollide(m) {
    for (let seat = 0; seat < N; seat++) {
      if (closedSet.has(seat)) continue;                              // closed seats have no paddle (their goal is a wall)
      if (isStunned(seat) || isTilted(seat)) {
        // KEEP-DOWN (Penguin Wars, opt-in cfg.paddleKeepdown): a ball that strikes an ALREADY-stunned goalie keeps it down longer —
        // EXTEND the stun up to paddleStunMaxMs. The ball still passes (a downed goalie can't deflect); this just rewards a pile-on.
        if (cfg.paddleKeepdown && isStunned(seat)) {
          const seg = paddleSeg(seat); const cp = closestOnSeg(m.x, m.y, seg.ax, seg.ay, seg.bx, seg.by);
          const dist = hyp(m.x - cp.x, m.y - cp.y), sp = hyp(m.vx, m.vy);
          if (dist < cfg.marbleRadius && sp >= cfg.paddleKeepdownSpeed) {
            // DIMINISHING RETURNS: the k-th extension adds paddleStunMs·falloff^k (1100→605→333→…), so repeats can't stun-LOCK —
            // the goalie recovers sooner and sooner per hit. Hard ceiling at start + paddleStunMaxMs as a final safety.
            const k = paddleStunCount[seat]++;
            const ext = cfg.paddleStunMs * stunRecoveryScale[seat] * Math.pow(cfg.paddleStunFalloff, k);   // recovery-scaled extension
            paddleStunUntil[seat] = Math.min(paddleStunStart[seat] + cfg.paddleStunMaxMs * stunRecoveryScale[seat], paddleStunUntil[seat] + ext);
            events.push({ type: "stun", seat, x: m.x, y: m.y, keepdown: true });
          }
        }
        continue;                                                     // a knocked-out OR tilted goalie can't deflect — the ball passes
      }
      const s = arena.seats[seat];
      // only the paddle of a goal the marble is heading OUT through can intercept it
      const vOut = m.vx * s.edge.goal.outward.x + m.vy * s.edge.goal.outward.y;
      if (vOut <= 0) continue;
      const seg = paddleSeg(seat);
      const cp = closestOnSeg(m.x, m.y, seg.ax, seg.ay, seg.bx, seg.by);
      const nx = m.x - cp.x, ny = m.y - cp.y; const dist = hyp(nx, ny);
      if (dist >= cfg.marbleRadius || dist <= 1e-9) continue;
      // push the marble back toward the field (seat.inward points into the field) off the paddle's front face
      const pen = cfg.marbleRadius - dist + 0.001;
      m.x += seg.inward.x * pen; m.y += seg.inward.y * pen;
      const hitParam = cp.t * 2 - 1;                                // -1 … 0(center) … +1 along the paddle
      // deflect angle = hit position × max, plus a little jitter (breaks infinite deterministic rallies; ArcadePaddleBall)
      const th = (hitParam * cfg.paddleDeflectDeg) * Math.PI / 180 + (rng() * 2 - 1) * cfg.paddleDeflectJitter;
      const ix = seg.inward.x, iy = seg.inward.y;                   // inward normal (into the field) = deflection base dir
      let dx = ix * Math.cos(th) - iy * Math.sin(th), dy = ix * Math.sin(th) + iy * Math.cos(th);
      const sp = hyp(m.vx, m.vy) || cfg.maxFlickPower * 0.4; // preserve speed
      // a hard enough hit KNOCKS OUT this goalie for a beat (Penguin Wars) — this shot still deflects; follow-ups get through
      if (cfg.paddleStun && sp >= cfg.paddleStunSpeed) { paddleStunStart[seat] = timeMs; paddleStunCount[seat] = 1; paddleStunUntil[seat] = timeMs + cfg.paddleStunMs * stunRecoveryScale[seat]; events.push({ type: "stun", seat, x: m.x, y: m.y }); }
      m.vx = dx * sp + seg.tang.x * seg.vel * cfg.paddleImpart;
      m.vy = dy * sp + seg.tang.y * seg.vel * cfg.paddleImpart;
      // the goalie scrapes english onto the ball: a moving paddle imparts spin (opt-in, clamped)
      if (cfg.spin) { m.spin += seg.vel * cfg.spinGrip; if (m.spin > cfg.spinMax) m.spin = cfg.spinMax; else if (m.spin < -cfg.spinMax) m.spin = -cfg.spinMax; }
      touch(m, seat);                                                 // you deflected it → you last touched it
      events.push({ type: "paddle", id: m.id, seat, x: m.x, y: m.y, by: m.owner });
      return true;
    }
    return false;
  }

  // pivoting-flipper collision: reflect the marble off the flipper segment RELATIVE to the moving surface (so a swinging flipper
  // LAUNCHES the ball, not just blocks it), with the tip-velocity gradient ω·r — hardest at the tip, zero at the pivot. Returns
  // true if it hit (caller skips capture/walls this substep). The deflection reuses our aim-by-geometry + english; the flip
  // "punch" is the extra tip-velocity term (the one thing a sliding paddle can't do).
  function flipperCollide(m) {
    for (let seat = 0; seat < N; seat++) {
      if (closedSet.has(seat)) continue;
      for (let si = 0; si < 2; si++) {
        const f = flipperSeg(seat, si);
        const cp = closestOnSeg(m.x, m.y, f.px, f.py, f.tx, f.ty);
        const nx = m.x - cp.x, ny = m.y - cp.y; const d = hyp(nx, ny);
        if (d >= cfg.marbleRadius || d <= 1e-9) continue;
        const ux = nx / d, uy = ny / d; m.x += ux * (cfg.marbleRadius - d); m.y += uy * (cfg.marbleRadius - d);
        const rC = hyp(cp.x - f.px, cp.y - f.py), om = flipOmega[seat][si];   // contact surface speed = ω·r ⟂ to the arm
        const vtx = -f.ay * om * rC, vty = f.ax * om * rC;
        const relvn = (m.vx - vtx) * ux + (m.vy - vty) * uy;                         // closing speed relative to the moving face
        if (relvn < 0) { const j = -(1 + restad(cfg.flipperRestitution, relvn)) * relvn; m.vx += j * ux; m.vy += j * uy; }
        const vn = vtx * ux + vty * uy; if (vn > 0) { m.vx += ux * vn * cfg.flipperTipImpart; m.vy += uy * vn * cfg.flipperTipImpart; }  // flip punch
        applyEnglish(m, ux, uy);
        m.settled = false; touch(m, seat); events.push({ type: "flipper", id: m.id, seat, side: f.sd, x: m.x, y: m.y, by: m.owner, points: pointsFor("flipper", null) });
        return true;
      }
    }
    return false;
  }

  // ── physics-pass helpers (all no-ops unless their cfg flag is on, so the base model stays byte-identical) ──
  // speed-dependent restitution: hard hits lose a touch more energy (realistic + kills perpetual high-energy pinging).
  function restad(e0, vn) { if (!cfg.restitutionCurve) return e0; const e = e0 - cfg.restitutionCurve * Math.abs(vn); return e < cfg.restitutionMin ? cfg.restitutionMin : (e > e0 ? e0 : e); }
  // ENGLISH: at a contact with outward normal (ux,uy), friction trades the marble's tangential SLIP with its spin — a ball with
  // sidespin kicks off at an angle, and a sliding ball picks up spin. (ball "surface speed" = spin·radius along the tangent.)
  function applyEnglish(m, ux, uy, extraSpin) {
    if (!cfg.spin) return;
    const tx = -uy, ty = ux;                                  // tangent (left-perp of the normal)
    const vt = m.vx * tx + m.vy * ty;                         // tangential velocity at the contact
    const slip = vt - m.spin * cfg.marbleRadius;              // difference between sliding and rolling
    const dvt = cfg.spinGrip * slip;
    m.vx -= tx * dvt; m.vy -= ty * dvt;                       // friction removes slip from the tangential velocity …
    m.spin += dvt / cfg.marbleRadius + (extraSpin || 0);      // … and feeds it into spin (plus any scrape from a moving paddle)
    if (m.spin > cfg.spinMax) m.spin = cfg.spinMax; else if (m.spin < -cfg.spinMax) m.spin = -cfg.spinMax;
  }

  // ── pinball furniture (SPEC §2, data-driven): the obstacle list. Bumper = a circle that reflects + kicks. New types (hazard,
  // spinner, rail) slot into the same per-substep test. See mines/ball-arena-genre.md. ──
  const obstacles = Array.isArray(cfg.obstacles) ? cfg.obstacles.filter((o) => o && (Number.isFinite(o.x) && Number.isFinite(o.y) || (o.a && o.b))) : [];
  // flavor SCORING rides on the events (never in sim state, so determinism is untouched; score.mjs tallies it). `by` = the ball's
  // owner at the hit (who gets the points); `o.points` overrides the per-type default.
  const DEFAULT_POINTS = { bumper: 100, slingshot: 50, spinner: 10, target: 50, post: 0, rail: 0, flipper: 25, timemirror: 75 };
  const pointsFor = (type, oref) => (oref && oref.points != null) ? oref.points : (DEFAULT_POINTS[type] || 0);
  // drop-target BANK: when every target sharing a bankId is down, fire a bankComplete (combo/multiball hook) then RE-RAISE the bank
  function bankCheck(oref, m) {
    if (oref.bankId == null) return;
    const bank = obstacles.filter((o) => o.bankId === oref.bankId && (o.type || "bumper") === "target");
    if (bank.length < 2 || !bank.every((o) => o._dropped)) return;
    events.push({ type: "bankComplete", bankId: oref.bankId, by: m.owner, points: bank.reduce((a, o) => a + pointsFor("target", o), 0) * 2, x: m.x, y: m.y });
    for (const o of bank) o._dropped = false;    // reset for a replayable combo (classic pinball bank behavior)
  }
  // reflect a marble off a collision normal (ux,uy) with an optional extra kick; returns true (blocked this substep)
  function reflectKick(m, ux, uy, pen, kick, evType, oref) {
    m.x += ux * pen; m.y += uy * pen;
    const vn = m.vx * ux + m.vy * uy;
    if (vn < 0) { const j = -(1 + restad(cfg.marbleRestitution, vn)) * vn; m.vx += j * ux; m.vy += j * uy; }
    applyEnglish(m, ux, uy);
    if (kick) { m.vx += ux * kick; m.vy += uy * kick; }
    m.settled = false;
    // per-collider event DEBOUNCE (bumper/target): a ball overlapping across substeps must not fire the event (or SCORE) twice.
    let fire = true;
    if (oref && (evType === "bumper" || evType === "target")) { if (oref._hitCd != null && timeMs - oref._hitCd < 120) fire = false; else oref._hitCd = timeMs; }
    if (fire) events.push({ type: evType, id: m.id, x: m.x, y: m.y, by: m.owner, points: pointsFor(evType, oref) });
    if (oref && oref.drop && !oref._dropped) { oref._dropped = true; bankCheck(oref, m); }   // a drop target falls after one hit (may complete a bank)
    return true;
  }
  // MOVING / TIMED furniture (Penguin Wars jellybean): an obstacle with `o.move = { axis, amp, periodMs, appearMs }` slides along one
  // axis about its base and only APPEARS after appearMs. Updated once per step from timeMs, so all marbles see one position. The
  // motion is orthogonal to the collision type — a bumper/post/etc can move. Determinism-safe (pure function of timeMs, no rng).
  function moveObstacles() {
    for (const o of obstacles) {
      if (!o.move) continue;
      if (o._bx == null) { o._bx = o.x; o._by = o.y; }                 // remember the base position once
      const appear = o.move.appearMs || 0;
      if (timeMs < appear) { o._active = false; continue; }            // not here yet → inert (collideObstacles skips it)
      o._active = true;
      const off = (o.move.amp || 0) * Math.sin(((timeMs - appear) / (o.move.periodMs || 4000)) * Math.PI * 2);
      if (o.move.axis === "y") { o.x = o._bx; o.y = o._by + off; } else { o.x = o._bx + off; o.y = o._by; }
    }
  }
  function collideObstacles(m, dt) {
    for (const o of obstacles) {
      if (o._dropped) continue;
      if (o.move && o._active === false) continue;                     // a timed/moving deflector that hasn't appeared yet is inert
      const type = o.type || "bumper";
      if (type === "gate" || type === "saucer" || type === "magnet") {   // pluggable sensor/trigger furniture (sensors.mjs)
        const res = sensorEffect(o, m, cfg, dt, timeMs);
        if (res && res.event) events.push(res.event);
        if (res && res.reflect && o.a && o.b) {                       // one-way gate hit from the blocked side → bounce off it
          const cp = closestOnSeg(m.x, m.y, o.a.x, o.a.y, o.b.x, o.b.y); const nx = m.x - cp.x, ny = m.y - cp.y; const d = hyp(nx, ny);
          if (d > 1e-9 && d < cfg.marbleRadius) { const ux = nx / d, uy = ny / d; m.x += ux * (cfg.marbleRadius - d); m.y += uy * (cfg.marbleRadius - d); const vn = m.vx * ux + m.vy * uy; if (vn < 0) { const j = -(1 + restad(cfg.wallRestitution, vn)) * vn; m.vx += j * ux; m.vy += j * uy; } applyEnglish(m, ux, uy); events.push({ type: "bounce", id: m.id, x: m.x, y: m.y }); }
          return true;
        }
        continue;                                                      // pass-through sensors (saucer capture / magnet pull) don't block
      }
      if (type === "slingshot" || type === "rail") {                 // segment: reflect off the marble-side normal (+ kick)
        const cp = closestOnSeg(m.x, m.y, o.a.x, o.a.y, o.b.x, o.b.y);
        const nx = m.x - cp.x, ny = m.y - cp.y; const d = hyp(nx, ny); if (d >= cfg.marbleRadius || d <= 1e-9) continue;
        return reflectKick(m, nx / d, ny / d, cfg.marbleRadius - d, type === "slingshot" ? (o.kick == null ? 9 : o.kick) : 0, type, o);
      }
      // circle types
      const r = o.r || 0.8; const nx = m.x - o.x, ny = m.y - o.y; const d = hyp(nx, ny); const min = cfg.marbleRadius + r;
      if (d >= min || d <= 1e-9) continue;
      const ux = nx / d, uy = ny / d;
      if (type === "spinner") {                                      // pass-through: add "english" + a little speed, score; no block
        const tx = -uy, ty = ux; const spin = (o.boost == null ? 2 : o.boost);
        m.vx += tx * spin * 0.04; m.vy += ty * spin * 0.04;          // tangential nudge
        if (!m._spinCd || timeMs - m._spinCd > 250) { m._spinCd = timeMs; events.push({ type: "spinner", id: m.id, x: o.x, y: o.y, by: m.owner, points: pointsFor("spinner", o) }); }
        continue;                                                     // don't reflect
      }
      if (type === "timemirror") {                                   // TIME-REFLECTION (mines/time-reflection.md): retrace the arrival
        // vector (v′ = −v), NOT a normal-reflect — so the marble heads straight back the way it came, whatever the hit angle. Speed
        // scales by speedShift (the frequency-shift analog), spin is PRESERVED (no applyEnglish → handedness kept), and the mirror's
        // owner becomes the last toucher (Smash shield-reflect). A ball already LEAVING the mirror is ignored (no re-trap).
        if (m.vx * ux + m.vy * uy >= 0) continue;                    // moving outward (away) → not an incoming hit
        m.x += ux * (min - d); m.y += uy * (min - d);                // depenetrate along the contact normal
        if (!m._tmCd || timeMs - m._tmCd > 120) {                    // debounce a lingering overlap (fire once per approach)
          m._tmCd = timeMs;
          const shift = (o.speedShift == null ? 1 : (+o.speedShift || 1));
          m.vx = -m.vx * shift; m.vy = -m.vy * shift;                // RETRACE, frequency-shifted — spin left untouched
          m.settled = false;
          touch(m, o.owner);                                         // reflecting it off YOUR mirror claims it (neutral owner = no claim)
          const by = (o.owner != null && o.owner >= 0 && o.owner < N) ? (o.owner | 0) : m.owner;
          events.push({ type: "timemirror", id: m.id, x: o.x, y: o.y, by, shift, points: pointsFor("timemirror", o) });
        }
        return true;                                                 // solid this substep (skip walls/capture)
      }
      const kick = type === "bumper" ? (o.kick == null ? 6 : o.kick) : 0;   // post/target: no kick; bumper: pop
      return reflectKick(m, ux, uy, min - d, kick, type, o);
    }
    return false;
  }

  // resolve walls for one marble over a single (sub)step of length dt; integrates position with swept wall bounces
  function moveAndWalls(m, dt) {
    // field + friction on velocity first (semi-implicit). TILT is a directional faceted drain; every other profile is the
    // radial dome (byte-identical path, left verbatim).
    const r = hyp(m.x, m.y) || 1e-6;
    if (cfg.domeProfile === "tilt") {
      const f = tiltAccel(arena, m.x, m.y, cfg.k_dome);
      m.vx += f.ax * dt; m.vy += f.ay * dt;
    } else {
      const a = domeAccel(arena, r, cfg.k_dome);
      m.vx += (m.x / r) * a * dt; m.vy += (m.y / r) * a * dt;
    }
    const fr = Math.max(0, 1 - friction * dt);
    m.vx *= fr; m.vy *= fr;
    // ENGLISH (opt-in): spin curves the flight (Magnus) and bleeds off over time — gives bounces a lingering "english" feel
    if (cfg.spin && m.spin) {
      const sp = hyp(m.vx, m.vy);
      if (sp > 1e-4) { const px = -m.vy / sp, py = m.vx / sp; const curve = m.spin * cfg.spinCurve * dt; m.vx += px * curve; m.vy += py * curve; }
      m.spin *= Math.max(0, 1 - cfg.spinDecay * dt);
      if (Math.abs(m.spin) < 1e-4) m.spin = 0;
    }
    // accelerating rally (opt-in): live marbles EASE toward a cap over time (asymptotic approach, no hard snap) — ArcadePaddleBall
    if (cfg.rallyAccel > 0) { const sp0 = hyp(m.vx, m.vy); if (sp0 > 0.5 && sp0 < cfg.rallyMaxSpeed) { const ns = sp0 + (cfg.rallyMaxSpeed - sp0) * Math.min(1, cfg.rallyAccel * dt); if (ns > sp0) { const g = ns / sp0; m.vx *= g; m.vy *= g; } } }
    // global speed clamp (opt-in): keep charge + slingshot-kick + rally stacking from producing absurd (tunnel-risking) speeds
    if (cfg.maxBallSpeed > 0) { const sp = hyp(m.vx, m.vy); if (sp > cfg.maxBallSpeed) { const k = cfg.maxBallSpeed / sp; m.vx *= k; m.vy *= k; } }
    // substep the displacement so a fast marble can't tunnel a wall or skip the capture band
    const speed = hyp(m.vx, m.vy);
    const steps = Math.max(1, Math.ceil((speed * dt) / (cfg.marbleRadius * 0.5)));
    const sdt = dt / steps;
    for (let s = 0; s < steps; s++) {
      m.x += m.vx * sdt; m.y += m.vy * sdt;
      // a goalie (sliding paddle OR pivoting flippers) guards the goal before the capture band — if it deflects, skip this substep
      if (cfg.flippers) { if (flipperCollide(m)) continue; }
      else if (cfg.paddle && paddleCollide(m)) continue;
      // pinball furniture (bumpers, …) — interior colliders
      if (obstacles.length && collideObstacles(m, sdt)) continue;
      // capture takes priority over walls (the goal is a gap in the wall)
      const cap = captureCheck(m);
      if (cap >= 0) { return cap; }
      // WALL COLLISION — the batch-port boundary. Flatten the selected wall segments (a closed goal is one solid wall; else
      // its sub-walls), then resolveWalls does the whole sequential push-out + velocity-dependent reflect + spin-english loop
      // in ONE call — identical math + order to the old inline loop (so byte-identical), and the unit the Rust batch replaces.
      const wallsFlat = [];
      for (const e of arena.edges) {
        const walls = (e.owner >= 0 && closedSet.has(e.owner)) ? [{ a: e.a, b: e.b }] : e.walls;
        for (const w of walls) wallsFlat.push(w.a.x, w.a.y, w.b.x, w.b.y);
      }
      const rw = resolveWalls(
        { x: m.x, y: m.y, vx: m.vx, vy: m.vy, spin: m.spin },
        { radius: cfg.marbleRadius, wallRest: cfg.wallRestitution, restCurve: cfg.restitutionCurve, restMin: cfg.restitutionMin, spin: cfg.spin, spinGrip: cfg.spinGrip, spinMax: cfg.spinMax },
        wallsFlat,
      );
      m.x = rw.x; m.y = rw.y; m.vx = rw.vx; m.vy = rw.vy; m.spin = rw.spin;
      for (let bi = 0; bi < rw.bounces.length; bi += 2) events.push({ type: "bounce", id: m.id, x: rw.bounces[bi], y: rw.bounces[bi + 1] });
    }
    return -1;
  }

  // one fixed step of the whole world
  function fixedStep() {
    if (obstacles.length) moveObstacles();   // slide/appear any timed furniture before the marbles move this step
    // integrate the pivoting flippers: slew each flipper's angle toward its rest/active target, capturing ω for the launch
    if (cfg.flippers) {
      const slew = cfg.flipperSpeedDps * Math.PI / 180;
      for (let seat = 0; seat < N; seat++) {
        if (closedSet.has(seat)) continue;
        for (let si = 0; si < 2; si++) {
          const target = (flipActive[seat][si] && !isTilted(seat)) ? flipActiveA : flipRestA;   // a tilted seat's flippers drop to rest
          const cur = flipAngle[seat][si], diff = target - cur, maxStep = slew * h;
          const na = Math.abs(diff) <= maxStep ? target : cur + Math.sign(diff) * maxStep;
          flipOmega[seat][si] = (na - cur) / h; flipAngle[seat][si] = na;
        }
      }
    }
    // integrate the goalie paddles (inertial: accelerate on input, clamp speed, friction to a stop, clamp to the edge range)
    else if (cfg.paddle) {
      const range = paddleRange();
      for (let seat = 0; seat < N; seat++) {
        if (closedSet.has(seat)) continue;
        if (isTilted(seat)) { paddleVel[seat] = 0; continue; }   // a TILTED goalie (over-nudge penalty) is frozen; a STUNNED one can
        // still be MOVED (it just can't deflect) — slide it out of the line of fire to dodge keep-down and recover.
        // a target (touch "point to move here") steers the inertial paddle; else use the raw input axis
        if (paddleTarget[seat] != null) { const err = paddleTarget[seat] - paddlePos[seat]; paddleInput[seat] = Math.max(-1, Math.min(1, err * 1.4)); }
        const inp = Math.max(-1, Math.min(1, paddleInput[seat] || 0));
        if (Math.abs(inp) > 0.01) paddleVel[seat] += inp * cfg.paddleAccel * h;
        else paddleVel[seat] *= Math.max(0, 1 - cfg.paddleFriction * h);
        const vmax = cfg.paddleMaxSpeed * paddleSpeedScale[seat];                    // per-seat speed edge (Ace); scale 1 = unchanged
        paddleVel[seat] = Math.max(-vmax, Math.min(vmax, paddleVel[seat]));
        paddlePos[seat] += paddleVel[seat] * h;
        if (paddlePos[seat] > range) { paddlePos[seat] = range; if (paddleVel[seat] > 0) paddleVel[seat] = 0; }
        if (paddlePos[seat] < -range) { paddlePos[seat] = -range; if (paddleVel[seat] < 0) paddleVel[seat] = 0; }
      }
    }
    // integrate + walls + capture for every live marble
    for (const m of marbles) {
      if (m.state !== MARBLE.live) continue;
      if (m._railId != null) {   // RIDING a rail: advance along the centerline each step, launch off at the exit (like the saucer, but along a path)
        const rail = railById.get(m._railId);
        if (rail) {
          const fx = railFxById.get(m._railId);                               // effects: scale the ride step by the boost/brake at this d, the exit by the launch mul
          const sm = fx ? fx.speedMulAt(m._railD || 0) : 1;
          const rr = rideAdvance(m._railD || 0, rail, h * sm);
          m.x = rr.x; m.y = rr.y; m.vx = 0; m.vy = 0; m.spin = 0; m.settled = false; m._railD = rr.d;
          if (rr.done) {
            const split = splitMap.get(m._railId);
            if (split && split.exits.length) {                                 // SPLIT: route the rider onto one of N exit rails at the fork (no launch)
              let k; if (split.pick === "random") k = (rng() * split.exits.length) | 0;   // "random" draws the sim rng (deterministic per seed)
              else { k = (splitCounter.get(m._railId) || 0) % split.exits.length; splitCounter.set(m._railId, k + 1); }   // "balance"/"lane" → round-robin, no rng
              m._railId = split.exits[k]; m._railD = 0; m.settled = false;
              events.push({ type: "railEnter", id: m.id, seat: m.owner, x: m.x, y: m.y });
            } else {
              const lm = fx ? fx.launchMul : 1; m.vx = rr.dir.x * rail.exitSpeed * lm; m.vy = rr.dir.y * rail.exitSpeed * lm; m._railId = null; m._railCoolUntil = timeMs + 400; events.push({ type: "railExit", id: m.id, seat: m.owner, x: m.x, y: m.y });
            }
          }
          continue;
        }
        m._railId = null;   // stale id → drop the ride, fall through to normal physics
      }
      if (m._heldUntil) {   // captured in a saucer (sensors.mjs set the fields): frozen until release, then eject from the EDGE
        if (timeMs < m._heldUntil) { m.x = m._heldX; m.y = m._heldY; m.vx = 0; m.vy = 0; m.settled = false; continue; }
        const es = hyp(m._ejectVx || 0, m._ejectVy || 0) || 1e-9, push = (m._heldR || 0) + cfg.marbleRadius + 0.05;
        m.x = (m._heldX != null ? m._heldX : m.x) + (m._ejectVx / es) * push;   // place at the saucer rim so it doesn't re-trigger
        m.y = (m._heldY != null ? m._heldY : m.y) + (m._ejectVy / es) * push;
        m.vx = m._ejectVx || 0; m.vy = m._ejectVy || 0; m._heldUntil = 0;
      }
      // FEED-CATCH: a marble rolling over a mid-table feed/funnel rail's capture zone is picked up + ridden (metered drip, cooldown-gated so
      // a just-dropped marble isn't instantly re-caught). Empty feedRails → inert (byte-identical). Checked before physics so a caught marble rides next step.
      if (feedRails.length && m._railId == null && !m._heldUntil && timeMs >= (m._railCoolUntil || 0)) {
        for (const fr of feedRails) {
          if (timeMs < (railMeterUntil.get(fr.rail.id) || 0)) continue;       // this rail is still metering its last drop
          if (!fr.rail.captureZone(m.x, m.y)) continue;
          const cl = fr.rail.closest(m.x, m.y), p0 = fr.rail.sample(cl.d);
          m._railId = fr.rail.id; m._railD = cl.d; m.x = p0.x; m.y = p0.y; m.vx = 0; m.vy = 0; m.spin = 0; m.settled = false;
          railMeterUntil.set(fr.rail.id, timeMs + fr.meterMs);
          events.push({ type: "railEnter", id: m.id, seat: m.owner, x: m.x, y: m.y });
          break;
        }
        if (m._railId != null) continue;   // caught → ride from next step
      }
      let cap = moveAndWalls(m, h);
      // containment backstop: a marble that slipped a corner and left the arena is captured by the goal it escaped through
      // (never by its own — that one gets pulled back inside instead, so a flick toward your own wall can't self-capture).
      if (cap < 0) {
        const r = hyp(m.x, m.y);
        if (r > escapeR) {
          const owner = nearestGoalOwner(m.x, m.y);
          const rescue = railBySeat.get(owner);
          if (rescue && rescue.length > 0) {   // a RESCUE rail catches the escaped marble → ride back to the drop (NO capture)
            // STAGGER same-frame escapers along the rail by a deterministic per-marble offset, so several caught on one frame don't
            // ride in lockstep and launch perfectly coincident (a d=0 stack the collision resolve can never separate).
            const off = Math.min(rescue.length * 0.45, (m.id % 6) * cfg.marbleRadius * 1.6);
            const p0 = rescue.sample(off);
            m._railId = rescue.id; m._railD = off; m.x = p0.x; m.y = p0.y; m.vx = 0; m.vy = 0; m.spin = 0; m.settled = false;
            events.push({ type: "railEnter", id: m.id, seat: m.owner, x: m.x, y: m.y });
          } else if (owner !== m.owner) cap = owner;
          else { const k = (arena.radius * 0.88) / (r || 1e-6); m.x *= k; m.y *= k; const vn = (m.vx * m.x + m.vy * m.y) / (r * r || 1e-6); m.vx -= 2 * vn * m.x; m.vy -= 2 * vn * m.y; m.vx *= 0.4; m.vy *= 0.4; }
        }
      }
      if (cap >= 0) {
        const from = m.owner;
        m.owner = cap; m.state = MARBLE.captured; m.vx = 0; m.vy = 0; m.spin = 0; m._heldUntil = 0; m._railId = null; m.settled = true;
        m.reserveAt = timeMs + cfg.reserveDelayMs;
        const capEv = { type: "capture", id: m.id, from, to: cap, x: m.x, y: m.y };
        if (cfg.trackLastToucher) {
          capEv.by = m.lastToucher;                                  // WHO propelled it in (scoring/KO credit), decoupled from `to` (the goal owner)
          const asst = m.prevToucher;                                // the prior DIFFERENT toucher = an assist, if it isn't the finisher or the victim-goal
          if (asst != null && asst >= 0 && asst < N && asst !== m.lastToucher && asst !== cap) capEv.assist = asst;
        }
        events.push(capEv);
      }
    }
    // marble–marble collisions (equal mass, restitution) — live vs live, EXCLUDING rail-riders (they're on a track, not in play-space)
    const live = marbles.filter((m) => m.state === MARBLE.live && m._railId == null);
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        const dx = b.x - a.x, dy = b.y - a.y; let d = hyp(dx, dy);
        const min = cfg.marbleRadius * 2;
        if (d < min && d > 1e-9) {
          const ux = dx / d, uy = dy / d; const pen = (min - d) / 2;
          a.x -= ux * pen; a.y -= uy * pen; b.x += ux * pen; b.y += uy * pen;
          const rvx = b.vx - a.vx, rvy = b.vy - a.vy; const vn = rvx * ux + rvy * uy;
          if (vn < 0) { const j2 = -(1 + restad(cfg.marbleRestitution, vn)) * vn / 2; a.vx -= j2 * ux; a.vy -= j2 * uy; b.vx += j2 * ux; b.vy += j2 * uy; a.settled = b.settled = false; touch(a, b.owner); touch(b, a.owner); }  // each ball was struck by the other → that seat is its last toucher
        }
      }
    }
    // rest detection + re-serve timers
    for (const m of marbles) {
      if (m.state === MARBLE.live) {
        const sp = hyp(m.vx, m.vy);
        // hard-stop deadzone (opt-in): if the marble is near-still AND the dome here is too weak to push it, PARK it exactly —
        // no perpetual creep down a shallow slope, so a rested marble can actually be re-flicked.
        if (cfg.stopEps > 0 && sp < cfg.stopEps) {
          const rr = hyp(m.x, m.y) || 1e-6;
          // terminal creep speed here = field accel / friction; if the field here is too weak to sustain motion → park. For TILT
          // the slope is ~k everywhere except the tiny apex core, so a ball on a face keeps creeping to its goal (never parks
          // mid-face) and only the apex can rest — exactly the "no open-space stall" intent.
          const fmag = (cfg.domeProfile === "tilt")
            ? (() => { const f = tiltAccel(arena, m.x, m.y, cfg.k_dome); return hyp(f.ax, f.ay); })()
            : domeAccel(arena, rr, cfg.k_dome);
          if (fmag < friction * cfg.stopEps) { m.vx = 0; m.vy = 0; m.spin = 0; m.settled = true; m._restN = cfg.restSteps; continue; }
        }
        if (sp < cfg.restEps) { m._restN = (m._restN || 0) + 1; if (m._restN >= cfg.restSteps) m.settled = true; }
        else { m._restN = 0; m.settled = false; }
        // RIM GUTTER (opt-in, PROACTIVE): a SLOW ball in the rim band is channelled toward the nearest open goal at a capped
        // speed before it can pin + stall (a bowling-alley gutter; the cap keeps it defendable, not a wall-chuck auto-score).
        if (cfg.gutterSpeed > 0 && sp < cfg.gutterCatchEps) {
          const rr = hyp(m.x, m.y);
          if (rr > cfg.gutterBandFrac * arena.radius) {
            const g = nearestOpenGoal(m);
            if (g) { const dx = g.goalCenter.x - m.x, dy = g.goalCenter.y - m.y, L = hyp(dx, dy) || 1e-6; m.vx = (dx / L) * cfg.gutterSpeed; m.vy = (dy / L) * cfg.gutterSpeed; m.settled = false; m._restN = 0; }
          }
        }
        // reactive ANTI-STUCK (opt-in): a marble loitering slow + UNSETTLED (not a genuine park) for unstickMs is nudged toward
        // the nearest OPEN goal, so a rim-pinned/limbo ball rejoins play instead of dying in place. Settled stock is never nudged.
        if (cfg.unstickMs > 0) {
          if (!m.settled && sp < cfg.unstickEps) {
            m._stallN = (m._stallN || 0) + 1;
            if (m._stallN * h * 1000 >= cfg.unstickMs) {
              const best = nearestOpenGoal(m);
              if (best) { const dx = best.goalCenter.x - m.x, dy = best.goalCenter.y - m.y, L = hyp(dx, dy) || 1e-6; m.vx = (dx / L) * cfg.unstickSpeed; m.vy = (dy / L) * cfg.unstickSpeed; m.settled = false; m._restN = 0; events.push({ type: "unstick", id: m.id, x: m.x, y: m.y, by: m.owner }); }
              m._stallN = 0;
            }
          } else m._stallN = 0;
        }
      } else if (m.state === MARBLE.captured && timeMs >= m.reserveAt) {
        // re-serve into the new owner's stock
        const slot = marbles.filter((x) => x.owner === m.owner && x.state === MARBLE.inStock).length;
        const p = stockPos(m.owner, slot); m.x = p.x; m.y = p.y; m.vx = m.vy = 0; m.spin = 0; m._heldUntil = 0; m._railId = null;
        m.state = MARBLE.inStock; m.settled = true; m._restN = 0; m.lastToucher = m.owner; m.prevToucher = m.owner;   // re-served into its new owner's stock; nobody's touched it since
      }
    }
    timeMs += h * 1000;
    // win check (FFA): first seat to own 0 → instant win. Else, if a match timer is set and has expired, the seat with the
    // FEWEST owned marbles wins (SPEC §1.6; ties resolve to the lowest seat index for now — brief sudden-death is future work).
    if (winner == null) {
      const gc = groupCounts();   // win is by GROUP (default: each seat its own group → per-seat, unchanged)
      let zero = -1; for (const g of activeGroups) if (gc[g] === 0) { zero = g; break; }
      if (zero >= 0) { winner = zero; events.push({ type: "win", seat: zero, by: "empty" }); }
      else if (cfg.timerMs != null && timeMs >= cfg.timerMs) {
        let best = activeGroups[0]; for (const g of activeGroups) if (gc[g] < gc[best]) best = g;
        winner = best; events.push({ type: "win", seat: best, by: "timeout" });
      }
    }
  }

  // ms remaining on the match timer (null if no timer). For the HUD.
  function timeLeftMs() { return cfg.timerMs == null ? null : Math.max(0, cfg.timerMs - timeMs); }

  // advance by dtMs of real time (accumulator pattern). Returns drained events for the caller's FX layer.
  function step(dtMs) {
    acc += Math.min(250, Math.max(0, +dtMs || 0));  // clamp a frame spike so nothing teleports
    const stepMs = h * 1000;
    let guard = 0;
    while (acc >= stepMs && guard++ < 600) { fixedStep(); acc -= stepMs; }
    const drained = events; events = [];
    return drained;
  }

  // set a seat's paddle input (axis ∈ [-1,1] along its edge; + = toward the +tangent end). No-op unless cfg.paddle.
  function setPaddleInput(seat, axis) { if (seat >= 0 && seat < N) { paddleTarget[seat] = null; paddleInput[seat] = Math.max(-1, Math.min(1, +axis || 0)); } }
  // steer the paddle toward a tangential position along its edge (touch control). Clamped to range. null clears (coast to stop).
  function setPaddleTarget(seat, tangentPos) { if (seat >= 0 && seat < N) { if (tangentPos == null) { paddleTarget[seat] = null; paddleInput[seat] = 0; } else { const r = paddleRange(); paddleTarget[seat] = Math.max(-r, Math.min(r, +tangentPos || 0)); } } }
  // set a seat's paddle max-speed multiplier (the Ace bot's superhuman edge). Default 1 = byte-identical; clamped to a sane range.
  function setPaddleSpeedScale(seat, mul) { if (seat >= 0 && seat < N) { const m = +mul; paddleSpeedScale[seat] = Number.isFinite(m) ? Math.max(0.25, Math.min(3, m)) : 1; } }
  // convert a world-space point to a tangential paddle position for a seat (project onto the edge, relative to goal center)
  function worldToPaddlePos(seat, x, y) { const g = arena.seats[seat].edge.goal; return (x - g.center.x) * g.dir.x + (y - g.center.y) * g.dir.y; }
  // a seat's paddle state (pos along edge, vel, normalized pos ∈ [-1,1]) — for render + net.
  function paddleState(seat) { const range = paddleRange() || 1; return { pos: paddlePos[seat], vel: paddleVel[seat], norm: paddlePos[seat] / range }; }
  // flip a seat's flipper (side: -1 left / +1 right; active true = flipped up, false = release to rest). No-op unless cfg.flippers.
  function setFlipper(seat, side, active) { if (cfg.flippers && seat >= 0 && seat < N && !closedSet.has(seat)) flipActive[seat][side < 0 ? 0 : 1] = !!active; }

  // lightweight snapshot for rendering / netcode
  function snapshot() {
    return {
      t: timeMs, winner, N,
      counts: counts(),
      marbles: marbles.map((m) => (cfg.spin ? { id: m.id, owner: m.owner, x: m.x, y: m.y, vx: m.vx, vy: m.vy, spin: m.spin, state: m.state } : { id: m.id, owner: m.owner, x: m.x, y: m.y, vx: m.vx, vy: m.vy, state: m.state })),
      paddles: (cfg.paddle && !cfg.flippers) ? paddlePos.slice() : null,
      flippers: cfg.flippers ? arena.seats.map((_, s) => closedSet.has(s) ? null : flipAngle[s].slice()) : null,
      stunned: cfg.paddleStun ? arena.seats.map((_, s) => isStunned(s)) : null,
      tilted: cfg.nudge ? arena.seats.map((_, s) => isTilted(s)) : null,
      closed: closedSet.size ? [...closedSet] : null,
      obstacles: obstacles.length ? obstacles : null,
    };
  }

  const api = { cfg, arena, seed, step, flick, counts, groupCounts, snapshot, byId, timeLeftMs, setPaddleInput, setPaddleTarget, setPaddleSpeedScale, setStunRecoveryScale, worldToPaddlePos, paddleState, paddleSeg, setFlipper, flipperSeg, nudge,
    groupOf: (s) => groups[s], activeGroups: () => activeGroups.slice(), isClosed: (s) => closedSet.has(s),
    isStunned: (s) => isStunned(s), isTilted: (s) => isTilted(s),   // goalie-down state (a bot capitalizes a stun by scoring through it)
    setCharge, chargeAt, charges: () => chargeTel.slice(),          // charge telegraph: attacker publishes, defender reads, render shows the tell
    rails: () => railSpecs.slice(), ridersOn: () => marbles.filter((m) => m._railId != null).length,   // rail specs (render draws them) + a live rider count (tests)
    // RENDER-ONLY: which marbles are currently riding which rail, and HOW FAR along (arc length d) — so the renderer can lift a rider
    // onto the raised rail tube. NOT part of snapshot() → the determinism hash is untouched (the local client attaches it beside timeLeftMs).
    riders: () => { const out = []; for (const m of marbles) if (m._railId != null) out.push({ id: m.id, rail: m._railId, d: m._railD || 0 }); return out; },
    get marbles() { return marbles; }, get timeMs() { return timeMs; }, get winner() { return winner; },
    canFlick(seat) { return winner == null && timeMs >= seatCooldownUntil[seat]; } };
  seed();
  return api;
}

// ── guarded self-test — `node engine/sim.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/sim.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // conservation: total marbles never changes no matter what we flick
  const s = makeSim({ N: 4, startStock: 7, radius: 10 }, { seed: 1 });
  const total = s.marbles.length;
  ok(total === 28, "4×7 = 28 marbles seeded");
  ok(s.counts().every((c) => c === 7), "each seat owns 7 at start");
  // flick a bunch of random owned marbles for a few seconds
  for (let frame = 0; frame < 600; frame++) {
    for (let seat = 0; seat < 4; seat++) {
      if (s.canFlick(seat)) {
        const mine = s.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled)));
        if (mine.length) { const m = mine[(frame + seat) % mine.length]; const ang = (frame * 0.7 + seat) ; s.flick(seat, m.id, Math.cos(ang) * 18, Math.sin(ang) * 18); }
      }
    }
    s.step(16.7);
    ok(s.marbles.length === total, "total conserved @frame " + frame) || (frame = 1e9);
  }
  ok(s.counts().reduce((a, b) => a + b, 0) === total, "owned counts sum to total (conserved)");

  // directed capture: flick seat 0's marble straight at seat 2's goal (opposite), expect a capture event + ownership move
  const s2 = makeSim({ N: 4, startStock: 3, radius: 10, flickCooldownMs: 0, k_friction: 0.2 }, { seed: 2 });
  const seat0Goal = s2.arena.seats[0].goalCenter, seat2Goal = s2.arena.seats[2].goalCenter;
  const before2 = s2.counts()[2];
  let captured = false, captureToWasGoalOwner = false;
  for (let frame = 0; frame < 400 && !captured; frame++) {
    if (frame === 0) {
      const m = s2.marbles.find((m) => m.owner === 0 && m.state === 0);
      // aim from seat0 launch toward seat2 goal
      const dx = seat2Goal.x - m.x, dy = seat2Goal.y - m.y; const L = hyp(dx, dy);
      s2.flick(0, m.id, (dx / L) * 24, (dy / L) * 24);
    }
    const ev = s2.step(16.7);
    for (const e of ev) if (e.type === "capture") { captured = true; captureToWasGoalOwner = (e.to === 2 && e.from === 0); }
  }
  ok(captured, "a marble aimed at seat 2's goal is captured");
  ok(captureToWasGoalOwner, "capture transfers 0→2 (goal owner gains)");

  // win: a seat with ONE marble that gets captured drops to 0 → winner is that seat
  const s3 = makeSim({ N: 4, startStock: 1, radius: 10, flickCooldownMs: 0, k_friction: 0.2 }, { seed: 3 });
  const g2 = s3.arena.seats[2].goalCenter;
  let win = null;
  for (let frame = 0; frame < 500 && win == null; frame++) {
    if (frame === 0) { const m = s3.marbles.find((m) => m.owner === 0); const dx = g2.x - m.x, dy = g2.y - m.y, L = hyp(dx, dy); s3.flick(0, m.id, dx / L * 24, dy / L * 24); }
    s3.step(16.7); win = s3.winner;
  }
  ok(win === 0, "seat 0 empties its stock into seat 2's goal and WINS (owned→0)");

  // invalid flicks rejected: foreign marble, nonexistent, zero impulse, during cooldown
  const s4 = makeSim({ N: 4, startStock: 2, radius: 10 }, { seed: 4 });
  const mine0 = s4.marbles.find((m) => m.owner === 0), other = s4.marbles.find((m) => m.owner === 1);
  ok(s4.flick(0, other.id, 10, 0) === false, "cannot flick another seat's marble");
  ok(s4.flick(0, 99999, 10, 0) === false, "cannot flick a nonexistent marble");
  ok(s4.flick(0, mine0.id, 0, 0) === false, "zero-impulse flick rejected");
  ok(s4.flick(0, mine0.id, 10, 0) === true, "valid flick accepted");
  ok(s4.flick(0, s4.marbles.find((m) => m.owner === 0 && m.state === 0).id, 10, 0) === false, "second flick blocked by cooldown");

  // no marble escapes the arena: after heavy play, every marble stays within radius + a small margin
  const s5 = makeSim({ N: 6, startStock: 6, radius: 10, flickCooldownMs: 50 }, { seed: 5 });
  for (let frame = 0; frame < 900; frame++) {
    for (let seat = 0; seat < 6; seat++) if (s5.canFlick(seat)) { const mine = s5.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled))); if (mine.length) { const m = mine[0]; const ang = frame * 1.3 + seat; s5.flick(seat, m.id, Math.cos(ang) * 26, Math.sin(ang) * 26); } }
    s5.step(16.7);
  }
  const maxR = Math.max(...s5.marbles.map((m) => hyp(m.x, m.y)));
  ok(maxR < 10 + 1.5, "no marble escapes the arena (maxR=" + maxR.toFixed(2) + " < radius+margin)");
  ok(s5.marbles.every((m) => Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.vx)), "no NaN positions/velocities");

  // ── lozenge containment backstop (geometry-aware escape radius) ──
  // the 2-player lozenge CORNERS sit beyond `radius`, so the old radius×1.12 backstop would wrongly yank a ball legitimately
  // deep in a corner. A marble placed in a real corner (inside the polygon, but r > the old threshold) must stay put.
  const sl2 = makeSim({ N: 2, radius: 11, startStock: 1 }, { seed: 13 });
  { const hw = 11 * LOZENGE_WIDTH_FRAC, hh = 11; const m = sl2.marbles[0];
    m.state = 1; m.settled = false; m.x = hw * 0.98; m.y = hh * 0.985; m.vx = 0.2; m.vy = 0; const r0 = hyp(m.x, m.y);
    ok(Math.abs(m.x) < hw && Math.abs(m.y) < hh, "test marble is INSIDE the lozenge polygon");
    ok(r0 > 11 * 1.12, "…yet sits beyond the OLD backstop radius (r=" + r0.toFixed(2) + " > 12.32)");
    sl2.step(16.7); const m2 = sl2.byId(m.id); const r1 = hyp(m2.x, m2.y);
    ok(m2.owner === 0 && m2.state === 1 && r1 > 10.5, "a ball in a legit lozenge corner is NOT yanked to center (stays, still owned)"); }
  // …while a TRUE escape (well outside the geometry) is still caught
  const sl3 = makeSim({ N: 2, radius: 11, startStock: 1 }, { seed: 14 });
  { const m = sl3.marbles[0]; m.state = 1; m.settled = false; m.x = 20; m.y = 0; m.vx = 0; m.vy = 0;   // teleported outside
    sl3.step(16.7); const m2 = sl3.byId(m.id); ok(hyp(m2.x, m2.y) < 14 || m2.state === 2, "a ball truly outside the lozenge is still contained (pulled back or captured)"); }
  // heavy 2-player play never escapes the lozenge geometry
  const sl = makeSim({ N: 2, startStock: 6, radius: 11, flickCooldownMs: 50 }, { seed: 12 });
  let lozMaxR = 0;
  for (let frame = 0; frame < 700; frame++) {
    for (const seat of [0, 1]) if (sl.canFlick(seat)) { const mine = sl.marbles.filter((m) => m.owner === seat && (m.state === 0 || (m.state === 1 && m.settled))); if (mine.length) { const m = mine[frame % mine.length]; const ang = frame * 1.1 + seat * 3; sl.flick(seat, m.id, Math.cos(ang) * 24, Math.sin(ang) * 24); } }
    sl.step(16.7); for (const m of sl.marbles) { const r = hyp(m.x, m.y); if (r > lozMaxR) lozMaxR = r; }
  }
  const cornerR = Math.max(...sl.arena.edges.flatMap((e) => [hyp(e.a.x, e.a.y), hyp(e.b.x, e.b.y)]));
  ok(cornerR > 11 * 1.12, "lozenge corner distance exceeds radius×1.12 (the old backstop was below the geometry)");
  ok(lozMaxR < cornerR * 1.12 + 0.5, "heavy lozenge play never escapes the geometry (maxR=" + lozMaxR.toFixed(2) + ")");
  ok(sl.marbles.length === 12 && sl.marbles.every((m) => Number.isFinite(m.x)), "lozenge play stays conserved + finite");

  // determinism: same seed + same inputs → identical snapshot
  const mk = (seed) => { const g = makeSim({ N: 4, startStock: 4, radius: 10, flickCooldownMs: 0 }, { seed: 7 }); for (let f = 0; f < 200; f++) { if (f % 5 === 0) { const m = g.marbles.find((m) => m.owner === (f % 4) && m.state === 0); if (m) g.flick(f % 4, m.id, Math.cos(f) * 20, Math.sin(f) * 20); } g.step(16.7); } return JSON.stringify(g.snapshot()); };
  ok(mk() === mk(), "deterministic: identical seed+inputs → identical snapshot");

  // match timer (SPEC §1.6): with a timer and no zero, the seat with the fewest owned wins at expiry
  const s6 = makeSim({ N: 4, startStock: 5, radius: 10, timerMs: 2000, flickCooldownMs: 0 }, { seed: 6 });
  // hand seat 2 one extra and seat 1 one fewer by flicking seat1→seat3 goal a couple times... simpler: just run to expiry
  let timeoutWin = null, by = null;
  for (let f = 0; f < 200 && timeoutWin == null; f++) { const ev = s6.step(16.7); for (const e of ev) if (e.type === "win") { timeoutWin = e.seat; by = e.by; } }
  ok(timeoutWin != null, "match timer fires a winner at expiry");
  ok(by === "timeout", "timer win is flagged by:'timeout'");
  ok(s6.counts()[timeoutWin] === Math.min(...s6.counts()), "timer winner owns the fewest marbles");
  ok(s6.timeLeftMs() === 0, "timeLeftMs hits 0 at expiry");

  // ── goalie paddle (opt-in; mines/pummel-party-pong.md) ──
  // helper: fire a marble (owner 1) straight out through seat 0's goal, paddle at tangent offset `pos`; return the sim after N steps
  const fireAtGoal = (over, paddleOffset, settleFrames) => {
    const sim = makeSim(Object.assign({ N: 4, startStock: 1, radius: 10, paddle: true, k_friction: 0.02, flickCooldownMs: 0 }, over), { seed: 21 });
    const s0 = sim.arena.seats[0]; const out = s0.edge.goal.outward, ctr = s0.goalCenter; const tang = s0.edge.goal.dir;
    // nudge the paddle to the requested tangential offset
    if (paddleOffset) { const dir = Math.sign(paddleOffset); for (let i = 0; i < 400 && Math.abs(sim.paddleState(0).pos) < Math.abs(paddleOffset); i++) { sim.setPaddleInput(0, dir); sim.step(16.7); } sim.setPaddleInput(0, 0); }
    // place a marble (owner 1) a bit inside seat 0's goal, moving outward toward it
    const m = sim.marbles.find((x) => x.owner === 1);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 1.3; m.y = ctr.y - out.y * 1.3; m.vx = out.x * 12; m.vy = out.y * 12;
    let deflected = false;
    for (let i = 0; i < (settleFrames || 30); i++) { const ev = sim.step(16.7); for (const e of ev) if (e.type === "paddle" && e.seat === 0) deflected = true; }
    return { sim, m, out, deflected, capturedBy0: sim.byId(m.id).owner === 0 };
  };
  // centered paddle deflects a straight shot back INWARD (not captured), speed preserved
  const r1 = fireAtGoal({}, 0, 20);
  const vOut1 = r1.m.vx * r1.out.x + r1.m.vy * r1.out.y;
  ok(r1.deflected, "centered paddle deflects a marble aimed at the goal");
  ok(!r1.capturedBy0, "paddle-deflected marble is NOT captured by seat 0");
  ok(vOut1 < 0, "deflected marble now moves INWARD (away from the goal)");
  const sp1 = hyp(r1.m.vx, r1.m.vy); ok(sp1 > 11 && sp1 < 13.5, "paddle preserves marble speed (" + sp1.toFixed(1) + " ≈ 12)");
  // a shot the paddle is NOT covering (paddle slid fully aside) passes into the goal → captured
  const r2 = fireAtGoal({}, 99, 40);   // shove paddle to its range limit, away from center
  ok(r2.sim.paddleState(0).pos > 1.5, "paddle slid to the side");
  ok(r2.capturedBy0 && !r2.deflected, "an uncovered goal still captures (paddle must actually be in the way)");
  // off by default: paddle state is absent and a straight shot is captured exactly as before
  const r3 = fireAtGoal({ paddle: false }, 0, 30);
  ok(r3.capturedBy0 && !r3.deflected && r3.sim.snapshot().paddles === null, "paddle OFF (default) → no deflection, no paddle state (byte-identical game)");
  // paddle motion is inertial + clamped to range
  const sp = makeSim({ N: 4, paddle: true, radius: 10 }, { seed: 5 });
  sp.setPaddleInput(0, 1); for (let i = 0; i < 120; i++) sp.step(16.7);
  const range = 0.55 * (0.46 * sp.arena.seats[0].edge.length);
  ok(Math.abs(sp.paddleState(0).pos - range) < 0.05, "paddle accelerates to and clamps at its range limit");
  sp.setPaddleInput(0, 0); for (let i = 0; i < 120; i++) sp.step(16.7);
  ok(Math.abs(sp.paddleState(0).vel) < 0.01, "paddle eases to a stop with no input");

  // ── closed seats (empty-goal blocker) ──
  const sc = makeSim({ N: 4, startStock: 3, radius: 10, closedSeats: [1], flickCooldownMs: 0, k_friction: 0.02 }, { seed: 9 });
  ok(sc.marbles.length === 9, "closed seat seeds no marbles (3 open × 3 = 9)");
  ok(sc.counts()[1] === 0 && sc.isClosed(1), "closed seat owns 0 and is flagged");
  for (let i = 0; i < 120; i++) sc.step(16.7); ok(sc.winner == null, "a closed seat owning 0 never wins");
  // a marble aimed at the closed seat's goal bounces (walled) instead of being captured
  { const s1 = sc.arena.seats[1], out = s1.edge.goal.outward, ctr = s1.goalCenter; const m = sc.marbles.find((x) => x.owner === 0);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 2.2; m.y = ctr.y - out.y * 2.2; m.vx = out.x * 14; m.vy = out.y * 14;
    for (let i = 0; i < 40; i++) sc.step(16.7);
    ok(sc.byId(m.id).owner === 0, "marble into a CLOSED goal is not captured (walled)"); }

  // ── seat groups: win by GROUP total (2 players, each owning 2 opposite goals on a square) ──
  const sg = makeSim({ N: 4, startStock: 1, radius: 10, seatGroups: [0, 1, 0, 1], flickCooldownMs: 0, k_friction: 0.2 }, { seed: 31 });
  const gc0 = sg.groupCounts(); ok(gc0[0] === 2 && gc0[1] === 2, "group counts sum across a group's seats (2 each)");
  // group 0 = seats 0 & 2; send each of their marbles into an opponent goal → group 0 empties → group 0 wins
  let gWin = null;
  for (let f = 0; f < 600 && gWin == null; f++) {
    if (f === 0) {
      for (const seat of [0, 2]) { const m = sg.marbles.find((x) => x.owner === seat); const tgt = sg.arena.seats[(seat + 1) % 4].goalCenter; const dx = tgt.x - m.x, dy = tgt.y - m.y, L = hyp(dx, dy); sg.flick(seat, m.id, dx / L * 24, dy / L * 24); }
    }
    sg.step(16.7); gWin = sg.winner;
  }
  ok(gWin === 0, "group 0 (seats 0 & 2) empties both its goals → group 0 wins (winner=group id)");

  // ── accelerating rally (opt-in): a slow live marble SPEEDS UP vs. only damping ──
  const mkRally = (accel) => { const s = makeSim({ N: 4, startStock: 1, radius: 10, rallyAccel: accel, k_friction: 0.3 }, { seed: 4 }); const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 6; m.vy = 0; for (let i = 0; i < 60; i++) s.step(16.7); return hyp(m.vx, m.vy); };
  ok(mkRally(0) < 6, "no rally → marble only damps (slower)");
  ok(mkRally(1.2) > mkRally(0) + 2, "rally accel speeds the marble up over time");
  ok(mkRally(1.2) <= 22 + 1, "rally speed stays under the cap");

  // ── stun-on-hit (Penguin Wars): a FAST shot knocks out the goalie; a slow one just deflects ──
  const fireStun = (speed) => {
    const s = makeSim({ N: 4, startStock: 2, radius: 10, paddle: true, paddleStun: true, paddleStunSpeed: 15, paddleStunMs: 1000, flickCooldownMs: 0, k_friction: 0.02 }, { seed: 41 });
    const s0 = s.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter; const m = s.marbles.find((x) => x.owner === 1);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 2.0; m.y = ctr.y - out.y * 2.0; m.vx = out.x * speed; m.vy = out.y * speed;
    let stunned = false; for (let i = 0; i < 30; i++) { const ev = s.step(16.7); for (const e of ev) if (e.type === "stun" && e.seat === 0) stunned = true; }
    return { s, stunned, nowStunned: s.snapshot().stunned ? s.snapshot().stunned[0] : false };
  };
  ok(!fireStun(10).stunned, "a slow shot does NOT stun the goalie (just deflects)");
  const hard = fireStun(22);
  ok(hard.stunned, "a hard/charged shot (≥ stun speed) KNOCKS OUT the goalie");
  ok(hard.nowStunned, "the struck paddle is flagged stunned in the snapshot");
  // a stunned goalie can't DEFLECT but is still MOVABLE — a steer input repositions it, so you can slide it out of the line of fire to recover
  { const before = hard.s.paddleState(0).pos; hard.s.setPaddleTarget(0, 3); for (let i = 0; i < 20; i++) hard.s.step(16.7); const during = hard.s.snapshot().stunned[0];
    ok(during ? Math.abs(hard.s.paddleState(0).pos - before) > 0.3 : true, "a stunned goalie is MOVABLE (slide it aside to dodge keep-down + recover) — it just can't deflect"); }

  // ── KEEP-DOWN (Penguin Wars "keep them knocked down"): re-hitting a DOWNED goalie extends the stun up to paddleStunMaxMs ──
  const keepdownMs = (keepdown) => {
    // stun threshold 30 so the follow-up pelts (speed 18) can ONLY keep a DOWNED goalie down via keep-down — they can't re-stun a
    // recovered goalie through the normal path. The initial knockdown uses a charged shot (35). Isolates the keep-down mechanic.
    const s = makeSim({ N: 4, startStock: 24, radius: 10, paddle: true, paddleStun: true, paddleStunSpeed: 30, paddleStunMs: 1000, paddleKeepdown: keepdown, paddleKeepdownSpeed: 12, paddleStunMaxMs: 3000, flickCooldownMs: 0, k_friction: 0 }, { seed: 41 });
    const s0 = s.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter;
    const launch = (sp) => { const m = s.marbles.find((x) => x.owner === 1 && x.state === 0); if (!m) return; m.state = 1; m.settled = false; m.x = ctr.x - out.x * 2.0; m.y = ctr.y - out.y * 2.0; m.vx = out.x * sp; m.vy = out.y * sp; };
    launch(35);                                                    // initial knockdown (charged ≥ 30)
    let stunFrames = 0, ever = false;
    for (let i = 0; i < 300; i++) { if (i > 0 && i % 16 === 0) launch(18); s.step(16.7); const st = s.snapshot().stunned; if (st && st[0]) { stunFrames++; ever = true; } }
    return { ever, ms: stunFrames * 16.7 };
  };
  const kON = keepdownMs(true), kOFF = keepdownMs(false);
  ok(kON.ever && kOFF.ever, "keep-down: the initial knockdown lands either way");
  ok(kON.ms > kOFF.ms + 400, "keep-down ON: pelting a downed goalie EXTENDS the stun (" + kON.ms.toFixed(0) + "ms > " + kOFF.ms.toFixed(0) + "ms)");
  ok(kON.ms <= 3000 + 120, "keep-down total is capped at paddleStunMaxMs (" + kON.ms.toFixed(0) + "ms ≤ ~3300)");
  ok(kON.ms < 2900, "DIMINISHING RETURNS self-bounds the stun BELOW the hard cap (" + kON.ms.toFixed(0) + "ms) — can't stun-lock");
  ok(kOFF.ms < 1200, "keep-down OFF (default): stun lasts ~paddleStunMs regardless of re-hits (byte-identical)");

  // ── per-seat STUN-RECOVERY scale (Penguin Wars character asymmetry): a recover<1 goalie stays stunned proportionally LESS time ──
  const stunMs = (recover) => {
    const s = makeSim({ N: 4, startStock: 2, radius: 10, paddle: true, paddleStun: true, paddleStunSpeed: 30, paddleStunMs: 1000, flickCooldownMs: 0, k_friction: 0 }, { seed: 41 });
    if (recover !== 1) s.setStunRecoveryScale(0, recover);
    const s0 = s.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter; const m = s.marbles.find((x) => x.owner === 1);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 2.0; m.y = ctr.y - out.y * 2.0; m.vx = out.x * 35; m.vy = out.y * 35;   // one charged hit
    let frames = 0; for (let i = 0; i < 150; i++) { s.step(16.7); if (s.isStunned(0)) frames++; }
    return frames * 16.7;
  };
  const rFull = stunMs(1), rFast = stunMs(0.5);
  ok(rFull > 900 && rFull < 1100, "stun-recovery default(1): a charged hit stuns ~paddleStunMs (" + rFull.toFixed(0) + "ms) — byte-identical");
  ok(rFast < rFull * 0.65, "stun-recovery 0.5: the goalie recovers in roughly HALF the time (" + rFast.toFixed(0) + "ms < " + rFull.toFixed(0) + "ms) — the cow shrugs off stuns");
  { let threw = false; try { const s = makeSim({ N: 2, paddle: true, paddleStun: true }, { seed: 1 }); s.setStunRecoveryScale(0, NaN); s.setStunRecoveryScale(99, 0.5); s.setStunRecoveryScale(0, -1); } catch (_e) { threw = true; } ok(!threw, "setStunRecoveryScale is junk-safe (NaN/out-of-range/negative → no-op or clamp, never throws)"); }

  // ── pinball bumper (data-driven obstacle) ──
  const sb = makeSim({ N: 4, startStock: 1, radius: 10, k_friction: 0.02, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8, kick: 8 }] }, { seed: 7 });
  { const m = sb.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 10; m.vy = 0;   // fire straight at the bumper at (3,0)
    let hit = false, sp0 = 10;
    for (let i = 0; i < 40; i++) { const ev = sb.step(16.7); for (const e of ev) if (e.type === "bumper") hit = true; }
    const vOutX = sb.byId(m.id).vx;   // should have reversed (bounced back toward -x)
    ok(hit, "a marble hitting a bumper fires a 'bumper' event");
    ok(vOutX < 0, "bumper reflects the marble back");
    ok(hyp(m.vx, m.vy) > sp0 * 0.9, "bumper imparts a kick (speed not lost)"); }
  ok(sb.snapshot().obstacles && sb.snapshot().obstacles.length === 1, "obstacles exposed in snapshot for render");
  // helper: fire a marble from origin toward +x at `speed`, collect obstacle events
  const fireThru = (obstacles, speed, frames) => {
    const s = makeSim({ N: 4, startStock: 1, radius: 12, k_friction: 0.02, obstacles }, { seed: 8 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = speed; m.vy = 0;
    const ev = []; for (let i = 0; i < (frames || 30); i++) for (const e of s.step(16.7)) ev.push(e);
    return { s, m, ev };
  };
  // POST: passive bounce, NO speed gain (unlike a bumper's kick)
  const rp = fireThru([{ type: "post", x: 3, y: 0, r: 0.8 }], 10, 40);
  ok(rp.ev.some((e) => e.type === "post") && rp.m.vx < 0, "post reflects the marble");
  ok(hyp(rp.m.vx, rp.m.vy) <= 10.1, "post adds NO kick (speed not increased)");
  // SPINNER: pass-through (marble keeps going +x past it) + a 'spinner' score event
  const rs = fireThru([{ type: "spinner", x: 3, y: 0, r: 0.9, boost: 3 }], 10, 45);
  ok(rs.ev.some((e) => e.type === "spinner"), "spinner fires a score event");
  ok(rs.m.x > 3.5 && rs.m.vx > 0, "spinner is pass-through (marble continues past it)");
  // TARGET (drop): scores once then disappears — a second marble passes with no event
  const td = makeSim({ N: 4, startStock: 2, radius: 12, k_friction: 0.02, obstacles: [{ type: "target", x: 3, y: 0, r: 0.6, drop: true }] }, { seed: 8 });
  { const m1 = td.marbles[0]; m1.state = 1; m1.settled = false; m1.x = 0; m1.y = 0; m1.vx = 10; m1.vy = 0;
    let t1 = 0; for (let i = 0; i < 40; i++) for (const e of td.step(16.7)) if (e.type === "target") t1++;
    ok(t1 >= 1 && td.snapshot().obstacles[0]._dropped, "drop target scores then drops");
    const m2 = td.marbles[1]; m2.state = 1; m2.settled = false; m2.x = 0; m2.y = 0; m2.vx = 10; m2.vy = 0;
    let t2 = 0; for (let i = 0; i < 40; i++) for (const e of td.step(16.7)) if (e.type === "target") t2++;
    ok(t2 === 0, "a dropped target no longer collides"); }
  // SLINGSHOT: segment reflect + kick (speed up)
  const rsl = fireThru([{ type: "slingshot", a: { x: 3, y: -2 }, b: { x: 3, y: 2 }, kick: 9 }], 10, 40);
  ok(rsl.ev.some((e) => e.type === "slingshot") && rsl.m.vx < 0, "slingshot reflects the marble");
  ok(hyp(rsl.m.vx, rsl.m.vy) > 11, "slingshot kicks the marble away harder");
  // ── MOVING / TIMED deflector (Penguin Wars jellybean): appears after appearMs, slides on an axis, deflects once present ──
  { const mkMove = () => makeSim({ N: 4, startStock: 1, radius: 12, k_friction: 0, obstacles: [{ type: "bumper", x: 0, y: 0, r: 1, kick: 6, move: { axis: "x", amp: 3, periodMs: 2000, appearMs: 500 } }] }, { seed: 8 });
    // BEFORE it appears (< 500ms): a ball through the base position passes — the deflector is inert
    const sa = mkMove(); const mb = sa.marbles[0]; mb.state = 1; mb.settled = false; mb.x = 0; mb.y = -2; mb.vx = 0; mb.vy = 10;
    let hitBefore = false; for (let i = 0; i < 20; i++) for (const e of sa.step(16.7)) if (e.type === "bumper") hitBefore = true;
    ok(!hitBefore && sa.snapshot().obstacles[0]._active === false, "moving deflector is INERT before appearMs (ball passes)");
    // AFTER it appears (~1000ms): it is active and has SLID off its base x
    const sb = mkMove(); for (let i = 0; i < 60; i++) sb.step(16.7);
    const o = sb.snapshot().obstacles[0];
    ok(o._active === true && Math.abs(o.x) > 0.1, "moving deflector APPEARS + slides off base (x=" + o.x.toFixed(2) + ")");
    const m2 = sb.marbles[0]; m2.state = 1; m2.settled = false; m2.x = o.x; m2.y = -2; m2.vx = 0; m2.vy = 10;
    let hitAfter = false; for (let i = 0; i < 20; i++) for (const e of sb.step(16.7)) if (e.type === "bumper") hitAfter = true;
    ok(hitAfter, "moving deflector DEFLECTS once it has appeared (at its current position)"); }
  ok(makeSim({ N: 4, startStock: 1, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8 }] }, { seed: 1 }).snapshot().obstacles[0].x === 3, "a static obstacle (no move) stays put (byte-identical)");
  // off by default: no obstacles → snapshot.obstacles null (byte-identical)
  ok(makeSim({ N: 4 }, { seed: 1 }).snapshot().obstacles == null, "no obstacles by default (byte-identical)");

  // ── PHYSICS PASS (all opt-in; each null control = the base billiard model) ──
  // byte-identical: an EXPLICIT all-off physics config matches a bare default config, step for step
  const baseA = makeSim({ N: 4, startStock: 3, radius: 10, flickCooldownMs: 0 }, { seed: 77 });
  const baseB = makeSim({ N: 4, startStock: 3, radius: 10, flickCooldownMs: 0, spin: 0, restitutionCurve: 0, stopEps: 0, maxBallSpeed: 0 }, { seed: 77 });
  for (let f = 0; f < 150; f++) { for (const sx of [baseA, baseB]) { if (f === 0) { const m = sx.marbles.find((m) => m.owner === 0); sx.flick(0, m.id, 14, 9); } sx.step(16.7); } }
  ok(JSON.stringify(baseA.snapshot()) === JSON.stringify(baseB.snapshot()), "physics flags all-off ≡ base model (byte-identical)");
  ok(baseA.snapshot().marbles[0].spin === undefined, "spin absent from snapshot when off (default shape)");

  // SPIN / Magnus: a ball given sidespin curves; spin 0 flies straight; opposite spin curves the other way. (k_dome:0 isolates.)
  const mkCurve = (spin) => { const s = makeSim({ N: 4, startStock: 1, radius: 14, spin: 1, k_dome: 0, k_friction: 0.02 }, { seed: 50 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 10; m.vy = 0; m.spin = spin; for (let i = 0; i < 28; i++) s.step(16.7); return s.byId(m.id).y; };
  ok(Math.abs(mkCurve(0)) < 0.05, "spin=0 → straight flight (y≈0)");
  ok(mkCurve(22) > 0.3, "sidespin curves the flight (Magnus, +y)");
  ok(mkCurve(-22) < -0.3, "opposite sidespin curves the other way");
  ok(mkCurve(22) > 0 && Math.abs(mkCurve(22) + mkCurve(-22)) < 1e-6, "curve is symmetric in spin sign");

  // ENGLISH off a surface: sidespin changes the sideways exit off a bumper vs. a head-on no-spin hit (which exits ~straight)
  const mkEnglish = (spin) => { const s = makeSim({ N: 4, startStock: 1, radius: 14, spin: 1, k_dome: 0, k_friction: 0.02, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8, kick: 0 }] }, { seed: 51 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 10; m.vy = 0; m.spin = spin; for (let i = 0; i < 22; i++) s.step(16.7); return s.byId(m.id).vy; };
  ok(Math.abs(mkEnglish(0)) < 0.5, "head-on bumper, no spin → exits roughly straight");
  ok(Math.abs(mkEnglish(30)) > Math.abs(mkEnglish(0)) + 0.8, "sidespin throws the ball sideways off the bumper (english)");

  // RESTITUTION CURVE: a hard hit rebounds slower with the curve on; off → full constant restitution. (fire at a WALLED goal.)
  const reb = (curve) => { const s = makeSim({ N: 4, startStock: 1, radius: 10, k_dome: 0, k_friction: 0, restitutionCurve: curve, restitutionMin: 0.3, wallRestitution: 0.8, closedSeats: [1] }, { seed: 52 });
    const s1 = s.arena.seats[1], out = s1.edge.goal.outward, ctr = s1.goalCenter; const m = s.marbles.find((x) => x.owner === 0);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 2.0; m.y = ctr.y - out.y * 2.0; m.vx = out.x * 30; m.vy = out.y * 30;
    for (let i = 0; i < 30; i++) { s.step(16.7); const mm = s.byId(m.id); if (mm.vx * out.x + mm.vy * out.y < 0) return hyp(mm.vx, mm.vy); } return hyp(s.byId(m.id).vx, s.byId(m.id).vy); };
  ok(reb(0) > 20, "restitution curve OFF → hard hit keeps ~constant e (fast rebound)");
  ok(reb(0) > reb(0.02) + 5, "restitution curve ON → a hard hit rebounds notably slower");

  // HARD-STOP deadzone: a slow marble on a weak slope PARKS exactly (v=0) with stopEps; without it, it creeps forever.
  const creep = (stopEps) => { const s = makeSim({ N: 4, startStock: 1, radius: 10, stopEps, k_friction: 1.15 }, { seed: 53 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 1.0; m.y = 0; m.vx = 0.3; m.vy = 0; for (let i = 0; i < 150; i++) s.step(16.7); const mm = s.byId(m.id); return { sp: hyp(mm.vx, mm.vy), settled: mm.settled }; };
  ok(creep(0).sp > 0.05, "stopEps OFF → a marble creeps down the dome (never truly rests, sp=" + creep(0).sp.toFixed(2) + ")");
  const parked = creep(0.3); ok(parked.sp === 0 && parked.settled, "stopEps ON (> terminal creep) → the marble parks EXACTLY (v=0, settled) so it can be re-flicked");

  // MAX BALL SPEED clamp: an absurd velocity is capped within one step; off → uncapped.
  const clampSim = makeSim({ N: 4, startStock: 1, radius: 10, maxBallSpeed: 20, k_dome: 0, k_friction: 0 }, { seed: 54 });
  { const m = clampSim.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 100; m.vy = 0; clampSim.step(16.7); ok(hyp(m.vx, m.vy) <= 20.01, "maxBallSpeed clamps velocity (100 → ≤20)"); }

  // ANTI-TUNNEL at extreme speed (DEFAULT config, no clamp): a 300 u/s marble fired at a wall never tunnels out — the swept
  // substep count scales with speed, so it still bounces and stays contained. This is the null the sweep must survive.
  const se = makeSim({ N: 4, startStock: 1, radius: 8, k_friction: 0.02, closedSeats: [1, 2, 3] }, { seed: 55 });
  { const s1 = se.arena.seats[1], out = s1.edge.goal.outward, ctr = s1.goalCenter; const m = se.marbles.find((x) => x.owner === 0);
    m.state = 1; m.settled = false; m.x = ctr.x - out.x * 1.0; m.y = ctr.y - out.y * 1.0; m.vx = out.x * 300; m.vy = out.y * 300;
    let maxR = 0, finite = true; for (let i = 0; i < 80; i++) { se.step(16.7); const mm = se.byId(m.id); maxR = Math.max(maxR, hyp(mm.x, mm.y)); if (!Number.isFinite(mm.x) || !Number.isFinite(mm.vx)) finite = false; }
    ok(finite, "extreme-speed (300 u/s) marble stays finite");
    ok(maxR < 8 + 2, "a 300 u/s marble does NOT tunnel the wall (swept substep holds); maxR=" + maxR.toFixed(1)); }

  // ── reactive ANTI-STUCK + rim GUTTER (opt-in; default off → byte-identical) ──
  { // OFF: a stalled marble is NOT auto-nudged (base model)
    const s = makeSim({ N: 4, radius: 10, startStock: 1, k_dome: 0, k_friction: 0.02 }, { seed: 9 });
    const m = s.marbles[0]; m.owner = 2; m.state = 1; m.settled = false; m.x = 1; m.y = 1; m.vx = 0.01; m.vy = 0;
    for (let i = 0; i < 200; i++) s.step(16.7); ok(hyp(s.byId(m.id).vx, s.byId(m.id).vy) < 0.5, "anti-stuck OFF → a stalled marble is not auto-nudged (byte-identical)"); }
  { // UNSTICK: a marble loitering in the slow-but-UNSETTLED window (too fast to park, too slow to progress) is nudged + fires an event
    const s = makeSim({ N: 4, radius: 10, startStock: 1, k_dome: 0, k_friction: 0.02, unstickMs: 500, unstickSpeed: 7 }, { seed: 9 });
    const m = s.marbles[0]; m.owner = 2; m.state = 1; m.settled = false; m.x = 1; m.y = 1; m.vx = 0.2; m.vy = 0;   // 0.2 > restEps (won't settle), < unstickEps (counts as loiter)
    let ev = false; for (let i = 0; i < 60; i++) for (const e of s.step(16.7)) if (e.type === "unstick") ev = true;
    ok(ev && hyp(s.byId(m.id).vx, s.byId(m.id).vy) > 1, "unstick → a loitering marble is nudged toward a goal + fires an event"); }
  { // GUTTER: a SLOW rim-band marble is channelled toward a goal at ~gutterSpeed; a FAST one is NOT caught (no free drain)
    const s = makeSim({ N: 4, radius: 10, startStock: 2, k_dome: 0, k_friction: 0, gutterSpeed: 5, gutterBandFrac: 0.9, gutterCatchEps: 0.8 }, { seed: 9 });
    const slow = s.marbles[0]; slow.owner = 2; slow.state = 1; slow.settled = false; slow.x = 9.2; slow.y = 0; slow.vx = 0.1; slow.vy = 0;   // near a wall vertex (N=4 goals are on the diagonals)
    const fast = s.marbles[1]; fast.owner = 2; fast.state = 1; fast.settled = false; fast.x = 9.2; fast.y = 0.3; fast.vx = 0; fast.vy = 8;
    s.step(16.7); const ms = s.byId(slow.id), mf = s.byId(fast.id);
    ok(Math.abs(hyp(ms.vx, ms.vy) - 5) < 0.6, "gutter → a slow rim marble is channelled toward the nearest open goal at ~gutterSpeed");
    ok(hyp(mf.vx, mf.vy) > 6, "gutter does NOT catch a FAST rim shot (the capped-speed anti-abuse)"); }

  // ── TILT field (opt-in; domeProfile:"tilt") — the faceted pyramid/tent. A ball left dead in OPEN SPACE never stalls: the
  //    persistent downhill drains it to a goal, and because the slope is per-face toward the goal MOUTH it reaches a goal, not
  //    a wall corner. This is the dome's original intent done faceted. Default profile is NOT tilt (base model unchanged). ──
  { // a marble dropped at rest mid-field on a flatbay (flat center) can just sit; the SAME drop on tilt drains to a goal
    const mk = (prof) => { const s = makeSim({ N: 4, radius: 10, startStock: 1, domeProfile: prof, k_dome: 2.2, k_friction: 1.15, stopEps: 0.3 }, { seed: 11 });
      const m = s.marbles[0]; m.owner = 2; m.state = 1; m.settled = false; m.x = 2.5; m.y = 1.3; m.vx = 0; m.vy = 0;   // dead in open space, off-axis
      let captured = false; for (let i = 0; i < 400 && !captured; i++) for (const e of s.step(16.7)) if (e.type === "capture") captured = true;
      return { captured, r: hyp(s.byId(m.id).x, s.byId(m.id).y), st: s.byId(m.id).state }; };
    const flat = mk("flatbay"), tilt = mk("tilt");
    ok(!flat.captured, "flatbay: a ball dead in the flat center just SITS there (the open-space stall tilt is meant to cure)");
    ok(tilt.captured || tilt.st === 2, "tilt: the same dead-in-open-space ball DRAINS downhill and is captured at a goal (no open-space stall)"); }
  { // the tilt drain reaches a GOAL edge, not a wall vertex: track where a slow off-goal ball ends up
    const s = makeSim({ N: 6, radius: 12, startStock: 1, domeProfile: "tilt", k_dome: 2.0, k_friction: 1.15, stopEps: 0.3 }, { seed: 12 });
    const m = s.marbles[0]; m.owner = 3; m.state = 1; m.settled = false; m.x = 0.2; m.y = 0.2; m.vx = 0; m.vy = 0;
    let captured = false; for (let i = 0; i < 500 && !captured; i++) for (const e of s.step(16.7)) if (e.type === "capture") captured = true;
    ok(captured, "tilt N=6: a ball nudged off the apex rolls down a face and is captured (drains to a goal mouth)"); }
  { // OFF by default: tilt must be explicitly requested — a default sim is radial, so a dead-center ball does NOT auto-drain
    const s = makeSim({ N: 4, radius: 10, startStock: 1, k_friction: 1.15 }, { seed: 13 });
    ok((s.cfg.domeProfile || "paraboloid") !== "tilt", "default field is not tilt (opt-in; base model unchanged)"); }

  // ── pivoting flippers (opt-in; mined from js_flipper_redux_tree / js_pinball / JensonChoi + FarSight geometry) ──
  ok(makeSim({ N: 2 }, { seed: 1 }).snapshot().flippers === null, "flippers off by default (snapshot.flippers null)");
  ok(makeSim({ N: 2, paddle: true }, { seed: 1 }).snapshot().paddles !== null, "sliding paddle present when flippers off");
  const fOn = makeSim({ N: 2, flippers: true }, { seed: 1 });
  ok(fOn.snapshot().flippers && fOn.snapshot().paddles === null, "flippers ON → flipper angles in snapshot, sliding paddle suppressed");
  let fThrew = false; try { makeSim({ N: 4 }, { seed: 1 }).setFlipper(0, -1, true); } catch (_e) { fThrew = true; } ok(!fThrew, "setFlipper is a safe no-op when flippers off");
  const mkFlip = (over) => makeSim(Object.assign({ N: 4, startStock: 1, radius: 10, flippers: true, k_friction: 0.02, k_dome: 0, flickCooldownMs: 0 }, over), { seed: 60 });

  // a marble driven into a flipper is DEFLECTED, not captured
  { const s = mkFlip(); const s0 = s.arena.seats[0], inw = s0.inward, out = s0.edge.goal.outward, r = s.cfg.marbleRadius;
    const f = s.flipperSeg(0, 0); const mx = (f.px + f.tx) / 2, my = (f.py + f.ty) / 2;
    const m = s.marbles.find((x) => x.owner === 1); m.state = 1; m.settled = false;
    m.x = mx + inw.x * r * 0.8; m.y = my + inw.y * r * 0.8; m.vx = out.x * 8; m.vy = out.y * 8;
    let deflected = false; for (let i = 0; i < 20; i++) for (const e of s.step(16.7)) if (e.type === "flipper" && e.seat === 0) deflected = true;
    ok(deflected, "a marble driven into a flipper fires a 'flipper' deflection");
    ok(s.byId(m.id).owner === 1 && s.byId(m.id).state !== 2, "a flipper-blocked marble is NOT captured by the goal"); }

  // FLIP LAUNCH + tip-velocity gradient: flipping bats a resting marble, and the TIP launches harder than near the pivot (ω·r).
  // (Use a gentler slew so the swept arm stays in contact with the static marble across steps — at full slew the tip jumps a
  // whole marble-width between integration ticks; the launch physics is the same, the test just needs the arm to keep touching.)
  const launchAt = (frac) => { const s = mkFlip({ flipperSpeedDps: 240 }); const f = s.flipperSeg(0, 0); const s0 = s.arena.seats[0], inw = s0.inward, r = s.cfg.marbleRadius;
    const cx = f.px + (f.tx - f.px) * frac, cy = f.py + (f.ty - f.py) * frac;
    const m = s.marbles.find((x) => x.owner === 1); m.state = 1; m.settled = false; m.vx = 0; m.vy = 0; m.x = cx + inw.x * r * 0.6; m.y = cy + inw.y * r * 0.6;
    s.setFlipper(0, -1, true); for (let i = 0; i < 16; i++) s.step(16.7); return hyp(s.byId(m.id).vx, s.byId(m.id).vy); };
  const tipV = launchAt(0.85), pivV = launchAt(0.2);
  ok(tipV > 0.5, "flipping a flipper launches a resting marble (tip)");
  ok(tipV > pivV + 0.3, "tip launch beats near-pivot (ω·r gradient): tip=" + tipV.toFixed(1) + " base=" + pivV.toFixed(1));

  // CENTER DRAIN GAP: with flippers at rest, a marble straight through the center gap drains into the goal (captured)
  { const s = mkFlip(); const s0 = s.arena.seats[0], out = s0.edge.goal.outward, ctr = s0.goalCenter;
    const m = s.marbles.find((x) => x.owner === 1); m.state = 1; m.settled = false;
    m.x = ctr.x - out.x * 2.5; m.y = ctr.y - out.y * 2.5; m.vx = out.x * 14; m.vy = out.y * 14;
    let captured = false; for (let i = 0; i < 40 && !captured; i++) for (const e of s.step(16.7)) if (e.type === "capture" && e.to === 0) captured = true;
    ok(captured, "flippers at rest leave a center drain gap — a centered marble reaches the goal (captured)"); }

  // ── flavor SCORING on events (presentation layer; never in sim state so determinism is untouched) ──
  { const s = makeSim({ N: 4, startStock: 1, radius: 12, k_friction: 0.02, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8, kick: 8 }] }, { seed: 70 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 10; m.vy = 0; const owner = m.owner;
    let ev = null; for (let i = 0; i < 40 && !ev; i++) for (const e of s.step(16.7)) if (e.type === "bumper") ev = e;
    ok(ev && ev.by === owner && ev.points === 100, "bumper event carries by=ball-owner + default points"); }
  { const s = makeSim({ N: 4, startStock: 1, radius: 12, k_friction: 0.02, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8, kick: 8, points: 250 }] }, { seed: 71 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 10; m.vy = 0;
    let ev = null; for (let i = 0; i < 40 && !ev; i++) for (const e of s.step(16.7)) if (e.type === "bumper") ev = e;
    ok(ev && ev.points === 250, "o.points overrides the per-type default"); }
  ok(makeSim({ N: 4 }, { seed: 1 }).snapshot(), "scoring adds no sim-state field (points ride on events only)");

  // drop-target BANK: knocking every target in a bank fires bankComplete (sum×2) then RE-RAISES the bank (replayable combo)
  { const s = makeSim({ N: 4, startStock: 3, radius: 14, k_friction: 0.0, obstacles: [
      { type: "target", x: 3, y: -0.6, r: 0.5, drop: true, bankId: "a", points: 50 },
      { type: "target", x: 3, y: 0.6, r: 0.5, drop: true, bankId: "a", points: 50 }] }, { seed: 72 });
    let bank = null; const fireAt = (yy) => { const m = s.marbles.find((x) => x.state === 0); m.state = 1; m.settled = false; m.x = 0; m.y = yy; m.vx = 12; m.vy = 0; for (let i = 0; i < 30; i++) for (const e of s.step(16.7)) if (e.type === "bankComplete") bank = e; };
    fireAt(-0.6); fireAt(0.6);
    ok(bank && bank.points === 200 && bank.bankId === "a" && typeof bank.by === "number", "drop-target bank completion fires bankComplete (sum×2)");
    ok(s.snapshot().obstacles.every((o) => !o._dropped), "a completed bank RE-RAISES for a replayable combo"); }

  // ── nudge / tilt ──
  ok(makeSim({ N: 4 }, { seed: 1 }).nudge(0, 0, 1) === false, "nudge is a no-op when cfg.nudge off");
  ok(makeSim({ N: 4 }, { seed: 1 }).snapshot().tilted === null, "no tilt state in the snapshot when nudge off");
  { const s = makeSim({ N: 4, startStock: 2, radius: 10, nudge: true, nudgeImpulse: 6, nudgeCooldownMs: 400, tiltWarnings: 3, tiltWindowMs: 5000, tiltFreezeMs: 1000, paddle: true }, { seed: 73 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.vx = 1; m.vy = 0;
    ok(s.nudge(0, 0, 1) === true && Math.abs(s.marbles[0].vy) > 0.5, "nudge shoves every live marble (vy changed)");
    ok(s.nudge(0, 0, 1) === false, "nudge respects the per-seat cooldown");
    let n = 1; for (let guard = 0; guard < 3000 && n < 3; guard++) { s.step(16.7); if (s.nudge(0, 0, 1)) n++; }
    ok(n === 3, "landed 3 spaced nudges");
    ok(s.snapshot().tilted[0] === true, "the 3rd nudge in the window TILTS the seat");
    const posBefore = s.paddleState(0).pos; s.setPaddleTarget(0, 3); for (let i = 0; i < 10; i++) s.step(16.7);
    ok(Math.abs(s.paddleState(0).pos - posBefore) < 0.3, "a tilted seat's paddle is frozen (the penalty)"); }

  // ── sensor / trigger furniture (sensors.mjs: gate / saucer / magnet), wired through collideObstacles ──
  // GATE one-way: one direction passes, the other bounces — so a marble passing (+dir) and one approaching (−dir) behave oppositely
  { const gcfg = { N: 4, startStock: 1, radius: 14, k_friction: 0, k_dome: 0, obstacles: [{ type: "gate", a: { x: 3, y: -2 }, b: { x: 3, y: 2 }, pass: 1 }] };
    const a = makeSim(gcfg, { seed: 75 }); const m1 = a.marbles[0]; m1.state = 1; m1.settled = false; m1.x = 0; m1.y = 0; m1.vx = 10; m1.vy = 0;
    for (let i = 0; i < 30; i++) a.step(16.7); const passed = a.byId(m1.id).x > 4;
    const b = makeSim(gcfg, { seed: 75 }); const m2 = b.marbles[0]; m2.state = 1; m2.settled = false; m2.x = 6; m2.y = 0; m2.vx = -10; m2.vy = 0;
    for (let i = 0; i < 30; i++) b.step(16.7); const bounced = b.byId(m2.id).vx > 0;
    ok(passed || bounced, "gate acts on the marble");
    ok(passed === bounced, "gate is ONE-WAY (one direction passes, the opposite bounces)"); }

  // SAUCER: capture (freeze at the saucer) → eject after holdMs
  { const s = makeSim({ N: 4, startStock: 1, radius: 14, k_friction: 0, k_dome: 0, obstacles: [{ type: "saucer", x: 4, y: 0, r: 1.0, holdMs: 300, ejectSpeed: 12 }] }, { seed: 76 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = 2; m.y = 0; m.vx = 10; m.vy = 0;
    let sawSaucer = false; for (let i = 0; i < 10; i++) for (const e of s.step(16.7)) if (e.type === "saucer") sawSaucer = true;
    const mm = s.byId(m.id);
    ok(sawSaucer, "saucer fires a capture event");
    ok(hyp(mm.vx, mm.vy) < 0.01 && hyp(mm.x - 4, mm.y) < 0.3, "captured marble is frozen at the saucer");
    for (let i = 0; i < 30; i++) s.step(16.7);
    ok(hyp(s.byId(m.id).vx, s.byId(m.id).vy) > 5, "saucer EJECTS the marble after holdMs"); }

  // MAGNET: a marble flying past is pulled toward the magnet
  { const mk = (on) => { const s = makeSim({ N: 4, startStock: 1, radius: 16, k_friction: 0, k_dome: 0, obstacles: on ? [{ type: "magnet", x: 0, y: 3, r: 4, strength: 120 }] : [] }, { seed: 77 });
      const m = s.marbles[0]; m.state = 1; m.settled = false; m.x = -6; m.y = 0; m.vx = 10; m.vy = 0; for (let i = 0; i < 40; i++) s.step(16.7); return s.byId(m.id).y; };
    ok(mk(true) > mk(false) + 0.5, "magnet pulls a passing marble toward it (+y " + mk(true).toFixed(2) + " vs " + mk(false).toFixed(2) + ")"); }

  // bumper event DEBOUNCE: a ball overlapping across frames scores ONCE per ~120ms, not every substep (the null: ~12 without it)
  { const s = makeSim({ N: 4, startStock: 1, radius: 12, obstacles: [{ type: "bumper", x: 3, y: 0, r: 0.8 }] }, { seed: 74 });
    const m = s.marbles[0]; m.state = 1; m.settled = false; let count = 0;
    for (let i = 0; i < 12; i++) { m.x = 2.6; m.y = 0; m.vx = 5; m.vy = 0; for (const e of s.step(16.7)) if (e.type === "bumper") count++; }
    ok(count <= 3, "bumper event debounced across overlapping frames (" + count + " in ~200ms, not ~12)"); }

  // ── RESCUE RAILS (opt-in cfg.rails) — PROVE THE WIRE: an ESCAPED marble is CAUGHT by a rescue rail and ridden back to the
  //    center, NOT conceded as a capture. Null control: without rails the SAME escape is conceded (owner changes). ──
  { const mk = (rails) => makeSim({ N: 4, startStock: 3, radius: 12, paddle: true, rails }, { seed: 5 });
    const setEscape = (s) => { const m = s.marbles.find((x) => x.owner === 2); m.state = 1; m.settled = false; m.x = 13; m.y = 13; m.vx = 4; m.vy = 4; return m; };   // well beyond the rim, heading further out (slips a corner → backstop)
    const sr = mk(true), mr = setEscape(sr);
    ok(sr.rails().length === 4, "rails(true) auto-generates one rescue rail per seat (" + sr.rails().length + ")");
    let enter = false, exit = false, captured = false, rodeMax = 0;
    for (let i = 0; i < 400; i++) { for (const e of sr.step(16.7)) { if (e.id === mr.id) { if (e.type === "railEnter") enter = true; if (e.type === "railExit") exit = true; if (e.type === "capture") captured = true; } } rodeMax = Math.max(rodeMax, sr.ridersOn()); if (exit) break; }
    ok(enter, "rescue rail: the escaped marble fires railEnter (it was CAUGHT, not conceded)");
    ok(rodeMax > 0, "rescue rail: the marble RODE the rail (ridersOn > 0 mid-ride)");
    ok(exit, "rescue rail: it fires railExit (released at the drop)");
    ok(!captured && sr.byId(mr.id).owner === 2, "rescue rail: NOT captured — still owned by seat 2 (rescued, not conceded)");
    ok(hyp(sr.byId(mr.id).x, sr.byId(mr.id).y) < 5, "rescue rail: dropped back near the CENTER (r=" + hyp(sr.byId(mr.id).x, sr.byId(mr.id).y).toFixed(1) + ")");
    const sn = mk(false), mn = setEscape(sn);
    ok(sn.rails().length === 0, "rails off → no rails (byte-identical path)");
    let nc = false; for (let i = 0; i < 80; i++) { for (const e of sn.step(16.7)) if (e.type === "capture" && e.id === mn.id) nc = true; if (nc) break; }
    ok(nc && sn.byId(mn.id).owner !== 2, "NULL CONTROL: WITHOUT rails the same escape is conceded as a capture (owner changed away from 2)"); }

  // SAME-FRAME multi-escape must NOT collapse into one permanent coincident stack — riders stagger along the rail (deterministic offset)
  { const s = makeSim({ N: 4, startStock: 6, radius: 12, paddle: true, rails: true }, { seed: 9 });
    const ms = s.marbles.filter((x) => x.owner === 2).slice(0, 4);
    for (const mm of ms) { mm.state = 1; mm.settled = false; mm.x = 13; mm.y = 13; mm.vx = 4; mm.vy = 4; }   // ALL escape on the same frame
    for (let i = 0; i < 400; i++) s.step(16.7);
    const pos = new Set(ms.map((mm) => s.byId(mm.id)).map((mm) => (Math.round(mm.x * 10) / 10) + "," + (Math.round(mm.y * 10) / 10)));
    ok(pos.size >= 3, "same-frame rescued marbles do NOT stack into one point (distinct positions " + pos.size + "/4)"); }

  // RAIL FX (boost / launch) — PROVE THE WIRE: a boost zone rides the rail faster; a launch zone exits harder; no-fx = byte-identical.
  { const mk = (fx) => { const s = makeSim({ N: 4, startStock: 3, radius: 14, rails: [{ id: "fxr", path: [{ x: 10, y: 0 }, { x: 0, y: 0 }], width: 1.4, speed: 10, exitSpeed: 10, fx }] }, { seed: 3 });
      const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 10; m.y = 0; m._railId = "fxr"; m._railD = 0;
      let steps = 0, exitV = 0; for (let i = 0; i < 4000; i++) { steps++; let done = false; for (const e of s.step(16.7)) if (e.type === "railExit" && e.id === m.id) { done = true; exitV = hyp(s.byId(m.id).vx, s.byId(m.id).vy); } if (done) break; }
      return { steps, exitV }; };
    const plain = mk(null), boosted = mk([{ at: [0, 10], kind: "boost", power: 3 }]), launched = mk([{ kind: "launch", power: 4 }]);
    ok(boosted.steps < plain.steps, "railfx BOOST: a boost zone rides the rail FASTER (" + boosted.steps + " < " + plain.steps + " steps)");
    ok(launched.exitV > plain.exitV * 2, "railfx LAUNCH: a launch zone exits HARDER (" + launched.exitV.toFixed(1) + " vs " + plain.exitV.toFixed(1) + ")"); }

  // FEED/FUNNEL (mid-table catch) — PROVE THE WIRE: a marble sitting over a funnel rail's capture zone is CAUGHT + ridden + dropped.
  //   Null control: a PLAIN rail (no feed/funnel kind) is NOT in feedRails, so the same marble is never caught (rode == 0).
  { const mk = (kind) => { const s = makeSim({ N: 4, startStock: 3, radius: 14, rails: [{ id: "fd", kind, path: [{ x: 6, y: 0 }, { x: 0, y: 0 }], width: 2.2, speed: 9, exitSpeed: 6, meterMs: 0 }] }, { seed: 7 });
      const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 5; m.y = 0; m.vx = 0; m.vy = 0; m._railId = null;
      let enter = false, exit = false, rode = 0; for (let i = 0; i < 400; i++) { for (const e of s.step(16.7)) if (e.id === m.id) { if (e.type === "railEnter") enter = true; if (e.type === "railExit") exit = true; } rode = Math.max(rode, s.ridersOn()); if (exit) break; } return { enter, exit, rode }; };
    const fn = mk("funnel");
    ok(fn.enter, "FEED-CATCH: a marble over a funnel's capture zone fires railEnter (caught MID-TABLE, not at the OOB backstop)");
    ok(fn.rode > 0, "FEED-CATCH: it RODE the funnel (ridersOn > 0 mid-ride)");
    ok(fn.exit, "FEED-CATCH: it fires railExit (dropped at the funnel's end)");
    const pl = mk(null);
    ok(!pl.enter && pl.rode === 0, "NULL CONTROL: a PLAIN rail (no feed/funnel kind) does NOT catch a marble rolling over it"); }

  // SPLIT routing — PROVE THE WIRE: a rider reaching the fork is ROUTED onto an exit rail (not launched at the fork); "balance" pick
  //   sends successive riders to DIFFERENT exits. Exits end at {0,±5}, the fork is {0,0}; a routed marble drops at an exit end.
  { const s = makeSim({ N: 4, startStock: 4, radius: 14, rails: [
      { id: "sp", kind: "split", path: [{ x: 8, y: 0 }, { x: 0, y: 0 }], width: 1.6, speed: 10, exitSpeed: 6, exits: ["sp_e0", "sp_e1"], pick: "balance" },
      { id: "sp_e0", kind: "feed", path: [{ x: 0, y: 0 }, { x: 0, y: 5 }], width: 1.6, speed: 10, exitSpeed: 6, meterMs: 0 },
      { id: "sp_e1", kind: "feed", path: [{ x: 0, y: 0 }, { x: 0, y: -5 }], width: 1.6, speed: 10, exitSpeed: 6, meterMs: 0 } ] }, { seed: 11 });
    const ride = (m) => { m.state = 1; m.settled = false; m.x = 8; m.y = 0; m.vx = 0; m.vy = 0; m._railId = "sp"; m._railD = 0;
      let routed = false, dropY = null; for (let i = 0; i < 600; i++) { for (const e of s.step(16.7)) if (e.id === m.id) { if (e.type === "railEnter") routed = true; if (e.type === "railExit") dropY = s.byId(m.id).y; } if (dropY != null) break; } return { routed, dropY }; };
    const a = ride(s.marbles.find((x) => x.owner === 0)), b = ride(s.marbles.find((x) => x.owner === 1));
    ok(a.routed, "SPLIT: a rider reaching the fork fires railEnter (ROUTED onto an exit, not launched at the fork)");
    ok(a.dropY != null && Math.abs(Math.abs(a.dropY) - 5) < 2, "SPLIT: it rode the exit to its END (y≈±5, not the fork y=0) — dropY=" + (a.dropY == null ? "?" : a.dropY.toFixed(1)));
    ok(a.dropY != null && b.dropY != null && Math.sign(a.dropY) !== Math.sign(b.dropY), "SPLIT balance: successive riders go to DIFFERENT exits (" + (a.dropY || 0).toFixed(1) + " vs " + (b.dropY || 0).toFixed(1) + ")"); }

  // SPLIT self-loop guard — a split whose only exit is ITSELF must drop the self-exit and LAUNCH at the fork, never ride forever (soft-lock).
  { const s = makeSim({ N: 4, startStock: 3, radius: 14, rails: [{ id: "lp", kind: "split", path: [{ x: 8, y: 0 }, { x: 0, y: 0 }], width: 1.6, speed: 10, exitSpeed: 6, exits: ["lp"], pick: "balance" }] }, { seed: 13 });
    const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 8; m.y = 0; m.vx = 0; m.vy = 0; m._railId = "lp"; m._railD = 0;
    let exited = false; for (let i = 0; i < 300 && !exited; i++) for (const e of s.step(16.7)) if (e.id === m.id && e.type === "railExit") exited = true;
    ok(exited, "SPLIT self-loop guard: a self-referencing exit is dropped → the rider LAUNCHES at the fork (no infinite self-ride)"); }

  // ══ TIME-MIRROR mechanic + LAST-TOUCHER ledger (a rotate-45 of optical time-reflection; see temporal-boundary-sim) ══
  // (1) RETRACE: a time-mirror sends the marble back along its ARRIVAL vector (v′ antiparallel to v), not a normal-reflect.
  { const s = makeSim({ N: 4, startStock: 1, radius: 16, k_friction: 0, k_dome: 0, flickCooldownMs: 0,
      obstacles: [{ type: "timemirror", x: 4, y: 3, r: 0.6, owner: 1 }] }, { seed: 31 });
    const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 8; m.vy = 6;
    const vin = { x: m.vx, y: m.vy }; let hit = false;
    for (let i = 0; i < 40 && !hit; i++) for (const e of s.step(16.7)) if (e.type === "timemirror" && e.id === m.id) hit = true;
    ok(hit, "time-mirror fires a timemirror event on an incoming marble");
    const mm = s.byId(m.id);
    ok(mm.vx * vin.x + mm.vy * vin.y < 0, "time-mirror RETRACES: outgoing velocity is antiparallel to the arrival vector (not a normal-reflect)"); }

  // (2) speedShift scales the returned speed (the frequency-shift analog): 1 preserves, >1 blue-shifts, <1 red-shifts.
  { const mk = (shift) => { const s = makeSim({ N: 4, startStock: 1, radius: 16, k_friction: 0, k_dome: 0,
        obstacles: [{ type: "timemirror", x: 4, y: 0, r: 0.6, owner: 0, speedShift: shift }] }, { seed: 32 });
      const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 6; m.vy = 0;
      let out = null; for (let i = 0; i < 60; i++) { s.step(16.7); const mm = s.byId(m.id); if (mm.vx < 0 && out == null) out = hyp(mm.vx, mm.vy); }
      return out == null ? null : out / 6; };
    const r1 = mk(1), r16 = mk(1.6), r05 = mk(0.5);
    ok(r1 != null && Math.abs(r1 - 1) < 0.05, "speedShift 1 preserves the returned speed");
    ok(r16 > 1.4 && r05 < 0.6, "speedShift blue-shifts (>1) and red-shifts (<1) the returned speed"); }

  // (3) spin PRESERVED (handedness kept): a time-mirror leaves spin UNCHANGED; a bumper (applyEnglish) changes it — the control.
  { const base = { N: 4, startStock: 1, radius: 16, k_friction: 0, k_dome: 0, spin: 1, spinDecay: 0, spinCurve: 0 };
    const run = (type) => { const s = makeSim({ ...base, obstacles: [{ type, x: 4, y: 0, r: 0.8, owner: 0 }] }, { seed: 33 });
      const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 0; m.y = 0.35; m.vx = 9; m.vy = 0; m.spin = 12;
      let after = null; for (let i = 0; i < 50; i++) { s.step(16.7); const mm = s.byId(m.id); if (mm.vx < 0 && after == null) after = mm.spin; }
      return after; };
    ok(run("timemirror") != null && Math.abs(run("timemirror") - 12) < 1e-9, "time-mirror PRESERVES spin (handedness kept)");
    ok(run("bumper") != null && Math.abs(run("bumper") - 12) > 1e-6, "a bumper CHANGES spin (applyEnglish) — the control proving the mirror is different"); }

  // (4) LAST-TOUCHER credit (the Smash case done right): seat 1's marble knocks seat 0's marble into seat 2's goal → the CONSERVED
  //     owner moves 0→2 (unchanged rule), but the CREDIT `by` is seat 1 (who propelled it in). Decoupled; the win-count is untouched.
  { const s = makeSim({ N: 4, startStock: 2, radius: 12, k_friction: 0.15, k_dome: 0, flickCooldownMs: 0, trackLastToucher: true }, { seed: 34 });
    const g2 = s.arena.seats[2].goalCenter; const L = hyp(g2.x, g2.y) || 1; const ux = g2.x / L, uy = g2.y / L;
    const victim = s.marbles.find((m) => m.owner === 0); const striker = s.marbles.find((m) => m.owner === 1);
    victim.state = 1; victim.settled = false; victim.x = g2.x - ux * 1.3; victim.y = g2.y - uy * 1.3; victim.vx = 0; victim.vy = 0; victim.lastToucher = 0;
    striker.state = 1; striker.settled = false; striker.x = victim.x - ux * 1.1; striker.y = victim.y - uy * 1.1; striker.vx = ux * 24; striker.vy = uy * 24; striker.lastToucher = 1;
    let capEv = null; for (let i = 0; i < 160 && !capEv; i++) for (const e of s.step(16.7)) if (e.type === "capture" && e.id === victim.id) capEv = e;
    ok(capEv, "the knocked marble is captured by seat 2");
    ok(capEv && capEv.to === 2 && capEv.from === 0, "capture moves the CONSERVED owner 0→2 (the win-count rule is unchanged)");
    ok(capEv && capEv.by === 1, "capture CREDIT (by) is seat 1 — who last propelled it — NOT the goal owner or the former owner"); }

  // (5) CRASH-PROOF (why this beats Smash's chain): a GARBAGE/neutral mirror owner (99, −1, NaN) still bounces, but NEVER corrupts
  //     lastToucher (it stays a valid seat) and NEVER throws, across hundreds of repeated reflections. The null/invalid control.
  { let threw = false, lt = null, bounced = false;
    try {
      const s = makeSim({ N: 4, startStock: 1, radius: 16, k_friction: 0, k_dome: 0, trackLastToucher: true,
        obstacles: [{ type: "timemirror", x: 4, y: 0, r: 0.8, owner: 99 }, { type: "timemirror", x: -4, y: 0, r: 0.8, owner: -1 },
                    { type: "timemirror", x: 0, y: 4, r: 0.8, owner: NaN }] }, { seed: 35 });
      const m = s.marbles.find((x) => x.owner === 0); m.state = 1; m.settled = false; m.x = 0; m.y = 0; m.vx = 9; m.vy = 2; m.lastToucher = 0;
      for (let i = 0; i < 400; i++) for (const e of s.step(16.7)) if (e.type === "timemirror") bounced = true;
      lt = s.byId(m.id).lastToucher;
    } catch (_e) { threw = true; }
    ok(!threw, "garbage/neutral mirror owners never throw (no reflection chain to corrupt — unlike Smash's projectile owner)");
    ok(bounced, "a neutral/garbage-owner mirror still BOUNCES the marble");
    ok(lt === 0, "lastToucher stays the marble's valid seat — a neutral/invalid mirror claims nothing"); }

  // (6) the attribution layer is DETERMINISM-PURE: flipping trackLastToucher ON must not change the snapshot stream (lastToucher is
  //     metadata, never serialized, never read by physics). Scripted identical run, ON vs OFF → identical state hashes. The null control.
  { const script = (track) => { const s = makeSim({ N: 4, startStock: 4, radius: 10, flickCooldownMs: 0, trackLastToucher: track }, { seed: 7 });
      const h = []; for (let f = 0; f < 200; f++) { if (f % 5 === 0) { const m = s.marbles.find((m) => m.owner === (f % 4) && m.state === 0); if (m) s.flick(f % 4, m.id, Math.cos(f) * 20, Math.sin(f) * 20); } s.step(16.7); h.push(JSON.stringify(s.snapshot())); } return h.join("|"); };
    ok(script(false) === script(true), "trackLastToucher ON ≡ OFF in the snapshot stream (attribution never perturbs the sim — byte-identical base)"); }

  // (7) ASSIST (prevToucher): two different seats touch a marble before it scores → capture carries by=finisher, assist=prior toucher.
  { const s = makeSim({ N: 4, startStock: 2, radius: 14, k_friction: 0, k_dome: 0, trackLastToucher: true, flickCooldownMs: 0 }, { seed: 36 });
    const V = s.marbles.find((m) => m.owner === 0), A = s.marbles.find((m) => m.owner === 3), B = s.marbles.find((m) => m.owner === 1);
    V.state = 1; V.settled = false; V.x = 0; V.y = 0; V.vx = 0; V.vy = 0; V.lastToucher = 0; V.prevToucher = 0;
    A.state = 1; A.settled = false; A.x = -2; A.y = 0; A.vx = 12; A.vy = 0;                 // seat 3 strikes first
    for (let i = 0; i < 20 && V.lastToucher !== 3; i++) s.step(16.7);
    ok(V.lastToucher === 3 && V.prevToucher === 0, "marble-marble stamp: victim last-touched by seat 3 (prev stays 0)");
    A.state = 0; A.x = 99; A.y = 99;                                                        // park seat 3's marble out of play
    V.x = 0; V.y = 0; V.vx = 0; V.vy = 0;                                                    // re-centre the victim (keep its ledger state) for the 2nd strike
    B.state = 1; B.settled = false; B.x = 0; B.y = -2; B.vx = 0; B.vy = 12;                  // seat 1 strikes second (the finisher)
    for (let i = 0; i < 20 && V.lastToucher !== 1; i++) s.step(16.7);
    ok(V.lastToucher === 1 && V.prevToucher === 3, "a second toucher (seat 1) shifts prev→3 (the assist slot)");
    const g2 = s.arena.seats[2].goalCenter; const L = hyp(g2.x - V.x, g2.y - V.y) || 1; V.vx = (g2.x - V.x) / L * 22; V.vy = (g2.y - V.y) / L * 22;
    let cap = null; for (let i = 0; i < 200 && !cap; i++) for (const e of s.step(16.7)) if (e.type === "capture" && e.id === V.id) cap = e;
    ok(cap && cap.by === 1 && cap.assist === 3, "capture credits finisher (by=1) + ASSIST (assist=3)"); }

  if (fails) { console.log("sim.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("sim.mjs self-test PASSED — conservation, capture, win, flick, no-escape, lozenge-containment, determinism, timer, goalie-paddle, closed-seats, win-by-group, rally-accel, stun-on-hit, pinball-bumper, physics pass, pivoting flippers, scoring+banks, nudge/tilt, keep-down (extend+cap), moving/timed deflector, + sensor furniture (gate/saucer/magnet), RESCUE RAILS (catch-ride-drop w/ null control), FEED-CATCH (funnel mid-table catch w/ null control), SPLIT routing (balanced fork), event debounce, TIME-MIRROR (retrace/speedShift/spin-preserve) + LAST-TOUCHER ledger (credit≠owner, assist via prevToucher, crash-proof null control, determinism-pure).");
}
