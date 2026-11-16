// marble-arena/net/server.mjs — the AUTHORITATIVE multiplayer server (SPEC §5.2). This is exactly what goes in the Perchance
// <script type="text/x-server-plugin"> block (the bundler inlines config+geometry+sim+bots+protocol+this, stripped of imports).
// It owns the physics (reuses engine/sim.mjs — already clock-agnostic), validates FLICK inputs, and broadcasts packed state.
//
// The runtime is INJECTED via ctx so the SAME code runs under: (a) our in-process emulator (net/emulator.mjs, headless + browser
// tests), and (b) real Perchance (self/pubsub/conn/setInterval globals). ctx = { self, pubsub, now?, schedule?, makeSim?, makeBots? }.
//   self.rpc.<m>(ref,data) ; self.onopen/onmessage/onclose(ref) ; ref={conn,data} ; conn.id/.send/.subscribe ; pubsub.publish(topic,data)
//
// Clock (SPEC §5.3): ctx.schedule(fn,ms)→handle drives the tick. Default = setInterval (MODEL A, server self-ticks). If real
// Perchance can't self-tick, pass a schedule that no-ops and send a host TICK (0x04) — onmessage steps the match (MODEL C).

import { makeSim } from "../engine/sim.mjs";
import { makeBots } from "../engine/bots.mjs";
import { makeConfig } from "../engine/config.mjs";
import { encodeMarbleState, encodeCapture, encodeCounts, encodeMatchOver, encodePaddles, decodeFrame, T } from "./protocol.mjs";

export function installServer(ctx) {
  const self = ctx.self, pubsub = ctx.pubsub;
  const now = ctx.now || (() => Date.now());
  const schedule = ctx.schedule || ((fn, ms) => setInterval(fn, ms));
  const unschedule = ctx.unschedule || ((h) => clearInterval(h));
  const _makeSim = ctx.makeSim || makeSim;
  const _makeBots = ctx.makeBots || makeBots;

  const matches = new Map();    // matchId -> match
  const code2id = new Map();    // joinCode -> matchId
  const conns = new Map();      // conn.id -> { conn, matchId, seat, name }
  const rid = (p) => p + Math.random().toString(36).slice(2, 8);

  function topicOf(matchId) { return "match:" + matchId; }

  function stepMatch(m, dt) {
    if (!m.started || !m.sim) return;
    if (m.bots) m.bots.tick(m.sim);                 // server-side bots fill unoccupied seats
    const events = m.sim.step(dt);
    for (const e of events) {
      if (e.type === "capture") pubsub.publish(m.topic, encodeCapture(e.id, e.from, e.to));
      else if (e.type === "win") { pubsub.publish(m.topic, encodeMatchOver(e.seat)); m.over = true; if (m.handle != null) { unschedule(m.handle); m.handle = null; } }
    }
    const snap = m.sim.snapshot();
    pubsub.publish(m.topic, encodeMarbleState(snap));
    if (snap.paddles) pubsub.publish(m.topic, encodePaddles(snap.paddles));
    if (!m._cTick || now() - m._cTick > 400) { pubsub.publish(m.topic, encodeCounts(m.sim.counts())); m._cTick = now(); }
  }

  self.rpc = {
    createMatch(ref, data) {
      const cfg = makeConfig((data && JSON.parse(data)) || {});
      const matchId = rid("m_"), joinCode = rid("").slice(0, 4).toUpperCase();
      matches.set(matchId, { id: matchId, topic: topicOf(matchId), cfg, sim: null, bots: null, seats: [], roster: [], started: false, over: false, hostId: ref.conn.id, joinCode, handle: null });
      code2id.set(joinCode, matchId);
      return JSON.stringify({ matchId, joinCode });
    },
    joinMatch(ref, data) {
      const d = (data && JSON.parse(data)) || {};
      const matchId = d.matchId || code2id.get(String(d.joinCode || "").toUpperCase());
      const m = matches.get(matchId);
      if (!m) return JSON.stringify({ error: "no-match" });
      if (m.started) return JSON.stringify({ error: "in-progress" });
      if (m.seats.length >= m.cfg.N) return JSON.stringify({ error: "full" });
      const seat = m.seats.length;
      m.seats.push(ref.conn.id); m.roster.push({ seat, name: String(d.name || "P" + (seat + 1)) });
      conns.set(ref.conn.id, { conn: ref.conn, matchId, seat, name: d.name });
      ref.conn.subscribe(m.topic);
      pubsub.publish(m.topic, JSON.stringify({ t: "ROSTER", matchId, roster: m.roster, cfg: m.cfg, hostId: m.hostId }));
      return JSON.stringify({ seatIndex: seat, N: m.cfg.N, you: ref.conn.id, roster: m.roster, cfg: m.cfg, hostId: m.hostId });
    },
    startMatch(ref) {
      const info = conns.get(ref.conn.id); if (!info) return JSON.stringify({ error: "not-joined" });
      const m = matches.get(info.matchId); if (!m) return JSON.stringify({ error: "no-match" });
      if (ref.conn.id !== m.hostId) return JSON.stringify({ error: "not-host" });
      if (m.started) return JSON.stringify({ error: "started" });
      // empty-seat mode: fill seats without a human with bots (default), OR close/wall them (fillEmptyWithBots:false)
      const humans = m.roster.map((r) => r.seat);
      if (m.cfg.fillEmptyWithBots === false) {
        const empties = []; for (let s = 0; s < m.cfg.N; s++) if (!humans.includes(s)) empties.push(s);
        m.cfg = makeConfig(Object.assign({}, m.cfg, { closedSeats: empties }));
      }
      m.sim = _makeSim(m.cfg, { seed: (now() & 0xffff) >>> 0 });
      m.bots = _makeBots(m.sim, { humans: humans.concat(m.cfg.closedSeats || []), seed: (now() & 0xffff) >>> 0, skill: 0.7 });
      m.started = true; m.over = false;
      pubsub.publish(m.topic, JSON.stringify({ t: "START", cfg: m.cfg, roster: m.roster }));
      if (ctx.selfTick !== false) m.handle = schedule(() => stepMatch(m, 1000 / m.cfg.broadcastHz), 1000 / m.cfg.broadcastHz);
      return JSON.stringify({ ok: true });
    },
    rejoin(ref, data) {
      const d = (data && JSON.parse(data)) || {};
      const m = matches.get(d.matchId); if (!m) return JSON.stringify({ error: "gone" });
      ref.conn.subscribe(m.topic);
      const info = conns.get(ref.conn.id) || { conn: ref.conn, matchId: m.id, seat: (d.seat != null ? d.seat : -1) };
      conns.set(ref.conn.id, info);
      return JSON.stringify({ t: "SNAPSHOT", cfg: m.cfg, roster: m.roster, started: m.started, snapshot: m.sim ? m.sim.snapshot() : null });
    },
  };

  self.onopen = () => {};
  self.onmessage = (ref) => {
    const info = conns.get(ref.conn.id);
    if (!info) { try { ref.conn.send(new Uint8Array([1, T.REJOIN])); } catch (_e) {} return; }  // tell unknown conn to rejoin
    const m = matches.get(info.matchId); if (!m || !m.started || m.over) return;
    const data = ref.data;
    // binary hot path
    if (typeof data !== "string") {
      const f = decodeFrame(data);
      if (!f) return;
      if (f.type === "flick") { m.sim.flick(info.seat, f.marbleId, f.impX, f.impY); return; }   // server VALIDATES ownership/cooldown inside flick()
      if (f.type === "paddle_target") { if (m.sim.setPaddleTarget) m.sim.setPaddleTarget(info.seat, Number.isNaN(f.pos) ? null : f.pos); return; }   // goalie steer (own seat); NaN = release
      if (f.type === "unknown" && ctx.selfTick === false && ref.conn.id === m.hostId) stepMatch(m, 1000 / m.cfg.broadcastHz); // MODEL C host TICK
    }
  };
  self.onclose = (ref) => {
    const info = conns.get(ref.conn.id); if (!info) return;
    const m = matches.get(info.matchId);
    if (m) {
      m.seats = m.seats.filter((id) => id !== ref.conn.id);
      pubsub.publish(m.topic, JSON.stringify({ t: "LEFT", seat: info.seat }));
      if (!m.seats.length) { if (m.handle != null) unschedule(m.handle); matches.delete(m.id); code2id.delete(m.joinCode); }
    }
    conns.delete(ref.conn.id);
  };

  // exposed for tests / Model-C drivers (not used by the live Perchance block)
  return { _matches: matches, _conns: conns, stepMatch, _match: (id) => matches.get(id) };
}
