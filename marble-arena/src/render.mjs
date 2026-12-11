// marble-arena/src/render.mjs — the 3D presentation (SPEC §6). THREE is INJECTED (esm.sh in the browser; a stub in node),
// so this module stays pure w.r.t. the page and the sim. It draws the dome floor, walls with goal gaps, glowing goal pockets,
// owner-colored InstancedMesh marbles, and a seat-rotated tilted camera — then update(snapshot) each frame. Juice (particles,
// shake, capture flash) is the vendored juice3d.mjs, driven from capture/bounce events.
//
// Coordinate mapping: sim plane (x,y) → world (x, height, y); world +Y is up. The whole arena sits in a `root` group that we
// rotate so the local seat's goal faces the camera (bottom of screen) — the sim is seat-agnostic (SPEC §3).

import { domeHeight } from "../engine/geometry.mjs";
import { resolveRig } from "../engine/lighting.mjs";   // the LIGHT RIG: all lighting constants, overridable via cfg.lighting (default = byte-identical)
import { resolveEmitters, makeEmitterSim } from "../engine/emitters.mjs";   // decorative particle emitters (cfg.emitters; absent = none = byte-identical)
import { resolveSurfaces, hasOverride } from "../engine/surfaces.mjs";       // per-surface material/bump OVERRIDE (cfg.surfaces; absent = no override = byte-identical)
import { resolveSeams, applySeam } from "../engine/wallseams.mjs";           // wall-seam NUDGE (cfg.wallSeams; absent = identity = byte-identical)
import { material as skinPreset } from "../engine/skinmaterial.mjs";         // PBR presets (foil/copper/steel/gold/plastic/flesh) for the surface override
import { resolveIndicators } from "../engine/indicators.mjs";                // on-table indicators (cfg.indicators: stock readout + chase strip; absent = none = byte-identical)
import { hex, seatColor, segAngle, toThree, hexToRgb01 } from "./renderutil.mjs";   // W4: shared render primitives (was: SEAT_COLORS import + local hexs/inline seatColor/-atan2/hAt(hypot) copies)
import { makeJuice3d } from "../vendor/juice3d.mjs";
import { makeBallField } from "./ballbillboard.mjs";
import { makeFlash } from "./flash.mjs";
import { makeChargeTell } from "./chargetell.mjs";
import { makeRailRender } from "./railrender.mjs";
import { buildScutoidTissue } from "../engine/scutoidskin.mjs";
import { makeScutoidSkin } from "./scutoidrender.mjs";
import { bakeWearTexture } from "../engine/copperwear.mjs";
import { makeWallDents } from "../engine/walldents.mjs";

const DOME_H = 1.1;   // visual dome height (world units) — the floor mound; purely cosmetic, sim uses its own k_dome

// a flattened-capsule surface.at(u,v) for the goalie skin: u = around the cross-section (wraps), v = along the bar [-1,1]. LOCAL space
// (the paddle group's own scale does the front-to-back flatten); `up` is the radial outward normal. Matches buildPaddles' capsule.
function goalieSurface(len, r) {
  const bodyHalf = Math.max(0, len / 2 - r);
  const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  return { uWraps: true, at: (u, v) => {
    const th = u * 2 * Math.PI, s = v * (len / 2), a = Math.abs(s) - bodyHalf;
    let rad, nx; if (a <= 0) { rad = r; nx = 0; } else { const aa = Math.min(a, r); rad = Math.sqrt(Math.max(0, r * r - aa * aa)); nx = Math.sign(s) * aa / r; }
    const cy = Math.cos(th), sy = Math.sin(th), rr = rad / r;
    return { p: [s, rad * cy, rad * sy], up: nrm([nx, rr * cy, rr * sy]) };
  } };
}

export function makeRenderer(THREE, opts) {
  const o = opts || {};
  const canvas = o.canvas, arena = o.arena, cfg = o.cfg;
  const seat = o.seat == null ? 0 : o.seat;
  const closedSet = new Set(cfg.closedSeats || []);        // walled goals: full-edge wall, no pocket, no paddle
  const R = arena.radius;
  const hAt = (r) => domeHeight(arena, r) * DOME_H;              // world height of the floor at sim-radius r
  // perf levers (mobile): ballStyle "billboard" (2 instanced billboards/ball, default) vs "sphere" (lit mesh); minFx scales
  // texture sizes + segment counts down; maxDpr clamps the device pixel ratio (both codebases cap at 2, phones want 1.5).
  const ballStyle = o.ballStyle || "billboard";
  const minFx = !!o.minFx;
  const maxDpr = o.maxDpr || 2;
  // VISUAL THEME (Phase-4): "neon" = a vintage-80s vector-arcade look (pure black, a glowing blue grid floor, high-emissive
  // neon props, optional bloom + a win firework) — mined from The Wonderful End of the World's "videogame" skycube (black field,
  // thin blue grid). Default (undefined) keeps the original dark-navy lit look, so diag/headless/other callers are unchanged.
  const neon = o.theme === "neon";
  // LIGHT RIG: every lighting constant, resolved from cfg.lighting over the defaults. With no override the rig reproduces these
  // exact values → byte-identical render; the 3D editor (propstudio3d) can override any of them. See engine/lighting.mjs.
  const RIG = resolveRig(cfg, { R, neon });
  // ── per-surface MATERIAL OVERRIDE (cfg.surfaces) + wall-SEAM NUDGE (cfg.wallSeams): both pure override/identity layers — absent
  //    config applies NOTHING, so the default render is byte-identical. surfMat builds a MeshStandardMaterial from a skinmaterial
  //    preset (+ an optional procedural bump normal-map); the seam resolver nudges wall endpoints in buildWalls. ──
  const surfaces = resolveSurfaces(cfg);
  const seams = resolveSeams(cfg, { N: arena.edges.length });
  let _bumpTex = null;
  function bumpTexture() {
    if (_bumpTex !== null || !THREE.DataTexture) return _bumpTex;
    const Sz = 32, data = new Uint8Array(Sz * Sz * 4); let st = 0x9e3779b9 >>> 0;
    const rnd = () => { st ^= st << 13; st >>>= 0; st ^= st >>> 17; st ^= st << 5; st >>>= 0; return st / 4294967296; };   // seeded, no Math.random
    for (let i = 0; i < Sz * Sz; i++) { const nx = (rnd() - 0.5) * 2, ny = (rnd() - 0.5) * 2; data[i * 4] = 128 + nx * 70; data[i * 4 + 1] = 128 + ny * 70; data[i * 4 + 2] = 255; data[i * 4 + 3] = 255; }
    _bumpTex = new THREE.DataTexture(data, Sz, Sz); _bumpTex.wrapS = _bumpTex.wrapT = THREE.RepeatWrapping; _bumpTex.needsUpdate = true;
    return _bumpTex;
  }
  function surfMat(name, bump, opts) {
    const p = skinPreset(name) || {}; const o = opts || {};
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color != null ? o.color : (p.color != null ? p.color : 0x888888)), metalness: p.metalness != null ? p.metalness : 0.5, roughness: Math.min(1, (p.roughness != null ? p.roughness : 0.5) + (bump || 0) * 0.25), vertexColors: !!o.vertexColors });
    if (p.envIntensity != null && mat.envMapIntensity != null) mat.envMapIntensity = p.envIntensity;
    if ((bump || 0) > 0) { const t = bumpTexture(); if (t) { mat.normalMap = t; if (mat.normalScale) mat.normalScale.set(bump, bump); } }
    return mat;
  }
  const GRID = RIG.grid;                                    // the neon grid blue
  const BG = RIG.bg;
  const emMul = RIG.emMul;                                  // emissive boost so props glow on black (and feed bloom)
  const NEON_PAL = RIG.neonPalette;                         // the arcade palette: blue · pink · purple · orange · lime
  const trimSegs = [];                                     // neon wall-trim edges {a,b,yt,yb,color} — fed to the running-lights chase

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !minFx, alpha: false });
  renderer.setPixelRatio(Math.min(maxDpr, (typeof devicePixelRatio !== "undefined" ? devicePixelRatio : 1)));
  renderer.shadowMap.enabled = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(BG);
  if (THREE.Fog) scene.fog = new THREE.Fog(BG, RIG.fog.near, RIG.fog.far);

  // camera — gentle perspective, tilted 3/4 top-down, auto-framed to the arena
  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 400);
  // frame by seat count (mined from Pummel Party Pong: more players → raise + pull the camera back for more field).
  // N=2 is the LONGEST arena (tall head-to-head lozenge) despite fewest seats, so pull back + top-down to fit the whole table.
  const camState = arena.N === 2
    ? { dist: R * 2.7, height: R * 2.9, lookY: 0 }
    : { dist: R * (2.1 + arena.N * 0.10), height: R * (1.7 + arena.N * 0.12), lookY: 0 };

  // the rotatable arena root — we spin THIS so the local seat sits at the bottom of the screen
  const root = new THREE.Group();
  scene.add(root);
  // local seat's goal faces outward at seat.edgeAngle; we want it pointing toward the camera (−Z in view). Rotate about Y.
  const myAngle = arena.seats[seat] ? arena.seats[seat].edgeAngle : 0;
  root.rotation.y = -(Math.PI / 2 - myAngle);   // bring the seat's outward direction to world −Z (screen bottom/front)

  // lights
  scene.add(new THREE.AmbientLight(RIG.ambient.color, RIG.ambient.intensity));
  const key = new THREE.DirectionalLight(RIG.key.color, RIG.key.intensity); key.position.set(RIG.key.pos[0], RIG.key.pos[1], RIG.key.pos[2]); scene.add(key);
  const rim = new THREE.DirectionalLight(RIG.rim.color, RIG.rim.intensity); rim.position.set(RIG.rim.pos[0], RIG.rim.pos[1], RIG.rim.pos[2]); scene.add(rim);

  // ── MATERIAL REALISM (opt-in): a baked copper patina-WEAR play-face texture (copperwear) + copper/plastic wall materials; the env
  //    reflections for the metals are captured after the scene is built (below). `wantMat` gates the env capture cost. ──
  const wantMat = !!(cfg.goalieMaterial || cfg.wallMaterial) || hasOverride(surfaces);   // a surface material OVERRIDE also needs the env capture so its metals reflect
  let wearTex = null;
  if (cfg.wallMaterial === "copper") {
    try {
      const baked = bakeWearTexture(64, 48, { age: 0.5, mottle: 0.35, seed: 3 });   // SIMULATE wear once, BAKE to a reusable texture
      const rgba = new Uint8Array(baked.width * baked.height * 4);
      for (let i = 0, j = 0; i < baked.data.length; i += 3, j += 4) { rgba[j] = baked.data[i]; rgba[j + 1] = baked.data[i + 1]; rgba[j + 2] = baked.data[i + 2]; rgba[j + 3] = 255; }
      wearTex = new THREE.DataTexture(rgba, baked.width, baked.height);
      if (THREE.SRGBColorSpace && "colorSpace" in wearTex) wearTex.colorSpace = THREE.SRGBColorSpace;
      if (THREE.RepeatWrapping) { wearTex.wrapS = THREE.RepeatWrapping; wearTex.wrapT = THREE.RepeatWrapping; }
      wearTex.needsUpdate = true;
    } catch (_e) { wearTex = null; }
  }
  // a wall's materials: COPPER play-face (the worn patina texture = the rail the ball strikes) + PLASTIC backs/tips (owner-tinted, the arcade cabinet).
  function wallMats(ownerColor) {
    const copper = new THREE.MeshStandardMaterial({ color: new THREE.Color(wearTex ? 0xffffff : 0xb87333), map: wearTex || null, metalness: 1.0, roughness: 0.5 });
    if (copper.envMapIntensity != null) copper.envMapIntensity = 0.95;
    const plastic = new THREE.MeshStandardMaterial({ color: ownerColor, metalness: 0.0, roughness: 0.42, emissive: new THREE.Color(ownerColor).multiplyScalar(neon ? 0.3 : 0.08) });
    if (plastic.envMapIntensity != null) plastic.envMapIntensity = 0.3;
    // DARK copper — the dent INTERIOR behind the play-band skin (cfg.wallDent). A dent in the skin recesses to reveal this, so the ball
    // never clips through to nothing / the plain box. Also the (unworn, unlit) copper above the play band on the tall side walls.
    const copperDark = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x3a2415), metalness: 1.0, roughness: 0.62 });
    if (copperDark.envMapIntensity != null) copperDark.envMapIntensity = 0.6;
    return { copper, plastic, copperDark };
  }

  // ── floor: a radial dome mesh clipped to the arena polygon, with a soft radial gradient ──
  buildFloor();
  if (neon) buildGrid();   // the glowing vector-arcade grid draped on the dome
  buildWalls();
  // PROGRESSIVE WALL DENTS (cfg.wallDent + copper): a low copper PLAY-BAND plane per wall edge whose vertices the ball dents inward over
  // the match (walldents). Render-only, driven by marble proximity each frame (works local + net). Off by default → no planes, no cost.
  const wallDentPlanes = [];
  const DENT_BAND = 1.0;        // world height of the copper PLAY band (the low strip the ball actually strikes) — dents live here
  const WALL_FACE_HALF = 0.175; // half the wall box depth (BoxGeometry depth 0.35) — where the wall's visible play face sits, from its centre line
  const SKIN_PROUD = 0.06;      // how far the dent SKIN floats in front of that face: a thin applied worn-copper play-plate over the dark interior
  const DENT_DEPTH = 0.045;     // max inward dent — kept < SKIN_PROUD so a fully-saturated dent still stops IN FRONT of the wall face (never clips through)
  let wdClock = 0;              // a cosmetic ms clock for the per-plane hit cooldown
  if (cfg.wallDent && cfg.wallMaterial === "copper") { try { buildWallDentPlanes(); } catch (_e) {} }
  const pockets = buildGoalPockets();
  if (neon) buildSpots();  // narrow overhead spotlight beams pooling colored light on the floor (arcade ceiling lights)

  // ── ENV REFLECTIONS (opt-in, for the metal materials): capture the built neon scene into a cube map ONCE → scene.environment, so the
  //    foil goalie + copper walls reflect the arcade table. One-time cost; guarded (a headless stub lacks CubeCamera). ──
  if (wantMat && THREE.CubeCamera && THREE.WebGLCubeRenderTarget) {
    try {
      const rt = new THREE.WebGLCubeRenderTarget(128);
      const cubeCam = new THREE.CubeCamera(0.5, 200, rt);
      cubeCam.position.set(0, hAt(0) + R * 0.4, 0);
      cubeCam.update(renderer, scene);
      scene.environment = rt.texture;
    } catch (_e) { /* no env -> metals fall back to the lights (dimmer but valid) */ }
  }

  // ── RUNNING LIGHTS (neon): bright additive dots that CHASE along the wall-trim edges (top + bottom), per segment, looping — the
  // animated marquee/trim of an arcade cabinet. A single Points cloud; positions re-lerped each frame from trimSegs. ──
  const R_PER = RIG.trim.perSeg; let runT = 0, runners = null, runPos = null;
  function buildRunners() {
    const total = trimSegs.length * 2 * R_PER; if (!total) return;
    runPos = new Float32Array(total * 3); const runCol = new Float32Array(total * 3);
    let k = 0; const c = new THREE.Color();
    for (const s of trimSegs) { c.setHex(s.color); for (let e = 0; e < 2; e++) for (let r = 0; r < R_PER; r++) { runCol[k * 3] = c.r; runCol[k * 3 + 1] = c.g; runCol[k * 3 + 2] = c.b; k++; } }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(runPos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(runCol, 3));
    runners = new THREE.Points(g, new THREE.PointsMaterial({ size: RIG.trim.size, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    runners.frustumCulled = false; root.add(runners);
  }
  function updateRunners(dtMs) {
    if (!runners) return;
    runT = (runT + dtMs * RIG.trim.chaseSpeed) % 1;   // chase phase
    let k = 0;
    for (const s of trimSegs) for (let e = 0; e < 2; e++) { const y = e === 0 ? s.yt : s.yb;
      for (let r = 0; r < R_PER; r++) { const f = (runT + r / R_PER) % 1;
        runPos[k * 3] = s.a.x + (s.b.x - s.a.x) * f; runPos[k * 3 + 1] = y; runPos[k * 3 + 2] = s.a.y + (s.b.y - s.a.y) * f; k++; } }
    runners.geometry.attributes.position.needsUpdate = true;
  }
  if (neon) buildRunners();   // (after the state above is initialized — avoids a TDZ on the const/let)

  // ── overhead NARROW SPOTLIGHTS (neon): a ring of colored beams from above, each a real SpotLight (a colored pool on the dark
  // floor) + a faint additive cone for the visible shaft. Blue/pink/purple/orange/lime — the dim-room arcade ceiling. ──
  function buildSpots() {
    const S = RIG.spots, n = S.count, topY = R * S.topYFrac, floorY = hAt(0), hgt = topY - floorY, ang = S.angle;
    const rBase = Math.tan(ang) * hgt;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + S.angleOffset, col = NEON_PAL[i % NEON_PAL.length];
      const cx = Math.cos(a) * R * S.ringFrac, cz = Math.sin(a) * R * S.ringFrac;
      const sp = new THREE.SpotLight(col, S.intensity, R * S.distFrac, ang, S.penumbra, S.decay);   // a gentle colored pool, kept dim so bloom doesn't flood it
      sp.position.set(cx, topY, cz); sp.target.position.set(cx, floorY, cz); root.add(sp.target); root.add(sp);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(rBase, hgt, 16, 1, true),
        new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: S.coneOpacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      cone.position.set(cx, (topY + floorY) / 2, cz); root.add(cone);   // ConeGeometry apex is +Y (at the light), base −Y (on the floor) → a faint downward shaft
    }
  }

  // ── goalie paddles (cfg.paddle): one bar per seat at its goal line, owner-colored. Reshaped from a flat slab into a solid,
  // rounded, flattened CAPSULE bar (cylinder body + sphere end-caps, flattened front-to-back) so it reads as a real paddle with
  // a face toward the field — not a thin plate. (The TRUE pinball flipper look is the opt-in pivoting flippers; see buildFlippers.)
  const paddles = (cfg.paddle && !cfg.flippers) ? buildPaddles() : [];
  function buildPaddles() {
    const out = [];
    for (const s of arena.seats) {
      if (closedSet.has(s.index)) continue;   // closed seats have no paddle
      const g = s.edge.goal; const color = seatColor(s.index);
      const len = (cfg.paddleHalfLenFrac * 2) * g.width;
      const r = 0.32;
      const mat = new THREE.MeshStandardMaterial({ color, metalness: 0.45, roughness: 0.3, emissive: new THREE.Color(color).multiplyScalar(s.index === seat ? 0.5 : 0.22) });
      const grp = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, Math.max(0.1, len - r * 2), 14), mat);
      body.rotation.z = Math.PI / 2;                                   // lay the cylinder along local X (the goal edge)
      grp.add(body);
      for (const sgn of [-1, 1]) { const cap = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), mat); cap.position.x = sgn * (len / 2 - r); grp.add(cap); }
      grp.scale.set(1, 0.92, 0.72);                                    // flatten front-to-back → a rounded bar, not a tube
      grp.rotation.y = -Math.atan2(g.dir.y, g.dir.x);
      // opt-in DESTRUCTIBLE SKIN: wrap the capsule in a tight-cell scutoid tissue (a shell just proud of the core, so holes reveal the
      // capsule beneath); paddle/stun hits crush cells → dents → holes; a concede explodes it. Owner-tinted. Fail-open (no skin on error).
      let skin = null;
      if (cfg.goalieSkin) {
        try {
          const gsurf = goalieSurface(len, r * 1.03);   // hug the capsule tighter (a thinner, less bulbous shell)
          // SMALLER + FLATTER cells: a smaller cellWorldSize packs more, tighter cells; low shear keeps them tidy (not organic/lumpy); a
          // thin crust + tight grout stops the "blobby" read. The crumple is dialled right down below so the facets lie nearly flush.
          const tissue = buildScutoidTissue(gsurf, { seed: 7 + s.index, cellWorldSize: Math.max(0.06, len * 0.04), groutFrac: 0.055, layers: 2, shear: 0.28, thickness: r * 0.3 });
          const mName = cfg.goalieMaterial || undefined;   // e.g. "foil" -> a crumpled tin-foil ball (owner-tinted); null = the owner-coloured default
          skin = makeScutoidSkin(grp, THREE, tissue, { damage: { seed: 7 + s.index }, crumple: 0.18, metalness: 0.4, roughness: 0.42, material: mName, surface: mName ? gsurf : undefined, interior: !!mName });
          if (skin.mesh && skin.mesh.material) { skin.mesh.material.color = new THREE.Color(color); skin.mesh.material.emissive = new THREE.Color(color).multiplyScalar(mName ? 0.1 : (s.index === seat ? 0.35 : 0.12)); }
        } catch (_e) { skin = null; }
      }
      root.add(grp); out.push({ mesh: grp, seat: s.index, g, mat, len, skin, _pos: 0, _wasExploding: false });
    }
    return out;
  }
  const paddleBySeat = new Map(paddles.map((p) => [p.seat, p]));       // seat → paddle, for the event-driven goalie damage

  // ── pivoting flippers (cfg.flippers): two tapered bats per goal, each pivoting at its wide BASE about the vertical axis — the
  // authentic flipper the mines nailed (tapered base→tip, base pivot). Angles come from snapshot.flippers each frame. ──
  const flippers = cfg.flippers ? buildFlippers() : [];
  function buildFlippers() {
    const out = [];
    for (const s of arena.seats) {
      if (closedSet.has(s.index)) continue;
      const g = s.edge.goal, color = seatColor(s.index);
      const gw = g.width, len = cfg.flipperLenFrac * gw, pivotOff = cfg.flipperPivotFrac * gw;
      for (let si = 0; si < 2; si++) {
        const sd = si === 0 ? -1 : 1;
        const mat = new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.28, emissive: new THREE.Color(color).multiplyScalar(s.index === seat ? 0.5 : 0.22) });
        // tapered bat: wide base (radius 0.40) → narrow tip (0.18), laid along local +X with the BASE at local origin (the pivot)
        const geo = new THREE.CylinderGeometry(0.18, 0.40, len, 12); geo.rotateZ(-Math.PI / 2); geo.translate(len / 2, 0, 0);
        const mesh = new THREE.Mesh(geo, mat); mesh.scale.set(1, 0.7, 1);     // flatten a touch so it lies like a flipper
        const pivot = new THREE.Group(); pivot.add(mesh); root.add(pivot);
        out.push({ pivot, mat, seat: s.index, si, sd, pivotOff, len, g, s });
      }
    }
    return out;
  }

  // ── pinball furniture: data-driven from cfg.obstacles (mines/pinball-elements.md), BATCHED by type into InstancedMeshes
  // so a whole random/head-to-head table is a handful of draw calls instead of one per peg. Authentic proportions in BALL
  // DIAMETERS (BD = 2·marbleRadius); see mines/pinball-model-geometry.md. Spinners spin each frame; targets drop (hide) on hit.
  const spinnerMeshes = [];      // individual (animated about X each frame)
  const flash = makeFlash(THREE, {});   // one-scalar hit-flash manager (flash.mjs) for the individual furniture (spinner/sensors)
  const flashMeshes = [];        // { mesh (material-bearing), key, baseHex, baseMul } — pulsed on a matching event
  const posKey = (x, y) => (+x).toFixed(2) + "," + (+y).toFixed(2);
  const targetDrops = [];        // { inst:InstancedMesh, idx, base:Matrix4, o, shown }
  const instancedTypes = [];     // { inst, geoDispose[] } — kept for disposal
  const BD = cfg.marbleRadius * 2;
  const _om = new THREE.Matrix4(), _oe = new THREE.Euler(), _oq = new THREE.Quaternion(), _op = new THREE.Vector3(), _os = new THREE.Vector3();
  const ZERO = new THREE.Vector3(0, 0, 0);
  if (Array.isArray(cfg.obstacles)) buildObstacles();
  // RAIL wireforms (cfg.rails resolved to specs by the sim): draw each as a raised steel tube + neon edge. Opt-in → absent = no-op.
  // The sim's rail path runs rim→center at table level; for the RENDER we make it read as an elevated FEEDER CHUTE: prepend an off-table
  // lead-in point (so the tube begins beyond the rim, out of frame) and drape a HEIGHT profile that crests high above all table geometry at
  // the mouth and glides down to the floor at the center, where the marble is dropped into play. Render-only — the sim path is untouched.
  let railFx = null;
  const RAIL_LIFT = 0.4;                                            // the baseline raise railrender adds above the floor (passed as `lift`)
  const railHeightById = new Map();                                // rail id → { leadLen, Laug } so a RIDING marble can be lifted onto the tube
  let railHeightFn = null;                                          // the same height profile railrender draws the tube with (reused for the rider lift)
  if (Array.isArray(cfg.rails) && cfg.rails.length) {
    try {
      const peak = Math.max(2.6, R * 0.22);                         // crest height (world units) — clears the (tall) side walls + furniture
      const leadLen = Math.max(R * 0.5, 3);                         // how far past the rim the chute mouth sits (off-frame)
      // height along the (augmented) SIM-PLANE arc length d∈[0,L]: peak at the mouth (d=0) → 0 at the center drop (d=L), a smooth glide down.
      railHeightFn = (spec, d, L) => (L > 0 ? peak * Math.pow(1 - Math.min(1, Math.max(0, d / L)), 1.3) : 0);
      const pathLen = (pts) => { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); return L; };
      const renderRails = cfg.rails.map((s) => {
        const path = Array.isArray(s.path) ? s.path : null;
        if (!path || path.length < 2) return s;
        const origLen = pathLen(path);
        const E = path[0], P1 = path[1];
        const dx = E.x - P1.x, dy = E.y - P1.y, L = Math.hypot(dx, dy);
        if (!(L > 1e-6) || !isFinite(E.x) || !isFinite(E.y)) {        // degenerate → draw as-is (fail-open); rider sits on the un-raised path
          if (s.id != null) railHeightById.set(s.id, { leadLen: 0, Laug: origLen });
          return s;
        }
        const lead = { x: E.x + (dx / L) * leadLen, y: E.y + (dy / L) * leadLen };   // continue the entry tangent OUTWARD, beyond the rim
        if (s.id != null) railHeightById.set(s.id, { leadLen, Laug: leadLen + origLen });   // a rider's sim arc-length d maps to augmented d = leadLen + d
        return Object.assign({}, s, { path: [lead, ...path] });
      });
      railFx = makeRailRender(root, THREE, { rails: renderRails, floorHeightAt: hAt, neon, lift: RAIL_LIFT, heightFn: railHeightFn });
    } catch (_e) {}
  }

  // ── DECORATIVE PARTICLE EMITTERS (cfg.emitters, RENDER-ONLY): persistent fountains/sparks/smoke/jets placed on the table. One
  //    additive Points cloud per emitter, positioned at the emitter's world point (sim x→X, floorHeight→Y, sim y→Z); engine/emitters
  //    (pure, deterministic/seeded) produces LOCAL particle offsets + alpha each frame. Absent cfg.emitters → nothing built = byte-identical.
  const emitterSpecs = resolveEmitters(cfg);
  let emitterSim = null; const emitterDraws = [];
  if (emitterSpecs.length && THREE.Points) {
    try {
      emitterSim = makeEmitterSim(emitterSpecs, { seed: (o.seed >>> 0) || 1 });
      for (const e of emitterSpecs) {
        const cap = Math.max(16, Math.ceil(e.rate * e.life) + 16);     // max live particles ≈ rate·life (+headroom)
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
        geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(cap * 3), 3));
        geo.setDrawRange(0, 0);
        const grp = new THREE.Group(); grp.position.set(...toThree(hAt, e.x, e.y, 0.1)); root.add(grp);
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: e.size, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
        pts.frustumCulled = false; grp.add(pts);
        emitterDraws.push({ geo, cap, col: new THREE.Color(e.color) });
      }
    } catch (_e) { emitterSim = null; }
  }
  function updateEmitters(dtMs) {
    if (!emitterSim) return;
    const recs = emitterSim.step(dtMs > 64 ? 64 : dtMs);              // local particle offsets + alpha, deterministic; clamp a tab-resume dt spike so it can't spawn a one-frame burst
    for (let i = 0; i < recs.length; i++) {
      const d = emitterDraws[i]; if (!d) continue;
      const rec = recs[i], n = Math.min(rec.count, d.cap);
      const pos = d.geo.attributes.position.array, cAt = d.geo.attributes.color.array, cr = d.col.r, cg = d.col.g, cb = d.col.b;
      for (let k = 0; k < n; k++) {
        pos[k * 3] = rec.positions[k * 3]; pos[k * 3 + 1] = rec.positions[k * 3 + 1]; pos[k * 3 + 2] = rec.positions[k * 3 + 2];
        const a = rec.alphas[k];                                      // fade via brightness (additive blend): dimmer = fainter
        cAt[k * 3] = cr * a; cAt[k * 3 + 1] = cg * a; cAt[k * 3 + 2] = cb * a;
      }
      d.geo.attributes.position.needsUpdate = true; d.geo.attributes.color.needsUpdate = true; d.geo.setDrawRange(0, n);
    }
  }

  // ── ON-TABLE INDICATORS (cfg.indicators, RENDER-ONLY): a per-seat STOCK readout (a row of `max` cubes lit by the live
  //    snapshot.counts[seat]) + a decorative CHASE light strip (additive dots running along `aim`). Absent → nothing = byte-identical.
  const indicatorDraws = [];
  for (const ind of resolveIndicators(cfg)) {
    try {
      const col = new THREE.Color(ind.color), wx = ind.x, wz = ind.y, wy = hAt(Math.hypot(ind.x, ind.y)) + 0.4;
      if (ind.kind === "stock") {
        const grp = new THREE.Group(); grp.position.set(wx, wy, wz); root.add(grp);
        const cubes = [], gap = ind.size * 1.5;
        const matOn = new THREE.MeshStandardMaterial({ color: col, metalness: 0.3, roughness: 0.4, emissive: col.clone().multiplyScalar(0.6) });
        const matOff = new THREE.MeshStandardMaterial({ color: 0x222833, metalness: 0.1, roughness: 0.8 });
        for (let k = 0; k < ind.max; k++) { const c = new THREE.Mesh(new THREE.BoxGeometry(ind.size, ind.size, ind.size), matOff); c.position.x = (k - (ind.max - 1) / 2) * gap; grp.add(c); cubes.push(c); }
        indicatorDraws.push({ kind: "stock", seat: ind.seat, cubes, matOn, matOff });
      } else {   // chase strip: a line of additive dots animating along aim (a bright head fading back)
        const n = Math.max(3, Math.round(ind.len / Math.max(0.2, ind.size)));
        const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3)); geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
        const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: ind.size * 2, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); pts.frustumCulled = false; root.add(pts);
        indicatorDraws.push({ kind: "chase", geo, n, len: ind.len, speed: ind.speed, col, wx, wy, wz, dx: Math.cos(ind.aim), dz: Math.sin(ind.aim), phase: 0 });
      }
    } catch (_e) {}
  }
  function updateIndicators(snap, dtMs) {
    if (!indicatorDraws.length) return;
    const counts = (snap && snap.counts) || [];
    for (const d of indicatorDraws) {
      if (d.kind === "stock") { const c = counts[d.seat] || 0; for (let k = 0; k < d.cubes.length; k++) d.cubes[k].material = (k < c) ? d.matOn : d.matOff; }
      else {
        d.phase = (d.phase + dtMs * 0.001 * d.speed) % 1;
        const pos = d.geo.attributes.position.array, cAt = d.geo.attributes.color.array, half = d.len / 2;
        for (let k = 0; k < d.n; k++) { const t = k / d.n, f = (((t - d.phase) % 1) + 1) % 1, b = (1 - f) * (1 - f), off = t * d.len - half;
          pos[k * 3] = d.wx + d.dx * off; pos[k * 3 + 1] = d.wy; pos[k * 3 + 2] = d.wz + d.dz * off;
          cAt[k * 3] = d.col.r * b; cAt[k * 3 + 1] = d.col.g * b; cAt[k * 3 + 2] = d.col.b * b; }
        d.geo.attributes.position.needsUpdate = true; d.geo.attributes.color.needsUpdate = true;
      }
    }
  }

  // the extra world-Y that lifts a RIDING marble onto the raised rail tube (0 when it isn't riding / rails are off / net path). _riders is
  // the per-frame id→{rail,d} map built from snap.riders (local only). Mirrors railrender's lift + height so the ball sits ON the chute.
  let _riders = null;
  function riderOffset(id) {
    if (!_riders || !railHeightFn) return 0;
    const info = _riders.get(id); if (!info) return 0;
    const hb = railHeightById.get(info.rail); if (!hb) return 0;
    return RAIL_LIFT + railHeightFn(null, hb.leadLen + (info.d || 0), hb.Laug);
  }
  function mkInst(geo, mat, count) { const m = new THREE.InstancedMesh(geo, mat, count); m.instanceMatrix.setUsage(THREE.StaticDrawUsage); m.frustumCulled = false; root.add(m); instancedTypes.push(m); return m; }
  function compose(x, y, z, sx, sy, sz, ry, rx) { _op.set(x, y, z); _oe.set(rx || 0, ry || 0, 0); _oq.setFromEuler(_oe); _os.set(sx, sy, sz); _om.compose(_op, _oq, _os); return _om; }
  function buildObstacles() {
    const by = new Map();
    for (const o of cfg.obstacles) { if (!o) continue; const t = o.type || "bumper"; (by.get(t) || by.set(t, []).get(t)).push(o); }
    for (const [type, list] of by) {
      if (type === "spinner") { for (const o of list) buildSpinner(o); continue; }
      if (type === "gate") { for (const o of list) buildGate(o); continue; }
      if (type === "saucer" || type === "magnet") { for (const o of list) buildRingPad(type, o); continue; }
      if (type === "slingshot" || type === "rail") { buildSegments(type, list); continue; }
      if (type === "timemirror") { for (const o of list) buildTimeMirror(o); continue; }
      if (type === "bumper") { buildBumpers(list); continue; }
      if (type === "post") { buildPosts(list); continue; }
      buildTargets(type, list);   // target / drop / anything upright-plate
    }
  }
  // one-way gate: a thin raised translucent flap along the segment
  function buildGate(o) {
    const ax = o.a.x, ay = o.a.y, bx = o.b.x, by = o.b.y, len = Math.hypot(bx - ax, by - ay) || 0.1;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, 0.5, 0.08), new THREE.MeshStandardMaterial({ color: 0xbfe0ff, metalness: 0.2, roughness: 0.4, transparent: true, opacity: 0.5, emissive: new THREE.Color(0x4488cc).multiplyScalar(0.3), side: THREE.DoubleSide }));
    const mx = (ax + bx) / 2, my = (ay + by) / 2; mesh.position.set(...toThree(hAt, mx, my, 0.3)); mesh.rotation.y = segAngle(o.a, o.b);
    root.add(mesh);
  }
  // saucer (cyan) / magnet (pink): a glowing floor ring + faint disc; flash-pulsed on a hit
  function buildRingPad(type, o) {
    const r = o.r || 1, fy = hAt(Math.hypot(o.x, o.y)), col = type === "magnet" ? 0xff4fa3 : 0x4fe3ff;
    const mat = new THREE.MeshStandardMaterial({ color: col, metalness: 0.4, roughness: 0.3, emissive: new THREE.Color(col).multiplyScalar(0.5) });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, r * 0.12, 8, 24), mat); ring.rotation.x = -Math.PI / 2; ring.position.set(o.x, fy + 0.06, o.y); root.add(ring);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(r * 0.92, 24), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.16 })); disc.rotation.x = -Math.PI / 2; disc.position.set(o.x, fy + 0.03, o.y); root.add(disc);
    flashMeshes.push({ mesh: ring, key: posKey(o.x, o.y), baseHex: col, baseMul: 0.5 });
  }
  function buildBumpers(list) {
    const capMat = new THREE.MeshStandardMaterial({ color: 0xffd35c, metalness: 0.5, roughness: 0.3, emissive: new THREE.Color(0xffd35c).multiplyScalar(0.3) });
    const skirtMat = new THREE.MeshStandardMaterial({ color: 0xcc9a3a, metalness: 0.4, roughness: 0.5 });
    // unit cylinders (radius 1, height 1) scaled per instance → one geometry each, two draw calls for ALL bumpers
    const capGeo = new THREE.CylinderGeometry(1.25, 0.85, 1, 20), skirtGeo = new THREE.CylinderGeometry(0.78, 0.95, 1, 20);
    const caps = mkInst(capGeo, capMat, list.length), skirts = mkInst(skirtGeo, skirtMat, list.length);
    list.forEach((o, i) => { const r = o.r || 0.8, fy = hAt(Math.hypot(o.x, o.y));
      skirts.setMatrixAt(i, compose(o.x, fy + 0.05 + BD * 0.2, o.y, r, BD * 0.4, r, 0, 0));
      caps.setMatrixAt(i, compose(o.x, fy + 0.05 + BD * 0.55, o.y, r, BD * 0.5, r, 0, 0)); });
    caps.instanceMatrix.needsUpdate = true; skirts.instanceMatrix.needsUpdate = true;
    // NEON RING (neon): a bright additive ring on the playfield CIRCLING each bumper's base — the lit pop-bumper insert.
    if (neon) list.forEach((o) => { const r = o.r || 0.8, fy = hAt(Math.hypot(o.x, o.y));
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 1.15, Math.max(0.05, r * 0.09), 8, 28),
        new THREE.MeshBasicMaterial({ color: 0xffd86b, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(o.x, fy + 0.07, o.y); root.add(ring); });
  }
  function buildPosts(list) {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 12);
    const inst = mkInst(geo, new THREE.MeshStandardMaterial({ color: 0x9aa7bd, metalness: 0.75, roughness: 0.3 }), list.length);
    list.forEach((o, i) => { const fy = hAt(Math.hypot(o.x, o.y)); inst.setMatrixAt(i, compose(o.x, fy + BD * 0.5, o.y, BD * 0.23, BD * 1.0, BD * 0.23, 0, 0)); });
    inst.instanceMatrix.needsUpdate = true;
  }
  function buildTargets(type, list) {
    const col = type === "target" ? 0xff5252 : 0xffffff;
    const geo = new THREE.BoxGeometry(BD * 0.75, BD * 0.95, BD * 0.12);   // upright plate, scaled 1× (uniform size)
    const inst = mkInst(geo, new THREE.MeshStandardMaterial({ color: col, metalness: 0.3, roughness: 0.5, emissive: new THREE.Color(col).multiplyScalar(0.3) }), list.length);
    list.forEach((o, i) => { const fy = hAt(Math.hypot(o.x, o.y));
      const base = compose(o.x, fy + BD * 0.5, o.y, 1, 1, 1, Math.atan2(-o.x, -o.y), -0.21).clone();   // face centre, lean back
      inst.setMatrixAt(i, base); targetDrops.push({ inst, idx: i, base, o, shown: true }); });
    inst.instanceMatrix.needsUpdate = true;
  }
  function buildSegments(type, list) {
    const col = type === "slingshot" ? 0xff6ec7 : 0x8899bb;
    const geo = new THREE.BoxGeometry(1, 0.6, 0.3);   // unit-length box, scaled along X to the segment length
    const inst = mkInst(geo, new THREE.MeshStandardMaterial({ color: col, metalness: 0.3, roughness: 0.5, emissive: new THREE.Color(col).multiplyScalar(0.2) }), list.length);
    list.forEach((o, i) => { const ax = o.a.x, ay = o.a.y, bx = o.b.x, by = o.b.y; const len = Math.hypot(bx - ax, by - ay) || 0.1;
      const mx = (ax + bx) / 2, my = (ay + by) / 2; inst.setMatrixAt(i, compose(...toThree(hAt, mx, my, 0.35), len, 1, 1, segAngle(o.a, o.b), 0)); });
    inst.instanceMatrix.needsUpdate = true;
    // NEON EDGE (neon): a bright additive line tracing each slingshot/rail's kicker face, exactly along its a→b segment.
    if (neon) list.forEach((o) => { const mx = (o.a.x + o.b.x) / 2, my = (o.a.y + o.b.y) / 2, fy = hAt(Math.hypot(mx, my)) + 0.62;
      const eg = new THREE.BufferGeometry(); eg.setAttribute("position", new THREE.Float32BufferAttribute([o.a.x, fy, o.a.y, o.b.x, fy, o.b.y], 3));
      root.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }))); });
  }
  // TIME-MIRROR: a glowing floor ring (owner-tinted) + a translucent upright disc facing the arena centre = the "mirror surface".
  // A retro-reflective wall that sends a marble back the way it came, recoloured to the owner. Render-only; sim does the physics.
  function buildTimeMirror(o) {
    const r = o.r || 0.8, fy = hAt(Math.hypot(o.x, o.y));
    const owned = (o.owner != null && o.owner >= 0 && o.owner < arena.N);
    const col = owned ? seatColor(o.owner) : 0xbfefff;      // owner tint; neutral mirror = pale cyan
    const mat = new THREE.MeshStandardMaterial({ color: col, metalness: 0.6, roughness: 0.2, emissive: new THREE.Color(col).multiplyScalar(0.55) });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, r * 0.14, 10, 28), mat); ring.rotation.x = -Math.PI / 2; ring.position.set(o.x, fy + 0.06, o.y); root.add(ring);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(r * 0.95, 28), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.22, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    disc.position.set(o.x, fy + r * 0.9, o.y); disc.lookAt(0, fy + r * 0.9, 0);   // face the table centre
    root.add(disc);
    flashMeshes.push({ mesh: ring, key: posKey(o.x, o.y), baseHex: col, baseMul: 0.55 });
  }
  function buildSpinner(o) {
    const r = o.r || 0.8, fy = hAt(Math.hypot(o.x, o.y));
    const blade = new THREE.Mesh(new THREE.BoxGeometry(r * 2.4, r * 1.9, 0.06), new THREE.MeshStandardMaterial({ color: 0x4fe3ff, metalness: 0.4, roughness: 0.3, emissive: new THREE.Color(0x4fe3ff).multiplyScalar(0.4), side: THREE.DoubleSide }));
    const g = new THREE.Group(); g.add(blade); g.position.set(o.x, fy + r * 1.1, o.y); root.add(g); spinnerMeshes.push({ mesh: g, o });
    flashMeshes.push({ mesh: blade, key: posKey(o.x, o.y), baseHex: 0x4fe3ff, baseMul: 0.4 });   // pulse the blade when the ball shoves it
  }

  // ── marbles: the steel balls. Default = a BILLBOARD field (2 instanced billboards per ball: a ground shadow + a camera-facing
  // chrome disc with a per-owner-color reflection smear — ballbillboard.mjs). ballStyle:"sphere" keeps the old lit-sphere
  // InstancedMesh (heavier, but a true 3D sphere). Both are one-or-two draw calls for every ball on the table.
  const MAX_M = Math.max(16, (arena.N * cfg.startStock) + 8);
  const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1), _v = new THREE.Vector3(), _c = new THREE.Color();
  const idToInstance = new Map();
  let field = null, marbles = null;
  if (ballStyle === "sphere") {
    const marbleGeo = new THREE.SphereGeometry(cfg.marbleRadius, minFx ? 12 : 20, minFx ? 8 : 14);
    const marbleMat = new THREE.MeshStandardMaterial({ metalness: 0.35, roughness: 0.25, envMapIntensity: 1 });
    // HDR glow: add each instance's owner color (vColor) to emissive so marbles self-light on the dark floor; flash pushes →white.
    marbleMat.onBeforeCompile = (shader) => { shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n#ifdef USE_INSTANCING_COLOR\n totalEmissiveRadiance += vColor.rgb * 0.7;\n#endif"); };
    marbles = new THREE.InstancedMesh(marbleGeo, marbleMat, MAX_M);
    marbles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (THREE.InstancedBufferAttribute) marbles.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_M * 3), 3);
    root.add(marbles);
  } else {
    field = makeBallField(THREE, { max: MAX_M, radius: cfg.marbleRadius, minFx });
    root.add(field.shadow); root.add(field.ball);
  }

  // ── MARBLE NEON TRAILS (neon): a fading comet tail behind each live marble. One additive LineSegments buffer; the fade is baked
  // into the vertex COLOR (bright head → black tail) so additive blending makes the tail vanish. Positions rebuilt each frame. ──
  const TRAIL = 9;
  let trailGeo = null, trailPos = null, trailCol = null, trailLines = null;
  const trailHist = new Map();   // id -> flat [x,y,z,owner, …] oldest→newest
  if (neon) {
    const maxSeg = MAX_M * (TRAIL - 1);
    trailPos = new Float32Array(maxSeg * 2 * 3); trailCol = new Float32Array(maxSeg * 2 * 3);
    trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute("color", new THREE.BufferAttribute(trailCol, 3));
    trailLines = new THREE.LineSegments(trailGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    trailLines.frustumCulled = false; root.add(trailLines);
  }
  const _tc = { r: 0, g: 0, b: 0 };
  function updateTrails(snap) {
    const seenIds = new Set();
    for (const m of snap.marbles) {
      if (m.state !== 1) continue;                 // only live (moving) marbles trail
      seenIds.add(m.id);
      const r = Math.hypot(m.x, m.y), yTop = hAt(r) + cfg.marbleRadius + riderOffset(m.id);   // a rider's trail follows it up the tube
      let h = trailHist.get(m.id); if (!h) { h = []; trailHist.set(m.id, h); }
      h.push(m.x, yTop, m.y, m.owner); if (h.length > TRAIL * 4) h.splice(0, h.length - TRAIL * 4);
    }
    for (const id of [...trailHist.keys()]) if (!seenIds.has(id)) trailHist.delete(id);
    let s = 0; const jump2 = (R * 0.5) * (R * 0.5), maxSeg = MAX_M * (TRAIL - 1);
    for (const h of trailHist.values()) {
      const pts = h.length / 4; if (pts < 2) continue;
      for (let i = 1; i < pts; i++) {
        if (s >= maxSeg) break;
        const o0 = (i - 1) * 4, o1 = i * 4;
        const dx = h[o1] - h[o0], dz = h[o1 + 2] - h[o0 + 2]; if (dx * dx + dz * dz > jump2) continue;   // skip a capture/re-serve teleport
        const _rgb = hexToRgb01(seatColor(h[o1 + 3])); _tc.r = _rgb.r; _tc.g = _rgb.g; _tc.b = _rgb.b;
        const f0 = ((i - 1) / (pts - 1)) * 0.9, f1 = (i / (pts - 1)) * 0.9, base = s * 6;
        trailPos[base] = h[o0]; trailPos[base + 1] = h[o0 + 1]; trailPos[base + 2] = h[o0 + 2];
        trailPos[base + 3] = h[o1]; trailPos[base + 4] = h[o1 + 1]; trailPos[base + 5] = h[o1 + 2];
        trailCol[base] = _tc.r * f0; trailCol[base + 1] = _tc.g * f0; trailCol[base + 2] = _tc.b * f0;
        trailCol[base + 3] = _tc.r * f1; trailCol[base + 4] = _tc.g * f1; trailCol[base + 5] = _tc.b * f1;
        s++;
      }
    }
    trailGeo.setDrawRange(0, s * 2);
    trailGeo.attributes.position.needsUpdate = true; trailGeo.attributes.color.needsUpdate = true;
  }

  // ── aim guide: a dotted trajectory arc shown while dragging ──
  const aimDots = [];
  { const g = new THREE.SphereGeometry(cfg.marbleRadius * 0.3, 6, 6); const m = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
    for (let i = 0; i < 14; i++) { const d = new THREE.Mesh(g, m.clone()); d.visible = false; root.add(d); aimDots.push(d); } }

  // ── juice: particle bursts + camera shake + per-target flash, all over one pooled Points cloud ──
  const juice = makeJuice3d(THREE, { scene: root, seed: 0xBEE });

  // ── charge wind-up TELL: the human-facing telegraph (chargetell.mjs). Added under `root` so its lane position maps through the
  // same seat rotation as the paddles/pockets. It reads the LIVE sim (sim.charges()/timeMs) — the snapshot deliberately omits the
  // telegraph for determinism — so the client hands us that sim via setChargeSim(); until then it's a silent no-op (fail-open). ──
  const chargeTell = makeChargeTell(root, arena, cfg, THREE, { floorHeightAt: hAt });
  let chargeSim = null;
  function setChargeSim(s) { chargeSim = s || null; }

  function buildFloor() {
    // concentric rings fanned into triangles; z displaced by the dome; vertex-colored gradient
    const RINGS = 20, SEG = Math.max(24, arena.N * 8);
    const pos = [], col = [], idx = [];
    const cTop = new THREE.Color(neon ? 0x05080f : 0x24314f), cRim = new THREE.Color(neon ? 0x01020a : 0x121a2e);
    pos.push(0, hAt(0), 0); col.push(cTop.r, cTop.g, cTop.b);
    for (let ri = 1; ri <= RINGS; ri++) {
      const rr = (ri / RINGS) * R * 1.02;
      for (let si = 0; si < SEG; si++) {
        const a = (si / SEG) * Math.PI * 2; const x = Math.cos(a) * rr, y = Math.sin(a) * rr;
        pos.push(x, hAt(rr), y);
        const t = ri / RINGS; const cc = cTop.clone().lerp(cRim, t * t); col.push(cc.r, cc.g, cc.b);
      }
    }
    const ringStart = (ri) => (ri === 0 ? 0 : 1 + (ri - 1) * SEG);
    for (let si = 0; si < SEG; si++) { const a = 1 + si, b = 1 + ((si + 1) % SEG); idx.push(0, a, b); }
    for (let ri = 1; ri < RINGS; ri++) { const s0 = ringStart(ri), s1 = ringStart(ri + 1);
      for (let si = 0; si < SEG; si++) { const a = s0 + si, b = s0 + (si + 1) % SEG, c = s1 + si, d = s1 + (si + 1) % SEG; idx.push(a, c, b, b, c, d); } }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx); geo.computeVertexNormals();
    const mat = surfaces.floor.material ? surfMat(surfaces.floor.material, surfaces.floor.bump, { vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.85, flatShading: false });
    const floor = new THREE.Mesh(geo, mat); root.add(floor);
  }

  // ── neon GRID: concentric rings + radial spokes of glowing blue line, draped on the dome surface (sampled via hAt), additive so
  // it reads as self-lit vector light on black. The vintage-arcade floor. Only built in the neon theme. ──
  function buildGrid() {
    const RINGS = 7, SEG = Math.max(56, arena.N * 16), SPOKES = Math.max(16, arena.N * 4), SUB = RINGS * 4;
    const pos = [];
    const push = (x1, z1, x2, z2) => { pos.push(...toThree(hAt, x1, z1, 0.04), ...toThree(hAt, x2, z2, 0.04)); };
    for (let ri = 1; ri <= RINGS; ri++) { const rr = (ri / RINGS) * R; let px = null, pz = null;
      for (let si = 0; si <= SEG; si++) { const a = (si / SEG) * Math.PI * 2, x = Math.cos(a) * rr, z = Math.sin(a) * rr; if (px !== null) push(px, pz, x, z); px = x; pz = z; } }
    for (let k = 0; k < SPOKES; k++) { const a = (k / SPOKES) * Math.PI * 2, cx = Math.cos(a), cz = Math.sin(a); let px = null, pz = null;
      for (let si = 0; si <= SUB; si++) { const rr = (si / SUB) * R, x = cx * rr, z = cz * rr; if (px !== null) push(px, pz, x, z); px = x; pz = z; } }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.LineBasicMaterial({ color: GRID, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending, depthWrite: false });
    root.add(new THREE.LineSegments(geo, mat));
    // GRID ROOM floor (deeper mine — The Wonderful End of the World's "Arcadia" level is a grid BOX, not just a grid floor): a
    // large faint SQUARE grid beyond the arena, receding into the black fog, so the table reads as sitting inside a Tron grid world.
    const far = R * 5, gstep = R * 0.5, baseY = hAt(R) - 0.25, fpos = [];
    for (let v = -far; v <= far + 1e-6; v += gstep) { fpos.push(-far, baseY, v, far, baseY, v, v, baseY, -far, v, baseY, far); }
    const fgeo = new THREE.BufferGeometry(); fgeo.setAttribute("position", new THREE.Float32BufferAttribute(fpos, 3));
    root.add(new THREE.LineSegments(fgeo, new THREE.LineBasicMaterial({ color: GRID, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false })));
  }

  function wallSeg(a, b, color, hgt, lift) {
    const dx = b.x - a.x, dy = b.y - a.y; const len = Math.hypot(dx, dy) || 0.001;
    const geo = new THREE.BoxGeometry(len, hgt, 0.35);
    let mesh;
    if (surfaces.wall.material) {   // per-surface material OVERRIDE (cfg.surfaces.wall) — keep the owner color, swap the PBR + optional bump
      mesh = new THREE.Mesh(geo, surfMat(surfaces.wall.material, surfaces.wall.bump, { color }));
    } else if (cfg.wallMaterial === "copper") {
      // COPPER play-face (worn) + PLASTIC backs/tips. Which long face is the PLAY side? world +Z face normal = (-dy,0,dx); the field
      // is inward (toward origin), so +Z is the play face when (-dy,-mx)·… i.e. (dy·mx - dx·my) > 0 at the wall midpoint.
      const { copper, plastic, copperDark } = wallMats(color);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const playPlusZ = (dy * mx - dx * my) > 0;
      // When denting is on, the PLAY face is the dark interior (the skin plane in front of it is the visible worn copper that recesses to
      // reveal this); otherwise the play face IS the bright worn copper. BoxGeometry group order: [+X, -X, +Y, -Y, +Z, -Z].
      const playMat = cfg.wallDent ? copperDark : copper;
      const mat = [plastic, plastic, plastic, plastic, playPlusZ ? playMat : plastic, playPlusZ ? plastic : playMat];
      mesh = new THREE.Mesh(geo, mat);
    } else {
      const mat = new THREE.MeshStandardMaterial({ color, metalness: 0.2, roughness: 0.6, emissive: new THREE.Color(color).multiplyScalar(neon ? 0.75 : 0.12) });
      mesh = new THREE.Mesh(geo, mat);
    }
    const cy = hgt / 2 + hAt(R) - 0.05 + (lift || 0);   // lift = the seam-nudge raise (0 when no override)
    mesh.position.set((a.x + b.x) / 2, cy, (a.y + b.y) / 2);
    mesh.rotation.y = segAngle(a, b);
    root.add(mesh);
    // NEON TRIM (neon): bright additive running-light tubes along the wall's TOP and BOTTOM edges, in the wall's color.
    if (neon) {
      const yt = cy + hgt / 2 - 0.03, yb = cy - hgt / 2 + 0.03;
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.Float32BufferAttribute([a.x, yt, a.y, b.x, yt, b.y, a.x, yb, a.y, b.x, yb, b.y], 3));
      root.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false })));
      trimSegs.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, yt, yb, color });
    }
    return mesh;
  }
  function buildWalls() {
    const WALL_BASE_H = 1.0;
    // SIDE-WALL TALL TAPER (cfg.wallSideHeight): raise the non-goal / closed "side" walls so they screen off the dead flanks, but EASE them
    // back down to the base height near their ends (the corners where they meet a player's goal field), so sight-lines into other fields stay
    // open. A box can't taper, so a tall side edge is subdivided into N sub-boxes whose heights follow a plateau-with-eased-ends profile.
    const sideH = (typeof cfg.wallSideHeight === "number" && isFinite(cfg.wallSideHeight) && cfg.wallSideHeight > WALL_BASE_H) ? cfg.wallSideHeight : 0;
    const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));      // smoothstep
    const taperProfile = (t) => { const r = 0.28; return Math.min(smooth(t / r), smooth((1 - t) / r)); };   // 0 at the ends, 1 across the middle plateau
    arena.edges.forEach((e, ei) => {
      const open = e.owner >= 0 && !closedSet.has(e.owner);
      const color = open ? seatColor(e.owner) : 0x39456b;
      const segs = open ? e.walls : [{ a: e.a, b: e.b }];   // closed/non-goal edges are solid full-edge walls
      // SEAM NUDGE (cfg.wallSeams): combine the global grow with this edge's per-edge override; applySeam returns IDENTITY when zero.
      const se = seams.edges[ei] || {};
      const es = { grow: seams.grow + (se.grow || 0), shiftIn: se.shiftIn || 0, lift: se.lift || 0 };
      // open goal edges stay at the base height (that's the field we must see into); only the side/closed edges get the tall taper.
      if (!open && sideH) {
        for (const w of segs) {
          const nw = applySeam(w.a, w.b, es);   // nudge the segment endpoints BEFORE subdividing the taper
          const N = 12;   // sub-boxes along the edge; each at its own tapered height (small steps read as a smooth ramp)
          for (let i = 0; i < N; i++) {
            const t0 = i / N, t1 = (i + 1) / N, tm = (t0 + t1) / 2;
            const a = { x: nw.a.x + (nw.b.x - nw.a.x) * t0, y: nw.a.y + (nw.b.y - nw.a.y) * t0 };
            const b = { x: nw.a.x + (nw.b.x - nw.a.x) * t1, y: nw.a.y + (nw.b.y - nw.a.y) * t1 };
            wallSeg(a, b, color, WALL_BASE_H + (sideH - WALL_BASE_H) * taperProfile(tm), nw.lift);
          }
        }
      } else {
        for (const w of segs) { const nw = applySeam(w.a, w.b, es); wallSeg(nw.a, nw.b, color, WALL_BASE_H, nw.lift); }
      }
    });
  }

  // ── PROGRESSIVE WALL DENTS (constants DENT_BAND / DENT_DEPTH / wdClock are declared up by the build call to avoid a TDZ) ──────────
  // one subdivided copper play-band plane per wall EDGE (not per taper sub-box), sitting just proud of the wall face; its vertices are
  // pushed inward where the ball strikes. Independent of the box/taper geometry → a handful of planes total, FPS-cheap.
  function buildWallDentPlanes() {
    const yB = hAt(R) - 0.05;   // wall bottom (matches wallSeg's base)
    const copperMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(wearTex ? 0xffffff : 0xb87333), map: wearTex || null, metalness: 1.0, roughness: 0.5, side: THREE.DoubleSide, vertexColors: true });
    if (copperMat.envMapIntensity != null) copperMat.envMapIntensity = 0.95;
    for (const e of arena.edges) {
      const a = e.a, b = e.b;
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) continue;
      const ax = dx / len, az = dy / len;                 // unit ALONG (sim x→world x, sim y→world z)
      let ix = -dy / len, iy = dx / len;                  // a perpendicular; flip it to point INWARD (toward the field / origin)
      if (ix * -((a.x + b.x) / 2) + iy * -((a.y + b.y) / 2) < 0) { ix = -ix; iy = -iy; }
      const nu = Math.max(4, Math.min(28, Math.round(len * 2.2))), nv = 5, vCount = nu * nv;
      const faceOff = WALL_FACE_HALF + SKIN_PROUD;   // the skin sits ON the wall's play face, a touch proud — NOT buried at the centre line
      const base = new Float32Array(vCount * 3), pos = new Float32Array(vCount * 3), uv = new Float32Array(vCount * 2);
      const col = new Float32Array(vCount * 3).fill(1);   // per-vertex tint (white = unworn); darkens with dent depth so wear READS at any angle
      for (let j = 0; j < nv; j++) { const v = (j / (nv - 1)) * DENT_BAND;
        for (let i = 0; i < nu; i++) { const u = (i / (nu - 1)) * len, k = j * nu + i;
          const wx = a.x + ax * u + ix * faceOff, wy = yB + v, wz = a.y + az * u + iy * faceOff;
          base[k * 3] = wx; base[k * 3 + 1] = wy; base[k * 3 + 2] = wz;
          pos[k * 3] = wx; pos[k * 3 + 1] = wy; pos[k * 3 + 2] = wz;
          uv[k * 2] = i / (nu - 1); uv[k * 2 + 1] = j / (nv - 1);
        } }
      const idx = [];
      for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) { const k = j * nu + i; idx.push(k, k + nu, k + 1, k + 1, k + nu, k + nu + 1); }
      const geo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(pos, 3);   // REFERENCE (mutable) — dents re-upload in place
      geo.setAttribute("position", posAttr);
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      const colAttr = new THREE.BufferAttribute(col, 3); geo.setAttribute("color", colAttr);
      geo.setIndex(idx);
      if (geo.computeVertexNormals) geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, copperMat); mesh.frustumCulled = false; root.add(mesh);
      wallDentPlanes.push({ a, len, ax, az, ix, iy, nu, nv, base, pos, posAttr, col, colAttr, geo, dents: makeWallDents(nu, nv, { radius: 0.13, maxDepth: 1 }), cool: 0 });
    }
  }
  // each frame: a live marble moving INTO a wall's play band adds a dent at the contact point; any dented plane re-displaces + re-normals.
  function updateWallDents(snap, dtMs) {
    if (!wallDentPlanes.length) return;
    wdClock += (typeof dtMs === "number" && isFinite(dtMs)) ? dtMs : 16.7;
    const rad = cfg.marbleRadius, vHit = Math.max(0, Math.min(1, rad / DENT_BAND));
    for (const m of snap.marbles) {
      if (m.state !== 1) continue;                               // only live, moving balls dent
      for (const p of wallDentPlanes) {
        const approach = -((m.vx || 0) * p.ix + (m.vy || 0) * p.iy);   // speed component INTO the wall (toward -inward)
        if (approach < 3) continue;                              // not driving into this wall → no impact
        if (wdClock - p.cool < 45) continue;                     // light per-plane cooldown (a resting ball won't pass the approach gate anyway)
        let t = ((m.x - p.a.x) * p.ax + (m.y - p.a.y) * p.az) / p.len;   // projection along the edge, normalized
        if (t < -0.02 || t > 1.02) continue;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const cx = p.a.x + p.ax * p.len * t, cy = p.a.y + p.az * p.len * t;
        if (Math.hypot(m.x - cx, m.y - cy) > rad + 0.16) continue;   // not actually touching the face
        if (p.dents.add(t, vHit, Math.max(0.05, Math.min(0.35, approach * 0.02)))) p.cool = wdClock;
      }
    }
    for (const p of wallDentPlanes) {
      if (!p.dents.dirty) continue;
      const dp = p.dents.depths, base = p.base, pos = p.pos, col = p.col;
      for (let k = 0; k < dp.length; k++) {
        const f = dp[k], d = f * DENT_DEPTH;
        pos[k * 3] = base[k * 3] - p.ix * d; pos[k * 3 + 2] = base[k * 3 + 2] - p.iy * d;   // push the vertex inward (into the wall)
        col[k * 3] = 1 - f * 0.55; col[k * 3 + 1] = 1 - f * 0.70; col[k * 3 + 2] = 1 - f * 0.76;   // darken (warm scuff) so a dent reads even head-on
      }
      p.posAttr.needsUpdate = true; p.colAttr.needsUpdate = true; if (p.geo.computeVertexNormals) p.geo.computeVertexNormals();
      p.dents.clearDirty();
    }
  }
  function buildGoalPockets() {
    const out = [];
    for (const e of arena.edges) {
      if (e.owner < 0 || closedSet.has(e.owner)) continue;
      const g = e.goal; const color = seatColor(e.owner);
      const geo = new THREE.BoxGeometry(g.width, 0.08, cfg.captureBandDepth * 1.6);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55 });
      const mesh = new THREE.Mesh(geo, mat);
      const cx = g.center.x + g.outward.x * cfg.captureBandDepth * 0.6, cy = g.center.y + g.outward.y * cfg.captureBandDepth * 0.6;
      mesh.position.set(cx, hAt(R) + 0.02, cy);
      mesh.rotation.y = -Math.atan2(g.outward.y, g.outward.x) + Math.PI / 2;
      root.add(mesh); out.push({ mesh, seat: e.owner });
    }
    return out;
  }

  // ── optional BLOOM (neon theme): an UnrealBloom pass makes the emissive props/grid/marbles actually glow. The composer classes
  // are INJECTED via opts.postfx (game.html imports them from esm.sh) so this module stays import-pure; skipped headless + min-fx. ──
  let composer = null;
  if (neon && !minFx && o.postfx && o.postfx.EffectComposer && o.postfx.RenderPass && o.postfx.UnrealBloomPass) {
    try {
      const { EffectComposer, RenderPass, UnrealBloomPass } = o.postfx;
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), RIG.bloom.strength, RIG.bloom.radius, RIG.bloom.threshold));   // strength, radius, threshold — bloom the bright neon vividly, keep black black
    } catch (_e) { composer = null; }   // fail-open: any addon hiccup → plain render
  }

  // frame loop input
  function update(snap, dtMs) {
    // marbles
    let n = 0;
    const seen = new Set();
    _riders = (snap.riders && snap.riders.length) ? new Map(snap.riders.map((rr) => [rr.id, rr])) : null;   // this frame's rail riders (lift onto the tube)
    for (const m of snap.marbles) {
      const r = Math.hypot(m.x, m.y);
      const inst = n++;
      idToInstance.set(m.id, inst); seen.add(m.id);
      const fx = juice.targetFx ? juice.targetFx("m" + m.id) : null;
      const lift = (m.state === 2 ? 0.3 : 0);  // captured marbles hop a touch
      const ride = riderOffset(m.id);          // a RIDING marble is lifted onto the raised rail tube (0 otherwise)
      const yFloor = hAt(r) + ride, yTop = yFloor + cfg.marbleRadius + lift;
      const flash = (fx && fx.flash && fx.flash.amt > 0) ? fx.flash.amt : 0;
      if (field) {
        const sc = fx && fx.scale ? Math.max(fx.scale.x, fx.scale.y) : 1;      // billboards are uniform-scaled
        field.setInstance(inst, m.x, yTop, yFloor, m.y, sc, seatColor(m.owner), flash);
      } else {
        _v.set(m.x, yTop, m.y);
        const sc = fx && fx.scale ? fx.scale : { x: 1, y: 1, z: 1 };
        _s.set(sc.x, sc.y, sc.z);
        _m4.compose(_v, _q, _s); marbles.setMatrixAt(inst, _m4);
        _c.setHex(seatColor(m.owner));
        if (flash > 0) _c.lerp(new THREE.Color(0xffffff), flash);
        if (marbles.instanceColor) marbles.setColorAt(inst, _c);
      }
    }
    if (field) field.commit(n);
    else { marbles.count = n; marbles.instanceMatrix.needsUpdate = true; if (marbles.instanceColor) marbles.instanceColor.needsUpdate = true; }
    if (trailLines) updateTrails(snap);   // neon comet tails behind the live marbles
    updateWallDents(snap, dtMs);          // accrue progressive copper dents where balls strike the walls (no-op when disabled)

    // position goalie paddles from the snapshot (tangent offset along each edge, inset inside the goal line)
    if (snap.paddles) {
      for (const p of paddles) {
        const pos = snap.paddles[p.seat] || 0; const g = p.g;
        const cx = g.center.x + g.outward.x * (-cfg.paddleInset) + g.dir.x * pos;
        const cy = g.center.y + g.outward.y * (-cfg.paddleInset) + g.dir.y * pos;
        p.mesh.position.set(cx, hAt(arena.radius) + 0.28, cy);
        // knocked-out goalie (Penguin Wars stun): tip the bar over + dim it so it reads as "down"
        const stun = snap.stunned && snap.stunned[p.seat];
        const ptlt = snap.tilted && snap.tilted[p.seat];
        p.mesh.rotation.z = stun ? 1.1 : 0;
        if (p.mat && p.mat.emissive) p.mat.emissive.setHex(seatColor(p.seat)).multiplyScalar((stun || ptlt) ? 0.05 : (p.seat === seat ? 0.5 : 0.22));
        // goalie skin: advance an active explosion; when a burst finishes, REFORM the intact skin. `_pos` feeds the hit→(u,v) map in onEvent.
        p._pos = pos;
        if (p.skin) { p.skin.update(dtMs); if (p._wasExploding && !p.skin.exploding) p.skin.reset(); p._wasExploding = p.skin.exploding; }
      }
    }

    // position + rotate the pivoting flippers from the snapshot angles (each bat pivots at its base about the vertical axis)
    if (snap.flippers) {
      for (const fl of flippers) {
        const angs = snap.flippers[fl.seat]; if (!angs) continue;
        const phi = angs[fl.si], g = fl.g, sObj = fl.s, dir = g.dir, inward = sObj.inward, sd = fl.sd, toward = -sd;
        const px = g.center.x + dir.x * (sd * fl.pivotOff) + inward.x * cfg.flipperInset;
        const py = g.center.y + dir.y * (sd * fl.pivotOff) + inward.y * cfg.flipperInset;
        const ax = (dir.x * toward) * Math.cos(phi) + inward.x * Math.sin(phi);
        const ay = (dir.y * toward) * Math.cos(phi) + inward.y * Math.sin(phi);
        fl.pivot.position.set(px, hAt(arena.radius) + 0.25, py);
        fl.pivot.rotation.y = -Math.atan2(ay, ax);
        const ftlt = snap.tilted && snap.tilted[fl.seat];
        if (fl.mat.emissive) fl.mat.emissive.setHex(seatColor(fl.seat)).multiplyScalar(ftlt ? 0.05 : (fl.seat === seat ? 0.5 : 0.22));
      }
    }

    // pinball furniture: spin the spinners (about the HORIZONTAL lane axle), hide dropped targets (instanced → scale to 0)
    for (const sm of spinnerMeshes) sm.mesh.rotation.x += dtMs * 0.004;
    updateRunners(dtMs);   // chase the running-lights along the wall trim
    updateEmitters(dtMs);  // advance the decorative particle emitters (no-op when cfg.emitters absent)
    updateIndicators(snap, dtMs);  // stock readouts (from snap.counts) + chase strips (no-op when cfg.indicators absent)
    // hit-flash: decay + apply the one-scalar glow/pop to the individual furniture (spinner blades, saucer/magnet rings)
    flash.tick(dtMs);
    for (const fm of flashMeshes) { flash.applyEmissive(fm.mesh, fm.key, fm.baseHex, fm.baseMul); const s = flash.scaleOf(fm.key); fm.mesh.scale.setScalar(s); }
    for (const td of targetDrops) {
      const wantShown = !td.o._dropped;
      if (wantShown !== td.shown) {
        td.shown = wantShown;
        if (wantShown) td.inst.setMatrixAt(td.idx, td.base);
        else { _m4.compose(ZERO, _q, ZERO); td.inst.setMatrixAt(td.idx, _m4); }
        td.inst.instanceMatrix.needsUpdate = true;
      }
    }

    // pulse goal pockets by how full that seat is (more marbles = brighter danger)
    for (const p of pockets) { const owned = snap.counts[p.seat] || 0; p.mesh.material.opacity = 0.3 + Math.min(0.5, owned * 0.06) + Math.sin(snap.t * 0.004 + p.seat) * 0.08; }

    // charge wind-up tell: read the live sim's public telegraph (sim.charges()) and draw/animate the lane glow (fail-open if unwired)
    chargeTell.update(chargeSim, dtMs);

    // juice particles + trauma² camera shake
    const dts = dtMs / 1000;
    juice.tick(dts);
    const off = juice.camOffset ? juice.camOffset() : { x: 0, y: 0, z: 0 };
    trauma = Math.max(0, trauma - 1.3 * dts);
    const ta = trauma * trauma, tt = (snap.t || 0) * 0.03, mo = R * 0.05;
    const sx = Math.sin(tt * 1.7) * ta * mo, sz = Math.sin(tt * 2.3 + 1.7) * ta * mo, sy = Math.sin(tt * 3.1) * ta * mo * 0.5;
    camera.position.set(off.x + sx, camState.height + off.y + sy, camState.dist + off.z + sz);
    camera.lookAt(0, camState.lookY, 0);
  }

  // ── trauma-based camera shake (Pummel Party CameraShake): one trauma scalar, shake ∝ trauma², linear decay. Small knocks stay
  // subtle, big ones punch. Replaces per-call magnitude stacking; juice3d still does the particle bursts/flashes. ──
  let trauma = 0;
  const addTrauma = (a) => { trauma = Math.min(1, trauma + a); };

  // drive the goalie skin from a sim impact: map the world hit (x,y) to the bar's LOCAL (u,v) and crush a cluster of cells there.
  function goalieHit(st, ex, ey, amt) {
    const p = paddleBySeat.get(st); if (!p || !p.skin || p.skin.exploding || ex == null) return;
    const gc = p.g, inset = cfg.paddleInset;
    const gcx = gc.center.x + gc.outward.x * (-inset), gcy = gc.center.y + gc.outward.y * (-inset);
    const along = (ex - gcx) * gc.dir.x + (ey - gcy) * gc.dir.y;      // the impact's coord along the goal edge
    const v = Math.max(-1, Math.min(1, (along - (p._pos || 0)) / ((p.len / 2) || 1)));   // minus the bar's position = local along-coord
    p.skin.damageAt(0.25, v, 0.3, amt);                               // u 0.25 = the visible TOP of the bar; crush a cluster around the hit
  }

  // spawn FX from a sim capture/bounce event (called by the client)
  function onEvent(e) {
    if (e.x != null && (e.type === "spinner" || e.type === "saucer" || e.type === "magnet")) flash.hit(posKey(e.x, e.y));   // pulse the furniture
    if (e.type === "capture") {
      const color = hex(seatColor(e.to));
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 24, color, speed: 7, life: 0.7, gravity: -5 });
      addTrauma(0.4);
      juice.flashTarget("m" + e.id, { color: "#ffffff", hold: 0.06, fade: 0.3 });
      // CONCEDE → the beaten goalie's skin blows apart (reforms when the burst ends, in update). e.to = the conceding seat's goal.
      if (cfg.goalieExplode) { const pp = paddleBySeat.get(e.to); if (pp && pp.skin && !pp.skin.exploding) pp.skin.explode({ speed: 9, up: 6, gravity: 20, ms: 1100 }); }
    } else if (e.type === "stun") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 20, color: "#fff2a8", speed: 7, life: 0.6, gravity: -4 });
      addTrauma(e.seat === seat ? 0.6 : 0.3);
      goalieHit(e.seat, e.x, e.y, 0.7);        // a knockout crushes the skin harder (toward holes)
    } else if (e.type === "paddle") {
      const color = hex(seatColor(e.seat));
      juice.burst(...toThree(hAt, e.x, e.y, 0.25), { n: 10, color, speed: 5, life: 0.4, gravity: -5 });
      if (e.seat === seat) addTrauma(0.22);
      goalieHit(e.seat, e.x, e.y, 0.35);       // a deflection dents the skin a little (progressive battle damage)
    } else if (e.type === "flipper") {
      const color = hex(seatColor(e.seat));
      juice.burst(...toThree(hAt, e.x, e.y, 0.25), { n: 12, color, speed: 6, life: 0.4, gravity: -5 });
      if (e.seat === seat) addTrauma(0.26);
    } else if (e.type === "bumper") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 14, color: "#ffd35c", speed: 6, life: 0.4, gravity: -5 });
      addTrauma(0.18);
    } else if (e.type === "slingshot") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 14, color: "#ff6ec7", speed: 7, life: 0.4, gravity: -5 });
      addTrauma(0.16);
    } else if (e.type === "timemirror") {
      const color = hex(seatColor((e.by != null && e.by >= 0) ? e.by : 0));
      juice.burst(...toThree(hAt, e.x, e.y, 0.4), { n: 18, color, speed: 7, life: 0.5, gravity: -4 });
      flash.hit(posKey(e.x, e.y));                                   // pulse the mirror ring
      juice.flashTarget("m" + e.id, { color, hold: 0.08, fade: 0.4 });   // the marble takes the mirror owner's tint = the "frequency shift" / ownership stamp
      addTrauma(0.2);
    } else if (e.type === "spinner") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.25), { n: 6, color: "#4fe3ff", speed: 3, life: 0.3, gravity: -3 });
    } else if (e.type === "saucer") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 18, color: "#4fe3ff", speed: 6, life: 0.6, gravity: -4 });
      addTrauma(0.22);
    } else if (e.type === "magnet") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.2), { n: 4, color: "#ff4fa3", speed: 2, life: 0.3, gravity: -2 });
    } else if (e.type === "target") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 12, color: "#ff5252", speed: 5, life: 0.4, gravity: -5 });
      addTrauma(0.12);
    } else if (e.type === "post") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.2), { n: 4, color: "#cfe0ff", speed: 3, life: 0.2, gravity: -4 });
    } else if (e.type === "bounce") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.2), { n: 4, color: "#ffffff", speed: 3, life: 0.22, gravity: -4 });
    } else if (e.type === "bankComplete") {
      const color = hex(seatColor(e.by || 0));
      juice.burst(...toThree(hAt, e.x, e.y, 0.4), { n: 28, color, speed: 8, life: 0.8, gravity: -4 });
      addTrauma(0.45);
    } else if (e.type === "tilt") {
      addTrauma(0.7);              // the table shakes when you over-nudge
    } else if (e.type === "nudge") {
      if (e.seat === seat) addTrauma(0.14);
    } else if (e.type === "railEnter") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 10, color: "#6fe0ff", speed: 5, life: 0.4, gravity: -3 });   // caught by a rescue rail
      addTrauma(0.16);
    } else if (e.type === "railExit") {
      juice.burst(...toThree(hAt, e.x, e.y, 0.3), { n: 14, color: "#6fe0ff", speed: 7, life: 0.5, gravity: -4 });   // dropped back onto the table
      addTrauma(0.2);
    } else if (e.type === "win") {
      addTrauma(0.95);
      // WIN CELEBRATION: a ring of owner-colored neon fireworks + a white centre pop (reads in both themes; blooms in neon).
      const wc = hex(seatColor(e.seat != null ? e.seat : 0));
      for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; juice.burst(Math.cos(a) * R * 0.33, hAt(0) + 0.6, Math.sin(a) * R * 0.33, { n: 26, color: wc, speed: 11, life: 1.2, gravity: -3 }); }
      juice.burst(0, hAt(0) + 0.8, 0, { n: 40, color: "#ffffff", speed: 9, life: 1.0, gravity: -2 });
    }
  }

  function showAim(path) {
    for (let i = 0; i < aimDots.length; i++) {
      const p = path && path[i];
      aimDots[i].visible = !!p;
      if (p) { const r = Math.hypot(p.x, p.y); aimDots[i].position.set(p.x, hAt(r) + cfg.marbleRadius + 0.05, p.y); aimDots[i].material.opacity = 0.6 * (1 - i / aimDots.length); }
    }
  }

  function resize(w, hgt) { renderer.setSize(w, hgt, false); if (composer) composer.setSize(w, hgt); camera.aspect = w / hgt; camera.updateProjectionMatrix(); }
  function render() { if (composer) composer.render(); else renderer.render(scene, camera); }

  // free GL resources on teardown — the client relaunches on every menu start, so without this each match leaks a scene + GL context.
  function dispose() {
    try { for (const p of paddles) if (p.skin && p.skin.dispose) p.skin.dispose(); } catch (_e) {}
    try { if (railFx && railFx.dispose) railFx.dispose(); } catch (_e) {}
    try { scene.traverse((obj) => { if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose(); const mm = obj.material; if (mm) (Array.isArray(mm) ? mm : [mm]).forEach((x) => { try { x && x.dispose && x.dispose(); } catch (_e) {} }); }); } catch (_e) {}
    try { renderer.dispose(); } catch (_e) {}
  }

  return { scene, camera, renderer, root, update, onEvent, showAim, resize, render, juice, idToInstance, dispose,
    setChargeSim, chargeTell,
    // map a screen ray to the sim plane (for picking a marble to flick) — returns sim {x,y} on the floor
    screenToSim(nx, ny) {
      const ray = new THREE.Raycaster();
      ray.setFromCamera({ x: nx, y: ny }, camera);
      // intersect the y = hAt(0) plane approximately (use mid-height); good enough for pick
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(hAt(R) + cfg.marbleRadius));
      const hit = new THREE.Vector3();
      if (!ray.ray.intersectPlane(plane, hit)) return null;
      // undo root rotation to get sim coords
      const inv = root.rotation.y; const cs = Math.cos(-inv), sn = Math.sin(-inv);
      return { x: hit.x * cs - hit.z * sn, y: hit.x * sn + hit.z * cs };
    } };
}
