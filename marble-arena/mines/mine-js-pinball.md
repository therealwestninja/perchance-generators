# Mine: pemmyz/js_pinball → marble-arena

A 3D browser pinball (Three.js r128 render + **Planck.js**/Box2D for physics). Mined for porting into marble-arena's
authoritative 2D sim (`engine/sim.mjs`) and its data-driven furniture.

**Headline finding up front:** the repo has two personalities. The *live* game (`script.js`) hands **all** physics to
Planck.js — flippers are a motored revolute joint, bumpers are restitution-1.5 circles. That's a clean reference but **not
a port target**: adopting Box2D would detonate our determinism / byte-identical gate. The *real* treasure is an **orphan
data format** (`tables/classic.json`, `retro.json`, `space.json`) that `script.js` never loads — a rich, clean,
engine-agnostic pinball-table schema that maps almost 1:1 onto our `cfg.obstacles` model and three queued `TODO.md` items
(scoring overlay, nudge/tilt, pivoting flippers). Mine the schema, ignore the Box2D.

---

## 1. FLIPPER PHYSICS (our #1 interest)

### IMPROVEMENT — data-driven flipper model: pivot + restAngle + swingAngle + speed
`tables/*.json` → `flippers[]`:
```json
{ "side":"left", "pivot":{"x":220,"y":740}, "length":90, "width":16,
  "restAngleDeg":30, "swingDeg":-50, "speed":25 }
```
This is exactly the authoring shape we want for the queued **pivoting flipper** (we currently only have the sliding goalie
PADDLE). The whole flipper reduces to: anchor point (`pivot`), two angles (`rest` → `rest+swing` while held), an angular
`speed`, and a `length`/`width` for the swept capsule. Mirror-symmetry is in the data (left `restAngleDeg:30/swingDeg:-50`
vs right `150/+50`), not in code.

**Port target:** add a `flippers[]` array to `cfg` alongside `cfg.obstacles`, and a `flipperCollide(m)` pass in
`engine/sim.mjs` beside `paddleCollide`/`collideObstacles`. Our existing `paddleSeg()`/`closestOnSeg()` machinery already
does segment-vs-marble; a flipper is just a segment whose endpoint rotates each substep. Keep it opt-in (absent → base model
byte-identical), same discipline as `cfg.paddle`.

### WIN — flipper = motored revolute joint with angle limits (the mechanic, as reference)
`script.js:createFlipper()` + `animate()`:
```js
world.createJoint(planck.RevoluteJoint({
  enableMotor:true, maxMotorTorque:5000, enableLimit:true,
  lowerAngle:-0.6, upperAngle:0.6 }, staticAnchor, body, anchor));
// each frame:
leftFlipper.setMotorSpeed(keys.left ? -speed : speed);   // held = drive one way, released = drive back
```
We won't use Box2D, but the **model** ports cleanly to a hand-rolled angular integrator: the flipper has a target angle
(rest vs active), you drive its angle toward the target at `speed` rad/s each substep, and clamp to `[rest, rest+swing]`.
The **flip impulse to the ball** emerges from the moving contact surface — the same way our `paddleCollide` already imparts
`seg.vel * cfg.paddleImpart`. For a flipper, the contact-point velocity = `ω × r` (angular speed times distance from pivot),
so a ball caught near the *tip* gets launched harder than one near the pivot. That radial-velocity gradient is the one thing
the paddle doesn't have and the flipper must: compute `vTip = angVel * distFromPivot` at the contact and add it along the
surface normal.

### IMPROVEMENT — flipper geometry offset trick (render)
`script.js:animate()` positions the flipper mesh by offsetting half its length along its own rotated axis
(`mesh.position.x += cos(r)*xOff`). Minor, but it's the clean way to render a pivot-anchored bar from a center-origin mesh —
useful when we add the flipper to `src/render.mjs` (anchor at pivot, draw from pivot outward).

---

## 2. TABLE / COLLIDER DEFINITION

### WIN — data-driven wall segments (`walls[]` as line list)
`tables/*.json` → `walls[]`: `{ "type":"line", "x1","y1","x2","y2" }`. This is **exactly** our arena-edge model
(`closestOnSeg` wall bounce in `moveAndWalls`). Confirms our segment approach is the right call and hands us a ready JSON
authoring shape: a table is just a list of line segments + a component list. The live `script.js` instead hardcodes
axis-aligned boxes (`createBox`) and a few rotated ones — strictly worse than the JSON's free line segments.

**Port target:** our arena walls are generated from the N-gon in `engine/geometry.mjs`. If we ever want *authored* (non-polygon)
tables, this `walls[]` schema drops straight into a `cfg.walls` extra-segment list consumed in `moveAndWalls`' wall loop.

### IMPROVEMENT — one clean JSON table schema (the whole format)
The orphan `tables/*.json` is the most reusable artifact in the repo. Full shape:
```
meta:    { id, name, theme:{playfieldColor,accentColor,lightColor}, ballSaveSeconds, tiltWarnings }
physics: { gravity, friction, bounce, nudgeImpulse, nudgeCooldownMs }
plunger: { x,y,width,height,maxPower }   plungerRest:{...}
flippers:[ {side,pivot,length,width,restAngleDeg,swingDeg,speed} ]
walls:   [ {type:"line", x1,y1,x2,y2} ]
components:{ bumpers:[{id,x,y,radius,score,force}],
             targets:[{id,x,y,width,height,score}],
             dropTargetBanks:[{id, targets:[...], completeScore}] }
rules:   { ballSave:{enabled,seconds} }
```
Note `force` on bumpers and `score` on everything — our `cfg.obstacles` already carries `kick` (== `force`) but has **no
`score` field**. Adding a per-obstacle `score` is the hook for the queued scoring overlay (see §4). `id` on every component
is the hook for bank-completion tracking.

**Port target:** extend our `cfg.obstacles` entries with optional `{id, score}`; emit the score in the obstacle events we
already push (`events.push({type:"bumper", id, x, y})` → add `score`), so the render/HUD layer can tally without the sim
owning score.

---

## 3. BALL PHYSICS & ANTI-TUNNELING

### (nothing to port — we're ahead here)
`script.js` delegates integration/restitution/CCD to Planck (`bullet:true` = Box2D continuous collision). Our hand-rolled
**swept substep** in `moveAndWalls` (`steps = ceil(speed*dt / (radius*0.5))`) is a deterministic equivalent that the self-test
already proves survives a 300 u/s shot without tunnelling — strictly better for our needs (no engine dependency, byte-identical,
server-replayable). Their per-mode CCD toggle (`physicsMode` disables `bullet` for speed) is a non-issue for us since our sweep
cost already scales with speed.

One **data point worth copying**: their restitution values — bumpers `1.5` (super-bouncy pop), ball `0.4`, walls low, ball
`linearDamping/angularDamping 0.05`. Our bumper `kick` default is `6`; their `force` spans `30–35` in a 600px table (≈ our
scale ×, so similar ballpark). Nothing load-bearing, just tuning reference.

---

## 4. SCORING / COMBOS / MULTIBALL / MODES

### ROADMAP — drop-target BANK with completion bonus (direct TODO hit)
`tables/space.json` → `dropTargetBanks`:
```json
{ "id":"LOCKBANK", "targets":[{"id":"L1",...,"score":300}, {"L2":...}, {"L3":...}], "completeScore":5000 }
```
This is the classic pinball **combo primitive**: knock down every target in a bank → fire a big `completeScore` bonus (and,
by convention, reset the bank). Maps straight onto our queued *"scoring overlay (points/combo/multiball)"*. We already have
drop-targets in the sim (`type:"target", drop:true` → `o._dropped`, proven in the self-test). We're **one step away**: group
drop-targets by a `bankId`, and when all `_dropped` in a bank, push a `{type:"bankComplete", bankId, score}` event.

**Port target:** `engine/sim.mjs` `collideObstacles` already sets `_dropped`; add a post-pass in `fixedStep` that checks each
bank's members and fires the bonus event once. Score tally lives in the render/HUD layer, not the sim (keep sim score-free for
determinism).

### WIN — per-component `score` + `completeScore` fields
Confirms the data shape for the scoring overlay: individual `score` per bumper/target, aggregate `completeScore` per bank.
Lands in our obstacle schema (§2) + a HUD module reading obstacle events.

### (multiball / modes) — not present
No multiball, mode-start, or playfield-state machine in either personality. Our `TODO.md` multiball is a bigger build; nothing
here to borrow.

---

## 5. NUDGE / TILT

### ROADMAP — nudge impulse + cooldown + tilt-warning budget (direct TODO hit)
`tables/*.json` → `physics.nudgeImpulse` (7.5–9), `physics.nudgeCooldownMs` (400–600), `meta.tiltWarnings` (2–3).
This is the complete data model for our queued **nudge/tilt** feature, even though the live `script.js` never implements it:
- **nudge** = apply a small global velocity impulse to the ball(s), rate-limited by `nudgeCooldownMs`.
- **tilt** = a budget of `tiltWarnings` nudges; exceed it → tilt (penalty / disable flippers).

**Port target:** add `sim.nudge(dx,dy)` to `engine/sim.mjs` that adds `nudgeImpulse` to every live marble's velocity, gated by
a `nudgeCooldownUntil` timer (mirror of our existing `seatCooldownUntil` flick gate). Track a per-seat `nudgeCount`; past
`tiltWarnings`, emit a `{type:"tilt", seat}` event. All opt-in via `cfg.nudge`. Our swept integrator + `maxBallSpeed` clamp
already keep a nudge from tunnelling.

---

## 6. DRAIN / PLUNGER / LAUNCH / BALL-SAVE

### IMPROVEMENT — charge-power plunger (`maxPower`)
`tables/*.json` → `plunger.maxPower` (350–380). The live `launchBall()` uses a random impulse (`-130 - random*20`); the JSON
models a **charged** launch (hold to build to `maxPower`). We already have the charge concept server-side
(`cfg.chargeBonusPower` on flicks) — the plunger is the same mechanic at a fixed launch lane. Mostly confirms our charge model;
`maxPower` is the clamp to copy.

### ROADMAP — ball-save window (`ballSave:{enabled,seconds}`)
`meta.ballSaveSeconds` + `rules.ballSave`. A drained ball within `seconds` of launch is returned free. In our conserved-marble
model there's no "drain" (a lost marble is a *capture* = a scoring event for the opponent), so this doesn't port literally —
but the **timed-grace primitive** is reusable: a short post-serve window where a just-served marble can't be captured (anti
cheap-shot-on-spawn). Low priority; note it exists.

### WIN — drain detection by zone + reset (reference)
`script.js:animate()`: `if (p.y > 25) { score -= 50; resetBall(); }`. Trivial, but it's the clean pattern — a drain is just a
geometric zone test + a penalty + a re-serve. Our capture-by-goal already **is** this, done better (per-goal, not one drain).

---

## 7. FX / JUICE / INPUT

### WIN — bumper hit flash (emissive pulse)
`script.js:handleCollision()`: on bumper hit, set `material.emissive` to white, `setTimeout(100ms)` restore. Dead-simple juice
we can mirror in `src/render.mjs` off the `bumper`/`slingshot` events the sim already emits — flash the obstacle sprite for
~100ms on its event. Cheap, high-impact.

### WIN — ball spin visualized from velocity
`script.js:animate()`: `ballMesh.rotation.x += v.y*0.05; rotation.z -= v.x*0.05`. Fakes rolling by spinning the mesh
proportional to velocity. If our marbles ever get a textured/spun look, this is the one-liner (and we already carry real
`m.spin` to drive it properly).

### IMPROVEMENT — theme tokens in table data (`theme:{playfieldColor,accentColor,lightColor}`)
`meta.theme` carries per-table palette. Good pattern for marble-arena arena skins: ship color tokens *in the table/arena
config*, let the renderer read them — rather than hardcoding. Pairs with our existing config-driven approach.

### (input) — not useful
Keyboard-only (`ArrowLeft/Right` flippers, `Space` launch). We're mobile touch/flick; nothing to borrow.

---

## 8. PERFORMANCE NOTES (reference only)
`script.js` has a Modern/Classic toggle: fewer cylinder/sphere segments, Lambert vs Standard materials, lower physics
iterations, CCD off in Classic. Standard LOD/quality-tier stuff; our render already has LOD tiers (per memory). No action.

---

## Ranked summary (most portable first)

| # | Finding | Tag | Source | Lands in |
|---|---------|-----|--------|----------|
| 1 | Flipper data model (pivot/restAngle/swingAngle/speed) | IMPROVEMENT | `tables/*.json flippers[]` | `cfg.flippers` + new `flipperCollide` in `sim.mjs` |
| 2 | Flipper = tip-velocity gradient off a rotating segment | WIN | `script.js:createFlipper/animate` | `flipperCollide` (ω×r kick), beside `paddleCollide` |
| 3 | Drop-target BANK + `completeScore` combo | ROADMAP | `tables/space.json dropTargetBanks` | `sim.mjs` bank post-pass + HUD |
| 4 | Nudge impulse + cooldown + tiltWarnings | ROADMAP | `tables/*.json physics/meta` | new `sim.nudge()` + `cfg.nudge` |
| 5 | Per-component `score`/`completeScore` fields | WIN | `tables/*.json components` | obstacle schema + events in `sim.mjs` |
| 6 | Data-driven wall line-segments schema | WIN | `tables/*.json walls[]` | optional `cfg.walls` in `moveAndWalls` |
| 7 | Whole engine-agnostic table JSON schema | IMPROVEMENT | `tables/*.json` | table/arena authoring format |
| 8 | Bumper emissive flash (100ms) | WIN | `script.js:handleCollision` | `src/render.mjs` on bumper events |
| 9 | Charge plunger `maxPower` clamp | IMPROVEMENT | `tables/*.json plunger` | confirms `cfg.chargeBonusPower` |
| 10 | Theme tokens in table data | IMPROVEMENT | `tables/*.json meta.theme` | arena-skin config |
| 11 | Timed ball-save grace window | ROADMAP | `tables/*.json rules.ballSave` | post-serve capture-immunity (low pri) |

**What they do better:** nothing in the *sim* — our swept-substep anti-tunnelling, conserved marbles, opt-in physics flags,
and determinism are all ahead of their Box2D delegation. Their edge is purely **authoring**: a cleaner declarative table schema
than our generated-from-N-gon arena, and a ready data model for the three features we have queued (pivoting flippers, nudge/tilt,
scoring/combo banks).

**Caveat for the port:** the `tables/*.json` schema is **orphan** — `script.js` never loads it (verified: no `fetch`/`tables/`
reference in source). Treat it as a *design spec*, not battle-tested code; the live game's actual flippers/bumpers are pure
Planck.js and carry no reusable JS for us.

---
*Provenance: mined READ-ONLY from https://github.com/pemmyz/js_pinball @ `25ebf6ab74298c014d151c9e3c56669b55960354` (clone isolated in `D:\Claude\tools\_mine\pinball-js\`, not added to any repo; no code copied — only the declarative JSON schema and technique descriptions above).*
