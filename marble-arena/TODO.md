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
- **Scoring overlay (HIGH — 3 mines converge):** add a `points`/`score` field on each `cfg.obstacles` entry; the sim already fires bumper/spinner/target/slingshot/flipper events — carry `o.points` in them and tally in the HUD, so the sim stays determinism-pure (score never in the sim state). Then **drop-target banks**: group targets by `bankId`, fire a `bankComplete` event (+combo/multiball hook) when all are dropped.
- **Asset-free WebAudio SFX (2 mines):** a ~10-line procedural oscillator `beep(freq,dur)` → `src/sfx.mjs` off the drained event stream (thock/click/flip/capture/win). Satisfies the SFX backlog AND the no-proprietary-assets rule. CSP-safe.
- **Nudge/tilt (data model mined):** `sim.nudge(dx,dy)` = a small impulse to all live marbles, gated by a per-seat cooldown mirroring `seatCooldownUntil`; a `tiltWarnings` budget → `tilt` event (penalty: freeze flippers briefly). 
- **Sensor/trigger furniture → gate/saucer/magnet (ROADMAP):** a pass-through collider that fires an effect without reflecting — model on the existing spinner `continue` branch in `collideObstacles`. (`isSensor` from the mines.)
- **Small WINS:** per-collider hit **cooldown** for bumper/target (debounce the event while the ball overlaps across frames — we already do it for spinners); a one-scalar **hit-flash** per collider (emissive glow + scale pop) in `render.mjs`; velocity-based **ball-roll** render spin.
- **Flipper follow-ups:** FLIP over the wire (`net/protocol.mjs` + `netCore.setFlipper` — flippers are local-only now); the kinematic flipper is snappy + deterministic (good for netcode) but won't *cradle* a held ball like a compliant joint — accept or add a hold-dampen.
- **Authoring (IMPROVEMENT):** js_pinball's declarative table JSON (`{flippers, walls, bumpers, dropTargetBanks, physics, meta}`) is a cleaner authoring shape than inline `cfg.obstacles`; consider a `cfg.walls` list for authored non-polygon tables + theme tokens for arena skins.

## Open design decisions (SPEC §12)
- Final title / branding (codename marble-arena); marble art style; hippo mascots or pure marbles.
- Flick scheme: slingshot pull-back (current default) vs shuffleboard push — playtest.
- Team-goal rule: teammate goals closed, or marbles in a teammate goal leave play / re-serve? (teams not yet in sim.)
- Starting ownership: all in stocks (current) vs some pre-placed on the dome.

## Polish backlog (Phase 4)
- Pinball furniture as data-driven colliders (bumpers/targets/spinners/rails) — sim collider list is ready for new types.
- Brighten/texture the dome floor (it reads a bit dark); marble shine/trails; SFX (thock/click); win celebration.
- Bot tuning (current: nearest-opponent spread targeting; snappy ~3–60s matches depending on skill).
