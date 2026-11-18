# Mine — "Arcadia" (The Wonderful End of the World) → marble-arena neon theme

**Source:** *The Wonderful End of the World* (Dejobaan Games), at `D:\Steam\steamapps\common\The Wonderful End of the World`.
Engine: **acknex / 3D GameStudio** (`acknex.dll`, packed `acknex.wdf` + `main.wrs`). **DESIGN-ONLY mine** — aesthetics reconstructed
from observation; no assets copied. **REA / binary RE was NOT needed**: the arcade level's art is loose in `Bitmaps/`, so the packed
`.wdf/.wrs` never had to be cracked.

## What the arcade level is
Level 2 is **"Arcadia"** — the retro-arcade world. Confirmed from `Bitmaps/sprite_atlas_videogame.tga` (the circular level-select
badge: the title **"Arcadia"**, a "2", and a 3/4 view of the level).

## The aesthetic (the reusable findings)
- **A grid ROOM, not a grid floor.** `Bitmaps/skycube_videogame_0..5.jpg` is a 6-face skybox that is the SAME seamless image on
  every face: **pure black (#000) with a thin, evenly-spaced ~cornflower-blue grid** (≈ `#3a6cff`). So the player is inside a black
  box lined with blue neon grid on all surfaces (classic Tron / vector-arcade).
- **Deep-blue-dominant, glossy blocky world.** The Arcadia badge shows the level built from **glossy deep-blue voxel CUBES** on the
  grid floor, sparse bright highlights, near-black shadow. The palette is overwhelmingly blue + black + white accents.
- **Dark vignette framing.** The badge (and the game's camera) frames the scene with **darkened corners**.
- `PALETTE.RAW` is the generic 256-colour VGA ramp (grayscale + hue ramps) — engine default, NOT an arcade-specific palette, so it
  carried no extra signal. The skycube + badge are the real reference.

## Back-ports to marble-arena (`src/render.mjs` theme:"neon")
Shipped **pass 1** (`9ddb121`): black bg+fog · a glowing blue POLAR grid on the dome · emissive-boosted neon walls/props · optional
UnrealBloom · a win firework.
Shipped **deeper pass** (this doc): **the grid ROOM** — a large faint square grid floor extending beyond the arena into the fog, so
the table reads as sitting inside the grid world (not just on a grid tile) · a **frame vignette** (`#vignette` in `game.html`, over the
canvas / under the HUD) matching Arcadia's dark corners.

## Candidate follow-ups (not yet done)
- Lean the neon palette **deep-blue-dominant** (Arcadia is near-monochrome blue) — but marble-arena's prop colours carry gameplay
  meaning (seat colours, prop types), so only the *environment* (grid/floor/walls/fog) should go bluer, not the scoring props.
- **Blocky / edge-lit** styling on the furniture (voxel-cube vibe) instead of rounded cylinders — an opt-in prop skin.
- Marble neon **trails** (comet tails) to complete the vector-arcade motion.
- A grid **skybox** (a big BackSide grid box/sphere) for grid on the far walls too, if the surrounding floor plane isn't enough.
