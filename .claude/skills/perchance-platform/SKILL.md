---
name: perchance-platform
description: >
  How the perchance.org sandbox and runtime actually behave (the measured platform truth). Use when
  a bug or design question is about the environment itself: the sandboxed iframe identity
  (crossOriginIsolated, 10 GB OPFS, SharedArrayBuffer, WebGPU dead, WebRTC IP leak, egress/CSP), the
  postMessage broker topology behind the AI plugins, CDN serving and stale-build behaviour, the
  `root` Proxy internals (never call root(), list/function objects), and running a non-AI generator
  headless (the DIY JSDOM API). Trigger on sandbox, iframe origin, crossOriginIsolated, broker,
  text-generation.perchance.org/embed, stale build / CDN, root Proxy, or headless/JSDOM perchance.
---

# perchance-platform — sandbox, brokers, serving, `root` Proxy

Deep reference: **`../../../Perchance Ai Agent Skill/platform.md`**, plus
`Perchance Ai Agent Skill/SKILL.md` §1 (architecture) and §7 (`root` Proxy). All [MEASURED]/
[VERIFIED Rn] — these override official docs.

## Load-bearing facts

- **Sandbox identity**: your HTML panel runs in a sandboxed iframe on a 32-hex subdomain of
  `*.perchance.org`; parent origin `https://perchance.org`; `window.top !== window`. **Hardcode
  `https://perchance.org` in share links**, never `location.origin`. Reads up to the parent throw
  `SecurityError`; outbound control postMessages are fire-and-forget.
- **Capabilities**: `crossOriginIsolated: true` (COOP/COEP; SharedArrayBuffer + WASM threads work);
  **10 GB** persistent storage; OPFS works and `createSyncAccessHandle` works **in a Worker** → a full
  SQLite-wasm OPFS DB is viable. **WebGPU is NOT viable** (`requestAdapter()` → null; CPU/WebGL2
  only). Raw cross-origin `fetch`/SSE allowed; **WebSocket blocked**; WebRTC allowed — **⚠ WebRTC
  leaks the visitor's real public IP** (bypasses superFetch anonymization).
- **Broker topology**: plugins do NOT call the backend directly — they postMessage through injected
  broker iframes (`text-generation.perchance.org/embed`, `upload.perchance.org`). Zero fetch/XHR/WS/
  SSE leaves the sandbox during an AI call; every call is internally a stream. Text/upload/image
  queues are independent (parallel across services).
- **Serving / stale builds**: `Cache-Control: s-maxage=31104000` — the Cloudflare edge can hold a
  panel for up to **360 days** if a save's purge is delayed. No service worker; it's always the CDN.
- **`root` Proxy** (§7): `typeof root === "function"` but **never call `root()`** (throws + corrupts
  the Proxy). `'x' in root` works; `root.__missing__` → undefined (safe feature-detect);
  `Reflect.ownKeys(root)` throws; not iterable. `root.myList` returns the internal List object
  (`.toString()` = name, `.evaluateItem` = pre-evaluated snapshot string). DSL functions via `root`
  drop their return value (see gotcha 0.4).
- **Headless (non-AI only)**: `downloadGenerator?generatorName=…` → `new JSDOM(html, {runScripts:
  "dangerously"})` → `window.root.<list>` / `window.update()` (the DIY API; `platform.md` §8). The AI
  plugins refuse off perchance.org (ad-funded).
