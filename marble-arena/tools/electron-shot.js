// tools/electron-shot.js — clean, full-resolution screenshots of a local page (the rail studio, game.html, diag.html) via Electron,
// bypassing the Claude browser pane's DPR/scaling. Needs an Electron binary (reuses the Deck of Karts desktop shell's copy).
//
//   ELECTRON=D:/Claude/bc-mod/desktop/node_modules/electron/dist/electron.exe
//   SHOT_URL=http://localhost:8150/railstudio.html SHOT_OUT=/abs/shot.png SHOT_W=1400 SHOT_H=900 SHOT_WAIT=2500 \
//     SHOT_JS="document.getElementById('type').value='ribbon';document.getElementById('type').dispatchEvent(new Event('change'))" \
//     "$ELECTRON" tools/electron-shot.js
//
// (Serve the page first: `node tests/serve.mjs . 8150`.) SHOT_JS runs after load, before the capture (pick a rail type, toggle a layer, etc.).
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
app.disableHardwareAcceleration?.();
app.commandLine.appendSwitch("ignore-certificate-errors");
app.whenReady().then(async () => {
  const W = +process.env.SHOT_W || 1400, H = +process.env.SHOT_H || 900;
  const win = new BrowserWindow({ width: W, height: H, show: false, paintWhenInitiallyHidden: true,
    webPreferences: { offscreen: false, backgroundThrottling: false } });
  win.setMenuBarVisibility(false);
  try {
    await win.loadURL(process.env.SHOT_URL || "http://localhost:8150/railstudio.html");
    await new Promise((r) => setTimeout(r, 1200));
    if (process.env.SHOT_JS) { try { await win.webContents.executeJavaScript(process.env.SHOT_JS, true); } catch (_e) {} }
    await new Promise((r) => setTimeout(r, +process.env.SHOT_WAIT || 2200));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(process.env.SHOT_OUT, img.toPNG());
    console.log("WROTE " + process.env.SHOT_OUT + " (" + img.getSize().width + "x" + img.getSize().height + ")");
  } catch (e) { console.error("SHOT ERROR " + (e && e.message)); process.exitCode = 1; }
  app.quit();
});
app.on("window-all-closed", () => app.quit());
