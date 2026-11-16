// marble-arena/src/hud.mjs — the minimal in-play HUD (SPEC §3): your remaining marble count (big, bottom), opponents' counts
// as small color pips around the top, an optional match timer, and a win banner. Built with createElement (no innerHTML with
// braces) to stay clear of Perchance's brace/bracket-word parser. Pure DOM; colors come from the engine palette.

import { SEAT_COLORS } from "../engine/config.mjs";

const hex = (n) => "#" + (n >>> 0).toString(16).padStart(6, "0").slice(-6);

export function makeHud(opts) {
  const o = opts || {}; const mount = o.mount, seat = o.seat == null ? 0 : o.seat, N = o.N;
  const mineSeats = (o.mineSeats && o.mineSeats.length) ? o.mineSeats : [].concat(seat);   // seats whose counts sum into "yours"
  const myGroup = o.myGroup == null ? seat : o.myGroup;                            // win is by group; default group == seat
  const closedSet = new Set(o.closedSeats || []);                                  // closed (walled) seats show no pip
  const mineSet = new Set(mineSeats);
  const doc = mount.ownerDocument || document;
  const el = (tag, css) => { const e = doc.createElement(tag); if (css) e.setAttribute("style", css); return e; };

  const wrap = el("div", "position:absolute;inset:0;pointer-events:none;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#eef;user-select:none;-webkit-user-select:none;");
  // opponent pips (top)
  const pipRow = el("div", "position:absolute;top:max(10px,env(safe-area-inset-top));left:0;right:0;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;");
  wrap.appendChild(pipRow);
  const pips = [];
  for (let s = 0; s < N; s++) {
    if (mineSet.has(s) || closedSet.has(s)) continue;   // skip your own seats + closed (walled) seats
    const pip = el("div", "display:flex;align-items:center;gap:5px;background:rgba(10,14,24,.55);border-radius:999px;padding:4px 10px 4px 5px;font-weight:600;font-size:14px;");
    const dot = el("span", "width:14px;height:14px;border-radius:50%;background:" + hex(SEAT_COLORS[s % SEAT_COLORS.length]) + ";box-shadow:0 0 8px " + hex(SEAT_COLORS[s % SEAT_COLORS.length]) + ";");
    const num = el("span"); num.textContent = "0";
    pip.appendChild(dot); pip.appendChild(num); pipRow.appendChild(pip); pips.push({ seat: s, num, pip });
  }
  // timer (top center, below pips)
  const timer = el("div", "position:absolute;top:calc(max(10px,env(safe-area-inset-top)) + 40px);left:0;right:0;text-align:center;font-size:15px;font-weight:700;letter-spacing:.5px;opacity:.85;");
  wrap.appendChild(timer);
  // your count (bottom)
  const mine = el("div", "position:absolute;bottom:max(14px,env(safe-area-inset-bottom));left:0;right:0;text-align:center;");
  const mineDot = el("div", "display:inline-flex;align-items:center;gap:10px;background:rgba(10,14,24,.5);border-radius:14px;padding:8px 18px;");
  const mineBig = el("span", "font-size:34px;font-weight:800;color:" + hex(SEAT_COLORS[seat % SEAT_COLORS.length]) + ";text-shadow:0 0 14px " + hex(SEAT_COLORS[seat % SEAT_COLORS.length]) + "88;");
  mineBig.textContent = "0";
  const mineLbl = el("span", "font-size:13px;opacity:.7;text-transform:uppercase;letter-spacing:1px;");
  mineLbl.textContent = "yours · empty to win";
  mineDot.appendChild(mineBig); mineDot.appendChild(mineLbl); mine.appendChild(mineDot); wrap.appendChild(mine);
  // win banner
  const banner = el("div", "position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(6,9,16,.55);backdrop-filter:blur(2px);");
  const bannerInner = el("div", "text-align:center;");
  const bannerBig = el("div", "font-size:44px;font-weight:900;letter-spacing:1px;");
  const bannerSub = el("div", "font-size:16px;opacity:.8;margin-top:8px;");
  bannerInner.appendChild(bannerBig); bannerInner.appendChild(bannerSub); banner.appendChild(bannerInner); wrap.appendChild(banner);

  mount.appendChild(wrap);

  let lastMine = -1;
  function update(snap) {
    const c = snap.counts || [];
    for (const p of pips) p.num.textContent = String(c[p.seat] == null ? 0 : c[p.seat]);
    const myc = mineSeats.reduce((a, s) => a + (c[s] == null ? 0 : c[s]), 0);   // group total across controlled seats
    mineBig.textContent = String(myc);
    if (myc !== lastMine) { mineBig.animate && mineBig.animate([{ transform: "scale(1.35)" }, { transform: "scale(1)" }], { duration: 220, easing: "ease-out" }); lastMine = myc; }
    if (snap.timeLeftMs != null) { const s = Math.ceil(snap.timeLeftMs / 1000); timer.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
    else timer.textContent = "";
    if (snap.winner != null) {
      banner.style.display = "flex";
      const won = snap.winner === myGroup;   // winner is a GROUP id (== seat in a normal match)
      bannerBig.textContent = won ? "YOU WIN" : "SEAT " + (snap.winner + 1) + " WINS";
      bannerBig.style.color = hex(SEAT_COLORS[snap.winner % SEAT_COLORS.length]);
      bannerSub.textContent = won ? "stock emptied" : "better luck next flick";
    } else banner.style.display = "none";
  }
  function destroy() { wrap.remove(); }
  return { update, destroy, el: wrap };
}
