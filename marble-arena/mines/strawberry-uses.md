# Research — uses for the procedural strawberry in marble-arena (pinball game + track editor)

Derived from the Frucht procedural-fruit mine (`mines/frucht-kiwi.md`). The question: what does the strawberry engine's machinery actually *buy* us in a three.js pinball/marble game and in the rail/track editor, within marble-arena's constraints (Three.js r128, **no assets**, deterministic/byte-identical, CSP-safe, the existing presentation-clock / LOD-tier render discipline). Ranked by payoff × fit.

The one-line frame: the strawberry is **organic procedural geometry + destructible interior**, and marble-arena is a game of **round objects, bumpers you hit, and a surface you author**. Those line up better than they look — and the headline uses **converge with the scutoid destructive-skin port happening in parallel**.

---

## Tier 1 — build these (high payoff, clean fit)

### 1. Strawberry marbles (procedural organic balls)
The marbles are the one object always on screen. Replace the sphere with a seeded strawberry: one base mesh + a gene vector → a unique body per seed (shape lobes, color, seed-ring), **deterministic per seed** so it never breaks the byte-identical gate. Rendering vocabulary to lift: **3D-Voronoi SMOOTH_F1 cell relief** (radially-varying density) for the dimpled flesh and **Beer-Lambert thickness translucency** for glassy/juicy marbles — both **asset-free** (procedural, CSP-safe), both already in our LOD budget (compute the relief once at spawn, not per frame). Payoff: the single biggest visual upgrade, and it costs nothing at runtime after spawn. *Levers:* a `marbleStyle: "sphere"|"berry"` opt-in so the default stays byte-identical.

### 2. Destructible fruit bumpers / targets (bite-as-damage → degrade + reveal)
Bumpers and drop-targets become fruit you *eat*. Each hit applies the **parametric bite primitive** (one 14-slider superellipse-arch cutter; chomp/scrape/pierce = presets) to carve a chunk; after N hits the bumper is visibly eaten and the **interior is revealed** (Voronoi flesh + the seed ring). This is real gameplay — a target with a health/eaten state — and it is **the same destructive-layer concept as the scutoid skin being ported now** (see §Convergence). Payoff: turns static furniture into a progression surface. *Fit:* the reveal-on-cut discipline is exactly our presentation-clock (interior precomputed, resolved only when struck).

### 3. Juice splatter (score VFX from the Beer-Lambert layer)
When a marble strikes fruit, emit **procedural juice droplets** (the three-Voronoi droplet layer + thickness shader that *replaced a FLIP fluid sim* — no sim, deterministic, seeded). A cheap, striking hit-feedback + a scoring multiplier ("juiced"). Pairs with the existing SFX/announce event stream. *Fit:* additive, opt-in, no new assets.

### 4. Phyllotaxis bumper/peg fields (procedural obstacle layout)
The **golden-angle / Fibonacci seed placement** (the sunflower-seed ring) is a procedural *layout* generator: drop a cluster of pegs/bumpers on an even, organic, deterministic spiral with stable per-index ids (id → bumper type/strength). A "sunflower nest" obstacle preset for the arena, and a reusable primitive for the editor. *Fit:* deterministic, data-only, slots into the existing preset/config system.

---

## Tier 2 — strong for the TRACK / RAIL EDITOR

### 5. Cross-section (cut) preview tool
Lift the **triangle–plane section-polyline extractor** (`umriss`): slice a rail/arena with a plane and draw the exposed profile outline. In the rail studio this is a "show me this rail's cross-section / where it sits in the table" tool — and it's the same primitive that makes reveal-on-cut work. Low effort, high clarity for authoring.

### 6. Procedural organic-prop palette (one-latent variation)
Add fruit/organic props to the studio's type palette as **procedurally varied scenery**: the **one-latent "irregularity" knob** gives a field of unique-but-coherent berries from one slider instead of N hand-placed meshes. Ties into the superformula body primitive the sibling scan is pulling from Skutoid Kart (`scutoid-mesh` / `supershape.mjs`) — curated archetypes (pod/coral/crystal/star/urchin) + seed = an instant organic-prop generator for trackside dressing.

### 7. The editor's own maturity model
Not a feature — a target. The Frucht engine's **archetype registry + deterministic seed stored in the artifact + param-class–partitioned incremental recompute** (`k_v/k_b/k_i`: rebuild only the dirty subsystem) + **forward-compatible default-fill** is a more mature version of what railkinds/snapnodes/the preset system already do. When the rail editor grows a save/version story, copy this: tag each author-param by class, hash by class, rebuild only what changed, and migrate old saves by default-fill. The **SDF-boolean + strip-recompute** live-edit discipline is the performance model for an interactive 3D editor.

---

## Tier 3 — nice, lower priority
- **Voronoi cell relief as neon-table surface detail** (bumper caps, slingshot faces) — asset-free organic texture under the neon theme.
- **Reveal-on-cut as a playfield bonus** — a special shot "cuts" a table section to expose a hidden layer (a multiball nest / seed-ring of targets). Fun but more involved.
- **Rest-space sampling** (store an undeformed-space offset so a pattern stays glued through deformation) — only matters once marbles/props deform.

---

## Convergence — strawberry ⋈ scutoid destructive skin (the headline)
Both live requests are the **same idea from two sides**:
- The strawberry gives **bite-as-damage + reveal-interior** (carve a chunk, expose flesh).
- The scutoid tissue (being ported now) gives a **per-cell-addressable, destructible skin** over any surface (`alive(u,v)` → clean holes; per-cell remove in place).

Compose them: **a scutoid-skinned fruit bumper.** The outer skin is scutoid cells (organic, layered, destructible per cell); a hit *carves the scutoid cells it strikes* (the destructive layer) and *reveals the strawberry interior beneath* (Voronoi flesh + juice + seed ring). The scutoid skin is the **wrap/replace destructive layer**; the strawberry interior is **what's revealed underneath**. Same `at(u,v)` manifold feeds both (the bumper's dome surface), same determinism, same LOD (skin + interior precomputed, carved/revealed on hit). That is the single most valuable thing to build from these two mines together — a degradable organic bumper that eats and bleeds — and it reuses the destructive primitive for both the carve (scutoid) and the reveal (strawberry).

---

## Constraints kept in view
Everything above is opt-in / off-by-default (byte-identical when unused), asset-free (procedural, CSP-safe), deterministic (seeded, no `Math.random` on sim paths), and sits behind the existing LOD/presentation-clock (heavy geometry precomputed at spawn/author time, per-frame work stays a cheap mask) — the same rails the rest of marble-arena runs on. None of it touches the sim/determinism gate; it's all render + authoring.
