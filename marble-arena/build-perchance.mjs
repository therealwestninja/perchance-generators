// marble-arena/build-perchance.mjs — inline the ES-module game into ONE Perchance HTML panel (SPEC §8). Concatenates the
// modules in dependency order, strips local import/export + the node self-test blocks, keeps the esm.sh three import, and
// emits marble-arena-html.txt + marble-arena-dsl.txt. `node build-perchance.mjs`.
//
// Perchance gotcha (skill §17 / SPEC §7): the HTML-panel parser eats {word} and [word] even inside <script>. We mitigate by
// (a) stripping self-tests (where most template-literals live) and (b) reporting any residual {word}/[word] risk so a human
// can smoke-test in the editor. Object literals {x:1} and array indexing arr[i] are SAFE and left alone.

import fs from "fs";
import path from "path";
import url from "url";

const DIR = path.dirname(url.fileURLToPath(import.meta.url));
const read = (p) => fs.readFileSync(path.join(DIR, p), "utf8");

// ── dependency order (topological, leaves first) — AUTO-DERIVED by walking the import graph, NOT hand-maintained. The old hand
// list fell 29 modules behind the code (rails/sensors/scutoid-skin/copperwear/sfx/score/… all missing) → regenerating produced a
// broken bundle. Walking the graph from the entry files can never drift: a new `import './x.mjs'` is picked up automatically. ──
function depOrder(entries) {
  const seen = new Set(), order = [];
  const walk = (rel) => {
    if (seen.has(rel)) return; seen.add(rel);
    const src = read(rel);
    const re = /(?:^|[\s;])(?:import|export)\s+[^;'"]*?\bfrom\s+["'](\.[^"']*)["']/g;   // local import/re-export specifiers
    const deps = []; let m; while ((m = re.exec(src))) deps.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
    for (const d of deps) walk(d);                 // depth-first → dependency pushed before the module that needs it
    order.push(rel);
  };
  for (const e of entries) walk(e);
  return order;
}
// CLIENT entry = exactly what the game.html shell imports locally (so the entry set can't drift either). SERVER entry = the one
// authoritative server module; walking it pulls the sim + its engine deps but no DOM/THREE/net-client (the server imports none).
const shellImports = [...read("game.html").matchAll(/from\s+["'](\.\/[^"']*\.mjs)["']/g)].map((m) => m[1].replace(/^\.\//, ""));
const MODULES = depOrder(shellImports);
const SERVER_MODULES = depOrder(["net/server.mjs"]);

// Wrap each module in its own IIFE that returns ONLY its exports (collected into top-level consts). Private helpers (e.g. each
// module's own mulberry32) stay module-scoped, so concatenation can never collide — the robust de-dup the bundle-model needs.
function wrapModule(src, name, claimed) {
  let s = src;
  // 1) drop the guarded self-test block (from its banner comment or the process guard to EOF)
  const marker = s.indexOf("// ── guarded self-test");
  const guard = s.indexOf('if (typeof process !== "undefined"');
  const cut = (marker >= 0 && guard >= 0) ? Math.min(marker, guard) : Math.max(marker, guard);
  if (cut >= 0) s = s.slice(0, cut);
  // 2) local imports (./ or ../): a same-name specifier resolves from an earlier module's top-level const, so it's dropped;
  //    an ALIASED one (`ease as easeAt`) becomes `const easeAt = ease;` so the alias still binds. The trailing `(?:\/\/…)?`
  //    tolerates an end-of-line COMMENT after the import (e.g. sim.mjs's `import { sensorEffect } from "./sensors.mjs"; // …`)
  //    — without it the line is left un-stripped and the bundle throws "Unexpected token '{'".
  s = s.replace(/^\s*import\s+\{([^}]*)\}\s+from\s+["']\.[^"']*["'];?\s*(?:\/\/[^\n]*)?$/gm, (_all, specs) => {
    const aliases = [];
    for (const part of specs.split(",")) { const mm = part.trim().match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/); if (mm) aliases.push("const " + mm[2] + " = " + mm[1] + ";"); }
    return aliases.join(" ");
  });
  // any remaining local default/namespace imports (none expected) — drop (comment-tolerant too)
  s = s.replace(/^\s*import\s+[^;{]*?from\s+["']\.[^"']*["'];?\s*(?:\/\/[^\n]*)?$/gm, "");
  // 3) collect export names, then strip the `export ` keyword
  const exports = [];
  const reExp = /^\s*export\s+(?:const|function|let|var|class)\s+([A-Za-z_$][\w$]*)/gm; let m;
  while ((m = reExp.exec(s))) exports.push(m[1]);
  s = s.replace(/^\s*export\s+(?=(const|function|class|let|var)\b)/gm, "");
  s = s.trim();
  if (!exports.length) return "// ===== " + name + " =====\n(() => {\n" + s + "\n})();";
  // sentinel keeps every brace group multi-token ({a, b}), so it's an object-literal shape Perchance treats as SAFE — never a
  // lone {word} list-substitution. The sentinel name is unique per module so the top-level consts don't collide either.
  const sentinel = "__mod_" + name.replace(/[^a-z0-9]/gi, "_");
  const innerNames = [...new Set(exports)];                 // the module's real export names → object-return keys (unchanged)
  // COLLISION-AWARE top-level binding: two modules can genuinely export the SAME name with DIFFERENT values (e.g. botgovernor
  // vs rosterforbudget both export CHARACTER_NAMES). ES keeps them separate per-importer; a flat concat can't. First declaration
  // keeps the canonical bare name (so cross-module consumers of it resolve correctly); a later duplicate binds under a unique
  // alias so it can't redeclare. (Safe here because every duplicated export's SECOND definer is only consumed inside its own
  // module; if a later module ever needs the second definer's value under the bare name, --check/​runtime would surface it.)
  const outer = innerNames.map((nm) => {
    if (claimed && claimed.has(nm)) return nm + ": " + nm + "_" + sentinel;   // destructure-rename: { CHARACTER_NAMES: CHARACTER_NAMES___mod_… }
    if (claimed) claimed.add(nm); return nm;
  }).concat(sentinel);
  const innerReturn = [...innerNames, sentinel];
  return "// ===== " + name + " =====\nconst { " + outer.join(", ") + " } = (() => {\n" + s + "\nconst " + sentinel + " = 0;\nreturn { " + innerReturn.join(", ") + " };\n})();";
}

const banner = "/* Marble Arena — bundled for Perchance. Generated by build-perchance.mjs. Edit the engine/ + src/ + net/ modules, not this. */";
// escape any </script or <script in inlined JS so the HTML parser can't close a <script> block early (comments/strings included)
const scriptSafe = (s) => s.replace(/<\/script/gi, "<\\/script").replace(/<script/gi, "<\\script");
// each bundle (client module script / server-plugin block) is its own scope, so each gets its own claimed-names set.
const body = scriptSafe((() => { const claimed = new Set(); return MODULES.map((m) => wrapModule(read(m), m, claimed)).join("\n\n"); })());
const serverBody = scriptSafe((() => { const claimed = new Set(); return SERVER_MODULES.map((m) => wrapModule(read(m), m, claimed)).join("\n\n"); })());

// residual Perchance-risk scan: a {word} or [word] that is NOT object-literal / array-index shaped
function riskScan(js) {
  const risks = [];
  // {word} not followed by ':' (object key) and not preceded by '$' handled separately
  const reCurly = /(^|[^$\w)\]])\{\s*([A-Za-z_]\w*)\s*\}/g; let m;
  while ((m = reCurly.exec(js))) risks.push("{" + m[2] + "}");
  const reTmpl = /\$\{\s*([A-Za-z_]\w*)\s*\}/g; while ((m = reTmpl.exec(js))) risks.push("${" + m[1] + "}");
  const reBr = /(^|[^\w)\]'"])\[\s*([A-Za-z_]\w*)\s*\]/g; while ((m = reBr.exec(js))) risks.push("[" + m[2] + "]");
  const counts = {}; for (const r of risks) counts[r] = (counts[r] || 0) + 1;
  return counts;
}

const htmlShell = read("game.html");
// the server-plugin block (SPEC §5.2): authoritative modules inlined, then installServer wired to the Perchance globals.
// selfTick defaults ON (MODEL A, server self-ticks via setInterval). If perchance.org can't self-tick (SPEC §5.3), set
// selfTick:false here and drive a host TICK (Model C) — the sim stepping is identical either way.
const serverBlock = '<script type="text/x-server-plugin">\n' + banner + "\n" + serverBody +
  "\n\n// wire the authoritative server to the Perchance runtime (self + pubsub are server-block globals):\ntry { installServer({ self: self, pubsub: pubsub }); console.log('marble-arena server ready'); } catch (e) { console.error('marble-arena server install failed', e); }\n</script>\n\n";

// inline the client module graph after the three import, strip every local import in the shell, and inject the server block.
let inlined = htmlShell
  .replace(/import \* as THREE from 'https:\/\/esm\.sh\/three@0\.180\.0';/, "import * as THREE from 'https://esm.sh/three@0.180.0';\n" + banner + "\n" + body + "\n")
  .replace(/^\s*import\s+\{[^}]*\}\s+from\s+["']\.\/[^"']*["'];?\s*(?:\/\/[^\n]*)?$/gm, "");   // drop remaining local module imports in the shell (either quote, comment-tolerant)
// put the server block just before the <canvas>'s closing stage so it's parsed with the page (order vs the module script is fine)
inlined = inlined.replace(/<script type="module">/, serverBlock + '<script type="module">');

fs.writeFileSync(path.join(DIR, "marble-arena-html.txt"), inlined);

// DSL (top editor pane): $meta + the server-plugin import (for Phase 2). Phase 1 runs without it.
const dsl = [
  "$meta",
  "  title = Marble Arena",
  "  description = Flick-battle marbles across a domed arena — land yours in the other goals, first to empty wins. Mobile-first 3D.",
  "  tags = game, multiplayer, 3d, arcade, marbles",
  "",
  "// Phase 2 multiplayer (server-plugin). Phase 1 (vs bots) needs nothing here.",
  "createServerSocket = {import:server-plugin}",
  "",
].join("\n");
fs.writeFileSync(path.join(DIR, "marble-arena-dsl.txt"), dsl);

const risks = riskScan(body + "\n" + serverBody);
const riskKeys = Object.keys(risks);
console.log("Wrote marble-arena-html.txt (" + Math.round(inlined.length / 1024) + " KB, incl. server-plugin block) + marble-arena-dsl.txt");
if (riskKeys.length) {
  console.log("⚠ Perchance {word}/[word] parser RISKS to smoke-test in the editor (" + riskKeys.length + " distinct):");
  for (const k of riskKeys.sort((a, b) => risks[b] - risks[a]).slice(0, 30)) console.log("   " + k + "  ×" + risks[k]);
} else {
  console.log("✓ no residual {word}/[word]/${word} patterns detected — low Perchance-parser risk.");
}
