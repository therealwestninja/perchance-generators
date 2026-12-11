// marble-arena/src/killfeed.mjs — presentation-only KILL-FEED for the last-toucher ledger. Consumes `capture` events carrying
// `by` (the finisher who propelled the marble in) and an optional `assist` (the prior toucher), and shows a short, auto-expiring
// stack of "●by ▸ ●to" lines (dots in seat colours) so the ownership CREDIT is visible in play. The sim stays determinism-pure:
// this only reads the drained event stream, never feeds back. CSP-safe (createElement + setAttribute(style) + textContent only).
// Fail-open headless: no mount / no document → it tallies silently and every method works (state() for the self-test).

import { hex } from "./renderutil.mjs";
import { makeEl } from "./domutil.mjs";

const MAX_LINES = 5;        // most lines shown at once (oldest drop off the top)
const LINE_LIFE_MS = 4500;  // a line is removed after this long
const FADE_MS = 900;        // the trailing stretch over which a line fades to 0

export function makeKillfeed(opts) {
  const o = opts || {};
  const seat = o.seat == null ? 0 : o.seat;
  const N = Math.max(1, o.N == null ? 2 : o.N);
  const colors = Array.isArray(o.colors) ? o.colors : [];
  const mount = o.mount || null;
  const live = !!mount && typeof document !== "undefined";

  let lines = [];   // { by, to, assist, ageMs, el? }
  let wrap = null, el = null;
  if (live) {
    const doc = mount.ownerDocument || document; el = makeEl(doc);
    wrap = el("div", "position:absolute;top:max(10px,env(safe-area-inset-top));left:max(12px,env(safe-area-inset-left));pointer-events:none;user-select:none;-webkit-user-select:none;display:flex;flex-direction:column;align-items:flex-start;gap:5px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;");
    mount.appendChild(wrap);
  }

  const col = (s) => hex(colors[s] == null ? 0xffffff : colors[s]);
  function dot(s, size) { return el("span", "display:inline-block;width:" + size + "px;height:" + size + "px;border-radius:50%;background:" + col(s) + ";box-shadow:0 0 6px " + col(s) + "99;vertical-align:middle;"); }
  function buildRow(line) {
    const mine = line.by === seat || line.to === seat;
    const row = el("div", "display:inline-flex;align-items:center;gap:6px;background:rgba(10,14,24," + (mine ? ".55" : ".4") + ");border-radius:11px;padding:4px 10px;" + (mine ? "box-shadow:0 0 0 1px " + col(line.by) + "66;" : ""));
    row.appendChild(dot(line.by, 12));
    const arrow = el("span", "color:#cfe0ff;font-size:13px;font-weight:700;"); arrow.textContent = "▸"; row.appendChild(arrow);   // ▸
    row.appendChild(dot(line.to, 12));
    if (line.assist != null) {
      const plus = el("span", "color:#8ea2c0;font-size:11px;"); plus.textContent = "assist"; row.appendChild(plus);
      row.appendChild(dot(line.assist, 9));
    }
    return row;
  }

  // a capture carrying `by` (only present when the sim's trackLastToucher ledger is on) → a feed line. No `by` → nothing to show.
  function onEvent(e) {
    if (!e || e.type !== "capture") return;
    const by = e.by;
    if (by == null || by < 0 || by >= N) return;
    const line = { by, to: e.to, assist: (e.assist != null && e.assist >= 0 && e.assist < N) ? e.assist : null, ageMs: 0, el: null };
    lines.push(line);
    while (lines.length > MAX_LINES) { const old = lines.shift(); if (old.el && old.el.remove) old.el.remove(); }
    if (live) { line.el = buildRow(line); wrap.appendChild(line.el); }
  }

  function tick(dtMs) {
    const d = dtMs || 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const L = lines[i]; L.ageMs += d;
      if (L.ageMs >= LINE_LIFE_MS) { if (L.el && L.el.remove) L.el.remove(); lines.splice(i, 1); continue; }
      if (live && L.el && L.el.style) { const left = LINE_LIFE_MS - L.ageMs; L.el.style.opacity = String(left < FADE_MS ? Math.max(0, left / FADE_MS) : 1); }
    }
  }

  function reset() { for (const L of lines) if (L.el && L.el.remove) L.el.remove(); lines = []; }
  function state() { return { lines: lines.map((L) => ({ by: L.by, to: L.to, assist: L.assist })) }; }
  function destroy() { reset(); if (wrap && wrap.remove) wrap.remove(); wrap = null; }

  return { onEvent, tick, reset, state, destroy };
}

// ── guarded self-test — `node src/killfeed.mjs` (headless: mount omitted → no document needed) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/killfeed.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  const k = makeKillfeed({ seat: 0, N: 4 });
  k.onEvent({ type: "capture", from: 1, to: 2, by: 0, x: 0, y: 0 });
  ok(k.state().lines.length === 1 && k.state().lines[0].by === 0 && k.state().lines[0].to === 2, "a capture carrying `by` pushes a feed line (by ▸ to)");
  k.onEvent({ type: "capture", from: 1, to: 2, by: 3, assist: 1 });
  ok(k.state().lines.length === 2 && k.state().lines[1].assist === 1, "an assist is carried into the line");

  const k0 = makeKillfeed({ seat: 0, N: 2 });
  k0.onEvent({ type: "capture", from: 1, to: 0 });     // no ledger → no `by`
  ok(k0.state().lines.length === 0, "a ledger-less capture (no by) shows nothing — byte-identical when the ledger is off");

  const kc = makeKillfeed({ seat: 0, N: 4 });
  for (let i = 0; i < 8; i++) kc.onEvent({ type: "capture", from: 1, to: 2, by: 0 });
  ok(kc.state().lines.length === MAX_LINES, "the feed caps at MAX_LINES (oldest drop off)");

  const ke = makeKillfeed({ seat: 0, N: 2 });
  ke.onEvent({ type: "capture", from: 1, to: 0, by: 0 });
  ke.tick(LINE_LIFE_MS + 1);
  ok(ke.state().lines.length === 0, "a line expires + is removed after LINE_LIFE_MS");

  const ki = makeKillfeed({ seat: 0, N: 2 });
  ki.onEvent({ type: "capture", by: 99, to: 0 }); ki.onEvent({ type: "bumper", by: 0 }); ki.onEvent(null); ki.onEvent({});
  ok(ki.state().lines.length === 0, "invalid by / non-capture / junk is ignored");

  try {
    for (const inst of [makeKillfeed(null), makeKillfeed({}), makeKillfeed(undefined)]) {
      inst.onEvent({ type: "capture", by: 0, to: 1 }); inst.onEvent(null); inst.tick(16); inst.tick(); inst.state(); inst.reset(); inst.destroy(); inst.destroy();
    }
    ok(true, "fail-open: null opts, no mount, all methods (no throw)");
  } catch (err) { ok(false, "fail-open threw " + err); }

  if (fails) { console.log("killfeed.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("killfeed.mjs self-test PASSED — capture `by`▸`to` (+assist) feed lines, MAX_LINES cap, timed expiry, ledger-less = empty, junk-safe, fail-open headless.");
}
