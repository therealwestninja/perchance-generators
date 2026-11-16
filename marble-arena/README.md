# Marble Arena

A mobile-first, full-screen 3D (three.js / WebGL) flick-battle. Swipe-flick marbles out of your stock, across a domed
N-gon arena, into your opponents' goals. **Any marble you land becomes _theirs_** — so everyone's shedding marbles while
everyone flicks them back. **First to own zero marbles wins.** Built for Perchance; multiplayer via `server-plugin` (Phase 2).

Reverse-engineered from `../Perchance Ai Agent Skill/ref/server-plugin_1.txt` and the working
`multiplayer-minecraft-with-voice-chat.html`. Full spec: [`SPEC.md`](SPEC.md). Engine/juice borrowed + adapted from the
Home Automation editor (`D:\Claude\rook-home-app\home-editor`): `vendor/juice3d.mjs` + `vendor/ease.mjs`.

## Status — Phases 1 & 2 COMPLETE & PROVEN (local)

The authoritative core is **pure and node-tested headless** (9 green suites); the 3D/juice/HUD layer and the **full
multiplayer netcode** are **proven in a real browser** with no perchance.org — our own in-process emulator (`net/emulator.mjs`)
stands in for the platform runtime, exactly as Chloe-bot tests `root.createServerSocket`. The Perchance bundle
(`marble-arena-html.txt`, 126 KB) ships both the client and the `<script type="text/x-server-plugin">` server block and was
verified as a standalone single file (local + online both play to a winner with cross-client agreement).

**Phase 1 — local, vs bots**
- ✅ Arena geometry — N-gon (square/hex/oct) + 2-player lozenge, seats/goals/walls, dome field
- ✅ Authoritative 2D sim — conservation, dome+friction, marble/marble + swept wall collisions (no tunneling at goal gaps),
  capture→owner-transfer→re-serve, out-of-bounds backstop, win-on-zero, **match-timer fallback**, deterministic
- ✅ Local bots, renderer (seat-rotated camera, glowing pockets, InstancedMesh), slingshot flick + aim arc, HUD, haptics, juice

**Phase 2 — multiplayer (`server-plugin`)**
- ✅ `net/protocol.mjs` — binary wire (FLICK / MARBLE_STATE / CAPTURE / COUNTS / MATCH_OVER, build-id gate), round-trip tested
- ✅ `net/server.mjs` — `installServer(ctx)` = the server block: rooms/seats, FLICK validation, server-side bots fill empty
  seats, reuses `engine/sim.mjs` (clock-agnostic). MODEL A self-tick default; MODEL C host-TICK wired as the §5.3 fallback
- ✅ `net/netclient.mjs` — join + FLICK + decode state → a **sim-shaped facade** (interpolated); render/input/hud unchanged
- ✅ `net/emulator.mjs` — faithful in-process stand-in for `root.createServerSocket` + the server runtime (local testing)
- ✅ **Proven** (`net/nettest.mjs`): state sync byte-identical across clients, **cheat rejection** (foreign-marble FLICK),
  capture/win propagation + **agreement** (clients ↔ server), conserved counts
- ◻ Remaining: a Perchance editor smoke-test (the §5.3 self-tick probe decides A vs C — code already supports both); teams,
  reconnect/host-migration, more adversarial hardening (Phase 3). See `TODO.md`.

## Run it locally

ES modules need http (not file://), and `.mjs` must be served as `application/javascript`:

```bash
node tests/serve.mjs .   # tiny static server with correct MIME (port 8080)
```
Then open `http://localhost:8080/game.html` — **Play vs Bots** (local), **Host Online** (get a code), or **Join with Code**.
Online uses the real Perchance server when hosted there, or an in-page emulator locally. `net-demo.html` shows a networked
match (server + 2 clients in one page). Prove the netcode headless with `node net/nettest.mjs`.

## Test it

```bash
node tests/run.mjs
```

Runs every engine + vendor self-test headless (config / geometry / sim / bots / ease / juice3d). The render/input/hud/client
layers need WebGL + a DOM, so they're proven by driving `game.html` in a browser via `window.__play()` + `client.tick(dt)`
(see `tests/README.md`).

## Build the Perchance deliverable

```bash
node build-perchance.mjs
```

Inlines the ES modules into one HTML panel → **`marble-arena-html.txt`** (paste into the HTML pane) and
**`marble-arena-dsl.txt`** (paste into the top pane). The bundler wraps each module in an IIFE (collision-proof de-dup),
converts aliased imports, strips the node self-tests, and scans for Perchance `{word}`/`[word]` parser risks (currently: none).

> ⚠ Before saving on Perchance, smoke-test the bundle in the editor (the local emulator, 2 tabs). The `{word}`/`[word]`
> parser risk is auto-scanned but the editor is the ground truth. Phase 1 runs with **no** server block.

## File map

```
marble-arena/
  game.html              dev shell (ES-module imports; menu → vs-bots match)
  build-perchance.mjs    bundler → marble-arena-html.txt + marble-arena-dsl.txt
  marble-arena-html.txt  GENERATED Perchance HTML panel (whole game, inlined)
  marble-arena-dsl.txt   GENERATED Perchance top pane ($meta + server-plugin import)
  marble-arena-server.txt Phase 2 server-plugin skeleton (do not ship unverified)
  net-demo.html          networked match in one page (emulator + server + 2 clients)
  engine/                PURE, node-tested authoritative core
    config.mjs           frozen contracts + tunables
    geometry.mjs         arena: seats/goals/walls + dome
    sim.mjs              the authoritative 2D marble sim (the heart)
    bots.mjs             local AI flickers
  net/                   multiplayer (Phase 2) — all node-tested
    protocol.mjs         binary wire protocol
    server.mjs           installServer() = the text/x-server-plugin block (authoritative)
    netclient.mjs        client side: handshake + FLICK + decode → sim-shaped facade
    emulator.mjs         in-process stand-in for root.createServerSocket (local testing)
    nettest.mjs          prove-the-wire integration test
  src/                   browser layer (THREE injected)
    render.mjs  input.mjs  hud.mjs  client.mjs
  vendor/                borrowed from the Home editor
    juice3d.mjs  ease.mjs
  tests/                 run.mjs (headless suite) + serve.mjs
  SPEC.md  TODO.md  CHAT_LOG.md  change.log
```
