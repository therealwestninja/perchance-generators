---
name: perchance-image
description: >
  The `text-to-image-plugin` — generating images on perchance.org. Use for call signatures
  (template-injection vs async/await), the exactly-four valid resolutions, inline `(key:::value)`
  prompt params, A1111 prompt-syntax compatibility (parentheses work, square brackets are eaten by
  the DSL), the empty-prompt-hangs-forever trap, client-side removeBackground, and inspecting the
  real broker payload. Trigger on root.textToImagePlugin, textToImagePlugin, "generate an image",
  resolution 512x768/768x512/768x768, negativePrompt, guidanceScale, or seed on a perchance image.
---

# perchance-image — `text-to-image-plugin`

Deep reference: **`../../../Perchance Ai Agent Skill/SKILL.md` §4** (complete, [SOURCE + MEASURED]).

## Load-bearing rules

- **Import**: `textToImagePlugin = {import:text-to-image-plugin}`. Two modes: template-injection
  (`container.innerHTML = \`${root.textToImagePlugin(opts)}\`` — the toString is raw iframe HTML), or
  `const data = await root.textToImagePlugin(opts)` → `{ canvas, dataUrl, inputs }` (exactly those
  three keys; no `data.iframe`).
- **Backend = Stable Diffusion 1.5.** Output is **deterministic** for identical inputs.
- **Only four resolutions**: `512x512`, `512x768`, `768x512`, `768x768`. `1024x1024` is silently
  rejected (0×0 canvas). Bare default 512×512; chat default 768×768.
- **`seed`, `negativePrompt`, `referenceImage` reach the server but are NOT acted on by the model**
  (img2img is real-but-dead). `guidanceScale` (default 7) is near-ignored. Don't rely on them.
- **A1111 syntax**: `(text)`, `((text))`, `(text:1.5)`, `(text:0.5)` pass through and work. Square
  brackets `[text]`, `[A:B:N]`, `[A|B]` are **intercepted by the Perchance DSL parser** and dropped.
  `word AND word` and `BREAK` aren't implemented. **Rule: weight with parentheses only; never square
  brackets. For "negative" effects, use positive descriptors instead.**
- **Inline params** parsed plugin-side and stripped from the prompt: `(seed:::N)`, `(resolution:::WxH)`,
  `(guidanceScale:::N)`, `(negativePrompt:::…)`, `(width:::N)`/`(height:::N)`, `(style:::CSS)`,
  `(saveTitle:::…)`.
- **⚠ Empty or inline-only prompts HANG FOREVER** (no error, no timeout). Always include real image
  description text; strip empty `<image></image>` tags before rendering.
- **`removeBackground: true`** runs client-side (transformers.js RMBG-1.4) → PNG with alpha; first
  call slow (~24 s model download).
- Verify what's actually sent by extracting the iframe `data-src` hash and JSON-parsing it (§4).
