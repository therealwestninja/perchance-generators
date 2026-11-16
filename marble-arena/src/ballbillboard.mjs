// marble-arena/src/ballbillboard.mjs — CHEAP steel-ball rendering: each marble is ~2 billboards instead of a lit sphere.
//   • ground-shadow quad  — one shared radial-gradient texture on a flat instanced disc (mined from cardsim/render/contactShadow.mjs)
//   • upper round ball     — a GPU camera-facing billboard, per-instance color, with a baked chrome-ball shade + reflection smear
//                            (mined from cardsim/render/grassbillboard.mjs billboard vertex shader + per-instance attributes)
// The ball is a REFLECTION SMEAR with a per-user COLOR shader: the body luminance is tinted by the owner color; the specular
// smear stays white (it's a separate texture channel added on top), so every player's ball is a differently-coloured chrome bead.
//
// ALL balls = 2 draw calls total (1 instanced shadow + 1 instanced billboard), unlit, 2 tris each — vs a 280-tri lit sphere.
// THREE is INJECTED (esm.sh in the browser, a stub in node). Textures are DataTextures (no <canvas>, CSP-safe, node-constructible).
// `node src/ballbillboard.mjs` self-tests the pure texture-encode math (the shader itself is proven in the browser pane).

// ── bake the chrome-ball texture into raw RGBA bytes (no canvas). Channels:
//    R = shaded body luminance (gets multiplied by the owner color)   G = white specular + reflection smear (added on top)
//    B = unused(0)                                                     A = disc coverage (hard round edge, AA'd)
// Light from upper-left toward the viewer; the "smear" is a vertical chrome streak beside the hot specular dot.
export function encodeBallPixels(size) {
  const s = size || 96;
  const d = new Uint8Array(s * s * 4);
  // light direction (upper-left, toward camera), normalized
  let lx = -0.42, ly = 0.52, lz = 0.74; const ll = Math.hypot(lx, ly, lz); lx /= ll; ly /= ll; lz /= ll;
  for (let py = 0; py < s; py++) {
    for (let px = 0; px < s; px++) {
      const nx = ((px + 0.5) / s) * 2 - 1;
      const ny = -(((py + 0.5) / s) * 2 - 1);     // +y up in texel space
      const r2 = nx * nx + ny * ny;
      const i = (py * s + px) * 4;
      if (r2 >= 1) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; continue; }
      const nz = Math.sqrt(1 - r2);                // hemisphere normal (sphere impostor)
      const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
      let body = 0.22 + 0.78 * Math.pow(diff, 0.85);
      body *= 0.58 + 0.42 * nz;                     // rim darkening (fresnel-ish) for a rounded read
      // specular: reflect the view dir (0,0,1) about the normal, dot with light, tight power
      const rx = 2 * nz * nx, ry = 2 * nz * ny, rz = 2 * nz * nz - 1;
      const sp = Math.max(0, rx * lx + ry * ly + rz * lz);
      let spec = Math.pow(sp, 36);
      // reflection SMEAR: a soft vertical chrome streak beside the highlight (upper area), falls off in x, broad in y
      const streakX = Math.max(0, 1 - Math.abs(nx - (-0.26)) / 0.16);
      const streakY = Math.max(0, (ny + 0.1) / 1.1);     // brighter toward the top
      const smear = Math.pow(streakX, 1.6) * Math.pow(streakY, 1.3) * 0.55;
      spec = Math.min(1, spec + smear);
      const cov = Math.min(1, (1 - r2) / 0.06);          // ~3-texel AA ring at the rim
      d[i] = Math.max(0, Math.min(255, (body * 255) | 0));
      d[i + 1] = Math.max(0, Math.min(255, (spec * 255) | 0));
      d[i + 2] = 0;
      d[i + 3] = Math.max(0, Math.min(255, (cov * 255) | 0));
    }
  }
  return { data: d, size: s };
}

// bake the soft ground-shadow disc: white radial gradient in ALPHA only (the material colours it dark). contactShadow.mjs idiom.
export function encodeShadowPixels(size) {
  const s = size || 64;
  const d = new Uint8Array(s * s * 4);
  for (let py = 0; py < s; py++) {
    for (let px = 0; px < s; px++) {
      const nx = ((px + 0.5) / s) * 2 - 1, ny = ((py + 0.5) / s) * 2 - 1;
      const r = Math.hypot(nx, ny);
      const i = (py * s + px) * 4;
      // gradient: 1 at centre → 0.55 at mid → 0 at edge (contactShadow.mjs stops)
      const a = r >= 1 ? 0 : (r < 0.55 ? 1 - (r / 0.55) * 0.45 : 0.55 * (1 - (r - 0.55) / 0.45));
      d[i] = d[i + 1] = d[i + 2] = 255;
      d[i + 3] = Math.max(0, Math.min(255, (Math.max(0, a) * 255) | 0));
    }
  }
  return { data: d, size: s };
}

function dataTex(THREE, enc) {
  const t = new THREE.DataTexture(enc.data, enc.size, enc.size, THREE.RGBAFormat, THREE.UnsignedByteType);
  if (THREE.LinearFilter != null) { t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; }
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

const VERT = `
attribute vec3 aColor;
varying vec2 vUv; varying vec3 vColor;
void main() {
  vUv = uv; vColor = aColor;
  // instance translation (local to this mesh's parent), lifted to world through modelMatrix (our arena root is rotated)
  vec3 base = (modelMatrix * vec4(instanceMatrix[3].x, instanceMatrix[3].y, instanceMatrix[3].z, 1.0)).xyz;
  // the quad's scaled offset (w=0 drops the translation) → its magnitude is the per-instance radius
  vec3 loc = (instanceMatrix * vec4(position, 0.0)).xyz;
  // camera right/up in WORLD space (columns of the view matrix) → always faces the camera, immune to the root rotation
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 world = base + right * loc.x + up * loc.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
}`;

const FRAG = `
precision highp float;
uniform sampler2D uMap;
varying vec2 vUv; varying vec3 vColor;
void main() {
  vec4 t = texture2D(uMap, vUv);
  if (t.a < 0.5) discard;                      // crisp round edge, no transparency sort
  vec3 body = vColor * (0.18 + 0.82 * t.r);    // owner-coloured shaded body
  vec3 smear = vec3(t.g);                       // white specular + reflection smear, added on top
  gl_FragColor = vec4(body + smear, 1.0);
}`;

/**
 * makeBallField(THREE, { max, radius, minFx }) → a 2-billboard ball renderer.
 *   .shadow / .ball  — the two InstancedMeshes (add both to your arena root)
 *   .setInstance(i, x, yTop, yFloor, z, scale, colorHex, flashAmt) — place ball i this frame
 *   .commit(count)   — upload & set the visible instance count
 * Replaces one lit-sphere InstancedMesh with two unlit instanced billboards (shadow + chrome ball).
 */
export function makeBallField(THREE, opts) {
  const o = opts || {};
  const max = Math.max(8, o.max || 64);
  const radius = o.radius || 0.42;
  const minFx = !!o.minFx;

  const ballTex = dataTex(THREE, encodeBallPixels(minFx ? 64 : 96));
  const shadTex = dataTex(THREE, encodeShadowPixels(minFx ? 48 : 64));

  // ── upper ball billboard: instanced unit quad + ShaderMaterial, per-instance color via aColor ──
  const ballGeo = new THREE.PlaneGeometry(2, 2);   // ±1 × scale(=radius) → diameter 2·radius, matches the old sphere
  const aColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3);
  ballGeo.setAttribute("aColor", aColor);
  const ballMat = new THREE.ShaderMaterial({ uniforms: { uMap: { value: ballTex } }, vertexShader: VERT, fragmentShader: FRAG, transparent: false, depthWrite: true, depthTest: true });
  const ball = new THREE.InstancedMesh(ballGeo, ballMat, max);
  ball.frustumCulled = false; ball.renderOrder = 3;
  ball.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  // ── ground shadow: instanced flat disc, one shared gradient alphaMap, dark, laid on XZ ──
  const shadGeo = new THREE.CircleGeometry(1, minFx ? 12 : 20);
  shadGeo.rotateX(-Math.PI / 2);                   // lie flat on the floor
  const shadMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false, map: shadTex, alphaMap: shadTex });
  shadMat.polygonOffset = true; shadMat.polygonOffsetFactor = -1; shadMat.polygonOffsetUnits = -1;
  const shadow = new THREE.InstancedMesh(shadGeo, shadMat, max);
  shadow.frustumCulled = false; shadow.renderOrder = 1;
  shadow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _c = new THREE.Color();
  const WHITE = new THREE.Color(0xffffff);

  function setInstance(i, x, yTop, yFloor, z, scale, colorHex, flashAmt) {
    const sc = (scale || 1) * radius;
    // ball billboard: translation only (billboard faces camera in the shader); uniform scale = radius
    _p.set(x, yTop, z); _s.set(sc, sc, sc); _m.compose(_p, _q, _s); ball.setMatrixAt(i, _m);
    _c.setHex(colorHex); if (flashAmt > 0) _c.lerp(WHITE, flashAmt);
    aColor.setXYZ(i, _c.r, _c.g, _c.b);
    // shadow: on the floor, slightly larger than the ball, a touch smaller when the ball lifts
    const lift = Math.max(0, yTop - yFloor - radius);
    const ss = sc * 1.55 * (1 - Math.min(0.5, lift * 0.5));
    _p.set(x, yFloor + 0.02, z); _s.set(ss, 1, ss); _m.compose(_p, _q, _s); shadow.setMatrixAt(i, _m);
  }

  function commit(count) {
    ball.count = count; shadow.count = count;
    ball.instanceMatrix.needsUpdate = true; shadow.instanceMatrix.needsUpdate = true;
    aColor.needsUpdate = true;
  }

  function dispose() { ballGeo.dispose(); shadGeo.dispose(); ballMat.dispose(); shadMat.dispose(); ballTex.dispose(); shadTex.dispose(); }

  return { ball, shadow, aColor, setInstance, commit, dispose, ballTex, shadTex };
}

// ── guarded self-test — `node src/ballbillboard.mjs` (pure texture-encode math; shader proven in the browser pane) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/ballbillboard.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const S = 96, enc = encodeBallPixels(S);
  const at = (d, px, py) => { const i = (py * S + px) * 4; return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] }; };
  const c = at(enc.data, S / 2, S / 2);          // centre
  ok(enc.data.length === S * S * 4, "ball texture is S×S RGBA");
  ok(c.a === 255, "centre is fully covered");
  ok(c.r > 80, "centre body is lit (R channel)");
  ok(c.b === 0, "blue channel unused");
  const corner = at(enc.data, 1, 1);             // outside the disc
  ok(corner.a === 0, "corners are transparent (round disc)");
  // a bright specular/smear pixel exists in the upper-left quadrant (G channel)
  let maxG = 0, foundUpper = false;
  for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) { const q = at(enc.data, px, py); if (q.g > maxG) maxG = q.g; if (q.g > 150 && py < S / 2 && px < S / 2) foundUpper = true; }
  ok(maxG > 180, "a hot specular/smear exists (G channel)");
  ok(foundUpper, "specular smear sits in the upper-left (lit side)");
  // coverage is a round disc: count covered texels ≈ π/4 of the square (±8%)
  let covered = 0; for (let i = 3; i < enc.data.length; i += 4) if (enc.data[i] > 127) covered++;
  const frac = covered / (S * S), ideal = Math.PI / 4;
  ok(Math.abs(frac - ideal) < 0.08, "coverage ≈ π/4 (a circle), got " + frac.toFixed(3));
  // shadow gradient: opaque centre → transparent edge, monotone
  const se = encodeShadowPixels(64), SS = 64;
  const sat = (px, py) => se.data[(py * SS + px) * 4 + 3];
  ok(sat(32, 32) > 200, "shadow centre opaque");
  ok(sat(1, 1) === 0, "shadow corner transparent");
  ok(sat(32, 32) > sat(32, 50) && sat(32, 50) > sat(32, 62), "shadow alpha falls off outward");

  if (fails) { console.log("ballbillboard.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("ballbillboard.mjs self-test PASSED — chrome-ball texture (tinted body + white reflection smear + round disc) and soft ground-shadow gradient.");
}
