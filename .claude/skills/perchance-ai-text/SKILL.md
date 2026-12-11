---
name: perchance-ai-text
description: >
  The `ai-text-plugin` — generating text on perchance.org. Use for call signatures
  (instruction/startWith/stopSequences/hideStartWith), streaming (onChunk vs handle.textStream), the
  boxed-String return and the synchronous handle's undocumented properties, stopReason values,
  context-window/token budget, countTokens, and instruction patterns for chat completion,
  summarization, and memory extraction. Trigger on root.aiTextPlugin, aiTextPlugin, "generate text",
  stopReason, stopSequences, getMetaObject, idealMaxContextTokens, or streaming an LLM response on
  perchance.
---

# perchance-ai-text — `ai-text-plugin`

Deep reference: **`../../../Perchance Ai Agent Skill/SKILL.md` §3** (complete) and §14 (token budget).

## Load-bearing rules

- **Import**: `aiTextPlugin = {import:ai-text-plugin}`; call `root.aiTextPlugin({...})`.
- **Return is a BOXED String** — `String(result)` or `result.generatedText`; never `result === "x"`.
- **`stopReason`** ∈ `"natural" | "artificial" | "error" | "user"`. `"artificial"` collapses both
  stop-sequence hit and output-token cap. `"user"` = `.stop()`/abort (on the resolved result, not on
  onChunk).
- **Signature**: `{ instruction, startWith, stopSequences, hideStartWith, onChunk, preload, getMetaObject }`.
  `temperature`/`model`/`seed`/`maxTokens` are **silently ignored**. Max 20 `stopSequences` (21+ →
  `stopReason:"error"`, empty text). Object/array `instruction` throws in plugin code.
- **Streaming**: `onChunk({textChunk, isFromStartWith, fullTextSoFar})` (fullTextSoFar is
  undocumented but reliable), OR the sync handle's `handle.textStream` (a real ReadableStream of
  plain string chunks). `handle` also carries `stop`, `inputs`, `liveResponseText`, `onFinishPromise`,
  `id`, `submitUserRating` (§3.2a).
- **Context/tokens**: `const {countTokens, idealMaxContextTokens} = root.aiTextPlugin({getMetaObject:true})`.
  `idealMaxContextTokens` = 6000 (conservative; real cap ~6976 input tokens). Budget =
  `idealMaxContextTokens - 800` (the 800 buffer protects the prefix cache). `countTokens` is a fast
  bigram APPROXIMATION, not a real tokenizer — cache it.
- **Model**: a DeepSeek model, knowledge cutoff ≈ end 2024, non-deterministic, inline-prose reasoning
  (no `<think>` tags), ~6 tok/s, ~900-token practical output ceiling → chain calls for more.
- **Instruction patterns** (§3.8): chat completion (`<MESSAGES>`…`>>> TASK`), summarization, memory
  extraction — each with its stopSequences + post-processing. Structure calls to share a leading
  prefix so the backend prefix-cache hits.
