# Mine: Pummel Party "Pong" — the paddle/goalie mechanic for Marble Arena

Source: the user's local install `D:\Steam\steamapps\common\Pummel Party\` — a Unity **Mono** game (AppID 880940), so
`PummelParty_Data/Managed/Assembly-CSharp.dll` decompiles to real C# (via `ilspycmd`). No Steam Workshop content for it; the
mini-game is in the base game. All findings below are read from the decompiled source, not guessed.

The mini-game is a **4- and 8-player polygonal Pong / air-hockey**: each player controls a **paddle that slides along their own
edge** of the arena and deflects bouncing balls; a ball through a goal scores for **whoever last hit it** (not the goal's owner).
This is Marble Arena's cousin — same N-gon-of-goals field, but with **active paddle defense** instead of (our) flick-only control.
Classes: `PongController`, `PongPlayer`, `PongBall`, `PongGoal` (+ `ArcadePaddleBall`, an unrelated arcade-cabinet toy).

## What's verified (source-cited)

### 1. Field + match (`PongController`)
- Explicit **4-player and 8-player** layouts with their own camera rigs + `SpawnPoints`; teams supported (`m_teamCameraPosition`,
  custom team spawn points). → the N-gon-per-player-edge field is exactly ours.
- `m_ballVelocity = 7`, `m_nextBallSpawnInterval = 15` — **multiple balls**, a new one every 15 s; `Random.onUnitSphere` (y=0)
  for spawn direction. Timed round (`roundLength`), score UI.

### 2. Paddle movement (`PongPlayer`) — the character movement the user asked for
- The paddle is **1 degree of freedom**: a float `m_pos ∈ [−m_moveDistance, +m_moveDistance]` (3.7 solo, 9 in teams);
  `transform.position = m_startPos + transform.right * m_pos`. It slides **along its own goal edge**.
- **Inertial control** (this is the feel): `m_velocity += input * m_movementSpeed * dt * accel` (accel 2 moving), clamped to
  `m_maxSpeed = 10`; on no input, `Mathf.SmoothDamp(m_velocity → 0, 0.075s)`. Accelerate, carry momentum, ease to a stop — NOT
  a snap-to-finger. Clamped at the edge ends (velocity zeroed at the wall).
- Input = `GetAxis(Horizontal)`, with `m_shouldFlipHumanPlayerInputs` for players on opposite/rotated sides so "left" is
  consistent from each seat's rotated camera. (We already rotate the camera per seat → we need the same input flip.)
- **Net sync = ONE float**: `n_position` is `NetSendOwner.OWNER` (each client owns + broadcasts its paddle position; others
  `RecievePosition`). Paddle state is a single synced float per player.
- Juice: `m_droneTransform` leans ±30° into the paddle's velocity; rate-limited camera shake on ball-hit.

### 3. Deflection — the air-hockey/pinball soul (`PongPlayer.GetBounceDirection`)
```
b   = ClosestPointOnLine(paddleA, paddleB, hitPoint)
t   = dist(paddleA, b) / len(paddleA, paddleB) * 2 - 1     // WHERE on the paddle it hit: -1 … 0(center) … +1
dir = Quaternion.Euler(0, t * 45°, 0) * transform.forward  // deflect up to ±45° off the inward normal
```
You **aim by hitting with different parts of the paddle** (center = straight out, edges = ±45°). **Speed is preserved** — the
ball keeps its magnitude, only its direction changes (`m_velocity = GetBounceDirection(hit) * m_velocity.magnitude`). Constant
pace, skill in the angle. (Walls use plain `Vector3.Reflect`.)

### 4. Ball physics + authority (`PongBall`) — validates our netcode
- **Server-authoritative**: every `Update` is gated by `NetSystem.IsServer`; `n_position`/`n_velocity` are `NetSendOwner.SERVER`
  → server simulates, broadcasts pos+vel, clients dead-reckon (`transform.position += m_velocity * dt` between updates). This is
  our MARBLE_STATE + interpolation, confirmed as the shipping pattern.
- **Swept collision**: `Physics.SphereCastAll(pos, radius, vel.normalized, dist, "MinigameUtil1")` each frame — continuous, no
  tunneling. (Our sim substeps for the same reason.)
- **Scoring = last-hitter**: `m_lastHitPlayer` is whoever last deflected it; on `OnHitGoal(goalIndex)`, if the last hitter
  isn't that goal's owner, `m_lastHitPlayer.Score++`. Ball tinted the last-hitter's color (whose shot it is). Achievement at
  Score ≥ 5 ("ACH_BOUNCING_BALLS").
- Respawn at center after a goal (0.5 s beat, new random direction). Bounce particles (10), goal explosion (100), bounce/score
  SFX, camera shake.

### 5. Empty + team goals (`PongGoal`)
- A goal is a **trigger collider** behind each edge → `ball.OnHitGoal(playerIndex)`. **Unoccupied seats close their goal** with
  `m_emptyBlocker` (a wall). → answers Marble Arena SPEC §12.4: close empty/teammate goals with a blocker (we currently bot-fill;
  either works).

### 6. AI goalie (`PongPlayer`, AI branch) — port for our defending bots
For each incoming ball (`Dot(forward, ball.vel) < 0`, nearest first): build a `Plane(forward, hitPoint)`, raycast the ball's
velocity onto it, and steer the paddle toward the intercept **plus a wandering `m_hitOffset` (±1, re-rolled every 3 s)** so the
AI isn't a perfect wall. A ready-made intercept-goalie we can port for server-side bots that DEFEND, not just flick.

## How it maps onto Marble Arena (the design)

Adding a goalie paddle is a **rotate-45 on control**, not a rewrite: our edges, goals, seat-rotation, swept collision, and
`closestOnSeg` (= their `ClosestPointOnLine`) already exist. It fits our win condition *better* than Pong's: a marble entering
**your** goal becomes **yours** (bad — you want zero), so a paddle that keeps marbles out is directly defensive, and the ±45°
aim lets you **redirect an incoming marble into an opponent's goal → it becomes theirs**. Paddle = defense *and* offense; flick
stays the primary shed. The two controls coexist (flick your stock; slide your paddle to guard/redirect).

### Build order (each provable)
1. **Sim: paddle as a moving edge segment.** Per seat: `paddlePos` (float along the edge, clamped), width ~`goalWidth*0.8`.
   In the collision pass, before wall-reflect, test marble vs the paddle segment; on hit, `v = deflectDir(hitParam) * |v|` where
   `deflectDir` = inward normal rotated by `hitParam*45°` (hitParam from `closestOnSeg`), + a little of the paddle's own lateral
   velocity. Speed preserved. **Headless-testable** (deflection angle, speed conservation, a guarded goal). ← start here.
2. **Sim: paddle motion** — inertial `paddleVel` (accel/clamp/SmoothDamp-to-stop), `setPaddleInput(seat, axis)`.
3. **Bots: intercept-goalie** — port §6 so server bots guard their edge (reuse our bot seats).
4. **Input**: a second gesture — drag along your edge to slide the paddle (horizontal axis, flipped per seat like §2). Flick
   stays the pull-back. Decide the split (e.g. drag near your wall = paddle; drag from a stock marble = flick).
5. **Render**: a paddle mesh per seat on its edge; lean ±30° into velocity; tint a marble by last-hitter; bounce particles.
6. **Net**: add `paddlePos` (1 float/seat) — client sends its paddle target (or axis) to the server; server moves the paddle in
   the authoritative sim (keeps the ball deterministic + anti-cheat). Broadcast paddle positions in a small PADDLES frame or
   folded into MARBLE_STATE. Pong proves a single float is enough.

### Open choices (ask the user)
- Is the paddle a **separate defender** you move while marbles are in flight, or does flicking also move/aim it? (Recommend
  separate: paddle = continuous defense, flick = discrete offense.)
- Keep **flick-to-shed** as the win path and paddle as pure defense/redirect, or let the paddle alone carry the game (more
  air-hockey, less "Hungry Hippos")? The SPEC's identity is the flick; recommend paddle as an additive defensive layer.
- Empty/teammate goals: **blocker** (Pong) vs bot-fill (current).

## Second pass — camera, goal width, juice, empty goals (+ extras)

### Camera (`PongController.InitializeMinigame`) — static per player-count, NOT per-seat
One shared camera, positioned once per mode (`transform.localPosition/localEulerAngles = …`). It never follows and never
rotates per seat; players keep their bearings via `m_shouldFlipHumanPlayerInputs` instead.
```
4 players : pos (-4.12, 10.6, -4)   rot (70°, 45°, 0)   // close, corner/iso, steep 70° downtilt
8 players : pos (0,    19.7, -18.5) rot (70°,  0°, 0)   // HIGHER + pulled BACK, straight-on (0° yaw)
teams     : pos (-12,  13,  -12)    rot (50°, 45°, 0)   // lower 50° tilt (more cinematic), corner
```
**Rule:** more seats → raise the camera and pull it back, and go straight-on (yaw 0) rather than the 45° corner. Fewer seats →
come in closer + lower with a 45° corner for depth. This is a real **design fork** vs ours: we per-seat-rotate so your goal is
always at the bottom (better for a phone, one client per player). **Port (additive):** keep our per-seat rotation but scale
height/distance/tilt with N using their rule — the camera already computes from `R`; make the multipliers grow with seat count.

### Match tuning scales with player-count (`InitializeMinigame`)
`ballVelocity 7 / spawnInterval 15 s` (4p) → `15 / 8 s` (8p) → `15 / 6 s` (teams). More players ⇒ **faster balls, spawned more
often** — intensity tracks the crowd. (Our marbles are conserved, not spawned, so the spawn-interval doesn't map; but **scaling
flick power / dome nudge / bot cadence up with N** is the same lever.)

### Goal width ↔ paddle (`ArcadePaddleBall` + `PongPlayer`)
The arcade Pong makes the trade explicit: `paddleHalfWidth (7.5, 80)` = a 160-tall paddle on a ~900-tall play area → the paddle
covers **~18 % of the goal line**. It **cannot** block the whole goal; you *must* position it. The 3D Pong paddle slides
`±3.7` (`m_moveDistance`) and deflects across its full `m_bounceLinePoints` span. **Lesson for us:** our default
`paddleHalfLenFrac 0.42` makes the paddle ≈ **0.84 × the mouth** — nearly a wall, so positioning barely matters. Drop it so the
paddle covers ~0.5–0.65 of the mouth (forces real movement, keeps off-center shots viable). **Ported:** default lowered +
deflection jitter added (below).

### Deflection jitter (`ArcadePaddleBall.HitPaddle`)
After computing the hit-position deflection, it adds `dir.y += Random.Range(-0.1, 0.1)` — a tiny randomisation so two good
defenders can't settle into an infinite deterministic rally. **Ported** as `cfg.paddleDeflectJitter` (small random angle on each
deflect). Also: on a score the ball speed resets to 0 then **re-accelerates** (a brief beat), and the ball **accelerates during a
rally** (`m_currentSpeed += 150·dt`, clamp [300,1500]) — an escalation option we could add to live marbles for tension.

### FX / juice specifics (source-cited)
- **Camera shake = a TRAUMA model** (`CameraShake`): one `trauma` scalar ∈ [0,1]; shake magnitude = **trauma²** (small knocks stay
  subtle, big ones punch), Perlin-noise offset/rotation (`maxYaw/Pitch/Roll 15°` rotational by default, or `maxOffset 1`
  translational), **linear decay** (`trauma -= dampner·dt`), and controller rumble = `trauma·0.25`. `AddShake(0.1)` on each
  ball-hit (rate-limited 1/s) and on every goal. → shape our `juice3d.shake` calls as trauma²: accumulate one scalar, square it.
- **Ball color = last hitter** (`UpdateColor`): light + `material.SetColor("_Color", color·12)` — **HDR ×12 emissive** for bloom;
  particle `startColor` matches. We already tint by owner; add the ×-emissive punch (esp. on capture) for the glow.
- **Owner colors clamped to a min brightness** (`Max(0.25, …)` per channel) so a dark skin never reads as black. Good guard for
  our seat palette on the dark floor.
- Particle budgets: **bounce = 10**, **goal/score = 100**. Drone/paddle **leans ±30°** into its velocity (we can lean the paddle
  mesh). Bounce SFX pitch-var 0.01, score SFX pitch-var 0.1.
- Collision is **swept** everywhere: `SphereCastAll` (3D) / **16 Lerp sub-steps** (arcade) — matches our sim substepping.

### Empty goals — blocker vs our bot-fill (`PongGoal`)
A seat with no player gets `m_emptyBlocker.SetActive(true)` for `seatIndex ≥ PlayerCount` (solo) or `≥ activeTeamCount` (teams):
the empty goal is simply **walled off**. Pummel has no bots in Pong, so every empty edge is closed. We currently **bot-fill**
empty seats instead (they play). **Design choice to offer as a toggle** (`cfg.closeEmptyGoals`): close empty goals with a wall
(tighter arena, fewer targets, pure-human online matches < N) vs bot-fill (always a full field). Recommend keeping bot-fill the
default and exposing the blocker for small online lobbies.

### Ported now (cheap, additive, tested)
1. `paddleDeflectJitter` + lowered default `paddleHalfLenFrac` (positioning matters again).
2. Count-scaled camera framing (render) — keeps per-seat rotation, raises/pulls back with N.
3. (Documented, not yet built: trauma² shake shaping, HDR ball emissive, empty-goal blocker toggle, accelerating-rally.)

_Decompiled with `ilspycmd` from the user's own install, for design study only — no game assets copied or shipped._
