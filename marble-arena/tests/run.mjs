// marble-arena/tests/run.mjs — run every engine/vendor module's guarded self-test (headless, no browser, no Perchance).
// `node tests/run.mjs`. Exit non-zero if any suite fails. The 3D render/input/hud/client layers are proven in a real browser
// (see tests/README.md) because they need WebGL + a DOM; everything deterministic + authoritative is proven right here.

import { spawnSync } from "child_process";
import path from "path";
import url from "url";

const DIR = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(DIR, "..");
const SUITES = [
  "engine/config.mjs",
  "engine/rng.mjs",
  "engine/num.mjs",
  "engine/geometry.mjs",
  "engine/sim.mjs",
  "engine/segment.mjs",
  "engine/collide.mjs",
  "engine/difficulty.mjs",
  "engine/botpolicy.mjs",
  "engine/schmitt.mjs",
  "engine/rails.mjs",
  "engine/railgen.mjs",
  "engine/railfx.mjs",
  "engine/railheight.mjs",
  "engine/railkinds.mjs",
  "engine/snapnodes.mjs",
  "engine/scutoidskin.mjs",
  "engine/skindamage.mjs",
  "engine/skinmaterial.mjs",
  "engine/skinbacking.mjs",
  "engine/fruitinterior.mjs",
  "engine/copperwear.mjs",
  "engine/walldents.mjs",
  "engine/lighting.mjs",
  "engine/emitters.mjs",
  "engine/surfaces.mjs",
  "engine/wallseams.mjs",
  "engine/indicators.mjs",
  "engine/ribbon.mjs",
  "engine/botgovernor.mjs",
  "engine/matchpacer.mjs",
  "engine/loopgovernor.mjs",
  "engine/rosterforbudget.mjs",
  "engine/bots.mjs",
  "engine/presets.mjs",
  "engine/procgen.mjs",
  "engine/symmetry.mjs",
  "engine/probe.mjs",
  "engine/sensors.mjs",
  "src/renderutil.mjs",
  "src/domutil.mjs",
  "src/ballbillboard.mjs",
  "src/sfx.mjs",
  "src/score.mjs",
  "src/killfeed.mjs",
  "src/flash.mjs",
  "src/chargetell.mjs",
  "src/nudge.mjs",
  "src/railrender.mjs",
  "src/scutoidrender.mjs",
  "src/fxlab.mjs",
  "vendor/ease.mjs",
  "vendor/juice3d.mjs",
  "vendor/juiceprofile.mjs",
  "vendor/juicestage.mjs",
  "net/protocol.mjs",
  "net/netdiag.mjs",
  "net/emulator.mjs",
  "net/nettest.mjs",
  "net/netsecurity.mjs",
  "tools/bradley.mjs",
  "tools/editorcore.mjs",
  "tools/propmodel.mjs",
  "tools/lightmodel.mjs",
  "tools/railmodel.mjs",
  "tools/emittermodel.mjs",
  "tools/surfacemodel.mjs",
  "tools/seammodel.mjs",
  "tools/indicatormodel.mjs",
  "tests/health.mjs",
];

let fails = 0;
for (const s of SUITES) {
  const r = spawnSync(process.execPath, [path.join(ROOT, s)], { encoding: "utf8" });
  const out = (r.stdout || "") + (r.stderr || "");
  const pass = r.status === 0 && /PASSED/.test(out);
  if (!pass) { fails++; console.log("✗ " + s + "\n" + out.trim()); }
  else console.log("✓ " + s + " — " + (out.trim().split("\n").pop() || "").slice(0, 110));
}
console.log(fails ? ("\n" + fails + " SUITE(S) FAILED") : "\nALL ENGINE SUITES PASSED (" + SUITES.length + ")");
process.exit(fails ? 1 : 0);
