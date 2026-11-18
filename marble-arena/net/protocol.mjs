// marble-arena/net/protocol.mjs — the binary wire protocol (SPEC §5.5). Pure, node-testable (no DOM, no sockets). Every frame
// is [buildId:u8][type:u8][payload…]; the hot path (MARBLE_STATE) is packed, not JSON. Control frames (MATCH_STATE, roster,
// rpc replies) stay JSON STRINGS and are handled in netclient — this module is ONLY the binary channel.
//
// Server packs snapshots → bytes; clients decode → the SAME shape as sim.snapshot(), so the renderer is source-agnostic.

export const BUILD = 1;   // 1-byte build id prefix on every binary frame (SPEC §5.5) — bump on any wire change

export const T = Object.freeze({
  FLICK: 0x01,        // client → server
  PADDLE_TARGET: 0x02,// client → server (goalie: steer my paddle to a tangential pos)
  TICK: 0x04,         // client(host) → server — Model-C host-driven tick (SPEC §5.3) when the server can't self-tick.
                      //   A DEDICATED opcode so an UNKNOWN/garbage frame is never mistaken for a tick (fail-closed).
  MARBLE_STATE: 0x11, // server → clients (broadcast)
  CAPTURE: 0x12,
  COUNTS: 0x13,
  MATCH_OVER: 0x14,
  PADDLES: 0x15,      // server → clients (per-seat paddle positions)
  REJOIN: 0x1f,
});

const hasBuf = typeof ArrayBuffer !== "undefined";
function dv(bytes) { const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); return new DataView(u.buffer, u.byteOffset, u.byteLength); }

// ── client → server ──
export function encodeFlick(marbleId, impX, impY) {
  const b = new Uint8Array(2 + 2 + 4 + 4); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.FLICK); d.setUint16(2, marbleId & 0xffff);
  d.setFloat32(4, +impX || 0); d.setFloat32(8, +impY || 0);
  return b;
}

export function encodePaddleTarget(pos) {
  const b = new Uint8Array(2 + 4); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.PADDLE_TARGET); d.setFloat32(2, +pos || 0);
  return b;
}

export function encodeTick() {   // Model-C host tick — a bare, dedicated frame (no payload)
  const b = new Uint8Array(2); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.TICK);
  return b;
}

// ── server → clients ──
export function encodePaddles(paddles) {
  const n = paddles.length; const b = new Uint8Array(2 + 1 + n * (1 + 4)); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.PADDLES); d.setUint8(2, n);
  let o = 3; for (let s = 0; s < n; s++) { d.setUint8(o, s); d.setFloat32(o + 1, paddles[s] || 0); o += 5; }
  return b;
}
export function encodeMarbleState(snap) {
  const ms = snap.marbles; const n = ms.length;
  // RIDERS block (marbles currently on a rail): [id:u16, railIdx:u16, d:f32] each, so the client can LIFT them onto the raised rail
  // tube. Appended after the marbles; a leading u16 count (0 = none) keeps it compact (riders are few) and backward/junk-safe to skip.
  const riders = Array.isArray(snap.riders) ? snap.riders : [];
  const rn = riders.length;
  const b = new Uint8Array(2 + 2 + n * (2 + 4 + 4 + 4 + 4 + 1 + 1) + 2 + rn * (2 + 2 + 4)); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.MARBLE_STATE); d.setUint16(2, n);
  let o = 4;
  for (const m of ms) {
    d.setUint16(o, m.id & 0xffff); o += 2;
    d.setFloat32(o, m.x); o += 4; d.setFloat32(o, m.y); o += 4;
    d.setFloat32(o, m.vx); o += 4; d.setFloat32(o, m.vy); o += 4;
    d.setUint8(o, m.owner & 0xff); o += 1; d.setUint8(o, m.state & 0xff); o += 1;
  }
  d.setUint16(o, rn); o += 2;
  for (const r of riders) { d.setUint16(o, (r.id | 0) & 0xffff); o += 2; d.setUint16(o, (r.railIdx | 0) & 0xffff); o += 2; d.setFloat32(o, +r.d || 0); o += 4; }
  return b;
}
export function encodeCapture(id, from, to) {
  const b = new Uint8Array(2 + 2 + 1 + 1); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.CAPTURE); d.setUint16(2, id & 0xffff); d.setUint8(4, from & 0xff); d.setUint8(5, to & 0xff);
  return b;
}
export function encodeCounts(counts) {
  const n = counts.length; const b = new Uint8Array(2 + 1 + n * (1 + 2)); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.COUNTS); d.setUint8(2, n);
  let o = 3; for (let s = 0; s < n; s++) { d.setUint8(o, s); o += 1; d.setUint16(o, counts[s] & 0xffff); o += 2; }
  return b;
}
export function encodeMatchOver(winnerSeat) {
  const b = new Uint8Array(2 + 1); const d = new DataView(b.buffer);
  d.setUint8(0, BUILD); d.setUint8(1, T.MATCH_OVER); d.setUint8(2, winnerSeat & 0xff);
  return b;
}

// ── decode any binary frame → a tagged object (returns null for junk / wrong build) ──
export function decodeFrame(buf) {
  if (!buf) return null;
  let u; try { u = buf instanceof Uint8Array ? buf : new Uint8Array(buf); } catch (_e) { return null; }
  if (u.length < 2) return null;
  const d = dv(u); const build = d.getUint8(0), type = d.getUint8(1);
  if (build !== BUILD) return { type: "bad-build", build };
  try {
    switch (type) {
      case T.FLICK: return { type: "flick", marbleId: d.getUint16(2), impX: d.getFloat32(4), impY: d.getFloat32(8) };
      case T.PADDLE_TARGET: return { type: "paddle_target", pos: d.getFloat32(2) };
      case T.TICK: return { type: "tick" };
      case T.PADDLES: { const n = d.getUint8(2); const paddles = []; let o = 3; for (let i = 0; i < n; i++) { paddles[d.getUint8(o)] = d.getFloat32(o + 1); o += 5; } return { type: "paddles", paddles }; }
      case T.MARBLE_STATE: {
        const n = d.getUint16(2); const marbles = []; let o = 4;
        for (let i = 0; i < n; i++) { marbles.push({ id: d.getUint16(o), x: d.getFloat32(o + 2), y: d.getFloat32(o + 6), vx: d.getFloat32(o + 10), vy: d.getFloat32(o + 14), owner: d.getUint8(o + 18), state: d.getUint8(o + 19) }); o += 20; }
        // RIDERS block (optional, junk-safe): read only if the bytes are there, so a short/legacy frame just yields no riders.
        const riders = [];
        if (o + 2 <= u.length) { const rn = d.getUint16(o); o += 2; for (let i = 0; i < rn && o + 8 <= u.length; i++) { riders.push({ id: d.getUint16(o), railIdx: d.getUint16(o + 2), d: d.getFloat32(o + 4) }); o += 8; } }
        return { type: "marble_state", marbles, riders };
      }
      case T.CAPTURE: return { type: "capture", id: d.getUint16(2), from: d.getUint8(4), to: d.getUint8(5) };
      case T.COUNTS: { const n = d.getUint8(2); const counts = []; let o = 3; for (let i = 0; i < n; i++) { const s = d.getUint8(o); counts[s] = d.getUint16(o + 1); o += 3; } return { type: "counts", counts }; }
      case T.MATCH_OVER: return { type: "match_over", winnerSeat: d.getUint8(2) };
      case T.REJOIN: return { type: "rejoin" };
      default: return { type: "unknown", t: type };
    }
  } catch (_e) { return { type: "corrupt" }; }
}

// ── guarded self-test — `node net/protocol.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("net/protocol.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const near = (a, b) => Math.abs(a - b) < 1e-3;

  // FLICK round-trip
  const f = decodeFrame(encodeFlick(1234, -5.5, 12.25));
  ok(f.type === "flick" && f.marbleId === 1234 && near(f.impX, -5.5) && near(f.impY, 12.25), "FLICK round-trips");
  // MARBLE_STATE round-trip preserves every field
  const snap = { marbles: [ { id: 1, owner: 0, x: 1.5, y: -2.25, vx: 3, vy: -4, state: 1 }, { id: 65535, owner: 7, x: -9.9, y: 9.9, vx: 0, vy: 0, state: 2 } ] };
  const dec = decodeFrame(encodeMarbleState(snap));
  ok(dec.type === "marble_state" && dec.marbles.length === 2, "MARBLE_STATE count");
  ok(dec.marbles[0].id === 1 && near(dec.marbles[0].x, 1.5) && near(dec.marbles[0].y, -2.25) && dec.marbles[0].state === 1 && dec.marbles[0].owner === 0, "marble 0 fields");
  ok(dec.marbles[1].id === 65535 && dec.marbles[1].owner === 7 && dec.marbles[1].state === 2, "marble 1 (max id/owner)");
  ok(Array.isArray(dec.riders) && dec.riders.length === 0, "no-riders state → empty riders array");
  // RIDERS block round-trips (id, rail index, arc-length d) — the rail-tube lift data
  const rsnap = { marbles: snap.marbles, riders: [ { id: 1, railIdx: 0, d: 4.5 }, { id: 65535, railIdx: 3, d: 11.75 } ] };
  const rdec = decodeFrame(encodeMarbleState(rsnap));
  ok(rdec.marbles.length === 2 && rdec.riders.length === 2, "★ riders: marbles + riders both decode");
  ok(rdec.riders[0].id === 1 && rdec.riders[0].railIdx === 0 && near(rdec.riders[0].d, 4.5), "★ rider 0 (id/railIdx/d) round-trips");
  ok(rdec.riders[1].id === 65535 && rdec.riders[1].railIdx === 3 && near(rdec.riders[1].d, 11.75), "★ rider 1 round-trips");
  // CAPTURE / COUNTS / MATCH_OVER
  const cap = decodeFrame(encodeCapture(42, 0, 3)); ok(cap.type === "capture" && cap.id === 42 && cap.from === 0 && cap.to === 3, "CAPTURE round-trips");
  const cnt = decodeFrame(encodeCounts([7, 3, 0, 9])); ok(cnt.type === "counts" && cnt.counts[0] === 7 && cnt.counts[2] === 0 && cnt.counts[3] === 9, "COUNTS round-trips");
  const over = decodeFrame(encodeMatchOver(2)); ok(over.type === "match_over" && over.winnerSeat === 2, "MATCH_OVER round-trips");
  const pt = decodeFrame(encodePaddleTarget(-3.25)); ok(pt.type === "paddle_target" && near(pt.pos, -3.25), "PADDLE_TARGET round-trips");
  const pd = decodeFrame(encodePaddles([1.5, -2.5, 0, 3.75])); ok(pd.type === "paddles" && near(pd.paddles[0], 1.5) && near(pd.paddles[1], -2.5) && near(pd.paddles[3], 3.75), "PADDLES round-trips");
  // junk / wrong build / short frames
  ok(decodeFrame(null) === null, "null → null");
  ok(decodeFrame(new Uint8Array([9, 9, 9]))?.type === "bad-build", "wrong build id flagged");
  ok(decodeFrame(new Uint8Array([BUILD]))?.type == null || decodeFrame(new Uint8Array([BUILD])) === null, "1-byte frame → null");
  ok(decodeFrame(new Uint8Array([BUILD, 0x77]))?.type === "unknown", "unknown type flagged");
  ok(decodeFrame(encodeTick()).type === "tick", "TICK round-trips to its OWN type (never 'unknown')");
  // size sanity: 8 players × 60 marbles MARBLE_STATE stays small (< 1300 bytes, well under the 1 MiB frame cap)
  const big = { marbles: Array.from({ length: 60 }, (_, i) => ({ id: i, owner: i % 8, x: 0, y: 0, vx: 0, vy: 0, state: 1 })) };
  ok(encodeMarbleState(big).length < 1300, "60-marble state < 1300 bytes (" + encodeMarbleState(big).length + ")");

  if (fails) { console.log("protocol.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("protocol.mjs self-test PASSED — FLICK/MARBLE_STATE/CAPTURE/COUNTS/MATCH_OVER round-trip, build-id gate, junk-safe, compact.");
}
