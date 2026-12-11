---
name: perchance-chat-app
description: >
  Building an AI character-chat application on perchance.org (ai-character-chat shape). Use for the
  IndexedDB/Dexie schema (characters, threads, messages, memories, lore, summaries), the
  `[[Name]]: text` wire format sent to the model, `literal()` user-input safety, hierarchical
  summarization (levels, when-to-summarize, batch injection, context reconstruction), associative
  memory + lorebooks, `<image>` tags in chat, share links, and the page-init / export-watchdog
  pattern. Trigger on ai-character-chat, character/thread/message schema, Dexie on perchance,
  roleInstruction, summariesEndingHere, lorebook, or "build a chat app on perchance".
---

# perchance-chat-app — AI character-chat architecture

Deep reference: **`../../../Perchance Ai Agent Skill/ai-chat-app.md`** (full, application-shaped),
plus `Perchance Ai Agent Skill/SKILL.md` §8–§13, §16. This is the production
`ai-character-chat` architecture, instrumented.

## Load-bearing rules

- **Data model (Dexie / IndexedDB)**: `characters`, `threads`, `messages`, `memories`, `lore`,
  `summaries` (keyed by `hash`), `usageStats`, `misc` (key-value). Schemas in §8 / `ai-chat-app.md`
  §3–§6. Note: `temperature`/`modelName`/`topP` are stored but NOT passed to `aiTextPlugin` — dead
  fields.
- **Wire format**: messages serialized as `[[CharacterName]]: text`, separated by `\n\n`,
  stopSequences `["\n\n[[", "\n[["]`. `hiddenFrom:["ai"]` and
  `<!--hidden-from-ai-start-->…<!--end-->` strip content before send. Template vars `{{user}}`/
  `{{char}}`.
- **User-input safety**: wrap untrusted user text with `literal()` so DSL/template chars don't
  execute (`ai-chat-app.md` §7.2).
- **Hierarchical summarization**: level 0 = raw messages, level N = summaries of level N-1 blocks.
  Summarize when `countTokens > idealMaxContextTokens - 800`, in the background. **Batch-inject only
  when ≥3 summaries are ready** (protects the prefix cache). Reconstruct context by walking backward
  and climbing levels (§10 / `ai-chat-app.md` §8).
- **Memory & lore**: associative memory (embeddings) + extracted timeless facts; lorebooks keyed by
  trigger; injection format in §11 / `ai-chat-app.md` §9.
- **Images in chat**: the `<image>` tag, character-level prompt prefix/suffix/triggers, and the
  empty-prompt guard (`ai-chat-app.md` §10) — pairs with **perchance-image**.
- **Init pattern**: load sequence, emergency export watchdog, share-link/hash routing, raw-DB export
  (`ai-chat-app.md` §14). Always have an export path before trusting the DB.
- **Before trusting a chat-app change, run the code-review checklist** (`ai-chat-app.md` §17).
