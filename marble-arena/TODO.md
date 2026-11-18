# Marble Arena — handoff / next steps

## Done (Phases 1 & 2) — PROVEN LOCALLY (no perchance.org)
- engine/{config,geometry,sim,bots}.mjs + net/{protocol,server,netclient,emulator}.mjs — 9 green suites (`node tests/run.mjs`)
- src/{render,input,hud,client}.mjs — proven in a real browser (local + online matches to a winner, FX+HUD firing, no throws)
- net/nettest.mjs — emulator+server+2 clients: state sync, cheat rejection, capture/win agreement, conserved counts
- build-perchance.mjs → marble-arena-html.txt (126 KB, client + server-plugin block) + marble-arena-dsl.txt — 0 parser risks,
  bundle runs standalone (local + online)

## Next step (do first)
1. **Paste into a real Perchance generator and smoke-test** (the editor emulator, 2 tabs). Confirm the bundle loads, the menu
   shows, vs-bots + Host/Join online both play, HUD + FX render, no `{word}`/`[word]` breakage (auto-scan clean; editor is
   ground truth — SPEC §7.1). Then **save** and re-save (stale-CDN guard, SPEC §7.2).
2. **[§5.3 self-tick] On perchance.org, confirm the server block self-ticks** (the probe is at the top of
   `marble-arena-server.txt`). Default build uses MODEL A (`setInterval`). If it does NOT self-tick, set `selfTick:false` in
   the bundler's `installServer({...})` call and drive a host TICK (MODEL C) — the sim stepping is identical, already wired.

## Phase 2 polish / remaining
3. Lobby UX: wait-for-players, ready-up, show seat colors; teams (SPEC §1 — not yet in the sim); reconnect/host-migration
   (netclient.rejoin + server.rejoin exist; wire client-side auto-reconnect on socket close).
4. Client-side prediction for the local player's own just-flicked marble (reconcile to server), on top of the interpolation.

## Phase 3 — adversarial (factory-debug)
6. Cheat vectors (server must reject): spoofed/foreign-marble FLICK, fake capture, 100k-marble spoof, name `<img onerror>`
   XSS → escape on render, malformed RPC args, disconnect spam. Tunneling at goal gaps (swept collision already in sim —
   red-room it at extreme speeds). Netcode desync/latency, mobile perf (InstancedMesh draw calls, GC).

## Mined pinball wins + roadmap (2026-11-16 — 4 mines: FarSight model-geometry + js_flipper_redux_tree + js_pinball + JensonChoi)
Mine docs in `mines/`: `pinball-model-geometry-2.md` (cracked FarSight `.rez`!), `-stern.md`, `mine-js-flipper-redux-tree.md`, `mine-js-pinball.md`, `mine-jensonchoi-pinball.md`.
- **DONE this pass:** pivoting flippers (opt-in `cfg.flippers`) — segment pivoting at the base, rest/active angles, **tip-velocity launch ω·r** (harder at the tip), center drain gap, flip FX; bot flipper defense; A/B menu button. Goalie paddle reshaped flat-slab → rounded capsule. Lozenge containment backstop made geometry-aware.
- **DONE (factory-build wave):** **scoring overlay** — obstacle/flipper events carry `by` (ball owner) + `points` (`o.points` overrides); `src/score.mjs` tallies per-seat + a local combo (×1..9) and renders a CSP-safe DOM overlay; **drop-target banks** (`o.bankId` → `bankComplete`, sum×2, re-raises; namespaced per half in head-to-head). **WebAudio SFX** `src/sfx.mjs` (12 procedural event tones, fail-open, CSP-safe) off the event stream, resumes on first gesture. **Nudge/tilt** `sim.nudge(seat,dx,dy)` (opt-in `cfg.nudge`, per-seat cooldown; over-use → `tilt` freezes that seat's defense) — the 3rd anti-stalemate lever; Space/N in the client. Enabled in the pinball presets. Prove-the-wire PASSED live (score 9,075 ×9 rendered; nudge/tilt fired + froze; 0 throws). 14 headless suites green.
- **Scoring follow-ups:** ~~show BOTH seats' scores~~ DONE (`src/score.mjs` `allSeats:true` → a per-seat pill stack, local emphasized + combo; client passes it on). multiball off a bankComplete; points for a capture/defense; a career/XP sink.
- **Mobile nudge gesture: DONE** (`src/nudge.mjs` + client wire, commit `1342acd`) — a phone SHAKE (DeviceMotion jerk-delta detector, fail-open; iOS perm on first gesture) does the inward save-nudge, same sim-gating (cooldown + tilt budget) as Space/N. Local only (nudge-over-wire still roadmap).
- **DONE (factory-build wave 2):** **sensor/trigger furniture** `engine/sensors.mjs` — pure `sensorEffect(o,m,cfg,dt,now)`: **gate** (one-way segment), **saucer** (capture→hold→eject-from-edge, no re-capture), **magnet** (attract ∝ strength·(1−d/r)·dt); dispatched in `collideObstacles` (sim owns the saucer timed release). **Hit-flash** `src/flash.mjs` (one decaying scalar/key → emissive glow + scale pop) wired to spinner blades + saucer/magnet rings. **Per-collider event debounce** for bumper/target (no double-score on a lingering overlap). Render: gate flap + cyan saucer / pink magnet rings; saucer+magnet added to the head-to-head demo. Prove-the-wire PASSED live (saucer captured+held ~40 frames then ejected, magnet pulled, gate renders, 0 throws). 16 headless suites green.
- **DONE (flip-mirror layouts + gates):** new `engine/symmetry.mjs` is the single source for half-table copying — `reflectY` (midline mirror) + `flip180` (180° point reflection) + `symmetrize(lower, mode)` + `lozengeImages(mode)` for procgen. Directional props transform correctly: **gate.pass** negated under mirror, PRESERVED under flip; **saucer.ejectAngle** θ→−θ / θ→θ+π. `headToHead`/`randomMatch` take `symmetry: "mirror"|"flip"` (default mirror = byte-identical to the old inline mirror); procgen's N=2 images honor it. **One-way GATES are now an opt-in** (`headToHead({gates:true})`) — flank inlane feeds, proven one-way in BOTH halves (symmetry self-test composes the REAL `sensorEffect`; verified live that the FLIPPED upper gate passes one way and reflects the other). The standing no-overlap gate now runs over mirror / flip / +gates variants. Fixes the old "gate pass-direction flips under y-mirror" item. 17 headless suites green; flip+gates rendered live (halves rotationally symmetric, gate flaps draw, both-seats score, 0 console errors).
- **Sensor follow-ups:** ~~magnet strength tune~~ DONE (reach-tuned, commit `01f02d9`); velocity-based **ball-roll** render spin (not done).
- **DONE (field + layout tune):** the hand-authored head-to-head furniture OVERLAPPED (screenshots showed a huge `R*0.17` magnet ring swallowing its neighbours + an edge-to-edge target bank + saucer/magnet on top of the mid bumpers/posts — 20 real overlaps). Re-authored `headToHeadObstacles` to a left-right-symmetric, SPACED set of 11 props/half (back drop-bank → center bumper flanked by saucer+tight magnet → side bumpers → spinner → funnel slings; posts dropped), all positions as fractions of R (table-width-independent). **Widened the lozenge `0.62R → 0.66R`** via a new single-source `LOZENGE_WIDTH_FRAC` / `cfg.lozengeWidthFrac` knob (geometry builds from it; presets/procgen/sim-selftest read it — killed the duplicated `0.62`). Added a **standing no-overlap gate** to the presets self-test (point-to-segment clearance + in-bounds + midline + goal-mouth), proven to TRIP on a crowded pair. Verified live in the browser: 22 props render distinct + spaced inside the widened field, correct shapes/colors, 0 console errors. 16 headless suites green.
- **Flipper follow-ups:** FLIP over the wire (`net/protocol.mjs` + `netCore.setFlipper` — flippers are local-only now); the kinematic flipper is snappy + deterministic (good for netcode) but won't *cradle* a held ball like a compliant joint — accept or add a hold-dampen.
- **Authoring (IMPROVEMENT):** js_pinball's declarative table JSON (`{flippers, walls, bumpers, dropTargetBanks, physics, meta}`) is a cleaner authoring shape than inline `cfg.obstacles`; consider a `cfg.walls` list for authored non-polygon tables + theme tokens for arena skins.

## Diagnostic harness (2026-11-16) — `engine/probe.mjs` + `diag.html`
- **`engine/probe.mjs`** (PURE, headless, in the suite): `makeProbe(arena,cfg)` → observe `(marbles, step()events, dt)` each tick →
  occupancy HEAT GRID + speed/angle histograms + per-prop hit counters + **dwell-classified CLIP** (matches sim's solid-vs-pass-through
  contract: bumper/post/target/slingshot/rail reflect; spinner/gate/saucer/magnet pass through; respects live `_dropped`) +
  **backstop-classified OOB** (tolerated overshoot vs true escape) + **STUCK-with-recovery**. 18 suites green.
- **`diag.html`** (DEV TOOL, NOT bundled): top-down telemetry — heat map, prop outlines w/ hit-counts, live marbles + velocity vectors,
  instantaneous clip/oob/stuck highlights, stats panel (speed histogram + angle rose + health flags), **charge-TELEGRAPH overlay**
  ("Tells" layer, commit `1342acd`: governed bots' committed lane + charge-progress ring, dev-only real/feint reveal). Preset switcher
  (mirror/flip/gates/random-2P/4P), play/pause/step, **Fast-run 10k**, layer toggles. Served like game.html (needs the .mjs-mime server).
- **Findings (head-to-head, 8-12k frames):** table is MECHANICALLY SOUND — **0 clip events, 0 escapes, stuck fully recovers**. But
  it plays SLOW (ball-speed p50≈0.7, mean≈1.6, `maxBallSpeed=60` never approached — friction+dome park balls fast); the CENTER is
  cold (~2-3% occupancy) while the RIM holds ~50% (dome pushes outward — center is a pass-through, not a dwell zone); prop usage is
  LOPSIDED — **the magnet dominates (380+ hits)** while slingshots + targets get ~3 each (they sit in a dead zone marbles rarely
  reach). **Opt-in gates** push rim occupancy 50%→71% and raise freezes (2 unrecovered-at-cutoff) — tune before making them default.
- **Harness-driven follow-ups:** ~~reposition/retune slingshots + drop-bank into actually-reached lanes~~ (MOOT — the re-author already balanced them: 230/82 hits, cellsSeen 233/256); ~~tone down the magnet reach/strength (it's over-grabby)~~ **DONE commit `01f02d9`** (probe-measured: r R*0.082→.060 + str 70→40 drops the magnet from ~703 field-ticks / 3x every prop to ~260 / in-line, invariants hold); consider a center-draw mechanic if the empty center is undesirable; re-check the gate
  freezes. ~~The probe can also become a CI health-gate (assert 0 escapes / 0 clip-events on every preset).~~ **DONE — `tests/health.mjs`** (8 shipped presets × 1500-frame scripted attack, asserts 0 clip / 0 escape, deterministic; in the suite, 33 green).

## Full-scope sweep (2026-11-16) — `tools/sweep.mjs` + the CENTER-DOME fix
- **`tools/sweep.mjs`** (dev tool): drives the sim across a matrix (center-geometry × layout × symmetry × gates) + a stuck-stress
  test, measured by `engine/probe.mjs`. `node tools/sweep.mjs [geometry|layout|stuck|all]`.
- **THE DOME WAS STARVING THE CENTER (the user's hypothesis, confirmed).** The paraboloid dome (whole floor slopes out) pins
  balls to the rim. Sweep (head-to-head, 10k frames): paraboloid k=2.2 → center 1.6%, 104/256 cells, p50 0.77, banks 6.
  **flat floor k=0 → center 7.8%, 247/256 cells, p50 2.4, captures 16, banks 73.** flatbay f=0.65 → center 4.1%, 243/256, banks 31.
  The feared "flat center kills captures" was BACKWARDS — flattening gives MORE captures + ~5× bank completions (the dome was
  trapping balls at the wall, not feeding goals) and rebalances prop usage (slingshots 265→441).
- **APPLIED:** new `domeProfile:"flatbay" + domeFlatFrac` knob in config/geometry (default `paraboloid` = byte-identical; render's
  `domeHeight` honors it so the floor mesh matches). The pinball presets (`headToHead`, `randomMatch` N=2) now use **flatbay f=0.6**
  — a flat center bay with a rim lip (keeps the dome LOOK, opens center play, keeps a drain feed). FFA N-gon keeps the paraboloid
  (its outward push feeds the ring of goals). Verified live: center 1.6%→3.6%, cells reached 103→244, banks 6→30, 0 clips/escapes.
  Revert = drop the 2 `domeProfile/domeFlatFrac` lines in `headToHead`.
- **Other sweep findings (follow-ups):** ~~FLIP plays livelier than MIRROR — consider flip as the head-to-head default~~ **DONE commit `62e8594`** (re-measured on the current table: banks +54%, caps +15%, center 3.0→4.6%, invariants hold; headToHead defaults to flip, mirror still reachable + byte-identical). GATES / RANDOM-4P / PLAYER-SCALING DONE (below).
- diag.html gained a dome selector (preset default / paraboloid / flat / flatbay 0.6 / 0.65) to eyeball each geometry's heat map.

## Round 2 — 4P jam + gates + modes + player scaling (2026-11-16)
- **"RANDOM-4P JAM" WAS DOME LOITERING, not a geometric jam.** Diagnosed: the 19 stuck marbles were NOT wedged (gaps 2.8-3.0) —
  they were loitering at mid-radius under the paraboloid dome (accel too strong for stopEps to park them → slow-but-unsettled
  limbo, p50 0.1). FIX: extended **flatbay f=0.6 to FFA too** (`randomMatch` all-N, not just N=2) — the "dome feeds the ring of
  goals" theory was wrong (FFA goals are all around, so the dome just slowed play). Result: 4P stuckU 19→0, p50 0.1→1.2, captures 15→51.
- **GATE REWORK = a one-char fix.** The trap was my gates' pass direction: `pass:+1` let balls INTO the dead wall-corner and
  couldn't let them out (rim-hug 76%, banks halved). `pass:-1` makes them ESCAPE VALVES (ball leaves the corner freely, gets
  deflected back toward play if it tries to enter) → beats even NO gates: center 3.6 vs 3.0, rim 52 vs 55, banks 38 vs 23.
- **All game modes healthy under flatbay** (FFA local, dual-goal, closed-seat, pinball paddle/flippers, random+obstacles): 0 clips,
  0 escapes, captures flow. game.html's cfgNow/goDual/goHost now apply flatbay + arenaScale (they used the raw paraboloid before).
- **PLAYER SCALING (2→24): captures dropped to ZERO at N≥8 — a GOAL-MOUTH problem, not perf.** A fixed R=10 shrinks the per-seat
  mouth as N grows (N=8 mouth 3.5 → 0 captures). FIX: new **`arenaScale(N)`** export — R = max(10, 5.2/(2·goalWidthFrac·sin(π/N)))
  so the mouth stays ~5.2 wide, + scales flick power & the speed clamp with R (a big arena needs harder flicks or balls fall short
  + loiter). `randomMatch` + the game FFA/host configs auto-scale. Result: captures flow at ALL N (N=8: 150 caps clean, stuck 1;
  N=24: 360 caps). Perf holds (N=24 ≈ 1.07ms/headless-frame, ~6% of the 16.7ms budget). **8P is the clean sweet spot** (the owner's
  target). Caveat: 16-24P work but get loiter-heavy (center→0, big empty middle; empty FFA loiters more than obstacle tables) —
  stretch-goal tuning (cap R growth / rally / gentler flatbay at high N) if 24P becomes a priority. 8P verified live (octagon renders + plays, 0 console errors).
- tools/sweep.mjs gained `modes` + `scale` sections (`node tools/sweep.mjs modes|scale`).

## Round 3 — stall mapping + anti-stall mechanics (2026-11-16)
- **Heat-mapper upgraded to find STALLS:** `probe.stallGrid()` (where marbles loiter slow+unsettled) + radial distribution
  (center/mid/rim %) + hotspots; `diag.html` gained a red **Stalls** layer, stall stats, and an **anti-stall selector**
  (none / unstick / gutter / both) + a **lipbay** dome option — so you can SEE stalls and A/B the fixes live.
- **Stalls are RIM-PINNING, not center** (overturned the assumption): 95-99% of stalls at r>0.72R, hotspot r≈0.95R — the flatbay
  lets balls cross the center fine but its rim ramp shoves them INTO the wall where they pin + die. Stall rate climbs with N (7%→21%).
- **Mechanics tested (proactive vs reactive):**
  - PROACTIVE wall-restitution 0.9 → WORSE (more rim ricochet; stall up, captures down). Rejected.
  - PROACTIVE rim-lip (`domeProfile:"lipbay"` — push reverses to inward at the wall) → kills stalls (N=24 21%→0.5%) but CRASHES
    captures (322→84): the goals live AT the rim, so keeping balls off the rim starves scoring. Kept as an engine option, not default.
  - REACTIVE unstick (`cfg.unstickMs`): a ball loitering slow+unsettled >1.6s is nudged toward the nearest OPEN goal → stalls ~8%,
    stuck 0, captures UP (322→611) because it sends stalled balls productively to goals. Time-gated so it never touches in-play balls.
  - RIM GUTTER (`cfg.gutterSpeed`, the owner's idea): a SLOW ball in the rim band is channelled along the wall to the nearest open
    goal at a CAPPED speed (the "reduced speed" = anti-abuse; fast shots pass through). A TIGHT gutter (band 0.90, catchEps 0.8)
    beats everything.
- **SHIPPED for FFA:** gutter (speed 5) + unstick (1.6s) BACKSTOP. Result across N=2..24: **stuckU=0 at every N** (was up to 67),
  captures way up (N=24 360→1026), 0 clips/escapes, perf fine. `randomMatch` + game.html FFA configs enable both; head-to-head keeps
  just the unstick (cleaner pinball walls). All opt-in/off-by-default (18 suites green, paraboloid still byte-identical).
- Lessons: you can't PROACTIVELY keep balls off the rim without starving rim-goals; the reactive/positional fixes that send stalled
  balls TOWARD goals win. "Reduced speed" is the key gutter anti-abuse lever (a defendable consolation drain, not a wall-chuck score).

## Round 4 — the TILT field: a pinball table per player (2026-11-16, owner's design)
- **The idea:** each player's wedge is a pinball table tilted downhill to its OWN goal; the halves meet at a center apex — 2P a
  tent folded on the midline ridge, 4P a 4-face pyramid, N an N-face cone. The honest dome: a persistent FACETED downhill so
  nothing stalls in open space, but drained to the GOAL MOUTH (the face's outward normal), not the nearest rim point (a wall/vertex
  → the pinning the radial dome caused). NEW `domeProfile:"tilt"` — the field goes from a radial SCALAR to a directional VECTOR.
- **BUILT:** `geometry.tiltAccel(arena,x,y,k)` → {ax,ay} (facet by angular sector, N=2 by sign(y)); `tiltCoreFrac` apex gentling +
  `tiltOuterFlatFrac` outer flat bay; `domeHeight` → cone for the mesh; sim branches the field + park check on the profile (radial
  bytes left verbatim → byte-identical base preserved). Opt-in, default still paraboloid. Self-tests in geometry + sim; 18 suites green.
- **Pure pyramid LOSES in FFA** (sweep `node tools/sweep.mjs tilt`): the persistent slope + STATIC defenders drains balls into
  defended goal mouths where they pile + creep-without-settling (N=4 caps 91→5, stall 5%→65%, stuckU 0→19). The tilt and the PARK
  mechanic fight (tilt says never-rest, park says rest-when-slow). Only `tilt + gutter + unstick` edges caps at N≥8 (N=24 1026→1088).
- **Center-TENT hybrid WINS 2P** (`tiltOuterFlatFrac:0.6` — full slope in the mid, flat parkable rim bay near the goals): vs the old
  flatbay, head-to-head **captures +18% (11→13), stall 6.9%→1.6%, rim-death 95%→27%, livelier (p50 1.28→1.65), stuckU 0.** Strict win
  on every axis, stable across seeds. Diagnosed because the flat rim lets balls settle + be defended instead of creeping into the mouth.
- **SHIPPED:** `headToHead` now uses `domeProfile:"tilt", tiltOuterFlatFrac:0.6` (keeps its `unstickMs:1600` backstop). FFA/`randomMatch`
  + game.html FFA/dual KEEP flatbay+gutter (tilt loses the 4P pyramid to static defenders). The 2P pinball/flipper buttons inherit the
  tent automatically (they call `headToHead()` without the DOME override). Revert = `domeProfile:"flatbay"` in `headToHead`.
- **diag.html:** dome selector gained `tilt` (pyramid) + `tent` (2P default); a cyan overlay draws the ridge lines (pyramid edges / the
  2P fold) + downhill arrows sampling `tiltAccel`, so the tent/pyramid is visible. Verified live (2P tent 1.7% stall, 4P pyramid shown).
- Lesson: the owner's dome intent was RIGHT, but the slope must stop before the DEFENDED rim — a center-only tent sheds open-space
  loiterers yet still lets balls park + be defended at the goals. A slope all the way to the mouth just trades a rim-pin for a mouth-pile.

- **FFA tilt revisit — RESOLVED NEGATIVE (2026-11-16).** Suspected the FFA loss was a static-defender artifact (SWEEP 6's `runMatch`
  parks every paddle dead-center, right where a tilt facet aims). Added `runBotMatch` (SWEEP 7 "botdef") — real bots that ATTACK *and*
  steer their goalies — and re-ran N=4/6/8. Tilt loses WORSE vs moving defense, not better: caps N=4 74→46, N=6 120→46, N=8 165→60;
  stall doubles (1.4–4% → 8–9%); rim-pin 95–99.7% (balls live on the rim). Cause is the opposite of the hypothesis — the facet aims
  every ball at the mouth, so a MOVING goalie defends a predictable stream even more easily (park at the mouth); flatbay scatters the
  approach angles the goalie must chase, so more convert. **FFA keeps flatbay+gutter, now confirmed on the realistic harness.** The 2P
  tent ship stands (separately a strict win). Bonus: `runBotMatch` is a reusable moving-defense harness for future geometry questions.

## Open design decisions (SPEC §12)
- Final title / branding (codename marble-arena); marble art style; hippo mascots or pure marbles.
- Flick scheme: slingshot pull-back (current default) vs shuffleboard push — playtest.
- Team-goal rule: teammate goals closed, or marbles in a teammate goal leave play / re-serve? (teams not yet in sim.)
- Starting ownership: all in stocks (current) vs some pre-placed on the dome.

## Polish backlog (Phase 4)
- Pinball furniture as data-driven colliders (bumpers/targets/spinners/rails) — sim collider list is ready for new types.
- ~~Brighten/texture the dome floor~~ + ~~win celebration~~ **DONE commit `9ddb121`** — a vintage-arcade NEON theme (`theme:"neon"`, default in game.html): black field + glowing blue polar grid + high-emissive neon props/walls + UnrealBloom (addons from esm.sh, fail-open) + a win firework. Mined from The Wonderful End of the World's "videogame" skycube. Default theme unchanged (diag/headless). **Extended `620c84e`:** marble COMET TRAILS + neon wall TRIM (top/bottom running-light tubes) + 4 narrow OVERHEAD SPOTLIGHTS (blue/pink/purple/orange/lime) — dim-tuned so bloom accents not floods. Deeper mine doc: `mines/wonderful-end-arcade.md`. **Extended again `550e404`:** animated RUNNING-LIGHTS chasing along the wall trim + precise neon EDGES on pinball elements (circled bumpers = neon base rings; slingshot/rail edge lines). Remaining visual: a neon on/off toggle in the menu; blocky/edge-lit prop skin; deep-blue env palette; blacklight-carpet scatter; SFX already exists (`src/sfx.mjs`).

## Pinball elements (gameplay) — user-stated direction
- **STEEL RAIL TRACKS / wireforms — RESCUE rail DONE** (factory-build `fd35502` + factory-debug `f8c8a2b`): `engine/rails.mjs` (pure arc-length core) + `engine/railgen.mjs` (procedural rescue specs, rotate-45 of the Home Editor path math — see `mines/`) + `src/railrender.mjs` (steel tube + neon edge). Wired into sim (ride state + rescue at the OOB backstop), config (`rails: true`|spec array), render, h2h pinball/flippers. Red-room fixed 4 edge defects (dark-online, same-frame stack, renderer GL leak, unbounded samples). Suite 36.
  - **Renderer teardown** is now fixed (`render.dispose()` wired) — the pre-existing GL-context leak on relaunch is closed.
- **RAIL STUDIO `railstudio.html` DONE** — a standalone bench to author/test rail types (reuses rails/railgen/railrender). Open full-window (the Claude browser pane scales it oddly). Visual polish pending.
- **Marbles on Stream deep mine DONE** — `mines/marbles-on-stream.md`: 2 authoring models (snap-piece chain + spline roads), surface-class enum, 10-element taxonomy with rotate-45 fits.
  - **NEXT rail build (mine-guided): FEED-LANE = FUNNEL** — a capture cone (mid-table captureZone) that converges + releases at a controlled/metered rate into the next rail (railgen funnel gen + a mid-table capture-zone check in sim w/ a post-exit cooldown to avoid re-catch loops). Then: SPLIT 1→N (trident 1→3 fork), boost zones, break-gap, loops, a `surfaceClass` enum per segment, and the Start→Middle→Finish snap-piece authoring model (→ `snapnodes.mjs`).
- Bot tuning (current: nearest-opponent spread targeting; snappy ~3–60s matches depending on skill).
