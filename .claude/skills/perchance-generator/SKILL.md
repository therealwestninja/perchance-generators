---
name: perchance-generator
description: >
  THE RULE — invoke this FIRST for any task in this perchance-generators repo or any work that
  touches perchance.org: building/editing a generator, an AI chat app, a plugin, or JS that runs
  on perchance.org. It is a single-run orientation skill: it grounds you in how a perchance
  generator is structured, the non-negotiable gotchas that silently break nearly every project,
  and routes you to the one focused ability skill you need (perchance-dsl, perchance-ai-text,
  perchance-image, perchance-net, perchance-chat-app, perchance-platform). Trigger on any mention
  of perchance, a generator, ai-text-plugin, text-to-image-plugin, ai-character-chat, root.*,
  {import:...}, or a *.pjs / index.html panel in this repo.
---

# perchance-generator — the Rule (start here, once)

This is the **single-run entry skill** for working on Perchance generators in this repo. Invoke it
at the start of a perchance task: orient from the sections below, load the one **ability skill**
that matches the work, do the task in one focused pass, verify in the live preview, report briefly,
stop. The deep, measured reference lives in `../../../Perchance Ai Agent Skill/` — these skills are
thin routers over it so there is one source of truth (no forked copies to drift).

## What a generator is (the two editing zones)

- **Top editor / `main.pjs`** — perchance-js: lists, data, functions, plugin imports (`{import:x}`).
  Implicitly loaded before the HTML runs; its top-level names become page globals / `root.*`.
- **HTML panel / `index.html`** — the CONTENTS of `<body>` only (perchance adds the wrapper). Never
  add `<html>`/`<head>`/`<body>`. The panel parser scans this raw text for `{…}`/`[…]` template
  blocks **before** JS runs (see gotcha 0.5).
- Only `main.pjs` + `index.html` ship. Scratch/other files are ephemeral — never point shipped code
  at a scratch path a later session can't open.

## The operating rule (single-run working loop)

1. **Locate, don't dump** — generators can be tens of thousands of lines. `grep` to find, read
   ranges with offset/limit, make targeted edits. Never read a 50k-line file top to bottom.
2. **Verify as-wired, in the live page** — drive the real rendered page (perchance engine), read
   back DOM/state/console. A change that "looks right" in source is unverified until the preview
   proves it. For visual/3D/canvas work, test one piece in isolation before composing.
3. **Preserve** the user's existing code/comments unless they're the thing being changed.
4. **Report short** — what changed/found + anything the user must decide. No code dumps.
5. Ambiguous + low-risk → make a reasonable choice, note it, proceed. Destructive → ask first.

## 0 · Critical gotchas — these break nearly every project (always apply)

- **0.1 `ai-text-plugin` returns a BOXED String**, not a primitive. `result === "x"` is ALWAYS
  false. Use `String(result)` or `result.generatedText`. Same for `uploadResult.url` and the t2i
  return — always `String()` before any `===` / URL work.
- **0.2 `stopReason` vocabulary** is `"natural" | "artificial" | "error" | "user"` — NOT the
  official `"stop_sequence" | "max_tokens"`. A `"stop_sequence"` check is dead code.
- **0.3 Never call `root()`** — it throws AND corrupts the Proxy so all later `root.x` reads throw.
  Only ever read properties: `root.aiTextPlugin`.
- **0.4 DSL functions called from panel JS return `undefined`** — return values are dropped at the
  DSL→JS bridge. EXCEPTION: an imported plugin's `$output` return DOES cross (that's how the plugins
  work). Put logic that must return a value in the panel JS, not the top editor.
- **0.5 The HTML panel parser intercepts `{word}` and `[word]`** in string literals (incl. inside
  `<script>`), before JS runs — `['a [vibrant] flower']` breaks, `'\u{1F3B2}'` breaks. Fix: backslash-escape
  `\[ \] \{ \}`, use `String.fromCharCode`/`fromCodePoint`, or build markup via `innerHTML` at runtime.
  You cannot put HTML inside a `[…]` square block — write `<` as `<`.
- **0.6 A plugin's `$output` does NOT auto-run on import** — `{import:x}` defines it; nothing runs
  until something calls `root.x(...)`. Plugins that build their API as an `$output` side effect stay
  dark until called. Authors: make `$output` idempotent (cache on `window.__name`).

## Route to the ability skill

| The task is about… | Load skill | Deep reference |
|---|---|---|
| DSL syntax, lists, functions, imports, `$meta`, inline `[expr]`, `update()`, plugin authoring | **perchance-dsl** | `dsl-and-plugins.md`; SKILL §2, §7 |
| Generating text — `ai-text-plugin`, streaming, context/token budget, instruction/summary/memory prompts | **perchance-ai-text** | SKILL §3, §14 |
| Generating images — `text-to-image-plugin`, resolutions, A1111 syntax, inline params | **perchance-image** | SKILL §4 |
| Networking/hosting — `uploadPlugin`, `superFetch`, public HTTP API, share links | **perchance-net** | SKILL §5, §6, §12 |
| Building a character-chat app — Dexie schema, wire format, summarization, memory/lore, init | **perchance-chat-app** | `ai-chat-app.md`; SKILL §8–§13 |
| How the sandbox/runtime actually behaves — broker topology, storage, CDN staleness, `root` Proxy, headless DIY API | **perchance-platform** | `platform.md`; SKILL §1, §7 |

Editor/userscript environment (Tampermonkey, DOM of the editor): `editor-and-userscripts.md`.
Marinara ↔ Perchance image bridge work: repo `AGENTS.md` + `marinara-bridge/`.

Markers in the reference: **[MEASURED]/[VERIFIED Rn]** = instrumented black-box findings; they
override conflicting official docs. **[SOURCE]** = read from plugin source.
