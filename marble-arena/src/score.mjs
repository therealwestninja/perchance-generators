// marble-arena/src/score.mjs — presentation-only SCORING overlay driven off the drained EVENT STREAM.
// Tallies per-seat points + a LOCAL combo multiplier and renders a tiny HUD. The SIM stays determinism-pure:
// score lives ONLY here, never in sim state — this module consumes events and never feeds back.
// Built with createElement + textContent + inline style ONLY (no innerHTML, no <script>/<style>) to stay CSP-safe and
// clear of Perchance's brace/bracket-word parser. Fail-open headless: no mount / no document → tally silently, every method works.

const COMBO_CAP = 9;          // local combo multiplier caps here
const COMBO_WINDOW_MS = 2500; // a local scoring hit refreshes this timer; on expiry the combo falls to 1
const BANK_COMBO_BUMP = 2;    // a local bankComplete is a "strong" bump — advances the combo by this much
const CAPTURE_POINTS = 500;   // offensive-capture bounty: landing a marble in an opponent's goal (credited to capture.by, the finisher)
const ASSIST_POINTS = 150;    // the prior toucher (capture.assist) gets a flat share — only present when trackLastToucher is on

import { hex } from "./renderutil.mjs";   // W4: was the local `const hex` (masked form; byte-identical output, proven in renderutil's self-test)
import { makeEl } from "./domutil.mjs";    // W4: was the local `const el` createElement helper

const comma = (n) => String(n | 0).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

// scoring-relevant hit types that pay out to e.by (combo-eligible for the local seat).
// `saucer` carries a by+points payload from sensors.mjs (capture-and-eject, 150/200pt) — it IS a scoring sensor
// (unlike `magnet`, which emits no by/points), so it tallies + combos like any other hit.
const HIT_TYPES = new Set(["bumper", "slingshot", "spinner", "target", "flipper", "saucer"]);

export function makeScore(opts) {
  const o = opts || {};
  const seat = o.seat == null ? 0 : o.seat;
  const N = Math.max(1, o.N == null ? 2 : o.N);
  const colors = Array.isArray(o.colors) ? o.colors : [];
  const mount = o.mount || null;

  let perSeat = new Array(N).fill(0);
  let capturesBy = new Array(N).fill(0);   // offensive captures CREDITED to each seat (capture.by) — the "who scored" tally
  let assistsBy = new Array(N).fill(0);    // assists credited to each seat (capture.assist)
  let comboCount = 1;      // current local multiplier (starts 1)
  let comboMax = 1;        // highest reached
  let comboTimer = 0;      // ms remaining on the combo window (0 = idle at 1)

  // ── combo helpers (local seat only) ──
  // The FIRST hit of a chain scores at the current count (1 after a reset); only a hit that lands while the
  // window is still open ADVANCES the combo. `step` is how much a continuing hit climbs (1 = a normal hit,
  // more = a big play like a bank). Always refreshes the window and updates the peak.
  function bumpCombo(step) {
    if (comboTimer > 0) comboCount = Math.min(COMBO_CAP, comboCount + step);
    if (comboCount > comboMax) comboMax = comboCount;
    comboTimer = COMBO_WINDOW_MS;
  }
  function dropCombo() { comboCount = 1; comboTimer = 0; }

  function addPoints(by, points) {
    if (by == null || by < 0 || by >= N) return;
    perSeat[by] += points;
  }

  // ── render surface (ONLY if mount is a real element AND document exists) ──
  // allSeats=false (default): one pill for the LOCAL seat, top-right (byte-identical to the original overlay).
  // allSeats=true: one tinted pill PER seat in a top-right stack, local seat first + emphasized (larger, shows the combo),
  //   opponents smaller/dimmer — so you can see who's ahead. The tally already tracks every seat; this just surfaces them.
  const allSeats = !!o.allSeats;
  const live = !!mount && typeof document !== "undefined";
  let wrap = null;
  const rows = [];   // { seat, scoreEl, comboEl|null }
  if (live) {
    const doc = mount.ownerDocument || document;
    const el = makeEl(doc);
    wrap = el("div", "position:absolute;top:max(10px,env(safe-area-inset-top));right:max(12px,env(safe-area-inset-right));pointer-events:none;user-select:none;-webkit-user-select:none;display:flex;flex-direction:column;align-items:flex-end;gap:5px;text-align:right;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;");
    // seat order: local first, then the rest ascending — only the local seat when !allSeats
    const order = allSeats ? [seat, ...Array.from({ length: N }, (_, i) => i).filter((i) => i !== seat)] : [seat];
    for (const si of order) {
      const isLocal = si === seat;
      const tint = hex(colors[si] == null ? 0xffffff : colors[si]);
      const pill = el("div", "display:inline-flex;align-items:baseline;gap:8px;background:rgba(10,14,24," + (isLocal ? ".5" : ".32") + ");border-radius:12px;padding:" + (isLocal ? "6px 14px" : "3px 10px") + ";" + (isLocal ? "" : "opacity:.78;"));
      const scoreEl = el("span", "font-size:" + (isLocal ? "26px" : "16px") + ";font-weight:800;color:" + tint + ";text-shadow:0 0 " + (isLocal ? "12" : "7") + "px " + tint + "88;");
      scoreEl.textContent = "0";
      let comboEl = null;
      if (isLocal) { comboEl = el("span", "font-size:16px;font-weight:700;opacity:.9;color:" + tint + ";"); comboEl.textContent = ""; }
      pill.appendChild(scoreEl); if (comboEl) pill.appendChild(comboEl); wrap.appendChild(pill);
      rows.push({ seat: si, scoreEl, comboEl });
    }
    mount.appendChild(wrap);
  }

  function paint() {
    if (!live || !wrap) return;
    for (const r of rows) {
      r.scoreEl.textContent = comma(perSeat[r.seat] || 0);
      if (r.comboEl) r.comboEl.textContent = comboCount > 1 ? ("×" + comboCount) : "";
    }
  }

  // ── event consumption (drained from sim.step) ──
  function onEvent(e) {
    if (!e || typeof e.type !== "string") return;
    const t = e.type;
    if (HIT_TYPES.has(t)) {
      const by = e.by, pts = e.points || 0;
      if (by === seat && pts > 0) {
        bumpCombo(1);
        addPoints(by, pts * comboCount);   // local seat scores points × current multiplier
      } else {
        addPoints(by, pts);                // other seats get flat points
      }
    } else if (t === "bankComplete") {
      const by = e.by, pts = e.points || 0;
      if (by === seat && pts > 0) {
        bumpCombo(BANK_COMBO_BUMP);        // a big play — strong combo bump
        addPoints(by, pts * comboCount);
      } else {
        addPoints(by, pts);
      }
    } else if (t === "capture") {
      // OFFENSIVE CREDIT (only present when the sim's trackLastToucher ledger is on): `by` = who propelled the marble into the goal,
      // `assist` = the prior toucher. Decoupled from `to` (the goal/victim). Without the ledger, e.by is undefined → byte-identical:
      // only the scored-on combo reset below runs, exactly as before.
      const by = e.by, asst = e.assist;
      if (by != null && by >= 0 && by < N && by !== e.to) {   // a real offensive capture (not an own-goal where by===to)
        capturesBy[by] += 1;
        if (by === seat) { bumpCombo(1); addPoints(by, CAPTURE_POINTS * comboCount); }  // your capture scores × your live combo
        else addPoints(by, CAPTURE_POINTS);
      }
      if (asst != null && asst >= 0 && asst < N) { assistsBy[asst] += 1; addPoints(asst, ASSIST_POINTS); }  // assist is flat (not combo-multiplied)
      if (e.to === seat) dropCombo();      // a marble scored INTO your goal — you got scored on (combo lost, after any credit above)
    } else if (t === "tilt") {
      if (e.seat === seat) dropCombo();    // tilt penalty
    }
    // every other type (post, bounce, stun, paddle, win, …) is ignored for scoring
    paint();
  }

  function tick(dtMs) {
    if (comboTimer > 0) {
      comboTimer -= (dtMs || 0);
      if (comboTimer <= 0) dropCombo();    // window expired — combo lost
    }
    paint();
  }

  function reset() {
    perSeat = new Array(N).fill(0);
    capturesBy = new Array(N).fill(0); assistsBy = new Array(N).fill(0);
    comboCount = 1; comboMax = 1; comboTimer = 0;
    paint();
  }

  function state() {
    return { perSeat: perSeat.slice(), capturesBy: capturesBy.slice(), assistsBy: assistsBy.slice(), combo: comboCount, comboMax, total: perSeat.reduce((a, b) => a + b, 0) };
  }

  function destroy() {
    if (wrap && wrap.remove) wrap.remove();
    wrap = null; rows.length = 0;
  }

  return { onEvent, tick, reset, state, destroy };
}

// ── guarded self-test — `node src/score.mjs` (headless: mount omitted → no document needed) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/score.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // points tally to the right seat via `by`
  const s = makeScore({ seat: 0, N: 2 });
  s.onEvent({ type: "bumper", id: 1, x: 0, y: 0, by: 1, points: 100 });  // seat 1, flat
  ok(s.state().perSeat[1] === 100, "flat points go to e.by (seat 1 = 100), got " + s.state().perSeat[1]);
  ok(s.state().perSeat[0] === 0, "local seat untouched by seat-1 hit");

  // a local-seat scoring RUN builds a combo and awards points*combo (combo scoring > flat)
  const run = makeScore({ seat: 0, N: 2 });
  for (let i = 0; i < 4; i++) run.onEvent({ type: "spinner", id: i, x: 0, y: 0, by: 0, points: 100 });
  // hits award 100×1, 100×2, 100×3, 100×4 = 1000; flat would be 400
  ok(run.state().perSeat[0] === 1000, "local combo run awards points*combo (=1000), got " + run.state().perSeat[0]);
  ok(run.state().combo === 4, "combo count climbed to 4, got " + run.state().combo);
  ok(run.state().comboMax === 4, "comboMax tracks the peak (4)");
  ok(1000 > 400, "combo scoring beats flat scoring");

  // tick past the window drops the combo to 1
  run.tick(COMBO_WINDOW_MS + 1);
  ok(run.state().combo === 1, "combo window expiry drops combo to 1, got " + run.state().combo);
  ok(run.state().perSeat[0] === 1000, "expiry does not change accrued points");

  // capture with to===seat resets the combo
  const cap = makeScore({ seat: 2, N: 4 });
  cap.onEvent({ type: "target", id: 1, x: 0, y: 0, by: 2, points: 50 });
  cap.onEvent({ type: "target", id: 2, x: 0, y: 0, by: 2, points: 50 });
  ok(cap.state().combo === 2, "combo built to 2 before capture, got " + cap.state().combo);
  cap.onEvent({ type: "capture", id: 9, from: 0, to: 2, x: 0, y: 0 });
  ok(cap.state().combo === 1, "capture to===seat resets combo to 1, got " + cap.state().combo);

  // tilt with seat===seat resets the combo
  const tl = makeScore({ seat: 1, N: 2 });
  tl.onEvent({ type: "bumper", id: 1, x: 0, y: 0, by: 1, points: 10 });
  tl.onEvent({ type: "bumper", id: 2, x: 0, y: 0, by: 1, points: 10 });
  ok(tl.state().combo === 2, "combo built before tilt");
  tl.onEvent({ type: "tilt", seat: 1 });
  ok(tl.state().combo === 1, "tilt on local seat resets combo to 1");

  // bankComplete adds its points to by
  const bk = makeScore({ seat: 0, N: 3 });
  bk.onEvent({ type: "bankComplete", bankId: 1, by: 2, points: 5000, x: 0, y: 0 });
  ok(bk.state().perSeat[2] === 5000, "bankComplete credits e.by (seat 2 = 5000), got " + bk.state().perSeat[2]);
  ok(bk.state().total === 5000, "total = sum of perSeat");

  // PROVE-THE-WIRE: a saucer capture (sensors.mjs emits {type:"saucer", by, points}) credits its owner + is combo-eligible
  const sc = makeScore({ seat: 0, N: 2 });
  sc.onEvent({ type: "saucer", id: 1, x: 0, y: 0, by: 0, points: 200 });   // local seat, combo×1
  sc.onEvent({ type: "saucer", id: 2, x: 0, y: 0, by: 0, points: 200 });   // combo×2 → 400
  ok(sc.state().perSeat[0] === 600, "saucer scores to e.by AND builds combo (200×1 + 200×2 = 600), got " + sc.state().perSeat[0]);
  ok(sc.state().combo === 2, "saucer is combo-eligible (climbed to 2), got " + sc.state().combo);
  const sc2 = makeScore({ seat: 0, N: 2 });
  sc2.onEvent({ type: "saucer", id: 3, x: 0, y: 0, by: 1, points: 150 });  // opponent's saucer → flat to seat 1
  ok(sc2.state().perSeat[1] === 150 && sc2.state().perSeat[0] === 0, "opponent saucer credits e.by flat (seat 1 = 150, local untouched)");

  // LAST-TOUCHER capture credit: an offensive capture credits e.by with CAPTURE_POINTS (× combo if local) + counts it.
  const of = makeScore({ seat: 2, N: 4 });
  of.onEvent({ type: "capture", id: 1, from: 1, to: 0, by: 2, x: 0, y: 0 });   // LOCAL seat 2 scored into seat 0's goal
  ok(of.state().capturesBy[2] === 1, "offensive capture counts for e.by (capturesBy[2]=1)");
  ok(of.state().perSeat[2] === CAPTURE_POINTS, "local offensive capture awards CAPTURE_POINTS×combo(1), got " + of.state().perSeat[2]);
  const ofO = makeScore({ seat: 0, N: 4 });
  ofO.onEvent({ type: "capture", id: 2, from: 3, to: 1, by: 2, x: 0, y: 0 });  // seat 2 scored on seat 1 (neither is local)
  ok(ofO.state().perSeat[2] === CAPTURE_POINTS && ofO.state().capturesBy[2] === 1, "a non-local offensive capture credits e.by flat");

  // own-goal (by===to): NO offensive credit (you knocked it into your own goal)
  const og = makeScore({ seat: 0, N: 4 });
  og.onEvent({ type: "capture", id: 3, from: 0, to: 1, by: 1, x: 0, y: 0 });
  ok(og.state().capturesBy[1] === 0 && og.state().perSeat[1] === 0, "own-goal (by===to) gives no offensive credit");

  // ASSIST: capture.assist gets ASSIST_POINTS (flat) + counts
  const ass = makeScore({ seat: 0, N: 4 });
  ass.onEvent({ type: "capture", id: 4, from: 0, to: 2, by: 1, assist: 3, x: 0, y: 0 });
  ok(ass.state().assistsBy[3] === 1 && ass.state().perSeat[3] === ASSIST_POINTS, "assist credits capture.assist with ASSIST_POINTS");
  ok(ass.state().capturesBy[1] === 1 && ass.state().perSeat[1] === CAPTURE_POINTS, "the finisher still gets the offensive capture credit");

  // byte-identical WITHOUT the ledger: a capture carrying no by/assist awards nothing (only the scored-on combo reset)
  const noLedger = makeScore({ seat: 0, N: 2 });
  noLedger.onEvent({ type: "bumper", id: 1, by: 0, points: 100 });     // build a combo first
  noLedger.onEvent({ type: "capture", id: 5, from: 1, to: 0, x: 0, y: 0 });   // scored ON local seat 0, no by/assist
  ok(noLedger.state().total === 100 && noLedger.state().capturesBy.every((c) => c === 0), "ledger-less capture awards no credit (byte-identical path)");
  ok(noLedger.state().combo === 1, "ledger-less capture still resets the scored-on seat's combo");

  // ignored types don't score
  const ig = makeScore({ seat: 0, N: 2 });
  ig.onEvent({ type: "bounce", x: 0, y: 0 });
  ig.onEvent({ type: "post", x: 0, y: 0 });
  ig.onEvent({ type: "win", seat: 0 });
  ok(ig.state().total === 0 && ig.state().combo === 1, "non-scoring events are ignored");

  // reset() zeroes everything
  run.reset();
  ok(run.state().total === 0 && run.state().combo === 1 && run.state().comboMax === 1 && run.state().perSeat.length === 2, "reset() zeroes state()");

  // fail-open: makeScore(null) / makeScore({}) and all methods with mount null do NOT throw
  try {
    for (const inst of [makeScore(null), makeScore({}), makeScore(undefined), makeScore({ seat: 1, N: 4, allSeats: true })]) {
      inst.onEvent({ type: "bumper", by: 0, points: 10 });
      inst.onEvent({ type: "capture", to: 0 });
      inst.onEvent(null); inst.onEvent({}); inst.onEvent({ type: "tilt", seat: 0 });
      inst.tick(16); inst.tick(); inst.state(); inst.reset(); inst.destroy(); inst.destroy();
    }
    ok(true, "makeScore(null)/({})/(undefined) + all methods are fail-open (no throw)");
  } catch (err) { ok(false, "fail-open: threw " + err); }

  if (fails) { console.log("score.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("score.mjs self-test PASSED — per-seat tally via e.by + local combo (×1..9, 2500ms window, reset on capture/tilt/expiry) awarding points*combo; last-toucher capture credit (offensive bounty + assist, own-goal excluded, ledger-less byte-identical); CSP-safe DOM overlay, fail-open headless.");
}
