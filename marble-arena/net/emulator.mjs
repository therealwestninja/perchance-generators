// marble-arena/net/emulator.mjs — a faithful in-process stand-in for Perchance's server-plugin runtime (SPEC §0/§7.2). It
// hosts ONE shared server instance (installServer) and hands out `root.createServerSocket()` client facades, routing rpc /
// send / conn.send / pubsub between them — exactly the surface the real platform provides, so the server block drops in
// unchanged. Lets us run the FULL netcode (N clients + 1 authoritative server) headless in node AND in the browser pane,
// with no perchance.org. (This is the `emulator.js` the spec names.)
//
// Clock: mode "manual" (default, deterministic — tests call advance(ms)) or "real" (setInterval, for live browser play).

import { installServer } from "./server.mjs";

function toDelivery(data) {
  if (typeof data === "string") return data;                       // JSON control frame
  const u = data instanceof Uint8Array ? data : new Uint8Array(data);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); // binary → a fresh ArrayBuffer (what real Perchance delivers)
}

export function makeEmulator(opts) {
  const o = opts || {};
  const manual = o.clock !== "real";
  let clock = 0;                                                    // ms, manual clock
  const timers = [];                                               // {fn, ms, acc, id, dead}
  let timerId = 1;
  const now = manual ? (() => clock) : (() => Date.now());
  const schedule = manual
    ? ((fn, ms) => { const t = { fn, ms, acc: 0, id: timerId++, dead: false }; timers.push(t); return t.id; })
    : ((fn, ms) => setInterval(fn, ms));
  const unschedule = manual ? ((id) => { const t = timers.find((x) => x.id === id); if (t) t.dead = true; }) : ((h) => clearInterval(h));

  // pub/sub
  const topics = new Map();                                        // topic -> Set(conn)
  const pubsub = {
    publish(topic, data) { const set = topics.get(topic); if (!set) return; const payload = toDelivery(data); for (const c of set) c._deliver(payload); },
  };
  const subscribe = (conn, topic) => { let s = topics.get(topic); if (!s) { s = new Set(); topics.set(topic, s); } s.add(conn); };

  const self = {};
  const server = installServer({ self, pubsub, now, schedule, unschedule, selfTick: o.selfTick, makeSim: o.makeSim, makeBots: o.makeBots, log: o.log, debug: o.debug });

  let connSeq = 1;
  function createServerSocket() {
    const listeners = { message: [], close: [] };
    let openRes, closeRes; const opened = new Promise((r) => (openRes = r)); const closed = new Promise((r) => (closeRes = r));
    let closedFlag = false;
    const conn = {
      id: "c" + connSeq++, net: [null, "emu", null, "emu-" + connSeq],
      send(data) { if (!closedFlag) sock._deliver(toDelivery(data)); },      // server → this client
      subscribe(topic) { subscribe(conn, topic); },
    };
    const sock = {
      opened, closed,
      _deliver(payload) { for (const fn of listeners.message) { try { fn({ data: payload }); } catch (_e) {} } },
      addEventListener(type, fn) { (listeners[type] || (listeners[type] = [])).push(fn); },
      removeEventListener(type, fn) { const a = listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
      send(data) { if (!closedFlag && self.onmessage) self.onmessage({ conn, data }); },
      rpc: new Proxy({}, { get: (_t, method) => (arg) => Promise.resolve().then(() => (self.rpc && self.rpc[method]) ? self.rpc[method]({ conn: conn }, arg) : undefined) }),
      close() { if (closedFlag) return; closedFlag = true; for (const [, set] of topics) set.delete(conn); if (self.onclose) try { self.onclose({ conn: conn }); } catch (_e) {} closeRes({ code: 1000 }); for (const fn of listeners.close) try { fn({ code: 1000 }); } catch (_e) {} },
    };
    conn._deliver = (payload) => { if (!closedFlag) sock._deliver(payload); };   // pubsub delivers via the conn → its sock
    if (self.onopen) try { self.onopen({ conn: conn }); } catch (_e) {}
    openRes();
    return sock;
  }

  // advance the manual clock by dtMs, firing scheduled ticks on their intervals (deterministic)
  function advance(dtMs) {
    if (!manual) return;
    let remaining = dtMs;
    const STEP = 5;                                                 // sub-advance so intervals fire at the right cadence
    while (remaining > 0) {
      const d = Math.min(STEP, remaining); clock += d; remaining -= d;
      for (const t of timers) { if (t.dead) continue; t.acc += d; while (t.acc >= t.ms) { t.acc -= t.ms; try { t.fn(); } catch (_e) {} } }
    }
    for (let i = timers.length - 1; i >= 0; i--) if (timers[i].dead) timers.splice(i, 1);
  }

  return { root: { createServerSocket: createServerSocket }, server, self, pubsub, advance, now, _timers: timers };
}

// ── guarded self-test — `node net/emulator.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("net/emulator.mjs")) {
  const run = async () => {
    let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
    const emu = makeEmulator({ clock: "manual" });
    // two clients share one server; rpc replies; pubsub broadcast reaches both
    const a = emu.root.createServerSocket(), b = emu.root.createServerSocket();
    await a.opened; await b.opened;
    const aMsgs = [], bMsgs = [];
    a.addEventListener("message", (e) => aMsgs.push(e.data)); b.addEventListener("message", (e) => bMsgs.push(e.data));
    const created = JSON.parse(await a.rpc.createMatch(JSON.stringify({ N: 2, startStock: 3 })));
    ok(created.matchId && created.joinCode, "createMatch returns id + code");
    const ja = JSON.parse(await a.rpc.joinMatch(JSON.stringify({ matchId: created.matchId, name: "A" })));
    const jb = JSON.parse(await b.rpc.joinMatch(JSON.stringify({ joinCode: created.joinCode, name: "B" })));
    ok(ja.seatIndex === 0 && jb.seatIndex === 1, "two seats assigned 0,1");
    ok(aMsgs.some((m) => typeof m === "string" && m.indexOf("ROSTER") >= 0), "roster broadcast reached subscriber A");
    // start → ticking → both clients receive binary MARBLE_STATE
    await a.rpc.startMatch();
    emu.advance(500);
    const bin = (arr) => arr.filter((m) => typeof m !== "string");
    ok(bin(aMsgs).length > 0 && bin(bMsgs).length > 0, "both clients receive binary state after start+advance");
    // unknown conn gets a REJOIN nudge
    const c = emu.root.createServerSocket(); await c.opened; const cMsgs = []; c.addEventListener("message", (e) => cMsgs.push(e.data));
    c.send(new Uint8Array([1, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])); // a FLICK from a non-joined conn
    ok(cMsgs.length > 0, "unknown conn is told to rejoin");
    // close removes from topic (no throw, no further delivery)
    const before = bMsgs.length; b.close(); emu.advance(200);
    ok(bMsgs.length === before, "closed client receives nothing further");
    let threw = false; try { a.send("junk"); a.send(new Uint8Array([9, 9])); emu.advance(50); } catch (_e) { threw = true; } ok(!threw, "junk input never throws");

    if (fails) { console.log("emulator.mjs: " + fails + " FAILED"); process.exit(1); }
    console.log("emulator.mjs self-test PASSED — shared server, rpc replies, roster+binary broadcast, REJOIN nudge, close/unsubscribe, junk-safe.");
  };
  run();
}
