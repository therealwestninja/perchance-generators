# Mine: real pinball (Stern Pinball Arcade + The Pinball Arcade) → the playfield-element vocabulary

Source: the user's installs `D:\Steam\steamapps\common\Stern Pinball Arcade\` and `…\PinballArcade\` — both the FarSight engine
(native C++, so mined by **string tables** in the exe + per-table `Stern*.dll`, the `ConstructionSet.rez` editor data, and
`Dev/*.txt`, not decompiled). This is the canonical furniture + scoring taxonomy for Marble Arena's `cfg.obstacles` layer
(bumper already shipped — see [ball-arena-genre.md](ball-arena-genre.md) and the SPEC §2 data-driven collider note).

## Playfield elements (verified vocabulary + behavior)

| Element | Seen as | Behavior |
|---|---|---|
| **Pop bumper** | `popbumper`, `popbumper_ring`, `popbumper_flange`, `pop_bumpers`, `Bumper` | Circular; ball **reflects + gets a radial KICK** (the "pop"). Lights/scores per hit. _(shipped)_ |
| **Slingshot** | `left/right/upperleft/upperright_slingshot`, `slingshot_extended` | Angled **wall segment** that **fires the ball away along its face normal** when hit (the "_extended" = the active kick frame). Strong directional pop beside the flippers. |
| **Spinner** | `spinnerA/B`, `SpinnerBase`, `Spinner(s)` | A gate the ball **passes through**, **spinning** it — scores per rotation; imparts a little speed/"english". Non-blocking. |
| **Drop / standup target** | `white/red_target`, `targets`, `Target`, `DropTarget` | A small hittable face: **reflects + scores**; a **drop** target **disappears** when hit (and resets as a bank). |
| **Rollover lane** | `Rollover(s)`, `RolloverL`, `Lane`, `multiball_lane`, `plungerlane` | A **pass-over trigger** in a lane: no collision, **lights/scores** when the ball rolls over (complete a lane set → award). |
| **Kicker / kickout / popper** | `Kicker`, `Kickout`, `UpKicker`, `Popper` | **Captures** the ball then **ejects** it in a set direction after a beat (saucer eject, auto-plunger). |
| **Saucer / scoop** | `Saucer`, `rdFloorScoopA/B/C`, `Scoop` | A **hole** that catches + holds the ball (starts a mode / collects an award), then **kicks it out**. |
| **Post / peg** | `metal_posts`, `orange_posts`, `VisibleMetal_PostsOcto`, `Post` | A small **round peg**: passive **elastic bounce**, no kick. Shapes the lanes. |
| **Rubber** | `stFloorRubbers`, `rdFloorRubbers`, `Rubber` | **Bouncy band/wall** segments (higher restitution interior walls / rails). |
| **One-way gate** | `onewaygateA/B_front/back`, `Gate`, `ControlGate` | **Passes one direction, blocks the other** (orbit entry/exit, return lanes). |
| **Magnet** | `Magnet`, `CenterMagnet`, `AVMagnet` | **Attracts/holds/throws** the ball (grab + release). |
| **Captive ball** | `Captive` | A ball **trapped in a lane** that the live ball knocks to score. |
| **Flipper** | `left/right_flipper(_front/back)`, `UpperFlipperRight`, `Flippers` | Player-controlled bats. (Our analogue is the goalie paddle.) |
| **Plunger** | `plungerlane`, `CPBPlungerExit`, `initial_Velocity_X/Y/Z_Min/Max` | Ball launch with a min/max velocity range. |

## Controls (verified)
Left/Right **flipper** buttons (+ **upper** flippers), **plunger** (launch), **nudge** (bump the table to steer the ball),
**tilt** (over-nudge → penalty / lose the ball). `container_Bounce` + per-element restitution set the feel.

## Scoring structures (verified, by frequency in the engine strings)
**Bonus** (×416), **Jackpot** (×255, + **Super Jackpot**), **Mode** (×91, timed/stacked playfield modes), **Multiball** (×72) with
**Lock** (×25, lock N balls to start it), **Combo** (×60, chained shots), **Multiplier** (×19, playfield/bonus ×), **Award**
(×42), **Kickback** (×28, save a drained ball once), **Replay / Extra Ball** (free ball), **Skill Shot** (a rewarded launch).
The loop: _lock balls → start multiball → hit lit shots for jackpots → stack modes → bank bonus × multiplier._

## Lighting model (`Dev/LightSets.txt`)
Each object **class** (Def_Ball, Def_Floor, …) has its own light set: ambient RGBA + **3 directional lights** (dir+color) +
specular (color + shininess). A clean per-class lighting scheme we can mirror (marbles vs floor vs furniture get distinct sets).

## Mapping onto Marble Arena (`cfg.obstacles`)
The sim already substeps collisions and treats walls as segments + bumpers as circles, so each element is a small addition to one
loop. Contract extended this pass:
```
{ type:"bumper",   x, y, r, kick }                     // reflect + radial kick            (shipped earlier)
{ type:"post",     x, y, r }                           // passive elastic bounce (kick 0)  (BUILT)
{ type:"spinner",  x, y, r, boost }                    // pass-through: +speed/english + score event (BUILT)
{ type:"target",   x, y, r, drop? }                    // reflect + score; drop → one-shot, disappears (BUILT)
{ type:"slingshot",a:{x,y}, b:{x,y}, kick }            // wall segment: reflect + kick along its face normal (BUILT)
{ type:"gate",     a, b, dir }                         // one-way: pass along dir, block the other          (next)
{ type:"saucer",   x, y, r, ejectDir, holdMs }         // capture + eject (stateful)                        (next)
{ type:"magnet",   x, y, r, grab }                     // attract/hold/throw                                (next)
```

### Scoring overlay (the real depth — queued, maps onto our events)
Our capture/paddle/bumper/spinner/target events can drive a **points + combo + multiball** overlay without touching physics:
combo = chained target/spinner hits within a window; multiball = spawn extra marbles after N locks; jackpot = a lit shot worth
more; bonus × multiplier banked at end-of-ball. This is the Ballistix "points" mode ([ball-arena-genre.md](ball-arena-genre.md))
grown into full pinball scoring — a presentation/rules layer on the existing event bus.

### Build order (next)
1. Finish the furniture: one-way `gate`, `saucer` (capture+eject), `magnet` (same `cfg.obstacles` loop).
2. The scoring overlay: points + combo + jackpot + multiball-on-lock, driven by the event bus (opt-in game mode).
3. Nudge control (a small whole-field velocity bump with a tilt penalty) + a plunger/launch variant.

_FarSight is native; this is a string-table + editor-data study for design only — no assets copied or shipped._
