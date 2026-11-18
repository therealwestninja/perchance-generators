// marble-arena/engine/skinmaterial.mjs — MATERIAL presets for the scutoid skin (scutoidskin/scutoidrender), so an object reads as a
// real material: a crumpled TIN-FOIL ball, a COPPER plate that patinas + dents over a match, steel, gold, plastic, or organic FLESH
// (the strawberry). Pure DATA only (no THREE, no DOM) — the renderer interprets these into a MeshStandardMaterial + an env reflection
// + a per-cell crumple + an interior colour. A separate `agedMaterial(name, age)` ages a material over a match (copper roughens,
// darkens to patina, and dents deeper). Deterministic, fail-open.
//
// A preset:
//   color          base albedo (hex). For a METAL this is the reflectance tint; for a dielectric it's the diffuse colour.
//   metalness      0 dielectric … 1 metal. Metals NEED an env map to read (reflections carry the look) — the renderer supplies one.
//   roughness      0 mirror … 1 fully diffuse.
//   crumple        0 smooth … 1 heavily creased: per-cell normal/vertex jitter the renderer bakes in (the tin-foil crinkle).
//   vertexColors   keep the scutoid dermal palette (organic) or ignore it for a uniform material (metals).
//   envIntensity   reflection strength multiplier.
//   interiorColor  the colour of a cell's EXPOSED inside (revealed by a dent/hole) — darker for metal, fleshy for organic.
//   interiorRough  roughness of that interior.
//   seamColor      the grout BETWEEN cells (fills the seams so they don't read as black voids).
//   organic        true → the renderer gives the interior the strawberry look (Voronoi flesh relief + a wet juice sheen).
//   juice          0..1 wetness/sheen on exposed interior (clear-coat-ish). metals use a faint value (oily), flesh a high one.
//   aged           optional { roughness, color, crumple, dentScale } — the fully-aged (age=1) target the match wears toward.
//   dentScale      a multiplier the damage system reads to deepen dents for this material (foil crushes easily; steel resists).

const _hex = (v, d) => (typeof v === "number" && isFinite(v) && v >= 0) ? (v >>> 0) : d;
const _01 = (v, d) => { const x = +v; return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : d; };

export const MATERIALS = {
  // a crumpled aluminium/tin-foil ball: full metal, mid roughness, HEAVY crumple; the cell faceting + creases + reflections do the work.
  foil: { color: 0xdfe4ea, metalness: 1.0, roughness: 0.34, crumple: 0.7, vertexColors: false, envIntensity: 1.1, interiorColor: 0x6d737e, interiorRough: 0.55, seamColor: 0x3a3e46, organic: false, juice: 0.08, dentScale: 1.4,
    aged: { roughness: 0.46, color: 0xcdd2da, crumple: 0.95, dentScale: 1.7 } },        // more crushed + a little duller as it takes hits
  // copper: metal, warmer, patinas green + roughens + dents MORE as a match progresses.
  copper: { color: 0xc07a3e, metalness: 1.0, roughness: 0.44, crumple: 0.22, vertexColors: false, envIntensity: 0.95, interiorColor: 0x5a3822, interiorRough: 0.6, seamColor: 0x2e2015, organic: false, juice: 0.05, dentScale: 1.0,
    aged: { roughness: 0.66, color: 0x5f8f74, crumple: 0.5, dentScale: 1.5 } },          // oxidised teal patina, rougher, more dinged
  // brushed steel: tougher (resists denting), cooler, less crumple.
  steel: { color: 0xb7c0cc, metalness: 1.0, roughness: 0.38, crumple: 0.12, vertexColors: false, envIntensity: 1.0, interiorColor: 0x6a7079, interiorRough: 0.5, seamColor: 0x343a44, organic: false, juice: 0.04, dentScale: 0.6,
    aged: { roughness: 0.52, color: 0xa7b0bc, crumple: 0.22, dentScale: 0.7 } },
  gold: { color: 0xd4af37, metalness: 1.0, roughness: 0.36, crumple: 0.18, vertexColors: false, envIntensity: 1.05, interiorColor: 0x7a6320, interiorRough: 0.5, seamColor: 0x3a2f12, organic: false, juice: 0.05, dentScale: 1.1,
    aged: { roughness: 0.42, color: 0xc8a533, crumple: 0.28, dentScale: 1.2 } },
  // a dielectric plastic (the goalie as a toy): no env dependence, flat colour, no crumple.
  plastic: { color: 0x3a8fff, metalness: 0.0, roughness: 0.42, crumple: 0.0, vertexColors: false, envIntensity: 0.4, interiorColor: 0x163a66, interiorRough: 0.5, seamColor: 0x0c2546, organic: false, juice: 0.15, dentScale: 1.0,
    aged: { roughness: 0.55, color: 0x357fe0, crumple: 0.05, dentScale: 1.0 } },
  // organic FLESH (the strawberry): keep the dermal palette, subsurface-soft, wet; the interior is the strawberry (Voronoi flesh + seeds).
  flesh: { color: 0xd8504e, metalness: 0.0, roughness: 0.66, crumple: 0.0, vertexColors: true, envIntensity: 0.3, interiorColor: 0xc23a38, interiorRough: 0.7, seamColor: 0x6a2420, organic: true, juice: 0.7, dentScale: 1.3,
    aged: { roughness: 0.78, color: 0xb84240, crumple: 0.0, dentScale: 1.4 } },          // bruises/softens
};

export const MATERIAL_NAMES = Object.keys(MATERIALS);

// resolve a preset by name (or pass a preset object through), normalized + fail-open to `foil`.
export function material(name) {
  const base = (name && typeof name === "object") ? name : MATERIALS[name];
  const p = base || MATERIALS.foil;
  return {
    color: _hex(p.color, 0xdfe4ea), metalness: _01(p.metalness, 1), roughness: _01(p.roughness, 0.4), crumple: _01(p.crumple, 0),
    vertexColors: !!p.vertexColors, envIntensity: Math.max(0, +p.envIntensity || 0), interiorColor: _hex(p.interiorColor, 0x555b63),
    interiorRough: _01(p.interiorRough, 0.55), seamColor: _hex(p.seamColor, 0x303640), organic: !!p.organic, juice: _01(p.juice, 0),
    dentScale: Math.max(0, +p.dentScale || 1), aged: p.aged || null,
  };
}

// lerp two hex colours in sRGB-ish byte space (good enough for a tint ramp).
function _mixHex(a, b, t) {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  const r = Math.round(ar + (br - ar) * t), g = Math.round(ag + (bg - ag) * t), bl = Math.round(ab + (bb - ab) * t);
  return ((r & 255) << 16) | ((g & 255) << 8) | (bl & 255);
}

// age a material over a match: age 0 = pristine, age 1 = fully worn. Interpolates roughness/colour/crumple/dentScale toward `aged`.
// No `aged` block ⇒ the pristine material unchanged (so aging is a safe no-op for materials that don't wear).
export function agedMaterial(name, age) {
  const p = material(name);
  const a = _01(age, 0);
  if (!p.aged || a <= 0) return p;
  const t = p.aged;
  return Object.assign({}, p, {
    roughness: _01(p.roughness + (_01(t.roughness, p.roughness) - p.roughness) * a, p.roughness),
    crumple: _01(p.crumple + (_01(t.crumple, p.crumple) - p.crumple) * a, p.crumple),
    color: _mixHex(p.color, _hex(t.color, p.color), a),
    dentScale: Math.max(0, p.dentScale + ((+t.dentScale || p.dentScale) - p.dentScale) * a),   // clamp >= 0 (match material()'s invariant)
    age: a,
  });
}

// ── guarded self-test — `node engine/skinmaterial.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("engine/skinmaterial.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } };

  // every preset resolves with valid ranges.
  for (const n of MATERIAL_NAMES) {
    const p = material(n);
    ok(p.metalness >= 0 && p.metalness <= 1 && p.roughness >= 0 && p.roughness <= 1 && p.crumple >= 0 && p.crumple <= 1, `${n}: pbr in range`);
    ok(p.color >= 0 && p.interiorColor >= 0 && p.seamColor >= 0, `${n}: colours present`);
    ok(p.dentScale > 0, `${n}: dentScale > 0`);
  }
  // foil is a heavy-crumple metal; steel resists dents more than foil; flesh is organic + wet + keeps vertex colours.
  ok(material("foil").metalness === 1 && material("foil").crumple > 0.5 && !material("foil").vertexColors, "foil: crumpled metal, no vertex colours");
  ok(material("steel").dentScale < material("foil").dentScale, "steel resists denting more than foil");
  ok(material("flesh").organic && material("flesh").vertexColors && material("flesh").juice > 0.5, "flesh: organic, keeps palette, wet");

  // aging: copper roughens + shifts toward patina + dents more; age 0 == pristine; monotonic in roughness; clamped.
  const c0 = agedMaterial("copper", 0), c1 = agedMaterial("copper", 1), ch = agedMaterial("copper", 0.5);
  ok(c0.roughness === material("copper").roughness && c0.color === material("copper").color, "aged(copper,0) == pristine");
  ok(c1.roughness > c0.roughness && c1.dentScale > c0.dentScale, "aged copper: rougher + dents more");
  ok(ch.roughness > c0.roughness && ch.roughness < c1.roughness, "aging is monotonic (halfway between)");
  ok(c1.color !== c0.color, "aged copper shifts colour toward patina");
  // ★ NULL CONTROL: a material with NO aged block is unchanged by aging (safe no-op).
  const noAgeBase = material({ color: 0x808080, metalness: 1, roughness: 0.4, crumple: 0.1, dentScale: 1 });
  ok(agedMaterial(noAgeBase, 1).roughness === noAgeBase.roughness && agedMaterial(noAgeBase, 1).color === noAgeBase.color, "NULL CONTROL: no `aged` block → aging changes nothing");
  // aging clamps age to [0,1].
  ok(agedMaterial("copper", 5).roughness === c1.roughness && agedMaterial("copper", -3).roughness === c0.roughness, "aging clamps age to [0,1]");

  // ★ DEFECT 2 regression: agedMaterial dentScale is clamped >= 0 even when the `aged` target drives it negative (match material()'s invariant).
  ok(agedMaterial({ color: 0x808080, metalness: 1, roughness: 0.4, crumple: 0.1, dentScale: 1, aged: { dentScale: -5, roughness: 0.4 } }, 1).dentScale >= 0, "aged dentScale clamped >= 0 (no negative leaks to the damage system)");

  // fail-open: junk name → the foil default; junk age → 0.
  ok(material("nope").color === material("foil").color && material(null).metalness === 1, "fail-open: junk name → foil");
  ok(agedMaterial("copper", NaN).roughness === c0.roughness, "fail-open: junk age → pristine");

  if (fails) { console.log("skinmaterial.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("skinmaterial.mjs self-test PASSED — material presets (foil/copper/steel/gold/plastic/flesh) with PBR + crumple + interior/seam colours + per-material dentScale; agedMaterial wears a material over a match (copper patinas + roughens + dents more, monotonic, null-control for no-aged, clamped); deterministic, fail-open.");
}
