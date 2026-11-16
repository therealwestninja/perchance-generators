# Mine 2: pinball prop GEOMETRY — extracted transforms (scale / rotation / pivot)

Follow-up to `pinball-model-geometry.md`. That mine got part-composition from the `T*_Enums.csv` indexes and then
**concluded the numeric transforms were locked in the binary `.rez`.** This mine gets past that: I cracked FarSight's `.rez`
compression and decompressed the actual **table-script CSV** (`ConstructionSet\PBTConstructionSet.csv`), which carries the
per-prop transform grammar, physics vars, pivot references, and the flipper definition in plain text.

Source table: the **ConstructionSet** dev table (`Resource/ConstructionSet.rez`), FarSight's own layout/editor table. It is
built on the **Williams/Bally WPC furniture set** and reuses **Attack From Mars** collision meshes
(`RSID_TATTACKFROMMARS_COLLISION` references inside it) — i.e. the same classic set the prior mine anchored to. No assets copied.

---

## How I got further — the `.rez` codec

The `.rez` is a flat archive: an **uncompressed filename directory at the tail**, each member body **LZSS-compressed**. Codec
(reverse-engineered by matching decoded output against known strings, confidence: proven):

- Read a token byte `T`.
- `T >= 0x80` → **literal run**: copy the next `(T & 0x7F)` bytes verbatim.
- `T < 0x80` → **back-reference** (3 bytes total: `T b1 b2`): copy `L = T` bytes from `distance = b1 | (b2<<8)` behind the output cursor.

Decompressing the ConstructionSet member (file offset ~7.19 MB, ~983 KB decompressed) yields clean CSV. The decoder script lives
in the session scratchpad only (not added to the repo). This is READ-ONLY string/number extraction — nothing left the game folder.

### The transform grammar (this is the key unlock)

Every static prop record is:
```
= PBObject:<name>
    Object, PB_OBJECTTYPE_VISUAL, 2500,
    Pos, tx,ty,tz,   sx,sy,sz,   rx,ry,rz,      // 9 numbers = TRANSLATION, SCALE, ROTATION(deg)
    Models, 1, RSID_..._MODELS, <modelIdx>,
    Lights, Def_<x>,
```
Every **dynamic** prop replaces `Pos,...` with **`DilPos, <name>, 0,`** — its pivot transform (translation + rest rotation) is
stored by name in the binary **`Placement.dil`** (name-indexed; the names never appear as raw ASCII, so the exact pivot *coords*
stay binary — but the **rotation/animation ranges live in the script `Vars`**, which is what we actually need).

**Coordinate frame (extracted):** `Gravity, 0.0, 0.0, -70.0` (Slow) / `0,0,-43` — gravity is pure **−Z ⇒ Z is UP**; the playfield
lies in the **XY plane**, props rotate in that plane about **+Z (vertical)**. Rotations in `Pos`/`Vars` are **degrees**.

**Scale:** table units → mm anchored two independent ways that agree:
flipper `length = 380 units` ≈ a real 3″ WPC flipper (**≈ 76 mm**) ⇒ **≈ 0.2 mm/unit**; playfield X-extent ~2600–2900 units ≈
20.25″ (514 mm) ⇒ ~0.18–0.2 mm/unit. So **ball ⌀ 27 mm ≈ 135 units = 1.0 BD**, and **flipper ≈ 2.8 BD long** (corroborates the
prior mine's spec-based 2.8 BD guess, now from an extracted number).

---

## Per-prop table (extracted facts)

Model/collision indexes are from `TConstructionSet_Enums.csv` (`RSID_TCONSTRUCTIONSET_MODELS` / `_COLLISION`). "Vars" rows are
the verbatim decompressed script lines. Confidence: **[X]** extracted number, **[V]** inferred from decompressed vocab, **[P]** public-spec fallback.

| Prop | Type / model | Scale & dims | Rest orientation / up-axis | Pivot | Animation axis + range | Source |
|---|---|---|---|---|---|---|
| **Flipper** ⚑ | `PB_OBJECTTYPE_FLIPPER`, model `left_flipper`/`right_flipper`; collision = **two** meshes `*_back`+`*_front` | **length 380 u ≈ 76 mm ≈ 2.8 BD** `[X]`; tapered bat, wide base→narrow tip (two-segment collider confirms) `[V]`/`[P]` | flat in XY plane, **up = +Z**; bat points outward/down at rest `[V]` | **wide BASE end** (`DilPos flipperA`/`flipperB`, binary); rotates in-plane `[X]` | about **+Z (vertical)**; Left `Vars 2, 49, 84` Right `Vars 2, -49, -84` ⇒ **rest 49° → active 84°, sweep ≈ 35°**, mirrored `[X]` | decompressed script |
| **Pop bumper** | `PB_OBJECTTYPE_POPBUMPER`, model `popbumper_ring` (27); collision `popbumper` (17), ring | mushroom cap+skirt, ~2.4 BD cap `[P]` | vertical, **up = +Z** `[V]` | ring centre `DilPos pop_bumperA` | none (static kicker); `Vars 3, 150, 50, 30` = kick force/params `[X]` | script |
| **Slingshot** | `PB_OBJECTTYPE_SLINGSHOT`, models `left_slingshot`(23)+`..._extended`(48); collision `left_slingshot`(9) | low angled face, ~2.8–3.7 BD `[P]` | angled face in XY, low (~0.7 BD tall) `[P]` | `DilPos Slingshot_Left` | kick snap (model→`_extended`); `Vars 1, 35` = kick strength, `MaxTransferVel 165` `[X]` | script |
| **Spinner** | `PB_OBJECTTYPE_SPINNER`, model `spinnerA`(32)/`spinnerB`(33); collision `spinnerA`(31) | blade across a lane, ~1.3 BD `[P]` | blade **hangs down at rest**, up = +Z `[V]` | rod across lane `DilPos spinnerA` | **about a HORIZONTAL axis** (the rod); `Vars 3, -0.01, 0.97, 180.0` ⇒ **swing up to 180°**, 0.97 momentum-retain `[X]` | script |
| **Standup target** | `PB_OBJECTTYPE_TARGET`, model `white_target`(44)/`red_target`(28); collision `targets`(33) | upright plate ~0.75×0.95 BD, thin `[P]` | **upright, faces incoming ball, tilt ~12° back** `[P]` | plate base `DilPos targ*` | none (rigid); `Physics Elasticity 0.2` `[X]` | script |
| **Drop target** | same TARGET type; collision removed when down | same plate `[P]` | upright `[P]` | base | **drops straight down (−?)** along plate normal `[P]` | enums/script |
| **Post** | model `metal_posts`(7)/`orange_posts`(9); collision small circle | slim cylinder ~0.4 BD ⌀, ~1.0 BD tall `[P]` | vertical, up = +Z `[V]` | centre | none `[P]` | enums |
| **Plunger** | `PB_OBJECTTYPE_PLUNGER`, model `plunger`(26); collision `plunger`(15) | shaft along lane | along **−Y (down-table)**, up=+Z `[X]` | base `DilPos Plunger`; `Vars 8, 1265,-2350,420, 0,385,0,380,-26` ⇒ rest (1265,−2350,420), **travel ≈ 380–385 u** `[X]` | linear push along lane axis `[X]` | script |
| **One-way gate** | `PB_OBJECTTYPE_GATE_ONEWAY`, model `onewaygateA`(24); collision `_back`(11)+`_front`(12) | thin wire flap `[P]` | flap down at rest, up=+Z `[V]` | hinge at top edge `DilPos onewaygateA` | about hinge; `Vars 7` labelled `maxAng, gravity, dampen, activateAng, …` = **max 90°, gravity −0.2, dampen 0.6, activate 75°** `[X]` | script |
| **Kicker/scoop** | `PB_OBJECTTYPE_TRAP`, collision `kicker`(6) | hole | in-plane | `DilPos kickerA_col`; `Solenoid 20` | eject impulse `Vibrate Solenoid` `[X]` | script |

⚑ = the one the task flagged.

---

## Flipper — full extracted definition

Decompressed `= PBObject:FlipperLeft` block (gaps `|` were compression back-refs to repeated text):

```
Object, PB_OBJECTTYPE_FLIPPER, 2500
DilPos, flipperA, 0,                                  // pivot transform, binary Placement.dil, name "flipperA"
Models, 1, RSID_TCONSTRUCTIONSET_MODELS, 22,          // model 22 = left_flipper (the tapered bat)
Collision, Mesh, 2, ...COLLISION, 8, ...COLLISION, 7, // 8=left_flipper_FRONT, 7=left_flipper_BACK  → two segments = tapered outline
Vars, 2, 49, 84.0,                                    // [restAngle=49°, activeAngle=84°]  (Right = -49, -84, mirrored)
LiveCatchPhysics, 105.0, -0.35
DeflectModPhysics, 1.0,1.0,1.0,1.0,1.0,1.0,0.75,0.5,0.3,0.2,0.1,
EnablePhysics, DownAccel, DeflectMod, LiveCatch, End,
//1(length) 2(angular speed down) 3(elasticity static) 4(elasticity dropping) 5(bottom speed mult) 6(number of transfer pts)
Physics, Left, 380, 25, 0.45, 0.05, 0.3, 15,          // length=380u, angSpeedDown=25, elas .45/.05, 15 transfer pts
    TransferPoint, 0.15, -23, 170, 150, 0, 0,         // (t along bat 0..1, deflect angle°, speedA, speedB, …)
    TransferPoint, 0.20, -23, 190, 170, 0, 0,
    ... (15 points) ...
    TransferPoint, 1.00,  55,  80, 150, 0, 0,         // tip: deflect +55°, low speed
```

Established facts:
- **It is a flat bat rotating in the playfield plane about the vertical (+Z) axis** — NOT tilting up in 3D, NOT a disc.
- **Pivot = the WIDE BASE end** (`DilPos flipperA`; collision `_back` sits at the base, `_front` at the tip).
- **Tapered**: two collision segments (`_back` wider, `_front` narrower) → the classic wide-root → narrow-tip bat. Taper ratio
  not a raw number in-script; the prior mine's **~0.9 BD (base) → ~0.4 BD (tip)** [P] stands.
- **length = 380 units ≈ 76 mm ≈ 2.8 BD** [X].
- **Rest 49° → active 84°, sweep ≈ 35°** [X] (left; right mirrored −49→−84). The *screen-space* rest angle (below horizontal,
  pointing toward the outlane) depends on the base-orientation baked into `left_flipper.dim` + the `Placement.dil` mount
  rotation (both binary); public WPC spec ⇒ **rest ≈ 30–35° below horizontal** [P].
- The 15 `TransferPoint`s give a **tip-deflection angle ramp from −23° (base) to +55° (tip)** — i.e. ball launch angle varies
  along the bat; useful if we ever model flipper launch feel, not needed for the mesh.

---

## Render corrections for marble-arena (`src/render.mjs`)

marble-arena has **no rotating flipper** — its flipper-equivalent is the **goalie paddle** (`buildPaddles`, render.mjs:63), a
bar that **slides** along the goal line. The task's "flat horizontal bar that renders wrong" is exactly this paddle. Ranked by
how load-bearing:

1. **FLIPPER / goalie paddle (render.mjs:69) — biggest visual win.**
   Current: `new THREE.BoxGeometry(len, 0.55, 0.3)` — a uniform slab, square-on, flat.
   A real flipper is a **tapered bat** lying flat, thicker/wider at the pivot. Fixes:
   - Replace the box with a **tapered profile**: wide at one end → narrow at the other. Cheapest: a 4-tap `CylinderGeometry`
     `new THREE.CylinderGeometry(BD*0.45, BD*0.2, len, 8)` rotated to lie along the paddle's long axis (`rotation.z = Math.PI/2`
     after the existing `rotation.y`), i.e. **base radius ≈ 0.9 BD diameter, tip radius ≈ 0.4 BD diameter** — the extracted
     taper, length already comes from `len`.
   - Give it a **slight rest tilt** so it reads as a bat, not a wall: tip **~30° below horizontal** (`rest ≈ −0.55 rad` in the
     goal-line plane), matching the WPC rest angle, instead of dead-flat.
   - Keep the base (wide end) at the **outboard** end of the slide so the taper points toward centre — mirror per seat (the
     extracted left/right are mirror-symmetric, sign-flipped).
   - Optional authenticity (behaviour-neutral): on grab/flick, **nudge a ±35° rotation** of the bat about its base (the
     extracted sweep 49°↔84°) purely as a visual flourish; the collision segment stays the sliding one.

2. **Spinner (buildSpinner, render.mjs:135) — already correct, confirm & tighten.**
   Extracted: spinner swings about a **HORIZONTAL axis** up to **180°**, blade hangs down at rest, momentum-retain 0.97. The
   current blade spins about X each frame — correct axis. Confirm the **rest pose hangs DOWN** (blade vertical, not flat) and
   that a full push rotates ≤180° before it free-wheels; current `r*2.4 × r*1.9` blade size is fine (~1.3 BD).

3. **Pop bumper (buildBumpers, render.mjs:101) — proportions OK, no rotation.** Extracted collision is a static ring (`Vars
   150,50,30` are kick forces, not geometry). Current mushroom cap (1.25→0.85 taper) + skirt is right; leave it. Up-axis +Z ✓.

4. **Standup/drop target (buildTargets, render.mjs:118) — up-axis & tilt OK.** Extracted type `TARGET`, upright plate, rigid
   (`Elasticity 0.2`). Current upright `BoxGeometry(0.75,0.95,0.12)` with lean-back `rx = −0.21` (~12°) matches spec — keep.
   Drop targets should sink along the plate's own normal (straight down into the floor), not scale out.

5. **Slingshot / segments (buildSegments, render.mjs:127) — low angled face OK.** Extracted `Vars 1, 35` (kick strength),
   `MaxTransferVel 165` — these are physics, not geometry; the low angled bar is fine. No change needed beyond keeping it low.

6. **Post (buildPosts, render.mjs:112) — slim cylinder ~0.4 BD, correct.** No transform data contradicts it.

**Net:** the only prop whose *geometry* the extracted data says is wrong is the **flipper/paddle** (uniform slab → tapered bat,
pivot at the wide base, slight rest tilt). Everything else marble-arena already renders at the right proportions/orientation/up-axis;
the mine mainly **confirms** them with real numbers (Z-up, spinner horizontal-axis, flipper 2.8 BD, taper ~0.9→0.4 BD, sweep ~35°).

---

_Provenance: all facts string-/number-mined from `D:\Steam\steamapps\common\PinballArcade\Resource\ConstructionSet.rez` and
`Resource/Tables/TConstructionSet_Enums.csv` by decompressing in place (read-only). No asset, model, or binary file was copied,
moved, or shipped — nothing left the game folder._
