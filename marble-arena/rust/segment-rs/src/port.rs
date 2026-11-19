//! The Rust port of `engine/segment.mjs`.
//!
//! closestOnSeg — point→segment projection. Pure arithmetic (+,-,*,/ + a clamp), no transcendentals,
//! so this is bit-exact with the JS source under IEEE-754. Faithful to the JS semantics: the
//! `dx*dx+dy*dy || 1e-9` falsy-guard (0 or NaN → 1e-9), the NaN-stays-NaN clamp (NaN compares false),
//! and JSON's NaN/∞ → null (matching how JSON.stringify records the JS output).

#![forbid(unsafe_code)]

use serde_json::Value;

/// JS `Number(v)`-ish for the values the sim actually passes (always numbers); non-number → NaN.
fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(f64::NAN)
}

/// f64 → JSON number, with NaN/±∞ → null (JSON.stringify(NaN) === "null"), matching the recorded JS.
fn jnum(x: f64) -> Value {
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Port of `closestOnSeg` (`engine/segment.mjs:8`).
pub fn closest_on_seg(
    px: serde_json::Value,
    py: serde_json::Value,
    ax: serde_json::Value,
    ay: serde_json::Value,
    bx: serde_json::Value,
    by: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let (px, py, ax, ay, bx, by) = (num(&px), num(&py), num(&ax), num(&ay), num(&bx), num(&by));
    let dx = bx - ax;
    let dy = by - ay;
    // JS: `const L2 = dx*dx + dy*dy || 1e-9;` — falsy (0 or NaN) → 1e-9. The sum is never negative.
    let s = dx * dx + dy * dy;
    let l2 = if s == 0.0 || s.is_nan() { 1e-9 } else { s };
    // JS: `let t = (...)/L2; if (t<0) t=0; else if (t>1) t=1;`. f64::clamp(0,1) is behavior-identical
    // here: same for finite inputs, leaves NaN as NaN (JS does too — both comparisons false), and never
    // panics since 0.0 < 1.0 are constants.
    let t = (((px - ax) * dx + (py - ay) * dy) / l2).clamp(0.0, 1.0);
    // JS returns { x, y, t } in that insertion order.
    Ok(serde_json::json!({
        "x": jnum(ax + dx * t),
        "y": jnum(ay + dy * t),
        "t": jnum(t),
    }))
}
