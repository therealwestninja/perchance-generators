// marble-arena/net/nettest.mjs — the Phase-2 PROVE-THE-WIRE integration test (SPEC §9). Stands up the emulator + the
// authoritative server + two human net-clients (server bots fill the rest), drives real FLICK inputs through the wire, and
// asserts: both clients see IDENTICAL authoritative state, captures + win propagate and AGREE, the match ends, and a cheat
// (flicking a foreign marble) is rejected server-side. Fully headless, deterministic. `node net/nettest.mjs`.

import { makeEmulator } from "./emulator.mjs";
import { makeNetClient } from "./netclient.mjs";
import { encodeFlick } from "./protocol.mjs";

const run = async () => {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  const emu = makeEmulator({ clock: "manual" });
  const cfg = { N: 4, startStock: 5, radius: 10, flickCooldownMs: 150, broadcastHz: 25, timerMs: 60000, paddle: true, rails: true };

  const A = makeNetClient(emu.root.createServerSocket(), { create: true, cfg, name: "A", now: () => emu.now() });
  const infoA = await A.connect();
  const B = makeNetClient(emu.root.createServerSocket(), { matchId: infoA.matchId, name: "B", now: () => emu.now() });
  const infoB = await B.connect();
  ok(infoA.seat === 0 && infoB.seat === 1, "two humans seated 0 and 1");
  ok(infoA.isHost && !infoB.isHost, "client A is host");

  await A.start();
  emu.advance(200);
  const match = emu.server._match(infoA.matchId);
  ok(match && match.started && match.sim, "server created + started the authoritative sim");
  // rails:true auto-generates rescue-rail specs on the SERVER sim; the START broadcast must carry the RESOLVED specs so the
  // clients (which never run the sim) can draw the wireforms — else rails are DARK online (red-room HIGH finding).
  ok(Array.isArray(A.cfg.rails) && A.cfg.rails.length === 4 && Array.isArray(B.cfg.rails) && B.cfg.rails.length === 4,
    "rails:true RESOLVED over the wire — both clients received the spec array (A=" + (A.cfg.rails && A.cfg.rails.length) + " B=" + (B.cfg.rails && B.cfg.rails.length) + ")");
  const total = match.sim.marbles.length;
  ok(total === 20, "4×5 = 20 marbles on the server");
  ok(A.marbles.length === 20 && B.marbles.length === 20, "both clients received full marble state");

  // ── RIDER LIFT over the wire (prove-the-wire): force a server marble onto rescue0; the client must receive it in snapshot().riders
  //    with the rail's STRING id resolved from the shared cfg.rails, so render.mjs lifts it onto the raised tube ONLINE too (not just local). ──
  {
    const rm = match.sim.marbles.find((m) => m.owner === 2) || match.sim.marbles[0];
    rm._railId = "rescue0"; rm._railD = 3;
    emu.advance(1000 / cfg.broadcastHz);                 // one broadcast carries the riders block
    const brd = B.snapshot().riders;
    ok(Array.isArray(brd) && brd.length >= 1, "★ rider state crossed the wire — client B received riders (" + (brd && brd.length) + ")");
    const mine = brd && brd.find((r) => r.id === rm.id);
    ok(mine && mine.rail === "rescue0" && Number.isFinite(mine.d), "★ rider carries the RESOLVED rail id + arc-length d (rail=" + (mine && mine.rail) + " d=" + (mine && Number(mine.d).toFixed(2)) + ")");
    const free = match.sim.marbles.find((m) => m._railId == null);
    ok(free && !brd.some((r) => r.id === free.id), "★ null control: a non-riding marble is NOT in riders");
    rm._railId = null; rm._railD = 0;                    // release so it doesn't perturb the match-play assertions below
  }

  // state sync: both clients' raw latest state is identical to each other (same broadcast)
  const sameState = () => { const a = A.marbles, b = B.marbles; if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) { if (a[i].id !== b[i].id || a[i].x !== b[i].x || a[i].y !== b[i].y || a[i].owner !== b[i].owner) return false; } return true; };
  ok(sameState(), "clients A and B see byte-identical authoritative state");

  // CHEAT: client A sends a raw FLICK for a marble owned by seat 1 (B). The server must reject (owner mismatch) — the marble
  // must not gain velocity from A's spoof.
  const foreign = match.sim.marbles.find((m) => m.owner === 1 && m.state === 0);
  const sockA = emu.root.__lastA; // not used; send via a fresh raw frame through A's underlying socket is internal — use the facade's socket
  // drive the spoof straight through the server onmessage with A's conn:
  const beforeVx = foreign.vx, beforeVy = foreign.vy;
  // simulate A sending a FLICK frame for B's marble (bypassing A's local gate):
  emu.server._conns.get([...emu.server._conns.keys()][0]); // sanity
  // find A's conn (seat 0) and inject
  let aConnId = null; for (const [id, info] of emu.server._conns) if (info.seat === 0) aConnId = id;
  const aConn = emu.server._conns.get(aConnId).conn;
  emu.self.onmessage({ conn: aConn, data: encodeFlick(foreign.id, 20, 20) });
  emu.advance(60);
  ok(match.sim.byId(foreign.id).owner === 1, "spoofed foreign-marble FLICK did not change ownership");
  ok(Math.abs(match.sim.byId(foreign.id).vx - beforeVx) < 1e-6 || match.sim.byId(foreign.id).state === 0, "spoofed foreign-marble FLICK applied no impulse (server rejected)");

  // GOALIE PADDLE sync: A steers its paddle; the server moves it and broadcasts PADDLES → B sees it move
  const targetPos = 2.0;
  A.setPaddleTarget(A.seat, targetPos);
  emu.advance(400);
  ok(match.sim.paddleState(0).pos > 0.5, "server moved seat 0's paddle toward A's target (" + match.sim.paddleState(0).pos.toFixed(2) + ")");
  const bPaddles = B.snapshot().paddles;
  ok(bPaddles && Math.abs(bPaddles[0] - match.sim.paddleState(0).pos) < 0.2, "client B receives seat 0's paddle position via PADDLES");
  A.setPaddleTarget(A.seat, null);   // release

  // a legit flick from A moves one of A's own marbles (server accepts)
  const mineA = A.marbles.find((m) => m.owner === 0 && m.state === 0);
  const g2 = A.arena.seats[2].goalCenter; const dx = g2.x - mineA.x, dy = g2.y - mineA.y, L = Math.hypot(dx, dy);
  ok(A.flick(0, mineA.id, dx / L * 24, dy / L * 24) === true, "A's legit flick accepted by the client gate");
  emu.advance(120);
  ok(match.sim.byId(mineA.id).state !== 0 || match.sim.byId(mineA.id).owner !== 0, "A's own marble went live / was captured after a real flick");

  // play the match out: both human clients keep flicking owned marbles at opponent goals; server bots fill seats 2,3
  let frames = 0, capEventsA = 0, capEventsB = 0;
  while (A.winner == null && frames < 25 * 70) {
    for (const C of [A, B]) {
      if (C.canFlick(C.seat)) {
        const mine = C.marbles.filter((m) => m.owner === C.seat && m.state === 0);
        if (mine.length) { const m = mine[0]; const opp = C.arena.seats.filter((s) => s.index !== C.seat)[(frames) % 3]; const gx = opp.goalCenter.x - m.x, gy = opp.goalCenter.y - m.y, LL = Math.hypot(gx, gy) || 1; C.flick(C.seat, m.id, gx / LL * 24, gy / LL * 24); }
      }
    }
    emu.advance(1000 / cfg.broadcastHz);
    for (const e of A.pull()) if (e.type === "capture") capEventsA++;
    for (const e of B.pull()) if (e.type === "capture") capEventsB++;
    frames++;
  }
  ok(A.winner != null, "the networked match terminates with a winner (" + (frames / 25).toFixed(1) + "s)");
  ok(A.winner === B.winner, "both clients agree on the winner (A=" + A.winner + " B=" + B.winner + ")");
  ok(A.winner === match.sim.winner, "clients' winner matches the server's authoritative winner");
  ok(capEventsA > 0 && capEventsB > 0, "capture events propagated to BOTH clients (A=" + capEventsA + " B=" + capEventsB + ")");

  // determinism: nothing on the client fabricated state — counts sum to the conserved total
  ok(A.counts().reduce((a, b) => a + b, 0) === total, "client-side counts sum to the conserved marble total");

  if (fails) { console.log("nettest.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("nettest.mjs PASSED — emulator+authoritative server+2 net clients: state sync, cheat rejection, capture/win propagation + agreement, conserved counts, RAIL-RIDER lift crosses the wire (resolved rail id + arc-length, null control).");
};
run();
