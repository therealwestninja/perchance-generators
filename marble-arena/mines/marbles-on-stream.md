# Mine — Marbles on Stream (Unreal) → marble-arena rail system

**Source:** `D:\Steam\steamapps\common\Marbles on Stream` (Bloop/Pixel Bar, **Unreal Engine ~4.27**, pak v12). **DESIGN-ONLY**
(reconstruct the model; no assets/code copied). Shallow→deep mine via an agent.

## Extractability
One 7.25 GB `MarblesOnStream-Windows.pak`. Index is **NOT AES-encrypted** (flag `00`, zero GUID), but the blocks are
**Oodle-compressed** and no Oodle/FModel/CUE4Parse tooling is on this box (`ue_unpak.py` extracts PATHS, not Oodle data). So:
numeric DataTable values are sealed, but the **manifest (69,484 plaintext asset paths) gives the full design taxonomy** — which is
the lift. (If we ever want the numbers: FModel + an `oo2core` DLL.)

## Two authoring models (both confirmed in the asset tree) — adopt BOTH
1. **Modular snap-piece chain** (Race / CustomMapBuilder / ProceduralPathway): a track = **Start piece → N Middle pieces → Finish
   piece**, each slot backed by its own DataAsset DB (`Starting/Middle/FinishMapPieceDatabase` + `Premium_*`). Pieces mate at
   **typed snap-sphere nodes** (`SnapRoot_BP`, `SnapSphere_BP`, `SM_SnapBall`) driven by a translate/rotate **gizmo**. Marbles run
   **free rigid-body physics on authored mesh pieces** (gravity-driven), NOT spline-constrained. → maps onto our `snapnodes.mjs`.
2. **Spline road** (Laps / NASCAR): a **center spline + extruded road + guardrails** (`BP_SplineActor`, `MI_LapsTrack`,
   `MT_GuardRail_Pole`); marbles run free physics bounded by rails. → our `rails.mjs` path primitive IS this centerline.

FX attach as **Niagara per-MARBLE** (`niagara_marble_fx`, `NS_Boost`, trails) — on the marble, not the track (we already do trails).

## Surface-class model (the sealed numbers, inferred from `MOS\Physx\` names) — the #3 win
Bounciness/friction are authored as a **small set of named discrete TIERS**, not per-object floats:
- Restitution tiers `MegaBounce50/80/95/100` ≈ **0.50 / 0.80 / 0.95 / 1.00**.
- Four surface classes `PM_Track_Normal / Bouncy / Slippery / Absorbant`; endpoints `UltraBouncy`, `Slick`, `Rough`.
- Special: `TiltedBouncepad`, finish = high-friction "catch" material (stops the marble).
→ **Put a `surfaceClass` enum on each rail segment** (drives physics + material); don't scatter restitution floats.

## Track-element taxonomy (ranked) — the rail-studio / rail-type targets, with rotate-45 fits
1. **Straight / Turn / Half-turn / S / U-curve** (`PA_TrackStraight`, `…Turn`, `WiggleWaggle`, `MapPiece_S/U-Curve`) → base path
   segments `{length, curvature, bank}`; the half-turn (45° arc) is the fine granularity unit.
2. **FUNNEL = capture cone + metered `_End` drop** (`Funnel_Box/Cone/Cup`, `BigFunnel_ConsistentDrop`, `FunnelFast_Spiral`). → **this
   IS our feed-lane done right**: a capture zone that converges to a point and **releases at a controlled rate** into the next rail.
3. **SPLIT 1→N, condition-chosen** (`MapPiece_Split`, `BP_QuadSplit` 1→4, `TridentSplitLong` 1→3 fork [the "trident" is a FORK, not a
   launcher], `SplitCorkScrew`) → one entry rail → 2/3/4 exits chosen by lane / random / load-balance.
4. **BOOST zone** (`BP_MarbleBooster`, `MovingBoost`, `GravBoostRing`, chevron decals `MI_BoostArrows`) → a rail segment with a
   `speedGain` trigger + arrow cue.
5. **LAUNCHER / JUMP / RAMP / BREAK-gap** (`MarbleUpLauncher`, `CannonJump`, `LongJump`, `NascarBuilder_Ramp`, `MapPiece_Gap`,
   `StickFinish`) → launcher = rail that releases with up+forward velocity; **break = a rail with a GAP the marble flies to a landing
   rail**. (We already prototyped funnel/launcher/break in `railstudio.html`.)
6. **LOOP (needs boost)** (`MapPiece_Loop360`, `SingleLoopBoost`) → closed vertical arc asserting a min-entry-speed, pre-gated by a boost.
7. **TUBE / half-pipe / pipe** (`StartingTubes`, `HalfPipe`, `GlowTunnel`) → a fully-enclosing capsule rail vs our open channel.
8. **Vertical fall / drain / GRAVITY zone** (`VerticalFall`, `SinkDrain`, `GravityTunnel`, `LowGravZone`, `VerticalGravLift`) → a break
   into a capture, or a rail segment that overrides the local gravity vector (grav-lift = negative-g rail).
9. **Bumper / churner / grinder / plinko ROOM** (`TheChurner`, `MeatGrinder`, `DiamondPlinko`, `SplitBumperRooms`) → a widened rail
   "room" seeded with our existing pinball furniture at the MegaBounce restitution tiers — the reshuffle stage between lanes.
10. **FINISH catch / bucket / stick** (`FinishLineBucket`, `SplitFinishBucket`, `Bullseye_StickFinish`) → a terminal rail dropping into
    ranked capture buckets (moving bucket = bucket on its own path).

## Top 5 wins to build first
1. **Start→Middle→Finish piece-slot model + typed snap nodes + gizmo** — the backbone of the rail studio; maps onto `snapnodes.mjs`.
2. **Funnel = shape + metered `_End`** — our **feed-lane**, highest leverage: capture cone releasing at a controlled rate.
3. **`surfaceClass` enum** (Normal/Bouncy/Slippery/Absorbant × MegaBounce 0.5/0.8/0.95/1.0) per segment.
4. **Split primitive (1→2/3/4)** with the trident (1→3 fork) as the signature variant.
5. **Boost-zone + chevron cue + Loop360 min-speed pairing** — the launcher/break/boost/loop subsystem in one.
