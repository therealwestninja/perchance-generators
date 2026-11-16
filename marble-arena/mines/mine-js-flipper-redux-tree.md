# Mine — `js_flipper_redux_tree` (Planck.js + Three.js pinball)

A design/code mine of a browser 3D pinball game for techniques portable into **marble-arena**. Sorted
per-topic, each finding tagged **WIN** (port now) / **IMPROVEMENT** (they do X better) / **ROADMAP** (feature
worth adding later), ranked by value. No code copied — techniques only.

**Big-picture caveat up front:** the repo is built on **Planck.js (Box2D)**. Its "physics" is the engine's
rigid-body constraint solver — flippers are *motorized revolute joints*, bumpers are *fixtures with
restitution > 1*. marble-arena has NO rigid-body solver: our sim is a hand-rolled **analytic** stepper
(`engine/sim.mjs`) where furniture is **kinematic** (a marble reflects off a fixed/known-velocity surface).
So almost nothing ports as code; the value is **translating each Box2D behaviour into our analytic model**,
and most of our machinery already exists (the goalie paddle is the key reusable substrate). Honest note on the
name: there is **no Redux and no tree** in the source — layout is flat imperative builders, one `bumpers`
array aside. The "tree" is just the Three.js scene graph. **Our furniture is already more data-driven than
theirs.**

---

## 1. Flipper model — the #1 target  ·  ROADMAP (+ WIN: the translation is a rotate-45 of our paddle)

**Source:** `script.js` `createOneFlipper()` (L375-411), motor drive in `updateGameLogic()` (L542-543),
rebuild/tuning in `createPhysicsFlippers()` (L356-373).

How they do it (Box2D):
- The flipper is a **dynamic Box body pivoting on a `RevoluteJoint`** anchored at one end. The box shape is
  **offset by ±len/2** (`Vec2(shapeOffset,0)`) so the bar extends *out from the pivot*, not centered on it.
- **Rest vs active angle = joint angle limits**: `enableLimit` with `lowerAngle/upperAngle`. restAngle ±π/8,
  `swing = π/3.5`. For the left flipper `[rest-swing, rest]`, right is mirrored. **The limit IS the
  end-of-stroke stop** — you never special-case EOS; the constraint clamps it.
- **The flip is one line:** `joint.setMotorSpeed(active ? ±speed : ∓speed)` with `speed=25`,
  `maxMotorTorque=1000`. Box2D turns the motorized rotating body's angular velocity at the contact point into
  the ball impulse automatically. No hand-computed "flip impulse."
- **Mirroring** is a single `isRight` flag flipping the sign of `restAngle`, `shapeOffset`, the limit pair, and
  the motor sign — a clean way to author one flipper and get both.
- **Live difficulty tuning:** `flipperGapBetweenTips` (the `G` key / gap button) just rebuilds the flippers
  wider — total span derived as `2·len·cos(restAngle) + gap`.

**Takeaway for marble-arena (the rotate-45):** we already have the whole kinematic-deflector machinery in the
**goalie paddle** — `paddleSeg()`, `paddleCollide()`, and the inertial integrate block in `fixedStep()`
(sim.mjs L59-172, L282-297). A flipper is **the same thing with the slide swapped for a pivot**:
- Replace the paddle's *tangential position along the edge* with an **angle θ about a fixed pivot P**; replace
  `paddleVel` (linear) with **angular velocity ω**; replace the range clamp with **rest/active angle clamps**
  (their EOS-by-limit trick — clamp θ in `[θrest, θactive]`, zero ω at the stop).
- `paddleCollide()` already does "closest point on a segment, push out along the normal, reflect preserving
  speed, add surface velocity (`seg.vel`), scrape spin." For a flipper the **contact-point surface velocity is
  `ω × r`** (r = distance from pivot to the contact, perpendicular direction) instead of the paddle's uniform
  `seg.vel`. That `ω·r` term **is the flip impulse** — biggest at the tip, zero at the pivot, exactly like a
  real flipper. `paddleImpart` becomes the flip's "smack" gain.
- Input: the paddle's `setPaddleInput`/target maps straight to "flipper held? drive ω toward θactive; else toward
  θrest" — their `active?±speed:∓speed` motor, in analytic form.

**Where it lands:** `engine/sim.mjs` — a new `flipperCollide(m)` (rotate-45 sibling of `paddleCollide`) called
from `moveAndWalls` substep next to the paddle test; a flipper-integration block in `fixedStep` beside the
paddle block; `engine/config.mjs` a new opt-in `flipper:{…}` block mirroring the `paddle*` keys (`flipperRestDeg`,
`flipperSwingDeg`, `flipperOmega`, `flipperLen`, `flipperImpart`, pivot anchors). `src/render.mjs` — render it
like `buildPaddles()`/paddle positioning (L61-78, L260-273) but rotate the bar mesh about its pivot from a new
`snapshot().flippers` angle array. This closes the TODO's stated gap ("sliding goalie PADDLE, not pivoting
flippers … a known gap we're fixing").

**One honest subtlety to respect:** Box2D gives the flipper *inertia* (the ball can push a weakly-driven
flipper back). Our kinematic version imparts `ω·r` one-way and the flipper angle is authoritative — snappier,
fully deterministic (good for our netcode), but it won't "trap/cradle" a ball under a held flipper the way a
compliant Box2D joint can. For a determinism-first multiplayer sim that's the right trade; note it in the
config comment.

---

## 2. Per-obstacle `points` + score accumulation  ·  WIN (TODO: scoring overlay)

**Source:** `setUserData({ type:'bumper', points:50 })` on every obstacle (L280, L301, L337); scoring in
`setupContactListener()` begin-contact (L497-521): `score += otherData.points || 10` then `updateUI()`.
Values: bumper/prism 50, spinner 100.

Dead-simple, directly portable pattern: **points live ON the collider, score is summed from collision events.**
marble-arena already emits typed events (`bumper`/`spinner`/`target`/`slingshot`/`post`) from `collideObstacles`
but **attaches no score**. Add an optional `points` field to each obstacle in `cfg.obstacles`, carry it into the
event (`events.push({type, id, x, y, points:o.points})`), and let the HUD accumulate on drain.

**Where it lands:** `engine/sim.mjs` `reflectKick()`/`collideObstacles()` — include `o.points` in the pushed
event. `src/hud.mjs` — a running score + the queued combo/multiplier overlay. Satisfies TODO "scoring overlay
(points/combo/multiball)" with the canonical pinball data shape.

---

## 3. Zero-asset procedural Web Audio SFX  ·  WIN (TODO: SFX; matches no-proprietary-assets rule)

**Source:** `playSound(type, volume)` (L127-166). Pure oscillator synthesis, no sample files:
- `launch` — sine, freq ramp 200→800 Hz over 0.1s, exp gain decay 0.5s.
- `bounce` — square, 400+rand(200) Hz, 0.1s decay.
- `flipper` — sawtooth, 100 Hz, 0.1s.
- `lose` — triangle, 200→50 Hz over 1s.
Plus the `unlockAudio()` resume-on-first-input gesture (browser autoplay policy).

This is the exact recipe for the TODO's "SFX (thock/click)" and lands cleanly under the **no-proprietary-assets**
memory rule — synthesized, CSP-safe (no eval, no external audio). Map our existing events to oscillator voices:
`bounce`→wall/marble click, `bumper`→pop, `paddle`→flipper saw, `capture`→descending "lose," `win`→rising
arpeggio.

**Where it lands:** a small `src/audio.mjs` (or fold into `src/client.mjs`'s event-drain loop) keyed off the
drained event stream, with the `unlockAudio` gesture wired to the first touch/flick in `src/input.mjs`.

---

## 4. Sensor / trigger-zone furniture (the drain)  ·  ROADMAP (TODO: gate/saucer/magnet)

**Source:** `createFieldBoundaries()` drain (L264-266): a Box fixture with `{ isSensor:true }` + userData
`{type:'drain'}` — a **non-colliding trigger zone** that fires the contact event (ball-loss) without reflecting
the ball.

marble-arena's furniture types all **reflect** (bumper/slingshot/post) or nudge-and-pass (spinner); we have no
"enter this region → fire an effect, don't bounce" primitive. The `isSensor` pattern is exactly the TODO's
**gate/saucer/magnet**: a `type:"sensor"` (or `gate`/`saucer`) obstacle whose collision test fires an event and
optionally captures/holds/teleports the marble instead of reflecting. The spinner's existing pass-through branch
in `collideObstacles` (L217-222, "continue; don't reflect") is the template — a sensor is a pass-through that
emits and may mutate state (e.g. a saucer that parks the marble for N ms, a magnet that bends velocity toward a
point).

**Where it lands:** `engine/sim.mjs` `collideObstacles()` — new non-reflecting branches (`sensor`/`saucer`/
`magnet`), modelled on the spinner branch. `engine/config.mjs` obstacle docs. Knocks out three TODO furniture
items at once.

---

## 5. Predictive time-to-intersect flipper/paddle bot  ·  IMPROVEMENT / ROADMAP

**Source:** `runBotLogic()` (L605-628). Per ball: if it is below the flipper line AND moving toward the flippers
(`bVel.y > 0.5`), compute `timeToIntersect = (flipperY - bPos.y) / bVel.y`; if `< 0.15s`, press the flipper on
the ball's side (`bPos.x < mid` → left) and **hold it for a fixed frame count** (`BOT_FLIPPER_HOLD_DURATION`=15)
so the flip isn't a 1-frame twitch. User input cancels bot mode.

A clean, cheap **time-to-contact** heuristic. marble-arena has bots (`engine/bots.mjs`) tuned for the flick
game, but when we add goalie-paddle / flipper modes a defender bot wants exactly this: predict the ball's
arrival at the goal line, start moving/flipping ahead of it, hold through the contact window. Better than a
reactive "move toward ball x" (which lags a fast shot).

**Where it lands:** `engine/bots.mjs` — a defender/goalie behaviour using the marble snapshot's velocity to
predict goal-line arrival time and pre-commit the paddle target / flipper press. Also tightens the existing
paddle bot's reactivity.

---

## 6. Physical revolute spinner + polygon prism bumpers  ·  ROADMAP

**Source:** `createComplexFeatures()` (L269-319):
- **Spinner/pinwheel** — a free cross on a `RevoluteJoint` (no motor, `angularDamping:0.3`, restitution 1.2):
  a real rotating obstacle that **stores and returns angular momentum**. marble-arena's `spinner` is a
  pass-through score nudge — theirs is a physical paddle-wheel the ball spins up and that bats it back.
- **Prisms** — triangle `pl.Polygon([...])` fixtures (restitution 1.5) used as deflecting bumpers.

For our analytic sim a true free-spinning body is heavy (needs its own angular state + momentum exchange), so
file as ROADMAP: a `type:"pinwheel"` — a rotating multi-segment deflector (reuse the flipper's `ω·r` contact
math from §1, but with its ω a free integrated state damped over time). Polygon bumpers are cheaper: we already
reflect off **segments** (`slingshot`/`rail`), so a triangle = 3 segments — a `type:"polygon"` obstacle expanded
to segment colliders in `collideObstacles` gives prism/wedge deflectors now.

**Where it lands:** `engine/sim.mjs` `collideObstacles()` (polygon→segments immediately; pinwheel later),
`engine/config.mjs`.

---

## 7. Charge-plunger / launch chute  ·  ROADMAP

**Source:** `createLauncher()` (L441-454) + charge in `updateGameLogic()` (L545-555) + `launchBall()` (L487-495):
hold Space → `launcher.power` ramps 0→`maxPower(60)` by +1/frame; release → `applyLinearImpulse(0,-power)`; the
plunger **mesh pulls back proportional to power** (visual feedback), and the ball visibly rides the plunger
(`setPosition` offset by power) before release.

marble-arena's flick already has charge (`chargeBonusPower`, `maxFlickPower`) but no **plunger furniture / lane**.
A "launch chute" preset — a walled lane + a charge meter that pushes a stock marble out along a fixed axis — is a
nice alt serve mode and the visual pull-back is good juice. Low priority vs the flick core.

**Where it lands:** a preset in `engine/presets.mjs` + a chute wall layout; charge-meter UI in `src/hud.mjs`.

---

## 8. Restitution > 1 as an alternative bumper "pop" model  ·  IMPROVEMENT (minor)

**Source:** fixture restitutions — ball 0.5, bumper 1.3, prism 1.5, spinner 1.2 (L278, L300, L336, L466).
**Restitution > 1 adds energy on bounce** (super-ball), which is how their bumpers "pop" — purely reflective,
no explicit kick vector.

marble-arena's bumper pops via an **additive outward `kick`** (`reflectKick`, sim.mjs L194-203). Their `e>1`
model is an alternative: a per-obstacle restitution multiplier applied in `restad()`/`reflectKick`. Kick (ours)
is more controllable (fixed outward delta regardless of approach speed); `e>1` scales with impact speed (fast
balls pop harder). Worth noting as a tuning option — a per-obstacle `restitution` override — but our `kick` is
arguably the better-behaved default, so IMPROVEMENT is marginal and partly ours.

---

## 9. Fake ball-roll from velocity (render juice)  ·  WIN (minor)

**Source:** `syncPhysicsToGraphics()` (L584-588): `mesh.rotation.x += v.y*0.05; mesh.rotation.z -= v.x*0.05` —
cheap rolling-marble spin driven straight off linear velocity, no real angular tracking.

Portable one-liner for `src/render.mjs`/`src/ballbillboard.mjs`: rotate each marble mesh proportional to its
snapshot velocity for a rolling look (we already carry `vx/vy`, and `spin` when english is on). Tiny, free
visual polish.

---

## 10. Touch/input robustness  ·  IMPROVEMENT (minor)

**Source:** `setupTouch()` (L710-737): `touchstart`/`touchend`/`touchcancel` with `passive:false` +
`preventDefault`, **plus `mouseleave` with `e.buttons===1`** to release a held control when the pointer slides
off the button. Also `scaleGame()` (L758-772) fullscreen CSS-transform scaling.

marble-arena is a mobile three.js flick game (`src/input.mjs`); the `touchcancel` + `mouseleave-while-pressed`
release cases are exactly the edge cases a held control (charge, paddle, future flipper) needs so a swipe off
the button doesn't stick "on." Minor hardening for `src/input.mjs`.

---

## Ranked summary (value order)

| # | Finding | Tag | Lands in |
|---|---------|-----|----------|
| 1 | **Flipper = rotate-45 of our goalie paddle** (pivot+ω, EOS-by-angle-limit, flip impulse = ω·r at contact) | ROADMAP/WIN | `sim.mjs` `flipperCollide` + `config.mjs` `flipper{}` + `render.mjs` |
| 2 | Per-obstacle `points`, score summed from events | WIN | `sim.mjs` events + `hud.mjs` |
| 3 | Zero-asset procedural Web Audio SFX (oscillator recipes + unlock gesture) | WIN | `src/audio.mjs` + `input.mjs` |
| 4 | Sensor/trigger zone (drain) → gate/saucer/magnet | ROADMAP | `sim.mjs` `collideObstacles` |
| 5 | Predictive time-to-intersect defender bot | IMPROVEMENT/ROADMAP | `engine/bots.mjs` |
| 6 | Physical revolute spinner (pinwheel) + polygon/prism bumpers | ROADMAP | `sim.mjs`/`config.mjs` |
| 7 | Charge-plunger / launch chute mode | ROADMAP | `presets.mjs` + `hud.mjs` |
| 8 | Restitution>1 bumper pop (vs our additive kick) | IMPROVEMENT (minor) | `sim.mjs` `reflectKick` |
| 9 | Fake ball-roll from velocity | WIN (minor) | `render.mjs`/`ballbillboard.mjs` |
| 10 | Touch robustness (touchcancel, mouseleave-while-pressed) | IMPROVEMENT (minor) | `src/input.mjs` |

**Headline:** the flipper we want is a **rotate-45 of code we already have** — the goalie paddle becomes a
pivoting flipper by swapping linear slide→angle, velocity→ω, range-clamp→angle-limit, and uniform surface
velocity→`ω·r` (which *is* the flip impulse). Everything else is incremental. Because they lean on Box2D, their
physics doesn't port as code — but it confirms our analytic equivalents (swept substep ≈ their `bullet` CCD; our
data-driven furniture is already ahead of their imperative layout, repo name notwithstanding).

---

*Provenance: mined READ-ONLY from https://github.com/pemmyz/js_flipper_redux_tree @ commit `291524b827fc1b88f0a2ebc0aab5493cc245a993` (cloned to `D:\Claude\tools\_mine\pinball-js\`); no code copied, techniques only.*
