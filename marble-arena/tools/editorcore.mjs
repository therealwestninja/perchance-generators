// marble-arena/tools/editorcore.mjs — the shared PLUMBING for the out-of-ship editor domain-core models (propmodel, lightmodel,
// surfacemodel, seammodel, railmodel, emittermodel, indicatormodel). Pure, self-tested, out-of-ship (a dev harness module — NOT in
// build-perchance's MODULES; the game never imports it). Zero engine/UI imports: these are the primitives the 7 models were each
// copy-pasting. Each model keeps its own catalogue DATA, inspector schema, and domain-specific export rules; only the generic
// plumbing lives here. Every export preserves the EXACT expression the canonical source used (behavior-preserving consolidation).
//
// Exports:
//   getPath(obj,path)                 — dot-path read, fail-open to undefined (from lightmodel/surfacemodel, byte-identical).
//   setPath(obj,path,value)           — immutable clone-along-path dot-path write (from lightmodel/surfacemodel, byte-identical).
//   interiorDist(arena,x,y)           — point-inside-arena distance (the 4-copy prop/emitter/indicator/rail primitive).
//   inBoundsValidate(items,arena)     — {inBounds,ok} per item via interiorDist>0 (emitter/indicator validate, byte-identical).
//   round(dp)                         — rounder factory n=>typeof n==="number"?+n.toFixed(dp):n (prop/emitter; NOT indicator).
//   blockLiteral(value)               — multi-line JSON→JS-literal, unquoted keys (light/surface/seam object-partial exports).
//   elementLiteral(value,{color})     — compact per-element JSON→JS-literal, unquoted keys + comma spacing, optional color→0xhex
//                                       (prop/rail; +color for emitter/indicator).
//   makeFactory({defaults,presets,prefix,fallback}) — the emitter/indicator make*(kind,x,y) factory (closure owns a monotonic id).

// ── dot-path read: walk the keys, bailing to undefined on any missing hop (fail-open — never throws on junk obj/path). ──
export function getPath(obj, path) {
  if (!obj || typeof obj !== "object" || typeof path !== "string" || !path) return undefined;
  let cur = obj;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

// ── dot-path write: return an obj with only the objects ALONG the path shallow-cloned (structural sharing elsewhere), the leaf
//    set to `value`. NEVER mutates the input. Fail-open: junk obj/path → the input is returned unchanged (a safe no-op). ──
export function setPath(obj, path, value) {
  if (!obj || typeof obj !== "object") return obj;
  if (typeof path !== "string" || !path) return obj;
  const keys = path.split(".");
  const root = Array.isArray(obj) ? obj.slice() : Object.assign({}, obj);   // clone the touched root
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i], child = cur[k];
    if (child == null || typeof child !== "object") return obj;             // path doesn't exist → no-op (fail-open)
    const clone = Array.isArray(child) ? child.slice() : Object.assign({}, child);   // clone each nested object we descend into
    cur[k] = clone; cur = clone;
  }
  cur[keys[keys.length - 1]] = value;
  return root;
}

// ── interior distance of a point from the arena (min over edges of how far INSIDE the point is; negative = outside). The SAME
//    test propmodel/emittermodel/indicatormodel/railmodel each copied EXACTLY. ──
export function interiorDist(arena, x, y) {
  let m = Infinity;
  for (const e of arena.edges) { const d = -(e.outward.x * (x - e.mid.x) + e.outward.y * (y - e.mid.y)); if (d < m) m = d; }
  return m;
}

// ── LIVE in-bounds validation — one flag record per item: { inBounds, ok }. A decorative point source's only gate is that its
//    (x,y) sits STRICTLY inside the arena (interiorDist > 0); ok === inBounds. Fail-open: junk list → []; junk arena → each
//    item flagged not-in-bounds (never throws). The emitter/indicator validate, byte-identical. ──
export function inBoundsValidate(items, arena) {
  const list = Array.isArray(items) ? items : [];
  if (!arena || !Array.isArray(arena.edges)) return list.map(() => ({ inBounds: false, ok: false }));
  return list.map((e) => {
    const x = e && typeof e.x === "number" ? e.x : 0, y = e && typeof e.y === "number" ? e.y : 0;
    const inBounds = interiorDist(arena, x, y) > 0;                // strictly inside every wall
    return { inBounds, ok: inBounds };
  });
}

// ── a rounder for the export pass: numbers → `dp` decimal places, non-numbers passed through untouched. Matches prop/emitter's
//    local `r`. NOTE: indicatormodel deliberately uses a finite-GUARDING variant (NaN/Infinity → 0) and keeps its own — do not
//    route indicator through this. ──
export function round(dp) {
  return (n) => (typeof n === "number" ? +n.toFixed(dp) : n);
}

// ── JSON→JS-literal emitters (unquoted keys). The project has TWO families; both live here so the unquote regex is single-source:
//    blockLiteral  — multi-line (2-space indent via stringify), key colons kept tight ("$1:"). For object-partial exports
//                    (lightmodel.exportLighting / surfacemodel.exportConfig / seammodel.exportSeams).
//    elementLiteral — compact single-line, key colons spaced ("$1: "), commas spaced (", "), and optionally color:<dec> re-emitted
//                    as color: 0x<hex>. For per-element array lines (propmodel/railmodel; +{color:true} for emitter/indicator). ──
export function blockLiteral(value) {
  return JSON.stringify(value, null, 2).replace(/"([a-zA-Z_]\w*)":/g, "$1:");
}
export function elementLiteral(value, opts) {
  let s = JSON.stringify(value).replace(/"([a-zA-Z_]\w*)":/g, "$1: ").replace(/,/g, ", ");
  if (opts && opts.color) s = s.replace(/color:\s*(\d+)/, (_m, d) => "color: 0x" + Number(d).toString(16));
  return s;
}

// ── make*(kind,x,y) factory for the preset-driven editors (emittermodel/indicatormodel): the kind preset merged OVER the shared
//    defaults, `label` (palette-only metadata) stripped, a unique monotonic string id (prefix+n, deterministic — no Math.random),
//    the resolved kind, and finite-guarded (x,y). Unknown/missing kind falls OPEN to `fallback`. Each call to makeFactory owns its
//    OWN id counter, so re-exporting within a run is byte-stable (same as each model's module-scoped `_seq`). ──
export function makeFactory({ defaults, presets, prefix, fallback }) {
  let seq = 0;
  return (kind, x, y) => {
    const k = presets[kind] ? kind : fallback;                   // fail-open: unknown/missing kind → fallback
    const o = Object.assign({}, defaults, presets[k]);           // defaults first, preset wins where it specifies
    delete o.label;                                              // label is palette-only metadata, not part of the spec
    o.id = prefix + (++seq);                                     // unique string id (deterministic monotonic seed)
    o.kind = k;
    o.x = Number.isFinite(x) ? x : 0;                            // finite-guard so a NaN/Infinity coord can't leak into the spec
    o.y = Number.isFinite(y) ? y : 0;
    return o;
  };
}

// ── guarded self-test — `node tools/editorcore.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/editorcore.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // getPath: reads a nested leaf; a missing hop → undefined (no throw); junk args → undefined.
  const obj = { a: { b: { c: 7 }, arr: [1, 2] }, x: 3 };
  ok(getPath(obj, "a.b.c") === 7, "getPath reads a nested leaf");
  ok(getPath(obj, "a.nope.c") === undefined, "getPath on a missing path → undefined");
  ok(getPath(null, "a") === undefined && getPath(obj, "") === undefined, "getPath fail-open on junk args");

  // setPath: immutable clone-along-path; leaf lands; siblings shared; original untouched; junk path → no-op.
  const s = setPath(obj, "a.b.c", 9);
  ok(s.a.b.c === 9 && obj.a.b.c === 7, "setPath sets on a clone, original untouched");
  ok(s !== obj && s.a !== obj.a && s.a.b !== obj.a.b && s.a.arr === obj.a.arr, "setPath clones only the touched path (structural sharing)");
  ok(setPath(obj, "a.nope.c", 1) === obj, "setPath on a non-existent path is a no-op (returns input)");
  ok(setPath(null, "a", 1) === null, "setPath fail-open on a null obj");

  // interiorDist: a point at the centre of a simple box arena is positive; one far outside is negative.
  const arena = { edges: [
    { mid: { x: 0, y: 1 }, outward: { x: 0, y: 1 } },   // top wall  (inside = y<1)
    { mid: { x: 0, y: -1 }, outward: { x: 0, y: -1 } },  // bottom    (inside = y>-1)
    { mid: { x: 1, y: 0 }, outward: { x: 1, y: 0 } },    // right     (inside = x<1)
    { mid: { x: -1, y: 0 }, outward: { x: -1, y: 0 } },  // left      (inside = x>-1)
  ] };
  ok(interiorDist(arena, 0, 0) === 1, "interiorDist: centre of the unit box is 1 (min distance to a wall)");
  ok(interiorDist(arena, 0, 5) < 0, "interiorDist: a point above the top wall is negative (outside)");

  // inBoundsValidate: an inside item is ok; an outside item is not; junk arena → not-in-bounds; junk list → [].
  const vf = inBoundsValidate([{ x: 0, y: 0 }, { x: 0, y: 5 }], arena);
  ok(vf[0].inBounds && vf[0].ok, "inBoundsValidate: an inside item is ok");
  ok(!vf[1].inBounds && !vf[1].ok, "inBoundsValidate: an outside item is not ok");
  ok(eq(inBoundsValidate([{ x: 0, y: 0 }], null), [{ inBounds: false, ok: false }]), "inBoundsValidate: junk arena → not-in-bounds");
  ok(eq(inBoundsValidate(null, arena), []), "inBoundsValidate: junk list → []");

  // round: numbers rounded to dp, non-numbers untouched.
  const r3 = round(3);
  ok(r3(1.23456) === 1.235 && r3("x") === "x" && r3(undefined) === undefined, "round(3): numbers to 3dp, non-numbers pass through");

  // blockLiteral: multi-line, unquoted keys, colons kept tight (no trailing space), empty object → "{}".
  const bl = blockLiteral({ a: 1, b: { c: 2 } });
  ok(/\n/.test(bl) && /a: 1/.test(bl) && /c: 2/.test(bl) && !/"a"/.test(bl) && !/"c"/.test(bl), "blockLiteral: multi-line, keys unquoted");
  ok(blockLiteral({}) === "{}", "blockLiteral({}) === '{}' (the null control)");

  // elementLiteral: compact, unquoted keys with a trailing space, commas spaced; color re-emitted as 0xhex only with {color:true}.
  const el = elementLiteral({ type: "bumper", x: 1, r: 2 });
  ok(el === "{type: \"bumper\", x: 1, r: 2}", "elementLiteral: compact, unquoted keys (spaced), spaced commas");
  const ec = elementLiteral({ id: "em1", color: 255 }, { color: true });
  ok(/color: 0xff/.test(ec), "elementLiteral({color:true}): color:<dec> → color: 0x<hex>");
  ok(!/0x/.test(elementLiteral({ color: 255 })), "elementLiteral WITHOUT {color:true} leaves color as a decimal");

  // makeFactory: preset merged over defaults, label stripped, unique prefixed id, resolved kind, finite-guarded coords, fail-open kind.
  const PRESETS = { fountain: { label: "Fountain", color: 0x4fc3f7, rate: 40 }, spark: { label: "Sparks", color: 0xff8a2b, rate: 80 } };
  const DEF = { rate: 20, speed: 6, color: 0xffffff };
  const make = makeFactory({ defaults: DEF, presets: PRESETS, prefix: "em", fallback: "fountain" });
  const e1 = make("spark", 1, -2);
  ok(e1.kind === "spark" && e1.rate === 80 && e1.speed === 6 && e1.color === 0xff8a2b, "makeFactory: preset over defaults (rate from preset, speed from defaults)");
  ok(e1.label === undefined, "makeFactory: label (palette metadata) stripped");
  ok(e1.id === "em1" && e1.x === 1 && e1.y === -2, "makeFactory: unique prefixed id + placed coords");
  ok(make("spark", 0, 0).id === "em2", "makeFactory: id is monotonic within a factory");
  ok(make("nope", NaN, Infinity).kind === "fountain", "makeFactory: unknown kind → fallback");
  const g = make("nope", NaN, Infinity);
  ok(g.x === 0 && g.y === 0, "makeFactory: finite-guards NaN/Infinity coords → 0");
  // two factories keep independent counters (byte-stable re-export)
  const makeB = makeFactory({ defaults: DEF, presets: PRESETS, prefix: "ind", fallback: "spark" });
  ok(makeB("spark", 0, 0).id === "ind1", "makeFactory: each factory owns its own id counter");

  // FAIL-OPEN: nothing throws on null/junk inputs.
  let threw = false;
  try { getPath(null, null); setPath(null, null, 1); inBoundsValidate(null, null); blockLiteral({}); elementLiteral({}); round(2)(null); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null/junk inputs never throw");

  if (fails) { console.log("editorcore.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("editorcore.mjs self-test PASSED — getPath/setPath (immutable clone-along-path), interiorDist + inBoundsValidate (in-arena gate), round factory, blockLiteral/elementLiteral (JSON→JS-literal, unquoted keys, optional color→0xhex), makeFactory (preset-driven make*(kind,x,y) with a monotonic id); pure, deterministic, fail-open.");
}
