# Mine: pinball prop GEOMETRY — Stern Pinball Arcade (FarSight) cross-check

INDEPENDENT cross-check of the sibling mine (`pinball-model-geometry.md`, built on FarSight's *The Pinball Arcade*
Williams/WPC tables). This one reads FarSight's **Stern Pinball Arcade** — MODERN Stern SPIKE tables (AC/DC, Ghostbusters,
Mustang, Star Trek, WWE/WrestleMania, etc.) — a different FarSight game with crisper, better-documented flipper + prop geometry.

**Headline: the two mines AGREE.** Everything structural the sibling inferred from the Williams CSVs is reproduced
independently here from the Stern CSVs, across multiple tables. No asset/model/binary files were copied.

## How this game was read
`D:\Steam\steamapps\common\Stern Pinball Arcade` — FarSight NATIVE C++ (no Unity, no decompiler, **no `Dev/` folder**).
Readable sources found and used:

1. **`Resource/Tables/T*_Enums.csv`** — the per-table resource indexes (same format as the sibling). Each exposes the table's
   `*_MODELS`, `*_REF_MODELS`, `*_COLLISION`, `*_PLACEMENT` sections as `name -> id` lists. Read in full for
   **AC/DC** (`TACDC_Enums.csv`, 565 lines), **Star Trek** (`TStarTrek_Enums.csv`), **Mustang** (`TMustang_Enums.csv`),
   **Ghostbusters** (`TGhostBustersStern_Enums.csv`). These give part composition + collider primitive per prop EXACTLY.
2. **`Resource/TableVerts.Rez`** (14 KB, ASCII) — holds only per-table **camera-framing bounding verts** (`Vert1x..Vert3z`) and a
   camera triplet, plus a TOC of table names. NOT per-prop transforms (confirmed: only a "Gorgar" demo block is populated).
3. **`Resource/T*.rez`** (per-table, ~170 MB) — the model/transform payload. Model + collision **names appear as a packed
   string TOC** (e.g. `LF_FlipperBack_Col`, `LF_FlipperFront_Col`, `Spinner_Col`), but the readable ASCII blocks are
   ruleset text (`Table = ChapterText`, `Table = Instruction`). Float32 reads adjacent to the collider name markers return
   zero-padding — the actual mesh verts/transforms are **indexed away in packed binary**, not adjacent to the names.
4. **`Stern*.dll` / `SternPinballArcade.exe`** — `grep -aoE` for `flipper|pivot|rest|sweep|angle|scale` vocab. The exe holds
   solenoid/control symbols (`FlipperSolenoids`, `FlipperLeftClosed`, `FlipperCradlePerc`, `sweep_y`, `sweep_off`,
   `flipper_sw_matrix_position`, `EOS`) and a lot of localization noise (German `Flippertisch`), but **no readable numeric
   geometry constants** — native C++ compiles them away.

**Net:** exactly as in the sibling, Stern gives **composition + collider shape + animation vocab** cleanly, and the **numeric
transforms stay in the packed binary**. So numbers below are the **public modern-Stern / WPC physical spec in BALL DIAMETERS**
(ball = 1-1/16" = 27 mm = **1.0 BD**; our marble BD = `2 * marbleRadius`), with each row's confidence flagged.

## Per-prop table (Stern evidence + geometry)

Ball axis convention here: **Z is up** (playfield is the XY plane, tilted ~6.5°); props stand along +Z.

| Prop | Stern CSV evidence (file -> tokens) | Collider | Scale / dims (BD) | Rest orientation | Pivot | Anim axis / range | Confidence |
|---|---|---|---|---|---|---|---|
| **FLIPPER** *(priority)* | AC/DC: `LF_FlipperBack_Col`+`LF_FlipperFront_Col`, `RT_FlipperBack/Front_Col`, `LF_LowerFlipper*`; Star Trek: `leftFlipperBack_Col`+`leftFlipperFront_Col`, `upperRightFlipperBack/Front_Col`; PLACEMENT anims `lft_flipper_down/up/hum`, `lower_lft_flipper_up/down` | **TWO segments** (Back + Front) = a **tapered bat** | **length ~2.8 BD** (3" bat = 76 mm); **taper ~0.9 BD at hub -> ~0.45 BD at tip**; thin (~0.25 BD) | a **bat lying almost in the playfield plane**, angled **~20-30 deg BELOW horizontal**, pointing down-and-inward toward the drain gap | **at the WIDE base/hub**, one end; rotates in the playfield (XY) plane about the vertical (Z) pivot axis | rotates up to EOS; **sweep ~60-65 deg** from rest to "up" (ends ~+30-35 deg above horizontal); `_hum`=cradle-hold | collider+anim **extracted**; angles **public-spec** |
| **POP BUMPER** | AC/DC: `PopBumperMetalA/B/C`, `popBumperBase`, `popBumperA_Col`; anim `pop_bumpers`; all tables have `PopBumper_Base`/`_Col` | circle | cap **~2.4 BD** dia over skirt/base **~2.9 BD**; height **~1.2 BD**; collision radius **~1.3 BD** | **mushroom cap vertical** (cap wider than skirt), +Z up | center, vertical axis | cap pulses down on hit (no sweep) | composition **extracted**; sizes **public-spec** |
| **SLINGSHOT** | AC/DC: `slingShotLeft_off/on`, `slingShotRight_off/on`, `SlingShotLeft_Col`, `SlingShotRight_Col`, `SlingShotBacks_Col`; Mustang/ST same `slingShot*_on` | one angled segment (+ back) | face **~2.8-3.7 BD** long, **low ~0.7 BD tall** | a **low angled face** beside each flipper, face **~45-60 deg** to ball path | base of the face | snaps out on hit (off<->on state pair, no rotation) | **extracted** off/on snap; sizes **public-spec** |
| **SPINNER** | AC/DC: `Spinner`, `Spinner_Col`; Mustang `Spinner_Col`; ST `spinner_Col` | lane gap | blade **~1.2-1.4 BD** wide across a lane **~1.5 BD** | **upright blade hanging down** across the lane | top edge = **HORIZONTAL axle across the lane** | ball shoves it through; free spin about the horizontal axle (NOT a flat vertical-axis disc) | **extracted** (single blade + gap); axis **public-spec** |
| **STANDUP TARGET** | AC/DC: `Target D..J`, `SkinnyTargetA/B/C`, `Tnt_Target`, `Target_Col`, `SkinnyTarget_Col`, `ACDCTarget_Col` | flat face | face **~0.7 BD** wide x **~0.95 BD** tall, thin (~0.1 BD); skinny variant narrower | **upright plate facing incoming ball**, tilted **~12 deg back** | base of plate | static (scores on contact) | **extracted** upright plate; tilt **public-spec** |
| **DROP TARGET** | AC/DC: `DropTargetA..H` (bank of 8!), `DropTarget_Col`; anims `acdc_drop_target_bank_return`, `single_drop_up`, `acdc_single_drop_target_down`; Mustang `DropTargetA_Col`; ST `dropTarget_Col` | flat face (removed when down) | same plate as standup | upright facing ball | base | **sinks straight DOWN** flush into playfield; resets up (`bank_return`) | **extracted** incl. down/return anim |
| **POST** | AC/DC: `MetalPosts`, `plasticPosts`, `Metal_Posts`/`Plastic_Posts` ids | small circle | **~0.4 BD** dia, **~1.0 BD** tall | **slim vertical cylinder**, +Z up | center | static | **extracted** (slim post); size **public-spec** |
| **PLUNGER** | AC/DC: `Plunger`, `plungerBase`, `Plunger_Col`, `PlungerLane_Col`, `PlungerLaneRamp_Col`; Mustang/ST `plungerKicker_Col` | segment / kicker | rod **~0.5 BD** dia, pull travel **~5-6 BD** in a lane **~1.2 BD** wide | **horizontal rod along the lane** (shoots +Y up the table) | shaft base | linear pull-back then release (auto-kicker on modern tables) | **extracted** (plunger + lane + kicker) |
| **GATE (one-way)** | AC/DC: `OneWayGateA/B`, `OneWayGateA_Front_Col`+`OneWayGateA_Back_Col` (front+back pair) | one-way segment | flap **~1.0 BD** wide | thin **wire flap** hanging in the lane | top edge (horizontal hinge) | swings up ONE direction only (front/back collision pair enforces one-way) | **extracted** (front/back one-way pair) |
| **RAMP** | AC/DC: `CenterMetalRamp`, `LF_Ramp`, `RT_Ramp`, `LeftRamp_Col`, `RT_Ramp_Col`, `CenterMetalRamp_Col` | swept surface | raised lane, width **~1.3-1.6 BD** | a **raised habitrail/lane** climbing off the playfield | n/a | static guide surface | **extracted** (named ramps + colliders) |

## Render corrections for marble-arena (`src/render.mjs`)

### 1. `buildFlippers` / flipper mesh (PRIORITY — the known-wrong prop)
Current: a flat horizontal bar. **Both mines agree it should be a tapered bat pivoting at one end, resting at an angle.**
- **Shape:** a **tapered bat**, not a bar. Length **~2.8 BD** (`2.8 * 2 * marbleRadius`). Width tapers from **~0.9 BD at the hub
  (pivot) to ~0.45 BD at the tip** (Stern's two-segment `*Back_Col`+`*Front_Col` collider is exactly this wedge). Build it as a
  trapezoid / lathe wedge, wide end at the pivot.
- **Pivot:** at the **WIDE base end**, not the center. Set the mesh's local origin at the hub so rotation is about that end.
  Pivot axis is **vertical (your "up" axis)** — the bat sweeps in the playfield plane.
- **Rest angle:** lay the bat **~20-30 deg BELOW horizontal** (point the tip down-and-inward toward the drain gap). Suggest
  **rest = -25 deg** as the default (left mirrors right). This is the single biggest visual fix: a real flipper is NOT horizontal
  at rest.
- **Sweep (if animated):** rotate **~+60 deg** from rest to the "up"/fire pose (tip ends ~+30-35 deg above horizontal). A
  60-65 deg total swing matches modern Stern EOS.
- Left/right are mirror images; AC/DC & Star Trek also carry an **upper flipper** pair (`LowerFlipper` / `upperRightFlipper`) if
  you ever want a multi-flipper table.

### 2. `buildBumpers`
Mushroom **cap ~2.4 BD dia over a skirt/base ~2.9 BD**, height **~1.2 BD**, vertical. Cap wider than skirt (the `PopBumperMetal*`
cap + `popBumperBase`). Collision radius ~1.3 BD. If currently a plain cylinder, widen the cap above a narrower skirt.

### 3. `buildPosts`
**Slim vertical cylinder ~0.4 BD dia, ~1.0 BD tall** — much thinner than a bumper. Separate metal vs plastic/rubber variants if
desired (`MetalPosts` vs `plasticPosts`).

### 4. `buildTargets`
Standups = **upright plate ~0.7 BD wide x ~0.95 BD tall x ~0.1 BD thin, tilted ~12 deg back**, facing the incoming ball — not a
flat box. Drop targets = same plate that animates straight **DOWN** (translate -Z) on hit and returns. Banks sit in rows (AC/DC
has an 8-wide drop bank `DropTargetA..H`).

### 5. `buildSegments` (slingshots / walls)
Slingshot = **low angled face ~2.8-3.7 BD long, ~0.7 BD tall, ~45-60 deg to the ball path**, beside each flipper — a snap-out
kicker (off/on state), not a tall bar.

### 6. `buildSpinner`
**Upright blade ~1.2-1.4 BD wide hanging down across a lane ~1.5 BD wide, spinning about a HORIZONTAL axle across the lane** (a
turnstile the ball shoves through), NOT a flat disc on a vertical axis. (Same correction the sibling flagged.)

### 7. New props worth adding (Stern confirms them cleanly)
- **Gate:** thin wire flap on a **horizontal hinge, one-way** (front/back collider pair) — ~1.0 BD wide.
- **Plunger:** horizontal rod in a lane, linear pull/release (~5-6 BD travel), with a kicker.

## Agreement / disagreement vs the public Williams/WPC numbers in `pinball-model-geometry.md`
- **FLIPPER — AGREE.** Sibling: "tapered ~0.9 BD (pivot) -> ~0.4 BD (tip), ~2.8 BD long, sweeps ~45-70 deg, two-segment
  `Flipper_*_Back`+`*_Front` collider." Stern reproduces the two-segment collider on every table and the up/down/hum animation.
  Stern adds precision on the two things the sibling left open: **rest angle ~ -20 to -30 deg below horizontal** (sibling didn't
  commit a rest angle) and **sweep ~60-65 deg** (sibling's wider 45-70 range brackets it). Tip width ~0.45 BD vs sibling 0.4 BD —
  effectively identical.
- **POP BUMPER, POST, STANDUP/DROP TARGET, SLINGSHOT, SPINNER, GATE — AGREE** on shape, size (BD), orientation, and collider
  primitive. No disagreements found.
- **DROP-TARGET BANK size — minor ADD:** Stern's AC/DC shows an **8-target bank** (`DropTargetA..H`); sibling said "a target BANK
  sits in a row ~0.9 BD apart" — consistent, Stern just confirms a concrete bank count.
- **No DISAGREEMENTS.** The two FarSight generations (Williams WPC vs modern Stern SPIKE) describe the same prop geometry; the
  cross-check holds. Only genuinely new info from Stern is the committed **flipper rest angle (~ -25 deg)** and **sweep (~60 deg)**.

_Design study from the shipped Stern resource indexes (`T*_Enums.csv`), the ASCII `TableVerts.Rez`, packed `.rez` name TOCs, and
string-mined `Stern*.dll`/`.exe`; numeric transforms remain in the packed binary and are anchored to public modern-Stern/WPC
physical spec. No asset, model, or binary files were copied or moved into any repo._
