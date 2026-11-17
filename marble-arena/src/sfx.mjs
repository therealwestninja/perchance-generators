// marble-arena/src/sfx.mjs — ASSET-FREE, CSP-safe Web Audio sound layer driven off the game's drained EVENT STREAM.
//   • no audio files, no fetch, no eval, no DOM injection — pure procedural OscillatorNode → GainNode → destination blips.
//   • each event type maps to a short (≤0.15s) attack-decay envelope with a frequency ramp (down for hits, up for rewards).
//   • FAIL-OPEN: under node / no Web Audio, EVERY method is a silent no-op that never throws. Importing has NO side effects.
//
// The host drains its sim event stream and feeds each event to onEvent(e); it calls resume() from a user-gesture handler
// (Web Audio requires a gesture to start). Before resume() — or wherever AudioContext is absent — the whole thing is dead-silent.
// `node src/sfx.mjs` self-tests the fail-open contract + sound-map coverage (the actual audio is proven in the browser pane).

// ── the SOUND MAP: one spec per event type the game emits. Numbers are guidance-tuned, not sacred. ──
//   wave  — oscillator type        f0 → f1  — frequency ramp (exponential)       dur — seconds (≤0.15)       gain — pre-volume peak
//   arp   — optional note multipliers for a short arpeggio (reward chimes); when present f0 is the root.
const SOUNDS = {
  bumper:       { wave: "square",   f0: 520, f1: 300, dur: 0.09, gain: 0.60 },
  slingshot:    { wave: "sawtooth", f0: 420, f1: 260, dur: 0.09, gain: 0.55 },
  spinner:      { wave: "triangle", f0: 900, f1: 1150, dur: 0.05, gain: 0.35 },   // rising tick
  target:       { wave: "square",   f0: 700, f1: 500, dur: 0.08, gain: 0.50 },
  post:         { wave: "triangle", f0: 600, f1: 420, dur: 0.06, gain: 0.40 },
  bounce:       { wave: "sine",     f0: 240, f1: 200, dur: 0.05, gain: 0.22 },    // quiet
  flipper:      { wave: "sawtooth", f0: 300, f1: 180, dur: 0.08, gain: 0.55 },
  paddle:       { wave: "triangle", f0: 360, f1: 300, dur: 0.07, gain: 0.45 },
  capture:      { wave: "sine",     f0: 500, f1: 900, dur: 0.12, gain: 0.55 },    // up-sweep
  saucer:       { wave: "sine",     f0: 680, f1: 320, dur: 0.11, gain: 0.45 },    // soft "gulp" down-sweep (capture-and-hold)
  stun:         { wave: "triangle", f0: 300, f1: 120, dur: 0.13, gain: 0.55 },
  bankComplete: { wave: "sine",     f0: 520, f1: 520, dur: 0.11, gain: 0.55, arp: [1, 1.26, 1.5, 2] },  // arpeggio UP
  win:          { wave: "sine",     f0: 440, f1: 440, dur: 0.13, gain: 0.60, arp: [1, 1.25, 1.5, 2] },  // arpeggio UP
};

// expose a cheap predicate for the self-test (and any host that wants to feature-detect a type)
export function hasSound(type) { return typeof type === "string" && Object.prototype.hasOwnProperty.call(SOUNDS, type); }

// probe for an AudioContext constructor WITHOUT touching the host — null under node / no Web Audio.
function pickAudioCtor() {
  try {
    if (typeof AudioContext !== "undefined") return AudioContext;
    if (typeof webkitAudioContext !== "undefined") return webkitAudioContext;   // eslint-disable-line no-undef
  } catch (_) { /* ReferenceError in strict module scope → treated as absent */ }
  return null;
}

const THROTTLE_MS = 35;   // skip an identical type that played < this ago, so a burst can't machine-gun

/**
 * makeSfx({ enabled=true, volume=0.5 }) → { onEvent, tick, setMuted, resume, dispose }
 *   onEvent(e)   — map e.type to a procedural blip (ignores unknown types; no-op before resume()/without Web Audio)
 *   tick(dtMs)   — housekeeping: prune the per-type throttle timers; near no-op
 *   setMuted(b)  — mute/unmute (muted = silent but still safe)
 *   resume()     — lazily create/resume the AudioContext; MUST be called from a user-gesture handler by the host
 *   dispose()    — close the AudioContext if open; safe to call twice
 * Before resume(), or when Web Audio is unavailable, EVERY method is a silent no-op. Audio-node creation is try/catch wrapped;
 * nothing ever throws into the host.
 */
export function makeSfx(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const enabled = o.enabled !== false;                                   // default true
  let volume = (typeof o.volume === "number" && isFinite(o.volume)) ? Math.max(0, Math.min(1, o.volume)) : 0.5;

  const Ctor = pickAudioCtor();
  let ctx = null;                 // created lazily on resume()
  let muted = false;
  let disposed = false;
  const lastPlay = Object.create(null);   // type → last-play timestamp (ctx.currentTime seconds)

  const now = () => { try { return ctx ? ctx.currentTime : 0; } catch (_) { return 0; } };

  function resume() {
    if (disposed || !enabled || !Ctor) return;        // fail-open: no Web Audio → silent no-op
    try {
      if (!ctx) ctx = new Ctor();
      if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") ctx.resume();
    } catch (_) { ctx = null; }                         // never throw into the host
  }

  // play one oscillator blip from a spec at an offset (seconds from the ramp start). Fully guarded.
  function blip(spec, t0, gainScale) {
    if (!ctx) return;
    try {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = spec.wave || "sine";
      const f0 = Math.max(20, spec.f0 || 440);
      const f1 = Math.max(20, spec.f1 || f0);
      const dur = Math.min(0.15, spec.dur || 0.08);
      const peak = Math.max(0, (spec.gain || 0.4) * volume * (gainScale || 1));
      osc.frequency.setValueAtTime(f0, t0);
      try { osc.frequency.exponentialRampToValueAtTime(f1, t0 + dur); } catch (_) { osc.frequency.linearRampToValueAtTime(f1, t0 + dur); }
      // attack-decay envelope: quick ramp up, exponential-ish decay to ~silence
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(peak, t0 + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (_) { /* fail-open: a bad node never reaches the host */ }
  }

  function onEvent(e) {
    if (disposed || !enabled || muted || !ctx) return;      // no-op before resume()/without audio/while muted
    if (!e || typeof e.type !== "string") return;
    const spec = SOUNDS[e.type];
    if (!spec) return;                                       // ignore unknown types silently
    const t = now();
    const last = lastPlay[e.type];
    if (last != null && (t - last) * 1000 < THROTTLE_MS) return;   // throttle identical bursts
    lastPlay[e.type] = t;
    try {
      if (spec.arp && spec.arp.length) {
        // short reward arpeggio UP: each note is the root × multiplier, stepped a notch apart
        const step = Math.min(0.045, spec.dur);
        for (let i = 0; i < spec.arp.length; i++) {
          const noteF = Math.max(20, spec.f0 * spec.arp[i]);
          blip({ wave: spec.wave, f0: noteF, f1: noteF * 1.02, dur: spec.dur, gain: spec.gain }, t + i * step, 0.9);
        }
      } else {
        blip(spec, t, 1);
      }
    } catch (_) { /* never throw */ }
  }

  function tick(_dtMs) {
    if (disposed || !ctx) return;
    // housekeeping: drop stale throttle timers so the map can't grow unbounded
    try {
      const t = now();
      for (const k in lastPlay) { if ((t - lastPlay[k]) * 1000 > 1000) delete lastPlay[k]; }
    } catch (_) { /* no-op */ }
  }

  function setMuted(b) { muted = !!b; }

  function dispose() {
    if (disposed) return;        // safe to call twice
    disposed = true;
    try { if (ctx && typeof ctx.close === "function") ctx.close(); } catch (_) { /* no-op */ }
    ctx = null;
  }

  return { onEvent, tick, setMuted, resume, dispose };
}

// ── guarded self-test — `node src/sfx.mjs` (fail-open contract + sound-map coverage; audio proven in the browser pane) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/sfx.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const TYPES = ["bumper", "slingshot", "spinner", "target", "post", "bounce", "flipper", "paddle", "capture", "saucer", "stun", "bankComplete", "win"];

  // every listed event type has a sound spec
  for (const t of TYPES) ok(hasSound(t), "sound-spec exists for '" + t + "'");
  ok(!hasSound("nope"), "unknown type has no spec");

  // makeSfx() and variants construct without throwing, and under node (NO AudioContext) nothing throws
  let s;
  try { s = makeSfx(); ok(!!s, "makeSfx() returns an object"); } catch (e) { ok(false, "makeSfx() threw: " + e); }
  for (const bad of [null, undefined, {}, { enabled: false }, { volume: 0.9 }]) {
    try { makeSfx(bad); ok(true, "makeSfx(" + JSON.stringify(bad) + ") safe"); } catch (e) { ok(false, "makeSfx(" + JSON.stringify(bad) + ") threw: " + e); }
  }

  // onEvent BEFORE resume() is a safe no-op (no AudioContext exists under node anyway)
  try { for (const t of TYPES) s.onEvent({ type: t, x: 1, y: 2 }); ok(true, "onEvent before resume() is a safe no-op"); }
  catch (e) { ok(false, "onEvent before resume() threw: " + e); }

  // resume() under node (no AudioContext) must not throw, then every method stays silent-safe
  try { s.resume(); ok(true, "resume() fail-open (no AudioContext under node)"); } catch (e) { ok(false, "resume() threw: " + e); }
  try {
    for (const t of [...TYPES, "unknownType", ""]) s.onEvent({ type: t, x: 0, y: 0, by: 1, points: 100, seat: 0, side: -1 });
    s.onEvent(null); s.onEvent(undefined); s.onEvent({}); s.onEvent({ type: 42 });
    ok(true, "onEvent(every type + junk) never throws");
  } catch (e) { ok(false, "onEvent after resume() threw: " + e); }

  try { s.tick(16); s.tick(); ok(true, "tick() safe"); } catch (e) { ok(false, "tick() threw: " + e); }
  try { s.setMuted(true); s.setMuted(false); s.setMuted(1); ok(true, "setMuted() safe"); } catch (e) { ok(false, "setMuted() threw: " + e); }
  try { s.dispose(); s.dispose(); ok(true, "dispose() safe to call twice"); } catch (e) { ok(false, "dispose() threw: " + e); }

  // every spec is well-formed (ramp stays in audible range, dur ≤ 0.15)
  for (const t of TYPES) { const sp = SOUNDS[t]; ok(sp.f0 >= 20 && sp.f1 >= 20 && sp.dur <= 0.15, "spec '" + t + "' well-formed (≤0.15s, audible)"); }

  if (fails) { console.log("sfx.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("sfx.mjs self-test PASSED — " + TYPES.length + " event types → procedural Web Audio blips; fail-open: no AudioContext under node makes every method a silent no-op.");
}
