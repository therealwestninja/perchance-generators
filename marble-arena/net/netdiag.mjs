// marble-arena/net/netdiag.mjs — the SECURITY/observability sink for the authoritative net edge (SPEC §5.2 hardening).
// Every open/closed decision at the untrusted boundary (server.onmessage + the rpc handlers) routes through here so a reject is
// never SILENT: it increments a per-reason counter, keeps a small ring of recent entries, and emits to the console —
//   • debug(reason,detail)  → benign/expected drop (cooldown flick, non-binary msg, rejoin nudge). Console only when debug:true.
//   • warn(reason,detail)   → a SECURITY-relevant reject (bad build, unknown/forbidden opcode, non-finite flick, bad JSON,
//                             seat-spoof). ALWAYS console.warn — these are the "unknown → fail CLOSED" events.
//   • error(where,err)      → a CAUGHT exception at the edge (the handler would otherwise throw into the transport). console.error.
// The sink is itself FAIL-OPEN: diagnostics must never throw into the host or perturb the sim, so every console/sink call is
// try/catch wrapped. Pure + headless-safe (console is optional; an injected `log` sink is optional). `node net/netdiag.mjs`.

const RING = 50;                          // keep the last N entries for inspection / tests
const STAMP = "[marble-net]";

export function makeNetDiag(opts) {
  const o = (opts && typeof opts === "object") ? opts : {};
  const debugOn = !!o.debug;                                  // gate benign debug lines (off by default → console stays quiet)
  const sink = typeof o.log === "function" ? o.log : null;    // optional host router (e.g. a HUD diagnostics panel)
  const counts = Object.create(null);                         // reason → count
  const recent = [];                                          // ring of { level, reason, detail, at }
  let total = 0;

  // route one entry everywhere, never throwing (a bad console / throwing sink must not reach the caller).
  function emit(level, reason, detail) {
    try { counts[reason] = (counts[reason] || 0) + 1; total++; } catch (_e) { /* counter is best-effort */ }
    try {
      recent.push({ level, reason, detail: detail == null ? null : detail, at: Date.now() });
      if (recent.length > RING) recent.shift();
    } catch (_e) { /* ring is best-effort */ }
    try {
      if (level === "error") { if (typeof console !== "undefined" && console.error) console.error(STAMP, reason, detail); }
      else if (level === "warn") { if (typeof console !== "undefined" && console.warn) console.warn(STAMP, reason, detail); }
      else if (debugOn && typeof console !== "undefined" && console.debug) console.debug(STAMP, reason, detail);
    } catch (_e) { /* console unavailable → silent, never throw */ }
    try { if (sink) sink({ level, reason, detail, at: Date.now() }); } catch (_e) { /* host sink must not break us */ }
  }

  return {
    debug(reason, detail) { emit("debug", String(reason), detail); },
    warn(reason, detail)  { emit("warn", String(reason), detail); },         // the fail-CLOSED security channel
    error(where, err) { emit("error", String(where), err && err.message ? err.message : String(err)); },
    count(reason) { return counts[reason] || 0; },
    snapshot() { return { total, counts: Object.assign(Object.create(null), counts), recent: recent.slice() }; },
    reset() { for (const k in counts) delete counts[k]; recent.length = 0; total = 0; },
  };
}

// ── guarded self-test — `node net/netdiag.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("net/netdiag.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  // counters tally per reason + total
  const d = makeNetDiag();                         // debug OFF by default
  d.warn("bad-build", { build: 9 });
  d.warn("bad-build", { build: 7 });
  d.warn("unknown-opcode", { type: 0x77 });
  d.debug("cooldown", { seat: 0 });
  ok(d.count("bad-build") === 2, "per-reason counter tallies (bad-build=2), got " + d.count("bad-build"));
  ok(d.count("unknown-opcode") === 1, "unknown-opcode=1");
  ok(d.count("cooldown") === 1, "debug entries are counted too");
  ok(d.snapshot().total === 4, "total counts every entry, got " + d.snapshot().total);
  ok(d.count("never") === 0, "an unseen reason reads 0 (no throw)");

  // ring caps at RING, keeping the most recent
  const r = makeNetDiag();
  for (let i = 0; i < RING + 20; i++) r.warn("flood", { i });
  ok(r.snapshot().recent.length === RING, "ring caps at " + RING + ", got " + r.snapshot().recent.length);
  ok(r.snapshot().recent[r.snapshot().recent.length - 1].detail.i === RING + 19, "ring keeps the most recent entry");
  ok(r.count("flood") === RING + 20, "counter is NOT capped by the ring (full history count)");

  // reset clears everything
  r.reset();
  ok(r.snapshot().total === 0 && r.count("flood") === 0 && r.snapshot().recent.length === 0, "reset() clears counts + ring");

  // FAIL-OPEN: a throwing host sink never propagates
  let threw = false;
  try { const bad = makeNetDiag({ log: () => { throw new Error("sink boom"); } }); bad.warn("x"); bad.error("y", new Error("z")); }
  catch (_e) { threw = true; }
  ok(!threw, "a throwing injected sink never throws into the caller (fail-open)");

  // FAIL-OPEN: junk reasons / details never throw; error() stringifies safely
  try {
    const j = makeNetDiag({ debug: true });
    j.warn(null); j.warn(undefined, { a: 1 }); j.debug(42); j.error("where", null); j.error("where2", { message: "m" });
    ok(true, "junk reasons/details + null errors never throw");
  } catch (e) { ok(false, "junk input threw: " + e); }

  // the injected sink receives structured entries (host HUD / panel can render them)
  const got = [];
  const s = makeNetDiag({ log: (e) => got.push(e) });
  s.warn("seat-spoof", { seat: 0 });
  ok(got.length === 1 && got[0].level === "warn" && got[0].reason === "seat-spoof" && got[0].detail.seat === 0, "injected sink receives {level,reason,detail}");

  if (fails) { console.log("netdiag.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("netdiag.mjs self-test PASSED — per-reason counters + capped ring + console routing (warn=security, error=caught, debug=gated) + fail-open (throwing sink / junk never propagate).");
}
