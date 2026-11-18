// marble-arena/engine/snapnodes.mjs — a SNAP-PIECE authoring model for pinball RAILS. A rail (rails.mjs) is a centerline
// polyline in the sim PLANE {x,y} a marble rides by arc length; here we add the modular-track layer MINED (design-only) from
// "Marbles on Stream": a track is BUILT as a chain of typed pieces (Start → Middle/Fork → Finish) whose typed SOCKETS snap
// together. Each piece carries an `in` socket (entry) and 1..N `out` sockets (exits). You MATE a piece's `in` socket to the
// previous piece's chosen `out` socket by a 2D rigid transform, so the pieces form ONE continuous rail centerline. Pure
// geometry/data ONLY — no rendering, no sim; the output `path` feeds chainToRailSpec → makeRail.
//
// Rotate-45 (reusing the plane-{x,y} centerline substrate at an offset): railgen/railkinds emit ONE rail from endpoints; here a
// rail's centerline is AUTHORED as a composable chain of local-space pieces, each a relocatable sub-centerline that we rigidly
// place by socket-mating. Same {x,y} plane, same finite-guard idiom; the new axis is COMPOSITION, not a second scalar field.
//
// A SOCKET = { pos:{x,y}, dir:{x,y} } — `pos` is the socket point in the piece's LOCAL space; `dir` is a UNIT vector giving the
// DIRECTION OF TRAVEL through that socket (an `in` dir points INTO the piece along travel; an `out` dir points OUT along the
// continuing travel). The MATE is travel-CONTINUOUS: a piece is rotated so its in-dir aligns PARALLEL (dot ≈ +1) to the
// previous out-dir, then translated so the in-pos lands on the out-pos — NOT anti-parallel, so the marble keeps going.
//
// A PIECE DEF = { kind:"start"|"middle"|"fork"|"finish", localPath:[{x,y},...], inSocket:{pos,dir}|null, outSockets:[{pos,dir}],
// id?:string }. start: in=null, 1 out. middle: 1 in, 1 out. fork: 1 in, 2..4 out. finish: 1 in, 0 out. Convention:
// inSocket.pos ≈ localPath[0], the primary outSocket.pos ≈ localPath[last].
//
// IN-SOCKET-NULL MID-CHAIN RESOLUTION: the first piece may have inSocket:null (it is placed by opts.base, its in-socket, if any,
// just sits at the base). A piece at index ≥1 with no usable in-socket (null piece, inSocket:null, or non-finite after
// normalize) CANNOT mate — we END the chain there: place nothing further and return ok for what was already placed. Documented,
// never a throw.
//
// Coordinate convention: EVERYTHING is the sim PLANE {x,y}. No z. 2D rigid transform {rot,tx,ty} applied to a local point p:
//   world = ( p.x*cos - p.y*sin + tx , p.x*sin + p.y*cos + ty ), cos=Math.cos(rot), sin=Math.sin(rot). A DIRECTION rotates by
// rot only (no translation). PURE: no DOM, no THREE, no Date, no Math.random, no imports. Deterministic (same input ⇒
// byte-identical output). CSP-safe. Fail-open everywhere: junk/NaN/empty ⇒ a safe value, NEVER a throw into the caller.

// ── finite-number + point guards (fail-open) ──
const _n = (v, d) => { const x = +v; return Number.isFinite(x) ? x : d; };
const _pt = (p, dx, dy) => ({ x: _n(p && p.x, dx), y: _n(p && p.y, dy) });
const _EPS = 1e-6;

// ── normalize a direction vector to unit length; a zero/non-finite dir → the fallback (already-unit) dir. ──
function _unit(d, fx, fy) {
  const x = _n(d && d.x, NaN), y = _n(d && d.y, NaN);
  const L = Math.hypot(x, y);
  if (Number.isFinite(L) && L > 1e-12) return { x: x / L, y: y / L };
  // fallback: caller passes a local tangent (already unit-ish) or {1,0}
  const fL = Math.hypot(_n(fx, 0), _n(fy, 0));
  if (fL > 1e-12) return { x: _n(fx, 1) / fL, y: _n(fy, 0) / fL };
  return { x: 1, y: 0 };
}

// local tangent of a path AT an endpoint: forward at the start, backward→forward at the end. Unit, fail-open to {1,0}.
function _tangentAt(path, atEnd) {
  if (!Array.isArray(path) || path.length < 2) return { x: 1, y: 0 };
  let a, b;
  if (atEnd) { a = path[path.length - 2]; b = path[path.length - 1]; }
  else { a = path[0]; b = path[1]; }
  const dx = _n(b && b.x, 0) - _n(a && a.x, 0), dy = _n(b && b.y, 0) - _n(a && a.y, 0);
  return _unit({ x: dx, y: dy }, 1, 0);
}

// a clean local-space path: ≥2 finite points, else a safe 2-pt stub.
function _cleanPath(raw, stub) {
  const out = [];
  if (Array.isArray(raw)) for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (p && Number.isFinite(+p.x) && Number.isFinite(+p.y)) out.push({ x: +p.x, y: +p.y });
  }
  if (out.length >= 2) return out;
  return stub || [{ x: 0, y: 0 }, { x: 1, y: 0 }];
}

// a safe socket {pos,dir}: pos finite (default to the path endpoint), dir unit (default to the local tangent).
function _socket(raw, path, atEnd) {
  const endPt = atEnd ? path[path.length - 1] : path[0];
  const pos = _pt(raw && raw.pos, endPt.x, endPt.y);
  const tan = _tangentAt(path, atEnd);
  const dir = _unit(raw && raw.dir, tan.x, tan.y);
  return { pos, dir };
}

// ── definePiece(def) → a validated+normalized SAFE piece. Never throws; junk → a safe default `start` piece. ──
export function definePiece(def) {
  try {
    const safeStart = () => {
      const localPath = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
      return { kind: "start", localPath, inSocket: null, outSockets: [_socket(null, localPath, true)], id: "piece" };
    };
    if (!def || typeof def !== "object") return safeStart();

    let kind = def.kind;
    if (kind !== "start" && kind !== "middle" && kind !== "fork" && kind !== "finish") kind = "start";

    const localPath = _cleanPath(def.localPath, [{ x: 0, y: 0 }, { x: 1, y: 0 }]);
    const id = (def.id != null) ? String(def.id) : "piece";

    // in-socket: null for start; a real socket for middle/fork/finish.
    let inSocket = null;
    if (kind !== "start") {
      // the in-dir points INTO the piece along travel ≈ the forward local tangent at the start.
      inSocket = _socket(def.inSocket, localPath, false);
    }

    // out-sockets: enforce the kind's count loosely (fill/trim, never throw).
    const rawOuts = Array.isArray(def.outSockets) ? def.outSockets : [];
    const normedOuts = rawOuts.map((s) => _socket(s, localPath, true));
    let outSockets;
    if (kind === "finish") {
      outSockets = [];                                                 // finish: no out
    } else if (kind === "fork") {
      // fork: 2..4 outs. trim to 4; if <2, fill with the primary (end-of-path) socket so it's a valid fork shape.
      outSockets = normedOuts.slice(0, 4);
      while (outSockets.length < 2) outSockets.push(_socket(null, localPath, true));
    } else {
      // start / middle: exactly 1 out (the primary, end of path).
      outSockets = [normedOuts.length ? normedOuts[0] : _socket(null, localPath, true)];
    }

    return { kind, localPath, inSocket, outSockets, id };
  } catch (_e) {
    const localPath = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    return { kind: "start", localPath, inSocket: null, outSockets: [{ pos: { x: 1, y: 0 }, dir: { x: 1, y: 0 } }], id: "piece" };
  }
}

// ── PIECES — the catalog. Local-space, correct typed sockets (dir = unit travel direction). ──
// Built through definePiece so every entry is already normalized/safe. Lengths are plain local units.

// sample a quarter-ish arc turning left (+) or right (−): start at origin heading +x, curve toward ±y. radius r, n samples.
function _arcPath(sign, r, n) {
  const pts = [];
  const steps = Math.max(2, n | 0);
  for (let k = 0; k < steps; k++) {
    const a = (Math.PI / 2) * (k / (steps - 1));   // 0 .. π/2
    // center at (0, sign*r); start (0,0) heading +x; end (r, sign*r) heading +y*sign
    const x = r * Math.sin(a);
    const y = sign * r * (1 - Math.cos(a));
    pts.push({ x, y });
  }
  return pts;
}

export const PIECES = {
  // a short straight stub launching along +x. start: in=null, 1 out at the far end heading +x.
  start: definePiece({
    kind: "start", id: "start",
    localPath: [{ x: 0, y: 0 }, { x: 2, y: 0 }],
    inSocket: null,
    outSockets: [{ pos: { x: 2, y: 0 }, dir: { x: 1, y: 0 } }],
  }),

  // a straight segment along +x. middle: 1 in (heading +x into the piece), 1 out (heading +x).
  straight: definePiece({
    kind: "middle", id: "straight",
    localPath: [{ x: 0, y: 0 }, { x: 4, y: 0 }],
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [{ pos: { x: 4, y: 0 }, dir: { x: 1, y: 0 } }],
  }),

  // a quarter arc turning LEFT (+y). enters heading +x, exits heading +y.
  curveL: definePiece({
    kind: "middle", id: "curveL",
    localPath: _arcPath(+1, 4, 12),
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [{ pos: { x: 4, y: 4 }, dir: { x: 0, y: 1 } }],
  }),

  // a quarter arc turning RIGHT (−y). enters heading +x, exits heading −y.
  curveR: definePiece({
    kind: "middle", id: "curveR",
    localPath: _arcPath(-1, 4, 12),
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [{ pos: { x: 4, y: -4 }, dir: { x: 0, y: -1 } }],
  }),

  // a climb — geometrically just a straight middle (height handled elsewhere by railheight.mjs). named so a chain can use it.
  climb: definePiece({
    kind: "middle", id: "climb",
    localPath: [{ x: 0, y: 0 }, { x: 5, y: 0 }],
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [{ pos: { x: 5, y: 0 }, dir: { x: 1, y: 0 } }],
  }),

  // a 1→3 trident fork. enters heading +x at the mouth; 3 outs fan from the fork point (left/center/right).
  fork3: definePiece({
    kind: "fork", id: "fork3",
    localPath: [{ x: 0, y: 0 }, { x: 3, y: 0 }],
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [
      { pos: { x: 3, y: 0 }, dir: { x: 0.70710678, y: 0.70710678 } },   // left fan (+45°)
      { pos: { x: 3, y: 0 }, dir: { x: 1, y: 0 } },                     // center (straight)
      { pos: { x: 3, y: 0 }, dir: { x: 0.70710678, y: -0.70710678 } },  // right fan (−45°)
    ],
  }),

  // a short straight into a drop. finish: 1 in (heading +x), no out.
  finish: definePiece({
    kind: "finish", id: "finish",
    localPath: [{ x: 0, y: 0 }, { x: 2, y: 0 }],
    inSocket: { pos: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
    outSockets: [],
  }),
};

// ── apply a 2D rigid transform {rot,tx,ty} to a local point / direction. ──
function _applyPt(t, p) {
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  return { x: p.x * c - p.y * s + t.tx, y: p.x * s + p.y * c + t.ty };
}
function _applyDir(t, d) {
  const c = Math.cos(t.rot), s = Math.sin(t.rot);
  return { x: d.x * c - d.y * s, y: d.x * s + d.y * c };   // rotation only
}
function _applySocket(t, sock) {
  return { pos: _applyPt(t, sock.pos), dir: _applyDir(t, sock.dir) };
}

// compute the rigid transform that mates piece B's in-socket (local) to A's out-socket (already WORLD), travel-continuous.
// rot = atan2(Aout.dir) - atan2(Bin.dir); then translate so Bin.pos maps to Aout.pos. (Math from the frozen contract.)
function _mateTransform(aOutWorld, bInLocal) {
  const rot = Math.atan2(aOutWorld.dir.y, aOutWorld.dir.x) - Math.atan2(bInLocal.dir.y, bInLocal.dir.x);
  const c = Math.cos(rot), s = Math.sin(rot);
  const tx = aOutWorld.pos.x - (bInLocal.pos.x * c - bInLocal.pos.y * s);
  const ty = aOutWorld.pos.y - (bInLocal.pos.x * s + bInLocal.pos.y * c);
  return { rot, tx, ty };
}

// ── snapChain(pieces, opts) → the placed chain. See the header for the full frozen return shape. ──
// opts: { base:{rot,tx,ty} (first-piece transform, default identity), branch:(i)=>outIndex (fork follow, default 0) }
export function snapChain(pieces, opts) {
  const empty = { ok: false, path: [], pieces: [], joints: [] };
  try {
    if (!Array.isArray(pieces) || pieces.length === 0) return empty;
    const o = (opts && typeof opts === "object") ? opts : {};
    const base = o.base && typeof o.base === "object"
      ? { rot: _n(o.base.rot, 0), tx: _n(o.base.tx, 0), ty: _n(o.base.ty, 0) }
      : { rot: 0, tx: 0, ty: 0 };
    const branchFn = (typeof o.branch === "function") ? o.branch : (() => 0);

    // resolve each element to a safe piece def (string name → PIECES, object → definePiece). null/unresolvable → null slot.
    const resolve = (el) => {
      if (typeof el === "string") { const p = PIECES[el]; return p ? p : null; }
      if (el && typeof el === "object") return definePiece(el);
      return null;   // numbers, null, undefined, etc.
    };

    const placed = [];     // { def, transform, worldPath, inWorld, outWorld:[socket] }
    const joints = [];
    let prevOutWorld = null;   // the chosen out-socket of the previous placed piece, in WORLD space

    for (let i = 0; i < pieces.length; i++) {
      const def = resolve(pieces[i]);

      if (placed.length === 0) {
        // FIRST placed piece: placed by base. A null/unresolvable first element is skipped (try the next one as first).
        if (!def) continue;
        const t = base;
        const worldPath = def.localPath.map((p) => _applyPt(t, p));
        const inWorld = def.inSocket ? _applySocket(t, def.inSocket) : null;
        const outWorld = def.outSockets.map((sck) => _applySocket(t, sck));
        placed.push({ def, transform: t, worldPath, inWorld, outWorld });
        // choose which out-socket the chain follows next (fork-aware; clamp to a valid index).
        prevOutWorld = _chooseOut(outWorld, branchFn, i);
        if (!prevOutWorld) break;   // finish (no out) as the first/only piece → nothing to mate onward
        continue;
      }

      // SUBSEQUENT piece: must have a usable in-socket to mate. in-socket:null mid-chain → END the chain here (documented).
      if (!def || !def.inSocket) break;

      const t = _mateTransform(prevOutWorld, def.inSocket);
      if (!Number.isFinite(t.rot) || !Number.isFinite(t.tx) || !Number.isFinite(t.ty)) break;   // non-finite mate → end here

      const worldPath = def.localPath.map((p) => _applyPt(t, p));
      const inWorld = _applySocket(t, def.inSocket);
      const outWorld = def.outSockets.map((sck) => _applySocket(t, sck));
      placed.push({ def, transform: t, worldPath, inWorld, outWorld });
      joints.push({ x: inWorld.pos.x, y: inWorld.pos.y });

      prevOutWorld = _chooseOut(outWorld, branchFn, i);
      if (!prevOutWorld) break;   // finish → stop walking (anything after a finish can't mate)
    }

    if (placed.length === 0) return empty;

    // concatenate the world centerlines, DEDUPING the shared mate point at each joint (points within _EPS are the same).
    const path = [];
    for (let k = 0; k < placed.length; k++) {
      const wp = placed[k].worldPath;
      for (let j = 0; j < wp.length; j++) {
        if (path.length) {
          const last = path[path.length - 1];
          if (Math.hypot(wp[j].x - last.x, wp[j].y - last.y) <= _EPS) continue;   // drop the duplicate joint point
        }
        path.push({ x: wp[j].x, y: wp[j].y });
      }
    }

    // ok = ≥1 piece placed AND every mate joint is C0-continuous (prev worldPath end coincides with next in-pos within _EPS).
    let c0 = true;
    for (let k = 1; k < placed.length; k++) {
      const prevEnd = placed[k - 1].worldPath[placed[k - 1].worldPath.length - 1];
      const inPos = placed[k].inWorld ? placed[k].inWorld.pos : null;
      if (!inPos || Math.hypot(prevEnd.x - inPos.x, prevEnd.y - inPos.y) > _EPS) { c0 = false; break; }
    }
    const ok = placed.length >= 1 && c0;

    return { ok, path, pieces: placed, joints };
  } catch (_e) {
    return { ok: false, path: [], pieces: [], joints: [] };
  }
}

// pick the out-socket (WORLD) the chain follows from a placed piece. [] → null (finish). branch index clamped to range.
function _chooseOut(outWorld, branchFn, i) {
  if (!Array.isArray(outWorld) || outWorld.length === 0) return null;
  let idx = 0;
  try { idx = branchFn(i); } catch (_e) { idx = 0; }
  idx = _n(idx, 0) | 0;
  if (idx < 0) idx = 0;
  if (idx > outWorld.length - 1) idx = outWorld.length - 1;
  return outWorld[idx];
}

// ── chainToRailSpec(chain, railProps) → a rail SPEC (frozen rail shape). Fail-open: bad/empty chain → a safe 2-pt spec. ──
// railProps = { width, speed, exitSpeed, kind, id }. path = chain.path.
export function chainToRailSpec(chain, railProps) {
  const rp = (railProps && typeof railProps === "object") ? railProps : {};
  const id = (rp.id != null) ? String(rp.id) : "chain";
  const kind = (rp.kind != null) ? String(rp.kind) : "feed";
  const width = (() => { const x = +rp.width; return (Number.isFinite(x) && x > 0) ? x : 1.4; })();
  const speed = (() => { const x = +rp.speed; return (Number.isFinite(x) && x > 0) ? x : 20; })();
  const exitSpeed = (() => { const x = +rp.exitSpeed; return (Number.isFinite(x) && x > 0) ? x : 16; })();

  // clean the chain path; <2 finite points → a safe 2-pt stub so downstream makeRail degrades gracefully.
  let path = null;
  if (chain && typeof chain === "object" && Array.isArray(chain.path)) {
    const cp = [];
    for (let i = 0; i < chain.path.length; i++) {
      const p = chain.path[i];
      if (p && Number.isFinite(+p.x) && Number.isFinite(+p.y)) cp.push({ x: +p.x, y: +p.y });
    }
    if (cp.length >= 2) path = cp;
  }
  if (!path) path = [{ x: 0, y: 0 }, { x: 1, y: 0 }];

  return { id, path, width, speed, exitSpeed, kind };
}

// ── guarded self-test — `node engine/snapnodes.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/snapnodes.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };
  const fin = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const dot = (a, b) => a.x * b.x + a.y * b.y;

  // ── a 3-piece chain places, ok, continuous, deduped, positive length ──
  const c3 = snapChain(["start", "straight", "finish"]);
  ok(c3.ok === true, "3-piece chain ok===true");
  ok(c3.pieces.length === 3, "3 pieces placed, got " + c3.pieces.length);
  ok(c3.path.length >= 2 && c3.path.every(fin), "path ≥2 finite points");
  // no duplicated joint point + every consecutive step finite & nonzero
  let totalLen = 0, dupe = false;
  for (let i = 1; i < c3.path.length; i++) {
    const step = Math.hypot(c3.path[i].x - c3.path[i - 1].x, c3.path[i].y - c3.path[i - 1].y);
    if (step <= 1e-6) dupe = true;
    totalLen += step;
  }
  ok(!dupe, "★ no duplicated joint point (every step > 1e-6)");
  ok(totalLen > 0, "★ total path length > 0, got " + totalLen.toFixed(3));

  // ── the MATE is travel-continuous: prev out-dir ≈ next in-dir (dot ≈ +1), joint positions coincide ──
  for (let k = 1; k < c3.pieces.length; k++) {
    const prev = c3.pieces[k - 1];
    const prevOut = prev.outWorld[0];                 // these pieces have a single out followed
    const nextIn = c3.pieces[k].inWorld;
    ok(dot(prevOut.dir, nextIn.dir) > 0.999, "★ joint " + k + " travel-continuous (dot≈+1), got " + dot(prevOut.dir, nextIn.dir).toFixed(4));
    ok(Math.hypot(prevOut.pos.x - nextIn.pos.x, prevOut.pos.y - nextIn.pos.y) < 1e-6, "★ joint " + k + " positions coincide (<1e-6)");
  }

  // ── curveL then curveR TURNS — overall heading changes, stays continuous ──
  const cTurn = snapChain(["start", "curveL", "curveR", "finish"]);
  ok(cTurn.ok === true, "curve chain ok");
  // the path must BEND: some interior segment heading differs from the start heading (curveL/curveR net to +x, but the
  // path is far from straight in between). Measure the max heading deviation across consecutive segments.
  const segHead = (i) => _norm2(cTurn.path[i + 1].x - cTurn.path[i].x, cTurn.path[i + 1].y - cTurn.path[i].y);
  const h0 = segHead(0);
  let maxBend = 0;
  for (let i = 1; i < cTurn.path.length - 1; i++) { const d = dot(h0, segHead(i)); if (1 - d > maxBend) maxBend = 1 - d; }
  ok(maxBend > 0.1, "★ curveL→curveR actually turns (path bends mid-way), maxBend=" + maxBend.toFixed(4));
  ok(cTurn.path.every(fin) && cTurn.path.length >= 2, "curve chain path finite");

  // ── fork3 with branch:()=>2 follows the THIRD out-socket (different pose than branch 0) ──
  const cFork2 = snapChain(["start", "fork3", "straight"], { branch: () => 2 });
  const cFork0 = snapChain(["start", "fork3", "straight"], { branch: () => 0 });
  ok(cFork2.ok === true && cFork0.ok === true, "fork chains ok");
  ok(cFork2.pieces.length === 3 && cFork0.pieces.length === 3, "fork chains place all 3");
  // the piece AFTER the fork is placed at the chosen out-socket → different transform / end point between branch 2 and 0
  const end2 = cFork2.path[cFork2.path.length - 1], end0 = cFork0.path[cFork0.path.length - 1];
  ok(Math.hypot(end2.x - end0.x, end2.y - end0.y) > 1e-3, "★ branch 2 ≠ branch 0 end pose (" + Math.hypot(end2.x - end0.x, end2.y - end0.y).toFixed(3) + ")");
  // and the post-fork piece's in-socket must mate the fork's out index 2
  const forkOut2 = cFork2.pieces[1].outWorld[2];
  const after2In = cFork2.pieces[2].inWorld;
  ok(Math.hypot(forkOut2.pos.x - after2In.pos.x, forkOut2.pos.y - after2In.pos.y) < 1e-6, "★ post-fork piece mated to OUT INDEX 2");

  // ── chainToRailSpec of a good chain → a spec whose path has ≥2 finite points, passing through the chain path ──
  const spec = chainToRailSpec(c3, { width: 2, speed: 25, exitSpeed: 18, kind: "feed", id: "track1" });
  ok(spec.id === "track1" && spec.kind === "feed", "spec id/kind carried");
  ok(spec.width === 2 && spec.speed === 25 && spec.exitSpeed === 18, "spec props carried");
  ok(Array.isArray(spec.path) && spec.path.length >= 2 && spec.path.every(fin), "spec path ≥2 finite points");
  ok(spec.path.length === c3.path.length && spec.path[0].x === c3.path[0].x && spec.path[0].y === c3.path[0].y, "★ spec path IS the chain path");

  // ── FAIL-OPEN: none throw; each a safe shape ──
  let threw = false;
  let e1, e2, e3, dp1, dp2, s0;
  try {
    e1 = snapChain([]);
    e2 = snapChain(null);
    e3 = snapChain(["bogusname", 42, null]);
    dp1 = definePiece({});
    dp2 = definePiece(null);
    s0 = chainToRailSpec(null, {});
  } catch (_e) { threw = true; }
  ok(!threw, "★ fail-open: junk inputs never throw");
  ok(e1 && e1.ok === false && Array.isArray(e1.path) && e1.path.length === 0 && Array.isArray(e1.pieces) && Array.isArray(e1.joints), "snapChain([]) → safe empty");
  ok(e2 && e2.ok === false && e2.path.length === 0 && e2.pieces.length === 0, "snapChain(null) → safe empty");
  ok(e3 && e3.ok === false && e3.path.length === 0 && e3.pieces.length === 0, "snapChain(['bogusname',42,null]) → safe empty (all unresolvable)");
  ok(dp1 && dp1.kind && Array.isArray(dp1.localPath) && dp1.localPath.length >= 2 && Array.isArray(dp1.outSockets), "definePiece({}) → safe piece");
  ok(dp2 && dp2.kind === "start" && dp2.inSocket === null && dp2.outSockets.length === 1, "definePiece(null) → safe default start");
  ok(s0 && Array.isArray(s0.path) && s0.path.length >= 2 && s0.path.every(fin) && s0.id === "chain" && s0.kind === "feed", "chainToRailSpec(null,{}) → safe 2-pt spec");

  // ── every normalized socket dir is unit length (PIECES + definePiece output) ──
  const allSocks = [];
  for (const name in PIECES) { const p = PIECES[name]; if (p.inSocket) allSocks.push(p.inSocket); for (const s of p.outSockets) allSocks.push(s); }
  ok(allSocks.every((s) => Math.abs(Math.hypot(s.dir.x, s.dir.y) - 1) < 1e-9), "★ every PIECES socket dir is unit length");

  // ── in-socket:null MID-CHAIN ends the chain (a start piece used mid-chain can't mate) ──
  const cMid = snapChain(["start", "start", "finish"]);
  ok(cMid.ok === true && cMid.pieces.length === 1, "★ in-socket:null mid-chain ENDS the chain (only the first placed), got " + cMid.pieces.length);

  // ── DETERMINISM: same chain twice → identical path ──
  const d1 = JSON.stringify(snapChain(["start", "curveL", "straight", "fork3", "finish"], { branch: () => 1 }).path);
  const d2 = JSON.stringify(snapChain(["start", "curveL", "straight", "fork3", "finish"], { branch: () => 1 }).path);
  ok(d1 === d2, "★★ determinism: same chain twice → identical path");

  if (fails) { console.log("snapnodes.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("snapnodes.mjs self-test PASSED — SNAP-PIECE track authoring: PIECES catalog (start/straight/curveL/curveR/climb/fork3/finish) + definePiece (fail-open normalize, unit dirs) + snapChain (travel-continuous rigid socket-mating, fork branching, deduped C0 path) + chainToRailSpec (chain → rail spec); deterministic, fail-open, in-socket-null mid-chain ends the chain.");
}

// a small helper used by the self-test only: unit heading of a 2D vector.
function _norm2(x, y) { const L = Math.hypot(x, y) || 1; return { x: x / L, y: y / L }; }
