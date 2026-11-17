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
1. **Charge-to-stun threshold** — stun requires a charged shot (do now). Makes the power-shot a real, earned ability + the
   charge/juke meaningful for humans. *Small; config + bot charged power.*
2. **Bot personalities** (Mouse/Bunny/baseline + the charge **wind-up / fake-out** state bots currently lack). *Medium; a
   personality layer in `bots.mjs` + a charge-hold state. The biggest "feel" win.*
3. **Keep-down combo** — repeated hits on a stunned goalie **extend** the stun (stack `paddleStunMs`), so an alpha strike pays
   off (ties to Mouse). *Small; a sim tweak to the stun timer on re-hit.*
4. **Moving mid-table deflector** — a time-triggered obstacle that slides and deflects (our first *dynamic* furniture; a new
   `obstacles` subtype with a motion function). *Medium; new collider behavior.*
5. **Character asymmetry / selectable characters** — per-seat stats (move-speed = `paddleSpeedScale`; roll-speed = a flick
   power scale; stun-recovery = per-seat `paddleStunMs`). Turns tiers+personalities into pickable **characters**. *Medium;
   per-seat stat seams (we already have `paddleSpeedScale`).*

## Sourcing
Core mechanics: [Penguin Wars (Wikipedia)](https://en.wikipedia.org/wiki/Penguin_Wars),
[StrategyWiki](https://strategywiki.org/wiki/Penguin-Kun_Wars),
[TimeExtension](https://www.timeextension.com/games/switch-eshop/arcade_archives_penguin-kun_wars).
Per-character AI (Mouse/Bunny) is the owner's recollection of play + genre archetypes — design inspiration, no assets copied.
