# Mine: pinball element GEOMETRY — size, shape, orientation (for authentic furniture meshes)

Source: The Pinball Arcade (FarSight) `Resource/Tables/T*_Enums.csv` — the per-table resource indexes. They expose each table's
**MODELS, REF_MODELS, COLLISION, PLACEMENT** sections as name→id lists (read from `TAttackFromMars_Enums.csv`, a Williams WPC
table with the full classic furniture set). The CSVs give the **shape + part composition + collision primitive** of every
element exactly; the **numeric transforms (position/rotation/scale) are packed in the binary `.rez`** (proprietary, ~180 MB/table
— not parsed here). So sizes below are anchored to the **public Williams/WPC physical spec, expressed in BALL DIAMETERS (BD)** so
they transfer to any scale — our ball is the marble, BD = `2·marbleRadius`.

## Part composition + collision (verified from the CSV MODELS/COLLISION sections)
Each element is several render parts over one simple collider:

| Element | Render parts (CSV) | Collider (CSV) | Shape |
|---|---|---|---|
| **Pop bumper** | `Bumper` (cap), `Pop_Bumpers` (body/skirt), `PopBumperBody` | circle | mushroom **cap** over a tapered **skirt**, on a round base |
| **Slingshot** | `Slingshot_Left/Right`, `Slingshot_Plastics`, `slingshotcover` | one angled segment (`Slingshot_Left/Right`) | a **triangular kicker**: a flat angled **face** that snaps out |
| **Standup target** | `Target`, `Target_Red`, `Target_Bracket` | flat face | a thin **upright plate** on a bracket, tilted ~10–15° back |
| **Drop target** | `Drop_Target` | flat face (removed when down) | same plate that **drops flush** into the playfield when hit |
| **Posts** | `Metal_Posts`, `Plastic_Posts`, `Red_Plastic_Posts`, `Rubber_Posts` | small circle | slim **vertical cylinder** (metal/plastic) or rubber-sleeved |
| **Spinner** | `*_Spinner` (blade) + `SpinnerBase` | lane gap | a flat **blade across a lane**, spins about a **HORIZONTAL axis** — the ball passes under/through and flips it |
| **Gate (one-way)** | `Gate`, `onewaygate*_front/back` | one-way segment | a thin **wire flap** that swings up one direction only |
| **Flipper** | `Flipper_Left`, `Flipper_Plastics` | `Flipper_*_Back` + `*_Front` (two segments) | a **tapered bat** (wide at pivot → narrow tip), rotates in the playfield plane |
| **Rubber** | `Rubber_A…F` | segment | **band** stretched between posts (bouncy wall) |
| **Ramp** | `Ramp_Left/Right/Back`, `Ramp_Wire`, `large/small_ramp` | swept surface | a raised **lane/habitrail** |
| **Diverter** | `Diverter` | moving segment | a **flap** that redirects the ball between paths |

## Sizes in BALL DIAMETERS (Williams/WPC spec; ball = 1-1/16″ ≈ 27 mm = 1.0 BD)
- **Pop bumper**: cap **≈ 2.4 BD** dia, skirt/base **≈ 2.9 BD**, height **≈ 1.2 BD**; active collision radius ≈ **1.3 BD**.
- **Slingshot**: kicker face **≈ 2.8–3.7 BD** long, face angled **~45–60°** to the ball path, low (~0.7 BD tall).
- **Post**: **≈ 0.4 BD** dia (metal/plastic ~3⁄8–1⁄2″), **~1.0 BD** tall; rubber post similar + a sleeve.
- **Standup / drop target**: face **≈ 0.7 BD** wide × **≈ 0.95 BD** tall, thin (~0.1 BD), **tilted ~12° back**; a target BANK sits in a row ~0.9 BD apart.
- **Spinner**: blade **≈ 1.2–1.4 BD** wide across a lane **~1.5 BD** wide; axis **horizontal**, blade hangs down at rest.
- **Gate**: flap **≈ 1.0 BD** wide, swings up one way.
- **Flipper**: bat **≈ 2.8 BD** long, **tapered** ~0.9 BD (pivot) → ~0.4 BD (tip); sweeps **~45–70°**.
- **Playfield**: **20.25″ × 42″ ≈ 19 BD × 39.4 BD**, aspect **≈ 1 : 2.07** — a tall table (our head-to-head lozenge ≈ 1 : 1.8, close).

## Orientation facts (what we were getting wrong)
- **Spinner** rotates about a **HORIZONTAL axis across the lane** (a turnstile the ball shoves through), NOT a flat disc spinning
  about vertical. ← our mesh was a flat spinning disc; fix to an upright blade on a horizontal axle.
- **Targets** stand **upright facing the incoming ball**, slightly tilted back — not a flat box. Drop targets sink straight down.
- **Bumpers** are **mushroom caps** (cap wider than the base skirt), vertical.
- **Posts** are **slim vertical cylinders** (~0.4 BD), much thinner than a bumper.
- **Slingshots** are **low angled faces** beside the flippers, not tall bars.

## Applied to Marble Arena (render, BD = 2·marbleRadius)
Updated the furniture meshes to these proportions + orientations (sizes keyed off `marbleRadius`, overridable by each obstacle's
`r`): bumper = mushroom cap (~1.3 BD collision, cap ~2.4 BD), post = slim cylinder (~0.4 BD), standup/drop **target = upright
tilted plate**, **spinner = upright blade on a horizontal axle** (spins about the lane axis), slingshot = low angled face. The
collision math is unchanged (circle/segment) — only the visuals + default sizes now match real parts. Exact per-table transforms
remain in the binary `.rez` if we ever need a specific table's layout.

_Design study from the shipped resource indexes + public Williams dimensions — no assets copied or shipped._
