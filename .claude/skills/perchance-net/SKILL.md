---
name: perchance-net
description: >
  Networking, file hosting, and egress on perchance.org — `uploadPlugin`, `superFetch`, the public
  HTTP API, and share links. Use for uploading blobs and the boxed-String url + undocumented
  deletionUrl, the SVG stored-XSS risk, the superFetch CORS proxy (header stripping, SSRF-hardening,
  the jsdelivr/catbox/githubusercontent/huggingface bypass list), the `perchance.org/api/*`
  metadata/source endpoints (downloadGenerator, getGeneratorStats), and why there is no open AI
  endpoint. Trigger on root.uploadPlugin, root.superFetch, upload.perchance.org, user.uploads.dev,
  downloadGenerator, CORS on perchance, or hosting a file / sharing generator data.
---

# perchance-net — upload, fetch, HTTP API, share links

Deep reference: **`../../../Perchance Ai Agent Skill/SKILL.md`** §5 (uploadPlugin), §6 (superFetch +
Public HTTP API), §12 (File Hosting & Share Links).

## Load-bearing rules

- **`uploadPlugin(blob)`** → `{ url (BOXED String), size, error, deletionUrl }`. `String(url)` before
  use. Content-addressed by bytes+MIME (same bytes+MIME dedup to one URL). `deletionUrl` is
  undocumented — GET it to permanently delete. Max 5 MB (6 MB → `file_too_big`). First upload is slow
  (Cloudflare Turnstile gate). Permissive MIME; `text/html` is the one rejection; JS defanged to
  `.bin`.
- **⚠ SVG = stored XSS [UNMITIGATED]**: SVGs are served verbatim as `image/svg+xml`, no CSP, inline
  render, 1-yr cache — an `<svg onload=…>` executes on the CDN origin. Never surface a raw
  `user.uploads.dev` SVG URL to untrusted users; render via `<img src>` (sandboxes SVG scripts).
- **`superFetch(url, init)`** = server-side Cloudflare CORS proxy (egresses from `162.158.x.x`, not
  the user). Raw cross-origin `fetch` is NOT blocked — superFetch exists to bypass **CORS** (read the
  response body) and anonymize IP. Custom request **headers are stripped** → put auth in URL params.
  No cookie jar; cache by full URL (`?_=${Date.now()}` to bust). **SSRF-hardened** (localhost/RFC-1918/
  metadata all fail). Bypass list (plain fetch, no proxy): `*.jsdelivr.net`, `*.catbox.moe`,
  `raw.githubusercontent.com`, `huggingface.co/.../resolve/`.
- **Public HTTP API** (`perchance.org/api/*`, no broker) exposes metadata/source only:
  `downloadGenerator?generatorName=…` (backwards-compat guaranteed; `&listsOnly=true`),
  `getGeneratorStats?name=…`, `getGeneratorList`, `getGeneratorsAndDependencies`. These CANNOT run the
  AI plugins (ad-funded, perchance.org-only). A **non-AI** generator can run headless via
  `downloadGenerator` → JSDOM (the DIY API; see **perchance-platform** / `platform.md` §8).
- **No open AI endpoint**: both `/api/generate` paths gate on a Turnstile-minted per-browser
  `userKey` — present, not missing. Don't try to call them server-side.
- **Share links**: hardcode `https://perchance.org` (never `location.origin`); hosting + hash-command
  routing patterns in SKILL §12 and `ai-chat-app.md` §11/§14.3.
