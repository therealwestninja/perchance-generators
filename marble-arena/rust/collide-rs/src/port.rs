//! The Rust port of `engine/collide.mjs`.
//!
//! resolveWalls — the containment-wall collision loop as a BATCH: scan all wall segments for one marble,
//! resolving each penetration sequentially (push-out moves the marble before the next segment is tested),
//! with velocity-dependent restitution (restad) and spin english inlined. Every op mirrors the JS exactly
//! and in the same order, so it is bit-exact under IEEE-754 (hyp = sqrt(dx*dx+dy*dy), which agrees with the
//! JS `Math.sqrt(dx*dx+dy*dy)` of the determinism reset). Pure, no transcendentals (abs/sqrt are exact).

#![forbid(unsafe_code)]

use serde_json::Value;

/// A numeric field of a JSON object; missing/non-number → NaN (JS arithmetic on `undefined` → NaN).
fn num(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// JS truthiness of a field (the sim passes `cfg.spin` as a bool): true bool, or a nonzero non-NaN number.
fn truthy(v: &Value, k: &str) -> bool {
    match v.get(k) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        _ => false,
    }
}

/// f64 → JSON number, NaN/±∞ → null (matching JSON.stringify of the recorded JS).
fn jnum(x: f64) -> Value {
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Port of `resolveWalls` (`engine/collide.mjs:15`).
pub fn resolve_walls(
    m: serde_json::Value,
    c: serde_json::Value,
    walls: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let mut x = num(&m, "x");
    let mut y = num(&m, "y");
    let mut vx = num(&m, "vx");
    let mut vy = num(&m, "vy");
    let mut spin = num(&m, "spin");

    let radius = num(&c, "radius");
    let wall_rest = num(&c, "wallRest");
    let rest_curve = num(&c, "restCurve");
    let rest_min = num(&c, "restMin");
    let spin_on = truthy(&c, "spin");
    let spin_grip = num(&c, "spinGrip");
    let spin_max = num(&c, "spinMax");

    let w: Vec<f64> = walls
        .as_array()
        .map(|a| a.iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect())
        .unwrap_or_default();

    let mut bounces: Vec<Value> = Vec::new();
    let n = w.len() / 4;
    for i in 0..n {
        let b = i * 4;
        let (ax, ay, bx, by) = (w[b], w[b + 1], w[b + 2], w[b + 3]);
        // closestOnSeg(x, y, ax, ay, bx, by) — uses the CURRENT (possibly already-pushed) marble position.
        let dx = bx - ax;
        let dy = by - ay;
        let s = dx * dx + dy * dy;
        let l2 = if s == 0.0 || s.is_nan() { 1e-9 } else { s };
        let t = (((x - ax) * dx + (y - ay) * dy) / l2).clamp(0.0, 1.0);
        let cpx = ax + dx * t;
        let cpy = ay + dy * t;
        let nx = x - cpx;
        let ny = y - cpy;
        let dist = (nx * nx + ny * ny).sqrt(); // hyp(nx, ny)
        if dist < radius && dist > 1e-9 {
            let ux = nx / dist;
            let uy = ny / dist;
            let pen = radius - dist;
            x += ux * pen;
            y += uy * pen;
            let vn = vx * ux + vy * uy;
            if vn < 0.0 {
                // restad(wall_rest, vn): velocity-dependent restitution, clamped to [rest_min, wall_rest].
                let e = if rest_curve == 0.0 || rest_curve.is_nan() {
                    wall_rest
                } else {
                    let e = wall_rest - rest_curve * vn.abs();
                    if e < rest_min {
                        rest_min
                    } else if e > wall_rest {
                        wall_rest
                    } else {
                        e
                    }
                };
                let j = -(1.0 + e) * vn;
                vx += j * ux;
                vy += j * uy;
                // applyEnglish(ux, uy): friction trades tangential slip with spin (post-reflection velocity).
                if spin_on {
                    let tx = -uy;
                    let ty = ux;
                    let vt = vx * tx + vy * ty;
                    let slip = vt - spin * radius;
                    let dvt = spin_grip * slip;
                    vx -= tx * dvt;
                    vy -= ty * dvt;
                    spin += dvt / radius;
                    if spin > spin_max {
                        spin = spin_max;
                    } else if spin < -spin_max {
                        spin = -spin_max;
                    }
                }
                bounces.push(jnum(x));
                bounces.push(jnum(y));
            }
        }
    }

    Ok(serde_json::json!({
        "x": jnum(x), "y": jnum(y), "vx": jnum(vx), "vy": jnum(vy), "spin": jnum(spin),
        "bounces": Value::Array(bounces),
    }))
}

/// FLAT BATCH port of resolveWalls: resolves EVERY marble against the walls in one call, over plain f64 slices
/// (zero-copy Float64Array views — no JSON). `marbles` is [x,y,vx,vy,spin]×N, MUTATED IN PLACE to the resolved state.
/// `cfg` is [radius, wallRest, restCurve, restMin, spin(0/1), spinGrip, spinMax]. `walls` is [ax,ay,bx,by]×M. `bounces`
/// is an out buffer [marbleIndex, bx, by]×cap. Returns the number of bounces written. Bit-exact with resolveWallsBatch (JS).
pub fn resolve_walls_batch(marbles: &mut [f64], cfg: &[f64], walls: &[f64], bounces: &mut [f64]) -> f64 {
    let radius = cfg[0];
    let wall_rest = cfg[1];
    let rest_curve = cfg[2];
    let rest_min = cfg[3];
    let spin_on = cfg[4] != 0.0;
    let spin_grip = cfg[5];
    let spin_max = cfg[6];
    let n_w = walls.len() / 4;
    let n_m = marbles.len() / 5;
    let cap = bounces.len() / 3;
    let mut nb: usize = 0;
    for mi in 0..n_m {
        let o = mi * 5;
        let mut x = marbles[o];
        let mut y = marbles[o + 1];
        let mut vx = marbles[o + 2];
        let mut vy = marbles[o + 3];
        let mut spin = marbles[o + 4];
        for i in 0..n_w {
            let b = i * 4;
            let (ax, ay, bx, by) = (walls[b], walls[b + 1], walls[b + 2], walls[b + 3]);
            let dx = bx - ax;
            let dy = by - ay;
            let s = dx * dx + dy * dy;
            let l2 = if s == 0.0 || s.is_nan() { 1e-9 } else { s };
            let t = (((x - ax) * dx + (y - ay) * dy) / l2).clamp(0.0, 1.0);
            let nx = x - (ax + dx * t);
            let ny = y - (ay + dy * t);
            let dist = (nx * nx + ny * ny).sqrt();
            if dist < radius && dist > 1e-9 {
                let ux = nx / dist;
                let uy = ny / dist;
                let pen = radius - dist;
                x += ux * pen;
                y += uy * pen;
                let vn = vx * ux + vy * uy;
                if vn < 0.0 {
                    let e = if rest_curve == 0.0 || rest_curve.is_nan() {
                        wall_rest
                    } else {
                        let e = wall_rest - rest_curve * vn.abs();
                        if e < rest_min {
                            rest_min
                        } else if e > wall_rest {
                            wall_rest
                        } else {
                            e
                        }
                    };
                    let j = -(1.0 + e) * vn;
                    vx += j * ux;
                    vy += j * uy;
                    if spin_on {
                        let tx = -uy;
                        let ty = ux;
                        let vt = vx * tx + vy * ty;
                        let slip = vt - spin * radius;
                        let dvt = spin_grip * slip;
                        vx -= tx * dvt;
                        vy -= ty * dvt;
                        spin += dvt / radius;
                        if spin > spin_max {
                            spin = spin_max;
                        } else if spin < -spin_max {
                            spin = -spin_max;
                        }
                    }
                    if nb < cap {
                        bounces[nb * 3] = mi as f64;
                        bounces[nb * 3 + 1] = x;
                        bounces[nb * 3 + 2] = y;
                        nb += 1;
                    }
                }
            }
        }
        marbles[o] = x;
        marbles[o + 1] = y;
        marbles[o + 2] = vx;
        marbles[o + 3] = vy;
        marbles[o + 4] = spin;
    }
    nb as f64
}
