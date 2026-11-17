# Bot difficulty & modes — design + frozen build contract (2026-11-16)

Marble Arena's bot AI today is **one scalar**: `game.html` offers a "Difficulty (bots)" row
(`Chill 0.5 / Normal 0.7 / Sharp 0.9`) that becomes `botSkill`, passed to
`makeBots(sim, { skill })` (`src/client.mjs:21`). Inside `bots.mjs`, `skill` bundles aim-noise +
flick power, and a derived `react = 0.30 + skill*0.25` look-ahead window drives the goalie. That's
the whole difficulty surface.

This writeup turns that into **real modes** along two axes, and freezes the contract two parallel
agents build against.

---

## 1. Two axes (keep them separate)

The original proposal blended training modes with a difficulty ladder. They're different things:

### Axis A — Training / style modes (not difficulties)
| Mode | Behavior | Use |
|------|----------|-----|
| **Stationary** | Goalie parked at goal-center, **never moves, never attacks**. Abilities togglable. | Target practice, seeded tutorials. (This is exactly the static defender `tools/sweep.mjs` measures — predictable by design; fine for step-1 teaching, never the only practice.) |
| **Sparring** (defend-only) | Bot **defends** (works its paddle/flippers) but **never flicks**. | Practice breaking a defense. ⚠ Stalemate risk — nobody empties, so it ends only on the match timer. Practice mode, not a win condition. |

Training modes are **flags** on top of a difficulty, not rungs of the ladder.

### Axis B — Difficulty ladder (how *good* the opponent is)
Monotonic, unambiguous order (the proposal's `Easy < Normal < Medium < Hard` reads backwards —
"Medium" above "Normal" confuses players). Four rungs:

**Easy → Normal → Hard → Ace**

| Rung | Feel |
|------|------|
| **Easy** | Reacts late, aims loose, dawdles (low aggression), whiffs often, no power-shots. A forgiving opponent. |
| **Normal** | Average match. Works flippers + moves the goalie, occasional power-shots to disable your goalie. |
| **Hard** | Ungated — uses every skill/ability, power-shots often, blocks better, returns marbles faster. A real challenge, built from **better anticipation** (earlier reaction, tighter positioning, smarter targeting), not a cheat. |
| **Ace** | Hard + a small superhuman edge: a paddle-speed multiplier (`speedMul`) a human can't match. The final lever, used only because anticipation alone tops out. |

---

## 2. The knobs

Every difficulty is a **profile**: a named preset of bot knobs, exactly like `headToHead` /
`randomMatch` are config presets. Existing knobs (`skill`, `aggression`) plus new ones:

| Knob | Meaning | Existing? |
|------|---------|-----------|
| `skill` | 0..1 — aim-noise shrinks + flick power grows with it | ✔ (`bots.mjs`) |
| `aggression` | 0..1 — chance to flick when able | ✔ |
| `reactMul` | multiplies the goalie look-ahead window (`react`) — **the honest difficulty lever** (late vs early anticipation) | new |
| `wanderMul` | multiplies the goalie's idle wander (higher = sloppier hold) | new |
| `whiff` | 0..1 — chance a flick gets a large deliberate aim error (humanizing mistakes) | new |
| `abilities.powerShot` | 0..1 — per-flick chance to aim a **max-power shot at the enemy goalie** to stun it (needs speed ≥ `cfg.paddleStunSpeed`; `cfg.maxFlickPower=26 > 15`, so a full-power shot already stuns on contact) | new |
| `abilities.nudge` | 0..1 — chance to `nudge` to save an imminent own-goal drain (if `cfg.nudge` on) | new |
| `speedMul` | per-seat paddle max-speed multiplier (Ace only; 1 = no edge) | new (needs a sim seam, §5) |
| `stationary` | goalie frozen at center, no attack | new flag |
| `defendOnly` | defends but never flicks | new flag |
| `abilitiesOn` | master gate for power-shot/nudge (tutorials toggle) | new flag |

### Provisional tier table (agent tunes within these; playtest refines)
```
easy:   { skill:.35, aggression:.6,  reactMul:.6,  wanderMul:2.0, whiff:.15, abilities:{ powerShot:0,   nudge:0   }, speedMul:1 }
normal: { skill:.6,  aggression:.85, reactMul:1.0, wanderMul:1.0, whiff:.06, abilities:{ powerShot:.15, nudge:.2  }, speedMul:1 }
hard:   { skill:.82, aggression:.95, reactMul:1.3, wanderMul:.4,  whiff:.02, abilities:{ powerShot:.4,  nudge:.4  }, speedMul:1 }
ace:    { skill:.92, aggression:1.0, reactMul:1.6, wanderMul:.1,  whiff:.0,  abilities:{ powerShot:.6,  nudge:.5  }, speedMul:1.15 }
```
Training flags layer on: `stationary:{...normal, stationary:true, abilitiesOn:false}`,
`sparring:{...normal, defendOnly:true}`.

### Game-specific targeting rule (important)
Ganging one player is **pointless** here — scoring *into* a goal **fills** that seat, it can't empty
them (`bots.mjs` already notes this). So "smart targeting" is **not** "pick the weakest player"; it's
**"pick the shot most likely to SCORE"** — aim at the **most open goal mouth** (the goalie furthest
from where the shot will land). Easy aims at nearest/random; Hard+ aims at the open mouth.

---

## 3. Mixed-difficulty rosters
FFA lobbies will want different levels per seat (one Ace, two Easies). The engine **already** supports
per-seat skill via `makeBots({ skillOf })`; the new `makeBots({ difficultyOf })` generalizes it to
per-seat profiles. Nearly free — surface it.

Rubber-banding (dynamic difficulty to keep matches close) is **explicitly out of scope** for this pass
— note it as a future *option*, off by default; don't bake it into a tier.

---

## 4. FROZEN CONTRACT — the two new files (the parallel wave)

Both files are **pure, deterministic, headless-safe, guarded-self-test**. Neither imports the other
(botpolicy takes a resolved `profile` as an argument), so they build independently against this one
shape. No `Math.random` anywhere — all randomness via an injected `rng()` (mulberry32 pattern already
in `bots.mjs`).

### 4a. `engine/difficulty.mjs` — the profile table + resolver (Agent A)
```js
export const DIFFICULTY = { easy, normal, hard, ace, stationary, sparring };  // the table above

// name (string) | partial profile (object) | number (legacy 0..1 skill, maps to nearest rung) → a FULLY-NORMALIZED profile:
export function resolveDifficulty(spec) → {
  skill, aggression, reactMul, wanderMul, whiff,
  abilities: { powerShot, nudge },          // always both present, 0..1
  speedMul, stationary, defendOnly, abilitiesOn, name
}
```
- Every field always present and clamped to its range (no `undefined` reaches the bot).
- A **number** `spec` keeps the legacy `botSkill` path working: `0.5→easy, 0.7→normal, 0.9→hard`
  (nearest), so the current slider still resolves. A partial object merges over `normal`.
- An unknown name falls back to `normal` (fail-safe, never throw).
- Self-test: every named tier normalizes; number/partial/unknown inputs resolve; ranges clamped.

### 4b. `engine/botpolicy.mjs` — pure decision helpers (Agent B)
The bot's `tick`/`defend` will call these instead of its inline heuristics. Each takes explicit args
(no hidden state) so it's unit-testable in isolation.

```js
// choose which opponent goal to attack. profile.skill high → the MOST OPEN mouth (goalie furthest from
// the landing point); low → nearest/random. Returns the target seat + whether this is a power-shot.
export function pickTarget(sim, seat, rng, profile) → { goalSeat, powerShot:bool, aimPoint:{x,y} }

// should this flick be a stun power-shot (aim at the defender w/ full power)? gated by abilitiesOn &&
// rng() < profile.abilities.powerShot.
export function wantPowerShot(rng, profile) → bool

// is an own-goal drain imminent AND should the bot nudge to save it? (needs sim.cfg.nudge) gated by rate.
export function wantNudge(sim, seat, rng, profile) → bool

// inject an occasional large aim error (mistake). returns the (possibly perturbed) angle in radians.
export function applyWhiff(angleRad, rng, profile) → number

// the goalie look-ahead window for this profile: baseReact * profile.reactMul.
export function reactWindow(baseReact, profile) → number
```

**Live input shapes (copy, don't guess):**
- `sim.arena.seats[i]` → `{ index, edge:{ goal:{ outward:{x,y}, dir:{x,y}, center:{x,y} } }, goalCenter:{x,y}, inward:{x,y} }`
- `sim.marbles[k]` → `{ id, owner, x, y, vx, vy, state, settled }` (state: 0 in-stock, 1 live, 2 captured)
- `sim.cfg` → has `paddle, flippers, nudge, paddleStunSpeed(15), maxFlickPower(26), marbleRadius(0.42)`
- `sim.paddleState(seat)` → `{ pos, vel, norm }` (goalie tangential position; use to find the OPEN side)
- for flippers there is no paddle pos — "open mouth" for a flipper seat = the center drain gap.

**Invariants (both files):** deterministic (injected rng), CSP-safe, fail-open (return a safe default if
sim globals are missing — never throw into the host), off-by-default-compatible (a `normal` profile must
reproduce today's feel closely enough that the existing suites stay green).

---

## 5. Single-owner wiring seams (NOT the agents — done serially after the wave lands)

1. **`engine/bots.mjs`** — `makeBot(seat, opts)` accepts `opts.profile` (resolved) or `opts.difficulty`
   (name → resolve); `defend()`/`tick()` call the botpolicy helpers; `makeBots` accepts
   `difficulty` + `difficultyOf(seat)` + `stationary`/`defendOnly`. `stationary` → skip paddle steering
   (hold center) and skip flick; `defendOnly` → skip flick only.
2. **`engine/sim.mjs`** — the **per-seat paddle-speed seam** for Ace. Add an optional
   `paddleSpeedScale` per seat (default 1 → **byte-identical** when unused) + `setPaddleSpeedScale(seat, mul)`;
   the clamp at `sim.mjs:407` multiplies `cfg.paddleMaxSpeed` by the seat's scale. This is the one engine
   change; it must preserve the byte-identical base (default 1, no behavior change off-Ace).
3. **`src/client.mjs`** — thread `o.difficulty` (+ `o.difficultyOf`, training flags) into `makeBots`.
4. **`game.html`** — replace the 3-way skill row with the ladder (Easy/Normal/Hard/Ace) + a training
   toggle; keep a "Custom" path mapping the old slider value through `resolveDifficulty(number)`.

---

## 6. Gates (the build isn't done until these pass)
- **Prove the code:** `node engine/difficulty.mjs` + `node engine/botpolicy.mjs` self-tests green.
- **Prove the wire:** a real `makeBots({difficulty:'hard'})` match runs to a winner, the goalie actually
  repositions, a power-shot actually stuns, Ace's `speedMul` actually raises the clamp — verified in a
  live bot match (`tools/sweep.mjs botdef`-style), not just a unit test.
- **Determinism:** same seed + same difficulty → same winner + frame count.
- **Byte-identical base:** `node tests/run.mjs` all 18 suites green; the sim's default paddle path
  unchanged (speedScale defaults to 1).
- **No fan-out agent touches a shared file;** all wiring is single-owner.
