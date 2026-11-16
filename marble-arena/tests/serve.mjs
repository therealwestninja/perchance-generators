// marble-arena/tests/serve.mjs — tiny static server that serves .mjs as application/javascript (python's http.server serves
// it as text/plain, which the browser rejects for module scripts). `node tests/serve.mjs [root=.] [port=8080]`.

import http from "http";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(process.argv[2] || ".");
const PORT = +process.argv[3] || 8080;
const MIME = { ".html": "text/html", ".mjs": "application/javascript", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".wav": "audio/wav", ".png": "image/png" };

http.createServer((req, res) => {
  let p = decodeURIComponent((req.url || "/").split("?")[0]); if (p === "/") p = "/game.html";
  const fp = path.join(ROOT, p);
  if (!fp.startsWith(ROOT)) { res.writeHead(403); res.end("403"); return; }
  fs.readFile(fp, (e, d) => {
    if (e) { res.writeHead(404); res.end("404"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream", "Access-Control-Allow-Origin": "*" });
    res.end(d);
  });
}).listen(PORT, () => console.log("serving " + ROOT + " → http://localhost:" + PORT + "/game.html"));
