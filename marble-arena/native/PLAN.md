# marble-arena-native — the Rust split

marble-arena's **Perchance/JS build is now LEGACY** (frozen under the repo root: `engine/`, `src/`, `net/`, `game.html`,
`marble-arena-html.txt`). It keeps working and keeps its determinism baseline. New development moves here, to a **native Rust**
game — the one place a Rust port actually pays off, because there is **no JS boundary** (the 2026-11-19 measurement showed
Rust-via-napi never beats V8 JIT for this physics at any scale; the win only exists with no boundary at all).

## Why the split
- The physics ports **bit-exact** JS↔Rust (proven: `closestOnSeg` 103/103, `resolveWalls` 179/179), via the determinism reset
  (`Math.hypot → sqrt`). So a native Rust sim can reproduce the legacy game's mechanics exactly, then evolve freely.
- Native removes the per-call napi/JSON cost entirely — the whole frame (sim + render) runs in Rust.

## Decisions (locked)
- **MP connection = simplest possible.** One central WebSocket server. From the lobby a client either **browses public rooms**
  or **joins a private room by a short 4-char CODE** (share via any app). No IP+port to type, no port-forwarding, no NAT
  traversal, **no QR codes**. (Matches the house preference: link/code sharing first.)
- **Server = new, small, fit-for-purpose** (no reusable own-server existed; only 3rd-party reference repos). It **reuses the
  proven protocol design** from the legacy `net/protocol.mjs`, re-ported to Rust in `proto/` — same wire bytes, so a native
  client and a legacy JS client are cross-compatible.
- **Authoritative model** = host-authoritative relay (the legacy "Model-C host tick"): the room host runs the sim and
  broadcasts `MARBLE_STATE`; the server routes inputs→host and snapshots→peers. Swapping to a **server-run sim** later is a
  drop-in behind the same relay once `sim/` lands.
- **Client engine** (decided at the client step): leaning **`three-d`/wgpu** over Bevy — our renderer (`src/render.mjs`) and sim
  are imperative, not ECS, so Bevy's ECS is a poor fit; `three-d` maps closely to the existing Three.js render code.

## Workspace (`native/`)
- **`proto/`** — ✅ wire protocol, ported from `net/protocol.mjs` (big-endian frames, junk-safe). 5/5 tests green.
- **`server/`** — ✅ central WS hub: lobby browser + room codes, host-authoritative binary relay. Builds + smoke-tested
  (create/join-by-code/list/relay all pass). Run: `MA_ADDR=127.0.0.1:8099 ma-server`.
- **`sim/`** — ✅ core: a deterministic marble physics core (fixed TICK = 1/120, mulberry32, the proven wall collision + a
  dome/center-pull gravity + drag). `Sim::new/flick/step/snapshot`; snapshots are `proto::MarbleWire`. 4/4 tests green
  (determinism, containment/no-tunnel, flick+dome, wire round-trip). ⏳ grows → the full `sim.mjs` step (real dome/goal
  geometry, capture, pinball furniture, paddles/flippers, modes) behind this same API.
- **`client/`** — ✅ local-play window (three-d/wgpu): dark arena floor + seat-colored marble spheres, orbit camera (drag/
  scroll), the sim stepped at the fixed TICK (catching up to real time), and a mouse FLICK (click the floor → the local
  seat's nearest marble is slung toward it). Compiles clean. Run: `cargo run -p client --release`. ⏳ next: wire the net
  client to `server` (proto frames) for MP; the lobby/code join UI; richer render (walls/goals/juice, porting render.mjs).

## Roadmap
1. ✅ `proto` + `server` skeleton (this commit).
2. `sim` crate: port the `sim.mjs` step (reuse segment/collide; continue the hypot→sqrt reset for the remaining trig/pow sites).
3. `client`: window + render (three-d/wgpu) reading sim snapshots; local play first, then wire the net client to `server`.
4. Move the authoritative sim onto the server (behind the existing relay).
5. Lobby/code join UI; later: Steam friends/invite integration (secondary to code sharing).

Build: `cd native && cargo build` (set `CARGO_TARGET_DIR=C:/ra` on this box for the MAX_PATH fix). `cargo test -p proto`.
