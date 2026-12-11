---
name: perchance-dsl
description: >
  Perchance DSL syntax and plugin authoring — the top-editor / main.pjs language. Use when writing
  or debugging lists, templated items, functions, imports, `$meta`/`$meta.dynamic`, inline
  JavaScript `[expr]`, dynamic odds `^[expr]`, property/sub-list accessors, `selectOne`/`selectMany`/
  `evaluateItem`, Perchance `if/else`, `update()` and HTML-id globals, `$preprocess`, or authoring a
  plugin (`$output` as function/block, versioning, channel-scoped iframes, hooking `window.update`).
  Trigger on perchance list syntax, `{import:...}`, `{nestedList}`, `[expr]`, `=>` DSL functions, or
  "why does my list/function/import not evaluate".
---

# perchance-dsl — the generator language & plugin authoring

Deep reference: **`../../../Perchance Ai Agent Skill/dsl-and-plugins.md`** (full), plus
`Perchance Ai Agent Skill/SKILL.md` §2 (fundamentals) and §7 (plugin authoring). Read a specific
section rather than the whole file.

## Load-bearing rules

- **List & function syntax**: items indent under a `listName`; `{nestedList}` embeds, `{import:x}`
  imports. Functions: single-line `f(x) => expr` (no `return`, body on the same line) or multi-line
  `async f(o) =>` with an indented body and `return`. Names: letters/numbers/underscore only, can't
  start with a digit, can't be a JS reserved word.
- **Evaluation is lazy and positional**: mentioning a list ≠ executing it; execution is
  left-to-right, top-to-bottom. `selectOne`/`selectMany`/`evaluateItem` are the explicit evaluators
  (§6.1). Variable assignment happens inside `[…]` (§6.2).
- **Inline JS `[expr]`** runs in the DSL; `^[expr]` sets dynamic odds. The side-effect-with-empty-
  output pattern (`[ ...; "" ]`) runs code without emitting text (§4.1).
- **`$meta.dynamic` is fully self-contained** — it CANNOT read `root.*` or external globals;
  duplicate any data it needs as a literal inside it (§2.7).
- **`update()`** re-renders the page; every HTML element `id` is exposed as a global (§5). Use the
  `onLoad` idiom for async imports (§5.3).
- **Plugin authoring**: `$output` is a function/block that does NOT auto-run on import — the importer
  must call `root.x(...)`; make it idempotent (cache on `window.__name`). Version with `@version1`
  for backwards-compat; one-time CSS injection, channel-scoped/lazy iframes, and hooking
  `window.update` are in §7.4–§7.8.

## Cross-cutting gotcha (shared with the panel)

The HTML-panel parser intercepts `{word}`/`[word]` in raw panel text before JS runs — and the DSL
owns `[…]` on the prompt side too (so A1111 `[...]` image syntax is eaten; see **perchance-image**).
Full author gotcha list: `dsl-and-plugins.md` §6.11; the reverse direction (brace interception in
panel strings) is §4.3. Cheat sheet: §9.
