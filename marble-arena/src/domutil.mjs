// marble-arena/src/domutil.mjs — the shared DOM helper for the CSP-safe overlays (consolidation wave W4). One factory, the
// byte-identical copies at hud.mjs:16 + score.mjs:57.
//
// PURITY CONTRACT: no THREE, no top-level `document` — the owning `document` is INJECTED via makeEl(doc). So importing this
// module does nothing (score.mjs self-tests headlessly via `node src/score.mjs`; the import must stay side-effect-free).

// makeEl(doc) → (tag, css) => element. Uses setAttribute("style", css) DELIBERATELY (not el.style.cssText) to dodge Perchance's
// brace/bracket-word parser in the inline style string — keep it exactly as the overlays had it.
export function makeEl(doc) {
  return (tag, css) => { const e = doc.createElement(tag); if (css) e.setAttribute("style", css); return e; };
}

// ── guarded self-test — `node src/domutil.mjs` (a tiny fake document records createElement + setAttribute) ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("src/domutil.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };

  const made = [];
  const fakeDoc = { createElement(tag) { const e = { tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }; made.push(e); return e; } };
  const el = makeEl(fakeDoc);

  const a = el("div", "position:absolute;inset:0;");
  ok(a.tag === "div", "makeEl creates the requested tag");
  ok(a.attrs.style === "position:absolute;inset:0;", "makeEl sets the inline style via setAttribute('style', css)");
  const b = el("span");
  ok(b.tag === "span" && b.attrs.style === undefined, "makeEl omits the style attribute when css is falsy");
  const c = el("div", "");
  ok(c.attrs.style === undefined, "an empty-string css is falsy ⇒ no style attribute (matches the `if (css)` guard)");
  ok(made.length === 3, "every call went through doc.createElement");

  if (fails) { console.log("domutil.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("domutil.mjs self-test PASSED — makeEl(doc) creates a tag + sets inline style via setAttribute('style',…) only when css is truthy (the CSP-safe, Perchance-parser-safe overlay helper).");
}
