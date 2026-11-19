# Porting the marble-arena engine

Read this if you're lifting the engine into another app (e.g. Rook Home). It names the **portable core**, its
**determinism contract**, and the exact numbers/bytes you must preserve. Nothing here depends on graphics or networking.

## What's portable, and what isn't

| crate | role | third-party deps | lift it? |
|-------|------|------------------|----------|
| **`proto/`** | binary wire protocol (frame encode/decode) | **none** | ✅ the whole file; it's self-contained + `#![forbid(unsafe_code)]` |
| **`sim/`** | deterministic marble physics | **none** (only `proto`) | ✅ the engine core; `#![forbid(unsafe_code)]` |
| `server/` | WebSocket lobby + relay hub | tokio, tungstenite | app shell — reference, don't lift |
| `client/` | three-d/wgpu window + input | three-d | app shell — reference, don't lift |

So the **engine = `sim` + `proto`**, two dependency-free Rust files. If the target is JS (the Home app is), the *equivalent*
source already exists and is bit-for-bit matched: the legacy `../engine/sim.mjs` + `../net/protocol.mjs` (this Rust is a
proven port of them — `closestOnSeg` 103/103, `resolveWalls` 179/179). Port from whichever language your target wants; the
contract below is the same either way.

## The determinism contract (do not break)

Same seed + same input sequence ⇒ **identical** snapshot stream, on any platform. Three rules keep that true — a port breaks
determinism the moment it violates one:

1. **Fixed tick, never a variable `dt`.** `TICK = 1/120 s`. Advance in whole ticks with an accumulator; never feed frame
   time into the physics. (This also bounds per-tick travel to `max_speed·TICK = 0.33 < marble_radius 0.42` → no tunneling.)
2. **`mulberry32` RNG, bit-exact.** `Math.imul` ⇒ `u32 wrapping_mul`; `>>>` ⇒ `u32` shift. (See `Rng` in `sim/src/lib.rs`.)
   Never use the host's `rand`/`Math.random` on any sim path.
3. **`sqrt`, not `hypot`.** Distances use `hyp(dx,dy) = (dx*dx+dy*dy).sqrt()`. `sqrt`/`*`/`+` are IEEE correctly-rounded so
   they agree across platforms; `Math.hypot` / `f64::hypot` do **not** agree and will desync a port. Keep the `sqrt` form.

Everything else (dome gravity, drag, the wall collision with restitution + spin english) is plain f64 arithmetic and ports
straight across.

## The tunables (one struct, `sim::Config`)

All game feel lives in `Config` — change numbers here, nowhere else. Defaults (match the legacy feel):

```
marble_radius 0.42   dome 2.2     drag 0.55      wall_rest 0.8   rest_curve 0.12
rest_min 0.3         spin true    spin_grip 0.35 spin_max 20     max_speed 40    arena_radius 6
```

`dome` = linear center-pull (the bowl); `drag` = velocity damping/s; `wall_rest`/`rest_curve`/`rest_min` = speed-dependent
restitution; `spin_*` = tangential english on wall hits.

## The engine API (what a consumer calls)

```
Sim::new(seats, per_seat, seed, cfg) -> Sim     // N-gon arena, per_seat marbles/seat owned by that seat
sim.flick(marble_id, imp_x, imp_y)              // add impulse, make the marble Live
sim.step()                                      // advance ONE fixed tick (call at TICK rate)
sim.snapshot() -> Vec<proto::MarbleWire>        // {id,x,y,vx,vy,owner,state} — the render/wire shape
sim.counts() -> Vec<u16>                         // marbles per seat (the win metric)
```

The renderer reads **only** `snapshot()`, so it's source-agnostic: feed it the local sim's snapshot or a networked host's
broadcast and rendering is identical. Keep that seam when you port — it's what makes local/host/peer one render path.

## The wire protocol (`proto/`)

Every binary frame is `[build:u8][type:u8][payload…]`, **big-endian** (matches JS `DataView` default), so a Rust client and
a JS client speak the same bytes. `BUILD` is a 1-byte version — bump it on any wire change so a stale peer is rejected, never
mis-parsed. Hot path (`MARBLE_STATE`) is packed binary, not JSON; lobby/room control is JSON text (handled in the server, not
here). `decode_frame` is junk-safe: short/wrong-build/unknown frames map to `Bad*`/`Unknown`/`Corrupt`, never a panic — keep
that edge-hardening in a port, a relay should drop junk, not forward it.

## MP model (if you also want networked play)

Host-authoritative relay: the room host runs the authoritative `Sim` and broadcasts `MARBLE_STATE`; peers send `FLICK` to the
host and render the host's snapshots. The server is a dumb router (host→peers, peer→host) that validates frames at the edge.
Connect UX = one central WS server + 4-char room codes + a lobby list (no IP/port, no NAT, no QR). Swapping to a
server-authoritative sim later is a drop-in behind the same relay (run `Sim` on the server instead of the host).
