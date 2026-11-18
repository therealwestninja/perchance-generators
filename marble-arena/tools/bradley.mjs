// marble-arena/tools/bradley.mjs — pure Bradley–Terry pairwise rating for the A/B VOTE STUDIO (votestudio.html).
//
// SHIP BOUNDARY: this is a DEV HARNESS module. It is NOT listed in build-perchance.mjs's MODULES, so it never enters the
// shipped Perchance bundle (marble-arena-html.txt) — the only thing that ever crosses into the game is the WINNING config
// NUMBERS a human pastes into game.html's SKIN. Keep it that way: the game must never `import` from tools/.
//
// The model: pairwise blind votes (A wins / B wins / tie / both-bad) over a slate of render-only visual variants → a single
// strength per variant, fit by the standard Zermelo / minorization-maximization (MM) iteration, surfaced as an Elo-ish rating
// (mean-anchored at 1500). A light symmetric PRIOR (virtual half-games vs a strength-1 anchor) keeps the fit finite + stable
// on the sparse, noisy data a human tool always produces, and anchors the scale so ratings are comparable across sessions.
//
// (This is also the reusable preference→score core for the Rook learning track: the same pairwise-preference → latent-strength
// fit is a cheap reward model. See the project memory. Lives here as a tool; a shipped consumer would re-home it, not import it.)

// result codes for a match between a (left) and b (right): "a" | "b" | "tie" | "bad" (both-bad). "skip" is dropped by callers.
const WIN = { a: [1, 0], b: [0, 1], tie: [0.5, 0.5], bad: [0.5, 0.5] };   // bad scores like a tie for STRENGTH, but is tallied apart

// rate(items, matches, opts) → [{ id, rating, strength, wins, losses, ties, bad, games }] sorted best-first.
//   items   : array of variant ids (strings) — the full slate, so un-played variants still appear (anchored by the prior).
//   matches : array of { a, b, result } with result in {"a","b","tie","bad"}; unknown ids / codes are skipped (fail-open).
//   opts    : { prior=1, iterations=500, tol=1e-10, scale=400, base=1500 }. prior = virtual games each item plays vs a
//             strength-1 anchor (regularizer + scale anchor); scale/base map strength→Elo (rating = base + scale·log10(p)).
export function rate(items, matches, opts) {
  const o = opts || {};
  const prior = o.prior == null ? 1 : o.prior;
  const iters = o.iterations == null ? 500 : o.iterations;
  const tol = o.tol == null ? 1e-10 : o.tol;
  const scale = o.scale == null ? 400 : o.scale;
  const base = o.base == null ? 1500 : o.base;

  const ids = Array.isArray(items) ? items.filter((x) => typeof x === "string") : [];
  if (!ids.length) return [];
  const idx = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;

  // tallies
  const W = new Float64Array(n);            // "wins" of i (ties/bad count 0.5)
  const nij = ids.map(() => new Float64Array(n)); // games played between i and j (symmetric)
  const wins = new Int32Array(n), losses = new Int32Array(n), ties = new Int32Array(n), bad = new Int32Array(n), games = new Int32Array(n);

  for (const m of (Array.isArray(matches) ? matches : [])) {
    if (!m || !idx.has(m.a) || !idx.has(m.b) || m.a === m.b) continue;
    const sc = WIN[m.result];
    if (!sc) continue;                       // unknown code (e.g. "skip") → not a match
    const i = idx.get(m.a), j = idx.get(m.b);
    W[i] += sc[0]; W[j] += sc[1];
    nij[i][j] += 1; nij[j][i] += 1;
    games[i]++; games[j]++;
    if (m.result === "a") { wins[i]++; losses[j]++; }
    else if (m.result === "b") { wins[j]++; losses[i]++; }
    else if (m.result === "tie") { ties[i]++; ties[j]++; }
    else { bad[i]++; bad[j]++; }
  }

  // Zermelo / MM iteration with a symmetric prior vs a strength-1 anchor:
  //   p_i ← ( W_i + prior·0.5 ) / ( Σ_{j≠i} n_ij/(p_i+p_j)  +  prior/(p_i+1) )
  // then renormalize to geometric-mean 1 so the Elo mapping is centered. Converges monotonically; the prior keeps every p_i
  // finite (a never-wins item can't sink to 0, a never-loses item can't blow up) and pins the scale near the anchor.
  let p = new Float64Array(n).fill(1);
  for (let t = 0; t < iters; t++) {
    const np = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let denom = prior / (p[i] + 1);
      const row = nij[i];
      for (let j = 0; j < n; j++) { if (j === i || row[j] === 0) continue; denom += row[j] / (p[i] + p[j]); }
      np[i] = (W[i] + prior * 0.5) / (denom || 1e-12);
    }
    // renormalize to geometric mean 1
    let logSum = 0; for (let i = 0; i < n; i++) logSum += Math.log(np[i] || 1e-12);
    const gm = Math.exp(logSum / n) || 1;
    let maxDelta = 0;
    for (let i = 0; i < n; i++) { const v = np[i] / gm; maxDelta = Math.max(maxDelta, Math.abs(Math.log((v || 1e-12) / (p[i] || 1e-12)))); np[i] = v; }
    p = np;
    if (maxDelta < tol) break;
  }

  const out = ids.map((id, i) => ({
    id, strength: p[i], rating: Math.round(base + scale * Math.log10(p[i] || 1e-12)),
    wins: wins[i], losses: losses[i], ties: ties[i], bad: bad[i], games: games[i],
  }));
  // sort best-first by rating, then by fewer "both-bad" as a tiebreak (a cleaner variant wins ties), then id for stability
  out.sort((x, y) => (y.rating - x.rating) || (x.bad - y.bad) || (x.id < y.id ? -1 : 1));
  return out;
}

// ── guarded self-test — `node tools/bradley.mjs` ──
if (typeof process !== "undefined" && process.argv?.[1]?.replace(/\\/g, "/").endsWith("tools/bradley.mjs")) {
  let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log("  FAIL: " + m); } return !!c; };
  const ids = (r) => r.map((x) => x.id);

  // TRANSITIVE: A>B>C consistently → ratings rank A>B>C
  const trans = [];
  for (let k = 0; k < 6; k++) { trans.push({ a: "A", b: "B", result: "a" }, { a: "B", b: "C", result: "a" }, { a: "A", b: "C", result: "a" }); }
  const r1 = rate(["A", "B", "C"], trans);
  ok(ids(r1).join("") === "ABC", "transitive dominance ranks A>B>C (" + ids(r1).join(">") + ")");
  ok(r1[0].rating > r1[1].rating && r1[1].rating > r1[2].rating, "ratings strictly decrease down the ranking");
  ok(r1[0].wins === 12 && r1[2].losses === 12, "win/loss tallies counted (A wins 12, C loses 12)");

  // SYMMETRIC split → near-equal ratings
  const split = []; for (let k = 0; k < 4; k++) split.push({ a: "X", b: "Y", result: "a" }, { a: "X", b: "Y", result: "b" });
  const r2 = rate(["X", "Y"], split);
  ok(Math.abs(r2[0].rating - r2[1].rating) <= 1, "an even 4–4 split → ratings within 1 pt (" + r2[0].rating + " vs " + r2[1].rating + ")");

  // ALL TIES → equal ratings, ties tallied
  const r3 = rate(["P", "Q", "R"], [{ a: "P", b: "Q", result: "tie" }, { a: "Q", b: "R", result: "tie" }, { a: "P", b: "R", result: "tie" }]);
  ok(r3.every((x) => Math.abs(x.rating - r3[0].rating) <= 1), "all-ties → all ratings equal");
  ok(r3.every((x) => x.ties === 2), "ties tallied per item");

  // BOTH-BAD: scores like a tie for strength but is tracked apart, and breaks a rating tie (fewer bad ranks higher)
  const r4 = rate(["G", "H"], [{ a: "G", b: "H", result: "bad" }, { a: "G", b: "H", result: "bad" }]);
  ok(r4[0].bad === 2 && r4[1].bad === 2, "both-bad tallied on both");
  ok(Math.abs(r4[0].rating - r4[1].rating) <= 1, "both-bad affects strength like a tie (near-equal)");

  // UN-PLAYED variant still appears, anchored near base by the prior (not ±infinity)
  const r5 = rate(["A", "B", "Z"], [{ a: "A", b: "B", result: "a" }]);
  ok(ids(r5).includes("Z"), "a variant with no votes still appears in the slate");
  const z = r5.find((x) => x.id === "Z");
  ok(Number.isFinite(z.rating) && Math.abs(z.rating - 1500) < 400, "un-played variant is anchored near base (finite, ~1500): " + z.rating);
  // the winner never blows past the anchor to ±inf even on a shutout
  ok(r5.every((x) => Number.isFinite(x.rating)), "all ratings finite on a shutout (prior keeps 0-win/0-loss finite)");

  // DETERMINISM: same input → identical output
  ok(JSON.stringify(rate(["A", "B", "C"], trans)) === JSON.stringify(rate(["A", "B", "C"], trans)), "deterministic: identical input → identical ratings");

  // FAIL-OPEN: junk never throws
  let threw = false;
  try { rate(null); rate([], null); rate(["A"], [null, { a: "A", b: "nope", result: "a" }, { a: "A", b: "A", result: "a" }, { a: "A", b: "A", result: "huh" }]); rate(["A", "B"], [{ a: "A", b: "B", result: "skip" }]); } catch (_e) { threw = true; }
  ok(!threw, "fail-open: null items / unknown ids / self-match / bad code / skip never throw");
  ok(rate([]).length === 0, "empty slate → []");
  // a slate whose only match is a "skip" has zero real games → everyone anchored equal
  const r6 = rate(["A", "B"], [{ a: "A", b: "B", result: "skip" }]);
  ok(r6.length === 2 && Math.abs(r6[0].rating - r6[1].rating) <= 1, "a skip-only slate leaves variants equal (skip is not a match)");

  if (fails) { console.log("bradley.mjs: " + fails + " FAILED"); process.exit(1); }
  console.log("bradley.mjs self-test PASSED — Bradley–Terry pairwise rating (Zermelo/MM + symmetric prior): transitive dominance ranks correctly, even splits + all-ties → equal, both-bad tracked apart and breaks rating ties, un-played/​shutout variants stay finite and anchored near 1500, deterministic, fail-open on junk.");
}
