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

## Open design decisions (SPEC §12)
- Final title / branding (codename marble-arena); marble art style; hippo mascots or pure marbles.
- Flick scheme: slingshot pull-back (current default) vs shuffleboard push — playtest.
- Team-goal rule: teammate goals closed, or marbles in a teammate goal leave play / re-serve? (teams not yet in sim.)
- Starting ownership: all in stocks (current) vs some pre-placed on the dome.

## Polish backlog (Phase 4)
- Pinball furniture as data-driven colliders (bumpers/targets/spinners/rails) — sim collider list is ready for new types.
- Brighten/texture the dome floor (it reads a bit dark); marble shine/trails; SFX (thock/click); win celebration.
- Bot tuning (current: nearest-opponent spread targeting; snappy ~3–60s matches depending on skill).
