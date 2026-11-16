# Genre study: the "deflect balls into opponents' goals" family → modes & options for Marble Arena

The hexagon/bouncing-ball goalie game is a **common party-game minigame**. Beyond Pummel Party's Pong
([pummel-party-pong.md](pummel-party-pong.md)), the lineage and its cousins give us a menu of modes, scoring variants, and
defense styles to offer. Sourced below; treat the specifics as design signal, not exact numbers to copy.

## The ancestors (what each does differently)

**Crash Bash — "Ballistix"** (the canonical ancestor). Each player has **points**; a ball through **your** goal **costs you
points**; run out → **eliminated**; **last player standing wins**. Defense is an **active KICK** (a deflect pulse that depletes
and **recovers on a cooldown**), and it's **character-asymmetric** (Tiny kicks twice + recovers faster). Variants add **ice**
(slippery) and **intermittent goal shields** (Beach Ball on Ice / Crashball). → _elimination + points + active-kick + surface
variants + character asymmetry._ [Ballistix guide](https://www.ludo.guide/guide/crash-bash/ballistix),
[Crash Bash (Wikipedia)](https://en.wikipedia.org/wiki/Crash_Bash)

**Mario Party — "Speed Hockey"** (MP2): **2-vs-2**, each team **blocks a shell** from its goal while knocking it into the
opponents', **goalie movement limited to one axis** (up/down) — i.e. our paddle, in a team frame. Related MP ball/arena games:
**Bumper Balls** (sumo ring-out), **Bounce 'n' Trounce**, **Bumper Brawl** (arena bumpers). → _2v2 team goalie + bumper
arenas._ [Speed Hockey](https://www.mariowiki.com/Speed_Hockey), [MP minigames](https://www.mariowiki.com/List_of_Mario_Party_minigames)

**Pummel Party — "Pong"** (our primary mine): 4/8-player polygonal, paddle-per-edge, **last-hitter scoring**, empty goals walled.

**Penguin Wars (Penguin-Kun Wars, 1985)** — the closest to OUR core loop: two players, a table split by a line, each throws
balls to the other's side; **first to clear all balls from your side wins** (conservation-clearing, exactly our "first to zero").
Described as "Dodge Ball + Pong + Billiards". Its combat layer (per the owner's description): **hitting the opponent with a ball
stuns/knocks them out for a duration** (they can't act), and the throw is a **charge-up** you can **cancel to juke** (fake the
throw to bait a dodge/block). → _stun-on-hit + charge/cancel throw, on a clear-your-side base that is already ours._
[Penguin Wars (Wikipedia)](https://en.wikipedia.org/wiki/Penguin_Wars), [StrategyWiki](https://strategywiki.org/wiki/Penguin-Kun_Wars)
_(The clear-your-side premise is confirmed by these sources; the stun + charge/cancel specifics are per the owner's description of the game.)_

**BUILT (opt-in):** stun-on-hit (`cfg.paddleStun` — a marble ≥ `paddleStunSpeed` that strikes a goalie **knocks it out**: frozen +
can't deflect for `paddleStunMs`, so your follow-up shots get through) and a **charge/cancel** flick (hold before release to add
power beyond `maxFlickPower` for a stun-capable attack; release at/near the marble = **cancel/juke**, the aim arc having already
telegraphed the fake). The clear-your-side win is our default already.

## Where Marble Arena sits + the modes to offer

Our identity is **conservation + "first to own zero" + flick-to-shed + a goalie paddle**. The genre offers alternative
**win conditions**, **defense styles**, and **field rules** we can expose as modes (most map cleanly onto machinery we already
have: capture events, per-seat paddles, `seatGroups`, `closedSeats`, tunables).

### Win-condition modes (pick per match)
1. **Conserve-to-zero** (ours, default) — own 0 marbles → win.
2. **Elimination / points** (Ballistix) — each seat has `life` points; a capture **into** your goal costs 1; at 0 you're
   **eliminated** (your goal auto-**closes** via the existing `closedSeats` path, your marbles redistribute or vanish); last
   seat/group standing wins. Reuses the capture event + closed-seat machinery; add a per-seat `life` counter + an "eliminate"
   transition. More aggressive, no "hot-potato" stalls.
3. **Timed high score** (ours via timer) — fewest captured-against when time expires (already the timer fallback).

### Defense modes
- **Paddle** (ours) — continuous positional goalie.
- **Active kick** (Ballistix) — instead of (or beside) the paddle, a **cooldown deflect pulse** at your goal: tap to shove all
  marbles near your mouth outward (radial impulse). Pairs with `flickCooldownMs`-style gating. Good for a simpler one-button
  control than dragging a paddle.
- **Shield** (Ballistix variant) — a **temporary** full-goal cover you earn/trigger (seconds of invulnerability), vs the
  paddle's partial-but-permanent cover. Implement as a timed `closedSeats` toggle.

### Team modes (`seatGroups` already supports this)
- **2v2 Speed Hockey** — two seats per team, win by combined count/life. We proved win-by-group + the 2-player two-goal control;
  a team is the same shape with one human per seat instead of one human per two seats.

### Field / surface variants (mostly tunable today)
- **Ice** — low `k_friction` + a touch more `k_dome`: marbles slide, rallies run long. One config preset.
- **Escalation** — `rallyAccel` on (built): balls speed up over a rally.
- **Crowd scaling** (Pong) — raise ball/flick power + bot cadence with player count.

## Pinball furniture (SPEC §2 "design for it, ship later") — the data-driven collider layer
The SPEC calls for a **data-driven collider list** so bumpers/targets/spinners/rails/hazards drop in as new types. Shape:
```
cfg.obstacles = [
  { type:"bumper",  x, y, r, kick }        // circular; reflect + extra outward impulse (restitution kick)
  { type:"hazard",  x, y, r, effect }      // e.g. "capture"/"destroy"/"scatter" when a marble enters
  { type:"spinner", x, y, r, spin }        // imparts tangential velocity (english)
  { type:"wall",    a:{x,y}, b:{x,y}, restitution }  // extra interior wall / rail segment
]
```
The sim already substeps collisions and treats walls as segments, so each obstacle type is a small addition to the
substep loop (no restructuring). **Started this pass:** a `bumper` collider (circle, reflect + kick) — opt-in `cfg.obstacles`,
headless-tested — so the furniture layer exists and the rest (hazard/spinner/rail) are the same pattern. Centre bumpers also
double as a reason the central dome isn't the only thing moving marbles outward.

## Suggested build order (next)
1. Pinball furniture: finish hazard + spinner + interior rail on the `cfg.obstacles` contract (bumper is in).
2. Elimination/points mode (reuses capture + closed-seat); then the active-kick defense (simpler one-button control).
3. Ice/surface presets + crowd-scaling tuning.
4. 2v2 team mode UI (engine already supports `seatGroups`).
5. A "truer Pong" preset (center-spawn extra balls over time, last-hitter scoring) as an alternate game type.

_Sources are design references; mechanics are reconstructed from guides/wikis, not copied assets._
