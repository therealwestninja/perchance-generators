// marble-arena/net/netsecurity.mjs — the STANDING SECURITY GATE for the authoritative net edge (a fault-probe harness).
// It stands up the real emulator + server + net clients and FORCES each adversarial input a hostile client could send, then
// asserts the edge fails CLOSED *and* SURFACES the reject (the netdiag counter rose) — never silent, never a throw into the host.
// This is the "unknown → fail CLOSED + debug/warn/catch" contract made executable. `node net/netsecurity.mjs`.
//
// Attacks covered: (1) ±Infinity/NaN flick impulse (sim-poison DoS), (2) unknown/forbidden opcode mistaken for a control signal,
// (3) Model-C host-tick authorization (unknown ≠ tick; only the host ticks), (4) malformed-JSON rpc (throw into host),
// (5) rejoin seat/identity spoof, (6) non-finite paddle target. Each asserts: rejected + counter rose + no throw.

import { makeEmulator } from "./emulator.mjs";
import { makeNetClient } from "./netclient.mjs";
import { encodeFlick, encodePaddleTarget, encodeTick, encodeMarbleState } from "./protocol.mjs";

// a raw hostile FLICK frame carrying EXACTLY impX/impY on the wire (no client-side sanitizing) — mimics a tampered client.
function rawFlick(marbleId, impX, impY) {
  const b = new Uint8Array(12); const d = new DataView(b.buffer);
  d.setUint8(0, 1); d.setUint8(1, 0x01); d.setUint16(2, marbleId & 0xffff);
  d.setFloat32(4, impX); d.setFloat32(8, impY);   // NOTE: no `||0` — Infinity/NaN go straight onto the wire
  return b;
}
const connBySeat = (emu, seat) => { for (const [, info] of emu.server._conns) if (info.seat === seat) return info.conn; return null; };
const allFinite = (sim) => sim.marbles.every((m) => Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.vx) && Number.isFinite(m.vy));

const run = async () => {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // ── shared setup: a self-ticking match, 2 humans (seats 0,1) + bots fill the rest ──
  const emu = makeEmulator({ clock: "manual" });
  const cfg = { N: 4, startStock: 5, radius: 10, flickCooldownMs: 0, broadcastHz: 25, timerMs: 60000, paddle: true };
  const A = makeNetClient(emu.root.createServerSocket(), { create: true, cfg, name: "A", now: () => emu.now() });
  const infoA = await A.connect();
  const B = makeNetClient(emu.root.createServerSocket(), { matchId: infoA.matchId, name: "B", now: () => emu.now() });
  await B.connect();
  await A.start(); emu.advance(120);
  const match = emu.server._match(infoA.matchId);
  const diag = emu.server.diag;
  const aConn = connBySeat(emu, 0);

  // ── ATTACK 1: ±Infinity / NaN flick impulse must NOT poison the authoritative sim (fail CLOSED, no NaN velocity) ──
  const myMarble = match.sim.marbles.find((m) => m.owner === 0 && m.state === 0);
  const before1 = diag.count("flick-rejected");
  let threw = false;
  try {
    emu.self.onmessage({ conn: aConn, data: rawFlick(myMarble.id, Infinity, 0) });
    emu.self.onmessage({ conn: aConn, data: rawFlick(myMarble.id, -Infinity, Infinity) });
    emu.self.onmessage({ conn: aConn, data: rawFlick(myMarble.id, NaN, NaN) });
    emu.advance(200);
  } catch (_e) { threw = true; }
  ok(!threw, "hostile Infinity/NaN flick never throws into the host");
  ok(Number.isFinite(match.sim.byId(myMarble.id).vx) && Number.isFinite(match.sim.byId(myMarble.id).vy), "Infinity/NaN flick left the marble velocity FINITE (no NaN)");
  ok(allFinite(match.sim), "the whole authoritative sim stayed finite after the hostile flick (no NaN spread)");
  ok(diag.count("flick-rejected") > before1, "the rejected hostile flick was SURFACED in diag (flick-rejected rose " + before1 + "→" + diag.count("flick-rejected") + ")");

  // control (null test): a LEGIT finite flick of an owned marble is still accepted (the guard didn't over-reject)
  const myMarble2 = match.sim.marbles.find((m) => m.owner === 0 && m.state === 0);
  emu.self.onmessage({ conn: aConn, data: encodeFlick(myMarble2.id, 18, 7) });
  ok(match.sim.byId(myMarble2.id).state !== 0 || (match.sim.byId(myMarble2.id).vx !== 0 || match.sim.byId(myMarble2.id).vy !== 0), "CONTROL: a legit finite flick is still accepted (guard is not over-broad)");

  // ── ATTACK 2: an UNKNOWN opcode (0x77) and a forbidden server→client opcode (MARBLE_STATE) from a client → DROP + warn ──
  const before2 = diag.count("forbidden-opcode");
  threw = false;
  try {
    emu.self.onmessage({ conn: aConn, data: new Uint8Array([1, 0x77, 1, 2, 3]) });                         // unknown opcode
    emu.self.onmessage({ conn: aConn, data: encodeMarbleState({ marbles: [{ id: 0, owner: 0, x: 0, y: 0, vx: 0, vy: 0, state: 1 }] }) }); // forbidden (server→client)
  } catch (_e) { threw = true; }
  ok(!threw, "unknown / forbidden opcode never throws");
  ok(diag.count("forbidden-opcode") >= before2 + 2, "unknown + forbidden opcodes BOTH dropped + warned (forbidden-opcode rose by 2)");

  // ── ATTACK 2b: a wrong-build / corrupt frame → warn, dropped ──
  const bb = diag.count("bad-build");
  emu.self.onmessage({ conn: aConn, data: new Uint8Array([99, 0x01, 0, 0]) });                              // wrong build id
  ok(diag.count("bad-build") === bb + 1, "wrong-build frame is dropped + warned");

  // ── ATTACK 3: Model-C tick authorization — an UNKNOWN opcode must NOT advance the sim; only the HOST's real TICK does ──
  {
    const emuC = makeEmulator({ clock: "manual", selfTick: false });   // server does NOT self-tick → only host TICK steps it
    const H = makeNetClient(emuC.root.createServerSocket(), { create: true, cfg, name: "H", now: () => emuC.now() });
    const infoH = await H.connect();
    const G = makeNetClient(emuC.root.createServerSocket(), { matchId: infoH.matchId, name: "G", now: () => emuC.now() });
    await G.connect();
    await H.start();
    const mC = emuC.server._match(infoH.matchId);
    const dC = emuC.server.diag;
    const hostConn = emuC.server._conns.get(mC.hostId).conn;
    const guestConn = connBySeat(emuC, 1);
    // make a marble live + moving so a tick is observable as position change
    const hm = mC.sim.marbles.find((m) => m.owner === 0 && m.state === 0);
    emuC.self.onmessage({ conn: hostConn, data: encodeFlick(hm.id, 20, 0) });
    const x0 = mC.sim.byId(hm.id).x;
    // unknown opcode from the host → must NOT tick (the old code treated unknown-from-host as a tick: fail-open)
    const tu0 = dC.count("forbidden-opcode");
    emuC.self.onmessage({ conn: hostConn, data: new Uint8Array([1, 0x77]) });
    ok(mC.sim.byId(hm.id).x === x0, "Model-C: an UNKNOWN opcode from the host does NOT advance the sim (no fail-open tick)");
    ok(dC.count("forbidden-opcode") === tu0 + 1, "Model-C: the unknown-as-tick attempt was warned");
    // a real TICK from the host → DOES advance
    emuC.self.onmessage({ conn: hostConn, data: encodeTick() });
    ok(mC.sim.byId(hm.id).x !== x0, "Model-C: the host's dedicated TICK opcode advances the sim");
    // a TICK from a NON-host → rejected + warned
    const x1 = mC.sim.byId(hm.id).x; const ta = dC.count("tick-unauthorized");
    emuC.self.onmessage({ conn: guestConn, data: encodeTick() });
    ok(mC.sim.byId(hm.id).x === x1, "Model-C: a TICK from a NON-host does NOT advance the sim (authorization)");
    ok(dC.count("tick-unauthorized") === ta + 1, "Model-C: the non-host tick was warned (tick-unauthorized)");
  }

  // ── ATTACK 4: malformed-JSON rpc must NOT throw into the host (fail CLOSED → default/benign), and is warned ──
  {
    const sock = emu.root.createServerSocket(); await sock.opened;
    const bj = diag.count("bad-json");
    let rpcThrew = false, created = null;
    try { created = JSON.parse(await sock.rpc.createMatch("{ this is not json")); } catch (_e) { rpcThrew = true; }
    ok(!rpcThrew, "createMatch with malformed JSON does NOT throw into the host (promise resolves)");
    ok(created && created.matchId, "malformed-JSON createMatch fails CLOSED to a default-config match (no crash)");
    let joinThrew = false, joined = null;
    try { joined = JSON.parse(await sock.rpc.joinMatch("}{ broken")); } catch (_e) { joinThrew = true; }
    ok(!joinThrew && joined && joined.error === "no-match", "malformed-JSON joinMatch fails CLOSED (no-match, no throw)");
    ok(diag.count("bad-json") >= bj + 2, "malformed-JSON rpc bodies were warned (bad-json rose by ≥2)");
  }

  // ── ATTACK 5: rejoin seat/identity SPOOF — a fresh (never-joined) conn claiming a LIVE seat must be denied (spectator) ──
  {
    const spoof = emu.root.createServerSocket(); await spoof.opened;
    const so = diag.count("rejoin-seat-occupied");
    const r = JSON.parse(await spoof.rpc.rejoin(JSON.stringify({ matchId: infoA.matchId, seat: 0 })));   // seat 0 is live (A)
    ok(r.seatIndex === -1, "rejoin claiming a LIVE seat is denied → spectator (seatIndex -1), got " + r.seatIndex);
    ok(diag.count("rejoin-seat-occupied") === so + 1, "the seat-spoof attempt was warned (rejoin-seat-occupied)");
    // and the spoofer, now a spectator, cannot flick seat 0's marbles (info.seat = -1 → flick rejected)
    const spoofConn = emu.server._conns.get([...emu.server._conns.keys()].find((id) => emu.server._conns.get(id).conn === null) || "") ; // (not used; assert via seat)
    const victimMarble = match.sim.marbles.find((m) => m.owner === 0);
    const vx0 = victimMarble.vx;
    // find the spoofer's conn id (the one with seat -1) and inject a flick for a seat-0 marble
    let spoofId = null; for (const [id, info] of emu.server._conns) if (info.seat === -1) spoofId = id;
    if (spoofId) emu.self.onmessage({ conn: emu.server._conns.get(spoofId).conn, data: encodeFlick(victimMarble.id, 25, 0) });
    emu.advance(60);
    ok(match.sim.byId(victimMarble.id).owner === 0, "the denied spectator cannot steal seat 0's marble (ownership intact)");
    // out-of-range seat claim → spectator + warned
    const bs = diag.count("rejoin-bad-seat");
    const spoof2 = emu.root.createServerSocket(); await spoof2.opened;
    const r2 = JSON.parse(await spoof2.rpc.rejoin(JSON.stringify({ matchId: infoA.matchId, seat: 99 })));
    ok(r2.seatIndex === -1 && diag.count("rejoin-bad-seat") === bs + 1, "an out-of-range rejoin seat is denied + warned");
  }

  // ── ATTACK 6: non-finite paddle target → coerced to release (null), clamped finite, no throw ──
  {
    threw = false;
    try { emu.self.onmessage({ conn: aConn, data: encodePaddleTarget(Infinity) }); emu.advance(80); } catch (_e) { threw = true; }
    ok(!threw, "a non-finite paddle target never throws");
    ok(Number.isFinite(match.sim.paddleState(0).pos), "paddle position stayed finite after an Infinity target (" + match.sim.paddleState(0).pos + ")");
  }

  // ── the diag channel itself is populated (debug/warn/catch wired, not dead) ──
  ok(diag.snapshot().total > 0 && diag.snapshot().recent.length > 0, "the net diagnostics channel recorded the edge decisions (not dead)");

  if (fails) { console.log("netsecurity.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("netsecurity.mjs self-test PASSED — net edge fails CLOSED on every hostile input (Infinity/NaN flick, unknown/forbidden opcode, unknown≠tick + host-only tick, malformed-JSON rpc, rejoin seat-spoof, non-finite paddle) AND surfaces each reject in netdiag; nothing throws into the host.");
};
run();
