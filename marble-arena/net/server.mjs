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
import { makeNetDiag } from "./netdiag.mjs";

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

  // SECURITY diagnostics: every open/closed decision at the untrusted edge routes here (counters + ring + console).
  // warn = a fail-CLOSED security reject; debug = a benign/expected drop (gated by ctx.debug); error = a caught edge exception.
  const diag = makeNetDiag({ log: ctx.log, debug: !!ctx.debug });

  // parse an untrusted rpc body WITHOUT throwing into the host (a malformed-JSON client must not crash the server). Fail CLOSED → {}.
  function safeParse(data, where) {
    if (data == null || data === "") return {};
    try { const v = JSON.parse(data); return (v && typeof v === "object") ? v : {}; }
    catch (_e) { diag.warn("bad-json", { rpc: where }); return {}; }
  }
  // is a given seat in a match currently held by a LIVE connection other than `exceptConnId`? (used to reject rejoin seat-theft)
  function seatHeldBy(matchId, seat, exceptConnId) {
    for (const [id, info] of conns) { if (id !== exceptConnId && info.matchId === matchId && info.seat === seat) return id; }
    return null;
  }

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
    // RIDERS: tag the marbles on a rail with their rail INDEX (into the shared cfg.rails) + arc-length, so each client can lift them
    // onto the raised rail tube. Index, not the string id, keeps the frame compact; both sides share the resolved cfg.rails order.
    const rails = (m.cfg && Array.isArray(m.cfg.rails)) ? m.cfg.rails : [];
    if (rails.length && typeof m.sim.riders === "function") {
      snap.riders = m.sim.riders().map((rd) => { let ri = 0xffff; for (let i = 0; i < rails.length; i++) if (rails[i].id === rd.rail) { ri = i; break; } return { id: rd.id, railIdx: ri, d: rd.d }; });
    }
    pubsub.publish(m.topic, encodeMarbleState(snap));
    if (snap.paddles) pubsub.publish(m.topic, encodePaddles(snap.paddles));
    if (!m._cTick || now() - m._cTick > 400) { pubsub.publish(m.topic, encodeCounts(m.sim.counts())); m._cTick = now(); }
  }

  self.rpc = {
    createMatch(ref, data) {
      const cfg = makeConfig(safeParse(data, "createMatch"));
      const matchId = rid("m_"), joinCode = rid("").slice(0, 4).toUpperCase();
      matches.set(matchId, { id: matchId, topic: topicOf(matchId), cfg, sim: null, bots: null, seats: [], roster: [], started: false, over: false, hostId: ref.conn.id, joinCode, handle: null });
      code2id.set(joinCode, matchId);
      return JSON.stringify({ matchId, joinCode });
    },
    joinMatch(ref, data) {
      const d = safeParse(data, "joinMatch");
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
      m.cfg = m.sim.cfg;   // the sim RESOLVES cfg.rails (true → spec array) onto its own cfg; adopt it so START broadcasts the resolved
                           // rail specs (clients can't run the sim, so without this their rail wireforms are DARK online).
      m.bots = _makeBots(m.sim, { humans: humans.concat(m.cfg.closedSeats || []), seed: (now() & 0xffff) >>> 0, skill: 0.7 });
      m.started = true; m.over = false;
      pubsub.publish(m.topic, JSON.stringify({ t: "START", cfg: m.cfg, roster: m.roster }));
      if (ctx.selfTick !== false) m.handle = schedule(() => stepMatch(m, 1000 / m.cfg.broadcastHz), 1000 / m.cfg.broadcastHz);
      return JSON.stringify({ ok: true });
    },
    rejoin(ref, data) {
      const d = safeParse(data, "rejoin");
      const m = matches.get(d.matchId); if (!m) return JSON.stringify({ error: "gone" });
      ref.conn.subscribe(m.topic);
      let info = conns.get(ref.conn.id);
      if (!info) {
        // a conn with no server-side record is claiming a seat. NEVER trust a client-supplied seat blindly (seat/identity spoof):
        // accept it only if it's a valid index AND that seat is not currently held by another LIVE connection — otherwise this
        // conn becomes a SPECTATOR (seat -1, can't flick). A legitimate reconnect to a VACATED seat still succeeds. Fail CLOSED.
        let seat = Number.isInteger(d.seat) && d.seat >= 0 && d.seat < m.cfg.N ? d.seat : -1;
        if (seat >= 0 && seatHeldBy(m.id, seat, ref.conn.id)) { diag.warn("rejoin-seat-occupied", { seat }); seat = -1; }
        else if (seat < 0 && d.seat != null) diag.warn("rejoin-bad-seat", { seat: d.seat });
        info = { conn: ref.conn, matchId: m.id, seat };
      }
      conns.set(ref.conn.id, info);
      return JSON.stringify({ t: "SNAPSHOT", cfg: m.cfg, roster: m.roster, started: m.started, seatIndex: info.seat, snapshot: m.sim ? m.sim.snapshot() : null });
    },
  };

  self.onopen = () => {};
  self.onmessage = (ref) => {
    // the WHOLE untrusted handler is wrapped: a hostile/garbage frame must never throw into the transport (fail-open-to-crash).
    try {
      const info = conns.get(ref.conn.id);
      if (!info) { diag.debug("rejoin-nudge", { conn: ref.conn.id }); try { ref.conn.send(new Uint8Array([1, T.REJOIN])); } catch (_e) { diag.error("rejoin-nudge-send", _e); } return; }  // tell unknown conn to rejoin
      const m = matches.get(info.matchId); if (!m || !m.started || m.over) { diag.debug("no-active-match", { seat: info.seat }); return; }
      const data = ref.data;
      if (typeof data === "string") { diag.debug("non-binary-message", { conn: ref.conn.id }); return; }   // control frames arrive via rpc/pubsub, not here

      const f = decodeFrame(data);
      // EXPLICIT WHITELIST — only the three client→server opcodes are honored; everything else fails CLOSED (dropped + logged),
      // so an UNKNOWN opcode, a forbidden server→client opcode (marble_state/…), a wrong build, or a corrupt frame can never act.
      if (!f || f.type === "corrupt") { diag.warn("corrupt-frame", null); return; }
      if (f.type === "bad-build") { diag.warn("bad-build", { build: f.build }); return; }       // wrong wire version / garbage client
      switch (f.type) {
        case "flick": {
          const okFlick = m.sim.flick(info.seat, f.marbleId, f.impX, f.impY);                    // flick() VALIDATES ownership/cooldown/finiteness
          if (!okFlick) diag.debug("flick-rejected", { seat: info.seat, marbleId: f.marbleId }); // benign (cooldown/own-gate) OR a rejected spoof
          return;
        }
        case "paddle_target": {
          if (m.sim.setPaddleTarget) m.sim.setPaddleTarget(info.seat, Number.isFinite(f.pos) ? f.pos : null);  // own seat; non-finite → release
          return;
        }
        case "tick": {   // Model-C host-driven tick (SPEC §5.3): ONLY from the host, ONLY when the server isn't self-ticking.
          if (ctx.selfTick === false && ref.conn.id === m.hostId) stepMatch(m, 1000 / m.cfg.broadcastHz);
          else diag.warn("tick-unauthorized", { host: ref.conn.id === m.hostId, selfTick: ctx.selfTick !== false });
          return;
        }
        default:        // unknown opcode, or a server→client-only type a client must never send → DROP + warn (the fail-CLOSED default)
          diag.warn("forbidden-opcode", { type: f.type });
          return;
      }
    } catch (e) { diag.error("onmessage", e); }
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
  return { _matches: matches, _conns: conns, stepMatch, _match: (id) => matches.get(id), diag };
}
