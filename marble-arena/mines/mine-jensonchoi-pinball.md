# Mine: JensonChoi "After Hours" pinball (JS/three.js)

A browser pinball game. **No physics library** — the whole sim is ~65 lines of hand-rolled
circle/segment collision in `src/physics.js`, clock-decoupled by a fixed-timestep accumulator.
three.js is **render-only** (orthographic, tubes/discs/rings). This means *everything here is
portable to our hand-rolled `engine/sim.mjs`* — nothing is gated behind matter.js/p5/Box2D.

Reality check up front: **their sim is a toy; ours is already more advanced.** We have swept
substep anti-tunneling, speed-dependent restitution curves, english/spin (Magnus + scrape),
goalie-paddle aim-by-hit deflection, server-authoritative determinism. Their value to us is
concentrated in exactly two places: a **pivoting-flipper geometry model** we don't have yet, and
a handful of **juice/SFX/debounce** recipes. The rest confirms our architecture or shows where
we're ahead.

Ranked, flipper first.

---

## 1. Flippers — segment-pivot two-angle model  → ROADMAP (#1 interest)

Source: `src/physics.js` `flipper(side, active)` + the flip block in `Pinball.step`.

```
flipper(side, active):
  pivot x = side==='left' ? -2.6 : 2.1 ;  pivot y = 2.5 ;  dir = left?+1:-1
  angle = active ? 0.4 : -0.37            // rad; rest ≈ -21°, active ≈ +23°
  return [x, 2.5, x + dir*1.9*cos(angle), 2.5 + 1.9*sin(angle)]   // a line SEGMENT
```

The flipper is **just a line segment that pivots about a fixed base point**, snapping between a
rest angle and an active angle. That's the whole model — pivot point + outward direction + length
(1.9) + two angles. It is collided with the *same* `collideSegment` routine the walls use
(radius .16, restitution .65), so in our engine a flipper is literally a new obstacle `type:
"flipper"` that reuses the segment branch of `collideObstacles` (`slingshot`/`rail` path) with a
per-step-recomputed `{a,b}` from `(pivot, angle)`.

Takeaway for marble-arena: this is the clean path to the **pivoting flippers** our `TODO.md`
flags as not-yet-done (we only have the sliding goalie paddle). Add `cfg.flippers` as data:
`{pivot:{x,y}, dir:±1, len, restAngle, activeAngle, side}`. Build its current segment each
substep from `inputs[side]`, feed it through the existing segment-collision branch in
`collideObstacles` (`engine/sim.mjs`). No new collision math required — we already resolve
circle-vs-segment for rails/slingshots.

Note (ours is better, keep it): they **snap** between the two angles instantly (no angular
velocity, render reads the same `flipper()` so the mesh teleports too). We can do better by
animating the angle toward its target and deriving the contact's tangential velocity from the
angular rate — which feeds straight into our existing `applyEnglish` / paddle-velocity-impart
machinery for a real "live catch / tip pass." Start with the snap (cheap, proven) and upgrade.

## 2. Flipper impulse — their hard-set vs our aim-by-hit  → IMPROVEMENT (we're ahead)

Source: `src/physics.js` `Pinball.step`:
```
hit = collideSegment(b, flipper(side, inputs[side]), .16, .65)
if (hit && inputs[side] && b.y > 2.3)
   b.vy = 15 + Math.random()*2 ; b.vx = (left?+1:-1)*(3 + Math.random()*2)
```

When the flipper is active *and* the ball is above the pivot, they **overwrite** the ball's
velocity with a fixed up-and-outward vector plus jitter. It's crude: direction and magnitude
ignore where on the flipper the ball struck and how fast it came in. Our `paddleCollide`
(`engine/sim.mjs`) already does the *better* thing — **aim-by-hit** (deflect angle = hit position
along the paddle × `paddleDeflectDeg`), preserves speed, imparts paddle velocity, scrapes spin.

Takeaway: when we wire flippers, **reuse the `paddleCollide` deflection model**, not their
hard-set. Port only the *trigger shape* (active + ball on the business side of the pivot).

Caveat we must honor: their jitter is `Math.random()` — **forbidden in our deterministic /
byte-identical sim** (netcode, `mine: deck-of-karts-transfer` hash gate). Use the seeded `rng()`
exactly as `paddleDeflectJitter` already does.

---

## 3. Pop-bumper: hard radial set + per-collider cooldown  → WIN (port now)

Source: `src/physics.js` bumper block in `step`:
```
if (d < min) {
   push ball out to the ring ;  b.vx = nx*11 ; b.vy = ny*11       // radial POP, fixed speed
   if (cooldowns[i]===0){ score+=100 ; cooldowns[i]=.15 ; onEvent('bumper', i) }
}
```

Two reusable ideas:

- **Hard radial pop** (set outbound speed to a constant along the surface normal, ignoring
  incoming speed) is the classic "pop bumper" feel and reads *more pinball* than our
  reflect-and-kick (`reflectKick` with `kick:6`). Worth an **opt-in bumper flavor**
  `o.popSpeed` in `collideObstacles` (circle/`bumper` branch): if set, `m.vx=ux*popSpeed;
  m.vy=uy*popSpeed` instead of reflecting.
- **Per-collider cooldown to debounce score + FX.** `cooldowns[i]` (0.15s) stops a bumper
  double-counting while the ball is still overlapping across frames. We already have this for
  spinners (`m._spinCd`, 250ms) but our `bumper`/`target` push an event every substep they
  overlap. Port the cooldown to the bumper/target branch of `collideObstacles` so
  `scoring overlay (points/combo)` (TODO) and FX don't multi-fire on a single hit. Keep the
  cooldown **per obstacle**, not per marble, to match pinball semantics.

## 4. Hit-flash: one decaying scalar → glow + scale pulse  → WIN (render juice)

Source: `src/main.js` `flashes[]` + the bumper loop in `animate`:
```
on 'bumper' event:  flashes[i] = 1
each frame:  flashes[i] = max(0, flashes[i] - dt*4)        // ~0.25s decay
             mesh.emissiveIntensity = .3 + flashes[i]*2    // glow pulse
             mesh.scale = 1 + flashes[i]*.07               // size pop
```

A single decaying `[0..1]` scalar per collider drives **both** an emissive flash and a scale
pop — cheap, readable, no tween lib. Takeaway for `src/render.mjs`: give each obstacle mesh a
`flash` channel keyed off its hit event; decay it per frame and map it to emissive + a small
scale pulse. Same pattern works for goal-capture flashes and paddle-deflect pings.

## 5. Asset-free WebAudio blip SFX  → WIN / ROADMAP (SFX backlog)

Source: `src/main.js` `beep(freq, dur)`:
```
osc.type='sine'
osc.frequency.setValueAtTime(freq) ; exponentialRampToValueAtTime(freq/2, t+dur)   // downward chirp
gain.setValueAtTime(.09) ; exponentialRampToValueAtTime(.001, t+dur)               // fast decay
```
Per-event pitches: bumper `520+i*170`, launch `220`, flip `130`, lost `100`, over `80`.

A ~10-line synth that needs **zero audio files** and is **CSP-safe** (no external src) — exactly
what our `TODO.md` "SFX (thock/click)" backlog wants, and it sidesteps the
`feedback-no-proprietary-assets` memory rule entirely (nothing to license). Lands as a tiny
`src/sfx.mjs` `blip(freq, dur)` driven off the sim's event stream (`bounce`/`bumper`/`paddle`/
`stun`/`capture`/`win`). Downward frequency ramp = instant arcade "blip"; a short noise burst
(instead of sine) would give the "thock." Gate behind a user sound toggle like they do.

---

## 6. Launch lane + charge plunger + one-way kicker  → ROADMAP (new mode)

Source: `src/physics.js` `resetBall` / `launch` / the `inLane` logic in `step`:
```
resetBall: ball at x=4.12 (right chute), waiting=true, inLane=true
launch(power): vy = 19 + clamp01(power)*5                       // charge 0..1s → power
inLane && y>12.5  → inLane=false ; vx=-7.5 ; vy=7              // top-of-lane kicker into the field
inLane && y<1.1   → resetBall (lane has a floor)
center drain: no floor ; y<-0.5 → lose life
```

A complete **plunger/launch** model: a walled chute holds the ball (`inLane` flag), a charge
timer sets launch power, and a **one-way kicker** at the top injects a fixed velocity to spit the
ball into the playfield. The lane has a floor but the center drain deliberately doesn't. We flick
from stocks today, so this isn't core — but it's a tidy recipe if we ever add a **"pinball
launch" serve mode** or a plunger-style power-serve. Charge-to-power maps cleanly onto our
existing flick-charge (`flick` impulse scaling).

## 7. Anti-tunneling: they rely on 180 Hz, no sweep  → IMPROVEMENT (we're ahead)

Source: `src/main.js` `animate` accumulator (`while (accumulator >= 1/180) game.step(1/180)`)
and `src/physics.js` `step` (single Euler position update per tick, no substepping).

They brute-force tunneling with a **high 180 Hz fixed step** and small world speeds (clamp 28),
with *no* swept collision. Our `moveAndWalls` substeps displacement by speed
(`steps = ceil(speed*dt / (marbleRadius*0.5))`) so we stay tunnel-safe at *any* speed and can run
a lower tick rate — this is strictly better and already red-roomed (the 300 u/s no-tunnel test).
Takeaway: **nothing to port**; logged as confirmation our sweep is the right call. If we ever
want their simplicity for a cheap mode, the lever is tick-rate, not architecture.

## 8. Table as raw segment + circle arrays  → WIN (confirms our model)

Source: `src/physics.js` top:
```
BUMPERS = [{x,y,r}, ...]                      // circles
WALLS   = [[ax,ay,bx,by], ...]               // segments (13 of them)
```

The entire table is **data** — plain arrays of segments and circles, hand-tuned, no editor, no
lib. This is exactly our data-driven `obstacles` list (`bumper/slingshot/spinner/target/post/
rail`). Confirms the approach and the authoring note worth stealing: their comment *"leave room
above the sloped return rails for the ball diameter plus both rail radii"* — collider spacing
must budget `2·marbleRadius + both segment radii`, a real gotcha when we hand-place furniture.

## 9. `collideSegment` — approaching-only reflect  → confirms ours

Source: `src/physics.js` `collideSegment`:
```
t = clamp01( (ball-a)·(b-a) / |b-a|² )         // closest point on segment
n = ball - point ; push out by (minDist - d) along n̂
v_n = v·n̂ ; if (v_n < 0) v -= (1+restitution)·v_n·n̂   // only reflect if approaching
```

Identical in spirit to our `moveAndWalls` wall resolve and `reflectKick` (`closestOnSeg` →
push-out → reflect, guarded by `vn < 0`). The **`vn < 0` guard** (only bounce an approaching
ball, never an already-separating one) is the same jitter-avoidance we use. Pure confirmation.

## 10. Pause on blur / visibilitychange  → minor WIN (local only)

Source: `src/main.js` — `window blur` and `document visibilitychange` both call `pause()`.

Don't simulate while the tab is hidden. Valid for our **local/bot** matches; **not** for
server-authoritative online play (the server can't pause). Low priority; wire only on the client
single-player path if at all.

## 11. Absent entirely  → we're ahead / ROADMAP unaffected

No combos, no multiball, no modes, no nudge/tilt, no magnets/saucers/gates, no teams. Scoring is
just +100/bumper and a `localStorage` personal best (`src/personal-best.js`, with migration and
storage-failure fallbacks — tangential to physics, and irrelevant to our server-authoritative
scoring). Our `TODO.md` queued items (scoring overlay, combo/multiball, gate/saucer/magnet, nudge/
tilt, teams) get **no help** here — this repo is behind us on all of them.

---

## Bottom line (ranked)

1. **Pivoting-flipper geometry** (segment pivots about a base, two angles, reuse our segment
   collision) — the one genuinely new, #1-interest technique. ROADMAP → new `flipper` obstacle.
2. **Flipper impulse**: keep our aim-by-hit `paddleCollide`, not their hard velocity-set; seeded
   rng, never `Math.random`. IMPROVEMENT.
3. **Bumper per-collider score/FX cooldown** + optional hard radial pop flavor. WIN →
   `collideObstacles`.
4. **One-scalar hit-flash** (emissive + scale from a decaying value). WIN → `src/render.mjs`.
5. **Asset-free WebAudio blip SFX** (`beep(freq,dur)` downward chirp). WIN/ROADMAP → `src/sfx.mjs`.
6. **Launch-lane / charge-plunger / one-way kicker** if we add a pinball serve mode. ROADMAP.
7. Swept substepping, restitution curves, english — **we already do these better**; logged as
   confirmation, nothing to port.

No physics library in play: raw JS sim + three.js render-only, so portability is unconstrained —
the only thing stopping a port is that most of their sim is a subset of ours.

---

*Provenance: https://github.com/JensonChoi/pinball-game @ `f097d7b8af61e242fc975b70ce4bcd0a3c60d18a` (2026-10-09). Design/technique mine — no code copied into any repo; the snippets above are paraphrased pseudocode.*
