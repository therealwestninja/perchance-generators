// marble-arena/src/client.mjs — wires a game CORE (local authoritative sim+bots, OR a networked server facade) to the 3D
// renderer + flick input + HUD + juice/haptics in one requestAnimationFrame loop. The render/input/hud layers are source-
// agnostic: they consume a sim-shaped snapshot, so Phase 1 (local) and Phase 2 (online, net/netclient.mjs) share them.

import { makeSim } from "../engine/sim.mjs";
import { makeBots } from "../engine/bots.mjs";
import { MARBLE, SEAT_COLORS } from "../engine/config.mjs";
import { makeRenderer } from "./render.mjs";
import { makeInput } from "./input.mjs";
import { makeHud } from "./hud.mjs";
import { makeSfx } from "./sfx.mjs";
import { makeScore } from "./score.mjs";
import { makeKillfeed } from "./killfeed.mjs";
import { attachNudge } from "./nudge.mjs";

const vibrate = (ms) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (_e) {} };

// Build a unified CORE from either a local sim (+bots) or a net facade. render/input/hud only ever touch this.
function localCore(o) {
  const sim = makeSim(o.cfg, { seed: o.seed });
  const seat = o.seat == null ? 0 : o.seat;
  const mine = (o.controlSeats && o.controlSeats.length) ? o.controlSeats : [].concat(seat);   // exclude the whole controlled group from bots
  // difficulty (docs/bot-difficulty.md): a tier name/number or difficultyOf(seat) for mixed rosters; falls back to the legacy botSkill.
  // `governed` gives each bot a HIDDEN character + on-the-fly strategy governor (invisible to the player; see engine/botgovernor.mjs).
  const bots = o.vsBots === false ? { tick() {} } : makeBots(sim, { humans: mine, seed: o.seed, difficulty: o.difficulty, difficultyOf: o.difficultyOf, governed: o.governed, characterOf: o.characterOf, skill: o.botSkill == null ? 0.7 : o.botSkill });
  return {
    isNet: false, arena: sim.arena, cfg: sim.cfg, seat,
    marbles: () => sim.marbles, counts: () => sim.counts(), get winner() { return sim.winner; },
    canFlick: (s) => sim.canFlick(s), flick: (s, id, ix, iy) => sim.flick(s, id, ix, iy),
    snapshot: () => { const s = sim.snapshot(); s.timeLeftMs = sim.timeLeftMs(); s.riders = sim.riders(); return s; },   // riders: render lifts them onto the raised rail tube (local only; net path rides at floor)
    advance: (dt) => { bots.tick(sim); return sim.step(dt); },   // local = authoritative step here
    paddleEnabled: !!sim.cfg.paddle, paddleSeg: (s) => sim.paddleSeg(s), worldToPaddle: (s, x, y) => sim.worldToPaddlePos(s, x, y), setPaddleTarget: (s, p) => sim.setPaddleTarget(s, p),
    setFlipper: (s, side, active) => sim.setFlipper(s, side, active),
    nudge: (s, dx, dy) => sim.nudge(s, dx, dy),
    groupOf: (s) => sim.groupOf(s),
    sim,
  };
}
function netCore(net) {
  return {
    isNet: true, arena: net.arena, cfg: net.cfg, seat: net.seat,
    marbles: () => net.marbles, counts: () => net.counts(), get winner() { return net.winner; },
    canFlick: (s) => net.canFlick(s), flick: (s, id, ix, iy) => net.flick(s, id, ix, iy),
    snapshot: () => net.snapshot(),
    advance: () => net.pull(),                                    // online = server steps; we just drain events + render
    paddleEnabled: !!net.cfg.paddle, paddleSeg: (s) => net.paddleSeg(s), worldToPaddle: (s, x, y) => net.worldToPaddlePos(s, x, y), setPaddleTarget: (s, p) => net.setPaddleTarget(s, p),
    setFlipper: (s, side, active) => { if (net.setFlipper) net.setFlipper(s, side, active); },   // flipper/nudge over-the-wire = roadmap
    nudge: () => false,
    groupOf: (s) => s,
    net,
  };
}

export function makeClient(THREE, opts) {
  const o = opts || {};
  const canvas = o.canvas, hudMount = o.hudMount || canvas.parentElement;
  const core = o.net ? netCore(o.net) : localCore(o);
  // a player may control a GROUP of seats (2-player two-goal mode). controlSeats[0] is the primary (camera/paddle-grab).
  const controlSeats = (o.controlSeats && o.controlSeats.length) ? o.controlSeats.slice() : [core.seat];
  const seat = controlSeats[0], N = core.arena.N;
  const ctrlSet = new Set(controlSeats);
  // mirror sign per controlled seat: the primary moves 1:1, the others mirror (−1) so one gesture sweeps both goals coherently
  const mirrorSign = (s) => (s === seat ? 1 : -1);
  const render = makeRenderer(THREE, { canvas, arena: core.arena, cfg: core.cfg, seat, ballStyle: o.ballStyle, minFx: o.minFx, maxDpr: o.maxDpr, theme: o.theme, postfx: o.postfx });
  const myGroup = core.groupOf ? core.groupOf(seat) : seat;
  const hud = makeHud({ mount: hudMount, seat, N, mineSeats: controlSeats, myGroup, closedSeats: core.cfg.closedSeats });
  // sound (always; silent until a user gesture resumes the AudioContext) + score overlay (only when there's furniture to score)
  const sfx = makeSfx({ volume: 0.5 });
  const score = makeScore({ mount: (core.cfg.obstacles && core.cfg.obstacles.length) ? hudMount : null, seat, N, colors: SEAT_COLORS, allSeats: true });
  // KILL-FEED (last-toucher ledger): a short "who scored on whom (+assist)" feed, only when the sim is stamping credit (trackLastToucher)
  const killfeed = makeKillfeed({ mount: core.cfg.trackLastToucher ? hudMount : null, seat, N, colors: SEAT_COLORS });
  const resumeAudio = () => { sfx.resume(); window.removeEventListener("pointerdown", resumeAudio); window.removeEventListener("keydown", resumeAudio); };
  window.addEventListener("pointerdown", resumeAudio); window.addEventListener("keydown", resumeAudio);
  // NUDGE (cfg.nudge): Space / N shoves the table toward the field to save a drain — over-use TILTS your defense (sim-gated).
  function nudgeInward() { if (!core.nudge) return; const s = core.arena.seats[seat], inw = s ? s.inward : { x: 0, y: 1 }; if (core.nudge(seat, inw.x, inw.y)) vibrate(18); }
  function onNudgeKey(e) { if ((e.code === "Space" || e.code === "KeyN") && !e.repeat) nudgeInward(); }
  window.addEventListener("keydown", onNudgeKey);
  // MOBILE: a phone SHAKE does the same save-nudge (the sim gates cooldown + tilt). Only local (nudge-over-wire is roadmap);
  // DeviceMotion is armed on the first user gesture (iOS permission), and the binder is fail-open where motion is unavailable.
  const shake = (!core.isNet && core.cfg.nudge) ? attachNudge({ onNudge: nudgeInward }) : null;
  function armShake() { if (shake) shake.arm(); window.removeEventListener("pointerdown", armShake); }
  if (shake) window.addEventListener("pointerdown", armShake);

  // flickable = marbles owned by ANY of your controlled seats, in stock or at rest
  const flickable = () => core.marbles().filter((m) => ctrlSet.has(m.owner) && (m.state === MARBLE.inStock || (m.state === MARBLE.live && m.settled !== false))).map((m) => ({ id: m.id, x: m.x, y: m.y, owner: m.owner }));
  const ownerOf = (id) => { const m = core.marbles().find((x) => x.id === id); return m ? m.owner : seat; };
  const input = makeInput({
    el: canvas, cfg: core.cfg, screenToSim: render.screenToSim, getFlickable: flickable,
    onAim: (path) => render.showAim(path),
    onFlick: (id, ix, iy) => { if (core.flick(ownerOf(id), id, ix, iy)) vibrate(12); },   // flick on behalf of the marble's owning seat
    paddleEnabled: core.paddleEnabled,
    getPaddleSeg: core.paddleSeg ? () => core.paddleSeg(seat) : null,
    worldToPaddle: core.worldToPaddle ? (x, y) => core.worldToPaddle(seat, x, y) : null,
    // one paddle gesture steers EVERY controlled goal (mirrored on the others)
    onPaddleTarget: core.setPaddleTarget ? (pos) => { for (const s of controlSeats) core.setPaddleTarget(s, pos * mirrorSign(s)); } : null,
    onPaddleRelease: core.setPaddleTarget ? () => { for (const s of controlSeats) core.setPaddleTarget(s, null); } : null,
  });
  input.attach();

  // ── flipper controls (cfg.flippers): hold to flip. Keyboard A/← = left, D/→ = right; touch = bottom-left / bottom-right zones.
  // One gesture flips the matching flipper on every controlled goal (mirrored on the others, like the paddle).
  const flipPointers = {};
  function flipAll(side, active) { if (core.setFlipper) for (const s of controlSeats) core.setFlipper(s, side * mirrorSign(s), active); vibrate(active ? 8 : 0); }
  function onKeyDown(e) { if (!core.cfg.flippers || e.repeat) return; if (e.code === "ArrowLeft" || e.code === "KeyA") flipAll(-1, true); else if (e.code === "ArrowRight" || e.code === "KeyD") flipAll(1, true); }
  function onKeyUp(e) { if (!core.cfg.flippers) return; if (e.code === "ArrowLeft" || e.code === "KeyA") flipAll(-1, false); else if (e.code === "ArrowRight" || e.code === "KeyD") flipAll(1, false); }
  function onFlipDown(e) { if (!core.cfg.flippers) return; const w = canvas.clientWidth || window.innerWidth; let side = 0; if (e.clientX < w * 0.4) side = -1; else if (e.clientX > w * 0.6) side = 1; if (side) { flipPointers[e.pointerId] = side; flipAll(side, true); } }
  function onFlipUp(e) { const side = flipPointers[e.pointerId]; if (side) { flipAll(side, false); delete flipPointers[e.pointerId]; } }
  if (core.cfg.flippers) {
    window.addEventListener("keydown", onKeyDown); window.addEventListener("keyup", onKeyUp);
    canvas.addEventListener("pointerdown", onFlipDown); window.addEventListener("pointerup", onFlipUp); window.addEventListener("pointercancel", onFlipUp);
  }

  function fit() { render.resize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight); }
  window.addEventListener("resize", fit); fit();

  function tick(dt) {
    const events = core.advance(dt) || [];
    for (const e of events) {
      render.onEvent(e);
      sfx.onEvent(e);
      score.onEvent(e);
      killfeed.onEvent(e);
      if (e.type === "capture") vibrate(ctrlSet.has(e.to) ? [8, 20, 8] : 16);
      if (e.type === "win") vibrate([20, 40, 20, 40, 60]);
    }
    sfx.tick(dt); score.tick(dt); killfeed.tick(dt);
    const snap = core.snapshot();
    render.update(snap, dt);
    hud.update(snap);
    render.render();
    return events;
  }

  let raf = 0, last = 0, running = false;
  function frame(ts) { if (!running) return; const dt = last ? Math.min(60, ts - last) : 16.7; last = ts; tick(dt); raf = requestAnimationFrame(frame); }
  function start() { if (running) return; running = true; last = 0; raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); }
  function destroy() {
    stop(); input.detach(); hud.destroy(); window.removeEventListener("resize", fit);
    window.removeEventListener("pointerdown", resumeAudio); window.removeEventListener("keydown", resumeAudio); window.removeEventListener("keydown", onNudgeKey);
    if (shake) { shake.detach(); window.removeEventListener("pointerdown", armShake); }
    sfx.dispose(); score.destroy(); killfeed.destroy();
    try { if (render && render.dispose) render.dispose(); } catch (_e) {}   // free the GL scene/context (the menu relaunches on every start)
    if (core.cfg.flippers) { window.removeEventListener("keydown", onKeyDown); window.removeEventListener("keyup", onKeyUp); canvas.removeEventListener("pointerdown", onFlipDown); window.removeEventListener("pointerup", onFlipUp); window.removeEventListener("pointercancel", onFlipUp); }
    if (core.net) core.net.close();
  }

  return { start, stop, destroy, tick, core, sim: core.sim, net: core.net, render, hud, seat, N, score, flip: (side, active) => flipAll(side, active), nudge: (dx, dy) => core.nudge && core.nudge(seat, dx, dy) };
}
