# Deep mine: Penguin-Kun Wars (UPL, 1985) → Marble Arena mechanics & bot AI

The closest arcade ancestor to our core loop. A deeper pass than the genre overview
([ball-arena-genre.md](ball-arena-genre.md)) — on the mechanics worth stealing and the **bot personalities**.
Design-only: mechanics reconstructed from Wikipedia + guides; per-character AI from the owner's play + archetypes.

## Confirmed mechanics (Wikipedia / TimeExtension)
- **Table + balls:** two animals at opposite sides of a square table split by a line; **10 balls, 5 per side** to start.
- **Win/lose = clear YOUR side:** "as soon as all ten balls are on one player's side, that player **loses**." You win by
  shoving your balls across — **exactly our "first to own zero"**. (We already have this.)
- **Timer:** 60s; if it expires, **fewest balls on your side wins** (we have this as the timer fallback).
- **STUN on hit + KEEP-DOWN:** hitting the opponent with a ball **knocks them out for a set time**; keep hitting them with
  more balls to **keep them knocked down** → you roll balls across freely while they can't block. (We have `paddleStun`; we do
  NOT yet have keep-down stacking.)
- **Moving mid-table obstacle:** a "jellybean" appears in the **middle after 30s** and slides left/right; in later levels it
  **deflects balls diagonally / bounces them back**. A *dynamic, time-triggered* deflector (our furniture is all static).
- **Character asymmetry (stat trade-offs):** e.g. the **rat** moves side-to-side fastest but **rolls balls very slowly**; the
  **cow** walks slowly but **recovers from stun faster**. Characters trade move-speed ↔ roll-speed ↔ stun-recovery.
- Roster: penguin (player), bear, panda, koala, beaver (arcade); + cow, rabbit, bat, rat (Game Boy, player-selectable).

## What we already have vs the gap
- Clear-to-zero win ✓ · 60s-timer fallback ✓ · `paddleStun` stun-on-hit ✓ · **charge-up throw** ✓ (human: `src/input.mjs`
  holds to add power beyond `maxFlickPower`, release-at-the-marble = cancel/juke).
- **THE GAP (fixing now):** `paddleStunSpeed` (15) sits BELOW `maxFlickPower` (26), so *any* hard shot stuns — the stun is
  incidental, not an earned "charge". In Penguin Wars the stun is a committed, telegraphed charge. Fix: raise the threshold
  ABOVE the normal cap so **only a charged shot** (`maxFlickPower + chargeBonusPower` = 38) can stun; bots must actually charge.

## Bot personalities (the behavioral AI layer — owner's play + archetypes)
Penguin Wars opponents share base rules but each has a *strategy*. These layer ON TOP of the difficulty tiers (a tier sets
competence — aim/react/speed; a personality sets the PLAN). Proposed archetypes:

- **Mouse (hoarder → alpha strike):** waits, pulling/holding balls onto its own side until it has **most of them**; then
  **slow-rolls** every ball into a cluster and fires a **charged stun shot**; while the opponent is knocked down, **dumps the
  whole hoard across** before they recover. High-variance, punishes a passive human. (Counter: don't let it accumulate.)
- **Bunny (opportunist feint):** **charges a stun shot only when a hit is likely** (opponent in line, close enough to connect);
  otherwise **fakes the charge** (telegraph the wind-up, then cancel) to bait a block, and **rolls normally**. Tempo/mind-game.
- **Baseline (steady):** the current behavior — attack on cadence, defend by intercept. The default personality.
- Further archetypes the stat-asymmetry suggests: **Rat (blitz):** fast defender, weak/slow attacker — a wall that rarely
  scores (stalls you out toward the timer). **Cow (tank):** slow but **shrugs off stuns fast** — charging it barely pays.
  **Bear (bruiser):** favors charged power shots, low finesse.

Personality knobs (a `personality` object beside the difficulty `profile`): `hoard` (0..1, pull/hold vs shed), `chargeBias`
(how often it goes for a charged stun), `feint` (0..1, fake-charge rate), `patience` (wait-for-setup vs attack-now),
`comboFocus` (pile-on a stunned opponent). Deterministic, opt-in, gated so it never breaks the ladder.

## Back-port menu — ranked (design signal, not copied assets)
1. ✅ **BUILT — Charge-to-stun threshold** (`2ebe6c0`): `paddleStunSpeed` raised above `maxFlickPower` so only a CHARGED shot stuns.
2. ✅ **BUILT — Bot personalities** (`dad109c`): a per-bot **governor** (`engine/botgovernor.mjs`, rotate-45 of the Home app's
   wave director) switches strategy (baseline/hoard/alphaStrike/defend/dump) on the fly; hidden **characters** (mouse/bunny/bear/
   rat/cow) are bounded weight-vectors over it. Charge **wind-up + feint** (`15777bc`): a governed bot telegraphs a charge then
   releases a charged stun shot OR feints (cancels into a fast roll).
2b. ✅ **BUILT — Charge TELEGRAPH + defender READ** (the bot-vs-bot mind-game): the attacker PUBLISHES its wind-up to the sim
   (`sim.setCharge`/`chargeAt`/`charges()`, NOT in `snapshot()` → byte-identical hash untouched) committing a public **LANE**; the
   stun-vs-feint bit is HIDDEN. A defender reads the tell (prob ∝ skill) → **EVADE** a real stun-charge (vacate the lane, concede 1
   but stay up) or **ANCHOR** a feint (cover the lane, block the roll). Both real + feint now aim at the same committed lane at the
   SAME fast speed (feint just lacks the charge bonus → can't stun but still converts into a vacated lane). This makes the FEINT a
   real counter: the shakedown went from bear's pure-charge dominance (capDiff 1.00) to a rock-paper-scissors matrix where the
   feinter (bunny) **beats the pure charger (bear) 83%** and no single strategy runs away. STILL TODO: a VISUAL render tell (the
   `charging`/`charges()` signals are exposed; the human-facing wind-up glow isn't drawn yet).
3. ✅ **BUILT — Keep-down combo** (`8d245bf`): re-hitting a downed goalie extends the stun, with DIMINISHING RETURNS (anti-lock)
   and a MOVABLE-while-stunned counterplay.
4. ✅ **BUILT — Moving mid-table deflector** (`32d39ad`): any obstacle can carry a `move` spec (appear-after + slide); wireable.
5. ◐ **PARTIAL — Character asymmetry / selectable characters** (`dad109c`): characters carry a `speedMul` (move-speed) stat
   override + governor weights, assigned HIDDEN from the player. STILL TODO: roll-speed (a flick-power scale) + stun-recovery
   (per-seat `paddleStunMs` seam), and — if ever wanted — a *visible* character picker (the owner wants these HIDDEN for now).

## Additional lifts surfaced (Rook Home / DLC app research — ranked, for later)
- ✅ **BUILT — target-hysteresis** (`steering.senseTarget`) → `pickTarget` incumbent-stick (concentrate pressure, no head-snap).
- **makeReactivePacer** (`director.mjs`) as a GLOBAL match-pacer that rubber-bands all bots to keep a blowout close.
- **loopgovernor** watchdog → force a strategy switch when a bot repeats the same (target,power) with no capture (break a standstill).
- **throwGovernor** Schmitt latch → a cleaner two-threshold enter/exit for alphaStrike.
- **rosterForBudget** (`gamecatalog.mjs`) → assemble a mixed bot roster sized to a target challenge budget.

## Sourcing
Core mechanics: [Penguin Wars (Wikipedia)](https://en.wikipedia.org/wiki/Penguin_Wars),
[StrategyWiki](https://strategywiki.org/wiki/Penguin-Kun_Wars),
[TimeExtension](https://www.timeextension.com/games/switch-eshop/arcade_archives_penguin-kun_wars).
Per-character AI (Mouse/Bunny) is the owner's recollection of play + genre archetypes — design inspiration, no assets copied.
