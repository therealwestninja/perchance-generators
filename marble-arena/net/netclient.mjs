// marble-arena/net/netclient.mjs — the client side of multiplayer (SPEC §5.2): wraps a socket (real root.createServerSocket()
// OR the emulator), runs the join handshake, sends FLICK inputs, and decodes the server's MARBLE_STATE into a SIM-SHAPED facade
// (.arena/.cfg/.marbles/.snapshot()/.counts()/.winner/.flick/.canFlick) so render.mjs + input.mjs + hud.mjs consume it with no
// changes. Positions are interpolated between the last two server snapshots so 25 Hz state reads as smooth motion.

import { makeConfig } from "../engine/config.mjs";
import { buildArena } from "../engine/geometry.mjs";
import { encodeFlick, encodePaddleTarget, decodeFrame } from "./protocol.mjs";

export function makeNetClient(sock, opts) {
  const o = opts || {};
  const now = o.now || (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  let cfg = makeConfig(o.cfg || {});
  let arena = buildArena(cfg);
  let seat = o.seat == null ? 0 : o.seat;
  let matchId = o.matchId || null, joinCode = o.joinCode || null, hostId = null, you = null;
  let roster = [];
  let winner = null, started = false;
  let counts = new Array(arena.N).fill(0);
  let paddles = null;                            // per-seat paddle positions from the server (PADDLES frame)
  const events = [];                             // capture/win events for the FX layer (drained by pull())
  let flickCooldownUntil = 0;

  // interpolation buffer: two most recent marble states + the local time each arrived
  let cur = null, prev = null, curAt = 0, prevAt = 0;
  let riders = [];                               // marbles on a rail this frame (id, railIdx, d) — mapped to the render shape in snapshot()
  const interval = () => 1000 / cfg.broadcastHz;

  function onControl(obj) {
    if (!obj || typeof obj !== "object") return;
    if (obj.t === "ROSTER" || obj.t === "START") {
      if (obj.cfg) { cfg = makeConfig(obj.cfg); arena = buildArena(cfg); counts = new Array(arena.N).fill(0); }
      if (obj.roster) roster = obj.roster; if (obj.hostId) hostId = obj.hostId;
      if (obj.t === "ROSTER" && typeof o.onRoster === "function") { try { o.onRoster(roster); } catch (_e) {} }
      if (obj.t === "START") { winner = null; started = true; events.push({ type: "match_start" }); if (typeof o.onStart === "function") { try { o.onStart(); } catch (_e) {} } }
    } else if (obj.t === "LEFT") { if (obj.roster) roster = obj.roster; events.push({ type: "left", seat: obj.seat }); if (typeof o.onRoster === "function") { try { o.onRoster(roster); } catch (_e) {} } }
    else if (obj.t === "SNAPSHOT") { if (obj.cfg) { cfg = makeConfig(obj.cfg); arena = buildArena(cfg); } if (obj.snapshot) ingestState(obj.snapshot.marbles); }
  }
  function ingestState(marbles, rs) {
    prev = cur; prevAt = curAt; cur = marbles; curAt = now();
    riders = Array.isArray(rs) ? rs : [];   // latest rail riders (id, railIdx, d) — the renderer lifts these onto the raised tube
    if (!prev) prev = cur, prevAt = curAt;
  }
  function onBinary(buf) {
    const f = decodeFrame(buf); if (!f) return;
    if (f.type === "marble_state") ingestState(f.marbles, f.riders);
    else if (f.type === "capture") events.push({ type: "capture", id: f.id, from: f.from, to: f.to, x: xyOf(f.id).x, y: xyOf(f.id).y });
    else if (f.type === "counts") counts = f.counts.slice();
    else if (f.type === "paddles") paddles = f.paddles.slice();
    else if (f.type === "match_over") { winner = f.winnerSeat; events.push({ type: "win", seat: f.winnerSeat }); }
    else if (f.type === "rejoin") rejoin();
  }
  function xyOf(id) { const m = (cur || []).find((x) => x.id === id); return m ? { x: m.x, y: m.y } : { x: 0, y: 0 }; }

  function onMessage(e) { const d = e && e.data; if (typeof d === "string") { try { onControl(JSON.parse(d)); } catch (_e) {} } else onBinary(d); }
  sock.addEventListener("message", onMessage);

  async function connect() {
    await sock.opened;
    if (o.create) { const r = JSON.parse(await sock.rpc.createMatch(JSON.stringify(o.cfg || {}))); matchId = r.matchId; joinCode = r.joinCode; }
    const j = JSON.parse(await sock.rpc.joinMatch(JSON.stringify({ matchId, joinCode, name: o.name || "Player" })));
    if (j.error) throw new Error("join: " + j.error);
    seat = j.seatIndex; you = j.you; hostId = j.hostId; if (j.cfg) { cfg = makeConfig(j.cfg); arena = buildArena(cfg); counts = new Array(arena.N).fill(0); }
    if (j.roster) roster = j.roster;
    return { seat, cfg, matchId, joinCode, isHost: you === hostId };
  }
  async function start() { return JSON.parse(await sock.rpc.startMatch()); }
  async function rejoin() { try { const r = JSON.parse(await sock.rpc.rejoin(JSON.stringify({ matchId, seat }))); onControl(r); } catch (_e) {} }

  // ── sim-shaped facade for render/input/hud ──
  function interpMarbles() {
    if (!cur) return [];
    const a = Math.max(0, Math.min(1.25, (now() - curAt) / interval()));   // slight extrapolation tolerance
    if (!prev || prev === cur) return cur.map((m) => ({ ...m }));
    const pm = new Map(prev.map((m) => [m.id, m]));
    return cur.map((m) => { const p = pm.get(m.id); if (!p) return { ...m }; return { id: m.id, owner: m.owner, state: m.state, vx: m.vx, vy: m.vy, x: p.x + (m.x - p.x) * a, y: p.y + (m.y - p.y) * a }; });
  }
  function snapshot() {
    const ms = interpMarbles();
    // map each rider's rail INDEX back to its string id via the shared cfg.rails, giving render.mjs the SAME {id, rail, d} shape as the
    // local path (so it lifts a rider onto the raised tube). Unknown index / rails-off → dropped (rides at floor, graceful).
    const rd = (riders.length && cfg && Array.isArray(cfg.rails))
      ? riders.map((r) => { const rr = cfg.rails[r.railIdx]; return rr ? { id: r.id, rail: rr.id, d: r.d } : null; }).filter(Boolean)
      : [];
    return { t: now(), winner, N: arena.N, counts: counts.slice(), marbles: ms, timeLeftMs: null, paddles: paddles ? paddles.slice() : null, riders: rd };
  }
  // goalie: project a world point onto a seat's edge → tangential paddle position; the current paddle segment (for input grab)
  function worldToPaddlePos(seat, x, y) { const g = arena.seats[seat].edge.goal; return (x - g.center.x) * g.dir.x + (y - g.center.y) * g.dir.y; }
  function paddleSeg(seat) {
    const s = arena.seats[seat], g = s.edge.goal, pos = (paddles && paddles[seat]) || 0;
    const hl = cfg.paddleHalfLenFrac * g.width;
    const cx = g.center.x + s.inward.x * cfg.paddleInset + g.dir.x * pos, cy = g.center.y + s.inward.y * cfg.paddleInset + g.dir.y * pos;
    return { ax: cx - g.dir.x * hl, ay: cy - g.dir.y * hl, bx: cx + g.dir.x * hl, by: cy + g.dir.y * hl, hl };
  }
  // steer MY paddle (the server derives the seat from this connection). pos=null → send NaN = release (paddle coasts to stop).
  function setPaddleTarget(_seat, pos) { try { sock.send(encodePaddleTarget(pos == null ? NaN : pos)); } catch (_e) {} }
  function flick(_seat, marbleId, ix, iy) {
    if (winner != null) return false;
    // light local gate for UX only (server is authoritative): is it my marble + my cooldown?
    const mine = (cur || []).find((m) => m.id === marbleId && m.owner === seat);
    if (!mine) return false;
    if (now() < flickCooldownUntil) return false;
    flickCooldownUntil = now() + cfg.flickCooldownMs;
    try { sock.send(encodeFlick(marbleId, ix, iy)); } catch (_e) { return false; }
    return true;
  }
  function pull() { const e = events.slice(); events.length = 0; return e; }

  return {
    connect, start, rejoin, flick, snapshot, pull, setPaddleTarget, paddleSeg, worldToPaddlePos,
    get arena() { return arena; }, get cfg() { return cfg; }, get seat() { return seat; }, get winner() { return winner; },
    get marbles() { return cur || []; }, counts: () => counts.slice(),
    canFlick: (s) => winner == null && now() >= flickCooldownUntil, timeLeftMs: () => null,
    get roster() { return roster; }, get isHost() { return you != null && you === hostId; }, get started() { return started; },
    close() { try { sock.removeEventListener("message", onMessage); sock.close(); } catch (_e) {} },
  };
}
