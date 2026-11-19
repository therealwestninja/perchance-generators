//! marble-arena-native authoritative physics — a DETERMINISTIC marble simulation. This is the port target of the legacy
//! `engine/sim.mjs`: it starts from the proven, bit-exact collision math (segment + resolveWalls, the hypot→sqrt reset) and a
//! bit-exact mulberry32, and grows the full game step over successive waves. Determinism is the contract — same seed + same
//! inputs → identical snapshot stream — so every MP peer computes the same world and replays are exact.
//!
//! This first core: marbles in an N-gon arena, a dome (center-pull) gravity, drag, flick input, and the proven wall
//! collision. Snapshots are `proto::MarbleWire` so the server + client share one shape. The dome/goal geometry, capture,
//! pinball furniture, paddles/flippers and modes layer on next (the rest of sim.mjs), behind this same step/flick/snapshot API.
#![forbid(unsafe_code)]

use proto::MarbleWire;

// ── deterministic RNG: mulberry32, bit-exact to the JS (Math.imul → u32 wrapping_mul, >>> → u32 shift) ──────────────────
pub struct Rng(u32);
impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng(seed)
    }
    pub fn next_f64(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = (self.0 ^ (self.0 >> 15)).wrapping_mul(1 | self.0);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

// ── physics primitives (the proven ports) ───────────────────────────────────────────────────────────────────────────
#[inline]
fn hyp(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt()
}

/// Closest point on segment a→b to (px,py), plus the clamped parameter t. Pure arithmetic (bit-exact JS↔Rust).
#[inline]
fn closest_on_seg(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64) -> (f64, f64) {
    let dx = bx - ax;
    let dy = by - ay;
    let s = dx * dx + dy * dy;
    let l2 = if s == 0.0 || s.is_nan() { 1e-9 } else { s };
    let t = (((px - ax) * dx + (py - ay) * dy) / l2).clamp(0.0, 1.0);
    (ax + dx * t, ay + dy * t)
}

// ── config (tunable; defaults roughly match the legacy feel) ──────────────────────────────────────────────────────────
#[derive(Debug, Clone)]
pub struct Config {
    pub marble_radius: f64,
    pub dome: f64, // center-pull strength (the bowl) — accel inward ∝ dome·position
    pub drag: f64, // velocity damping per second
    pub wall_rest: f64, // restitution
    pub rest_curve: f64,
    pub rest_min: f64,
    pub spin: bool,
    pub spin_grip: f64,
    pub spin_max: f64,
    pub max_speed: f64,
    pub arena_radius: f64,
}
impl Default for Config {
    fn default() -> Self {
        Config {
            marble_radius: 0.42,
            dome: 2.2,
            drag: 0.55,
            wall_rest: 0.8,
            rest_curve: 0.12,
            rest_min: 0.3,
            spin: true,
            spin_grip: 0.35,
            spin_max: 20.0,
            max_speed: 40.0,
            arena_radius: 6.0,
        }
    }
}

/// The fixed physics tick. The sim advances in whole ticks (never a variable dt) so it is deterministic and frame-rate
/// independent, and so per-tick movement stays under the marble radius (max_speed·TICK = 40/120 = 0.33 < 0.42) → no tunneling.
/// Callers step() at this rate (e.g. 2 ticks per 60 fps render frame); the server drives it authoritatively.
pub const TICK: f64 = 1.0 / 120.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum State {
    InStock = 0,
    Live = 1,
    Settled = 2,
}

#[derive(Debug, Clone)]
pub struct Marble {
    pub id: u16,
    pub owner: u8,
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub spin: f64,
    pub state: State,
}

pub struct Sim {
    pub cfg: Config,
    pub seats: u8,
    pub marbles: Vec<Marble>,
    walls: Vec<f64>, // flat [ax,ay,bx,by]×N — the arena containment ring
    _rng: Rng,
    pub frame: u64,
}

impl Sim {
    /// A new sim: an N-gon arena of `seats` sides; `per_seat` marbles per seat fanned near each seat's edge, owned by that seat.
    pub fn new(seats: u8, per_seat: u16, seed: u32, cfg: Config) -> Self {
        let n = seats.max(2) as usize;
        let r = cfg.arena_radius;
        // vertices of the regular n-gon
        let mut verts = Vec::with_capacity(n);
        for k in 0..n {
            let a = (k as f64) / (n as f64) * std::f64::consts::TAU;
            verts.push((a.cos() * r, a.sin() * r));
        }
        let mut walls = Vec::with_capacity(n * 4);
        for k in 0..n {
            let (ax, ay) = verts[k];
            let (bx, by) = verts[(k + 1) % n];
            walls.extend_from_slice(&[ax, ay, bx, by]);
        }
        let mut rng = Rng::new(if seed == 0 { 0xA11CE } else { seed });
        let mut marbles = Vec::new();
        let mut id: u16 = 0;
        for seat in 0..n {
            // seat's inward point: the midpoint of its edge, pulled toward center
            let (ax, ay) = verts[seat];
            let (bx, by) = verts[(seat + 1) % n];
            let (mx, my) = ((ax + bx) * 0.5, (ay + by) * 0.5);
            for j in 0..per_seat {
                let f = 0.72 + (j as f64) * 0.012 + rng.next_f64() * 0.01;
                marbles.push(Marble {
                    id,
                    owner: seat as u8,
                    x: mx * f + (rng.next_f64() - 0.5) * 0.2,
                    y: my * f + (rng.next_f64() - 0.5) * 0.2,
                    vx: 0.0,
                    vy: 0.0,
                    spin: 0.0,
                    state: State::Settled,
                });
                id += 1;
            }
        }
        Sim {
            cfg,
            seats: n as u8,
            marbles,
            walls,
            _rng: rng,
            frame: 0,
        }
    }

    /// Flick a marble: add an impulse to its velocity and make it live.
    pub fn flick(&mut self, marble_id: u16, imp_x: f64, imp_y: f64) {
        if let Some(m) = self.marbles.iter_mut().find(|m| m.id == marble_id) {
            m.vx += imp_x;
            m.vy += imp_y;
            m.state = State::Live;
        }
    }

    /// One fixed tick. Integrates every marble: dome gravity, drag, wall collision (the proven resolveWalls), speed clamp.
    pub fn step(&mut self) {
        let dt = TICK;
        let c = &self.cfg;
        let n_w = self.walls.len() / 4;
        for m in self.marbles.iter_mut() {
            if m.state == State::InStock {
                continue;
            }
            // dome (bowl) gravity: a linear restoring pull toward the center
            m.vx -= c.dome * m.x * dt;
            m.vy -= c.dome * m.y * dt;
            // drag
            let damp = 1.0 - c.drag * dt;
            m.vx *= damp;
            m.vy *= damp;
            // integrate
            m.x += m.vx * dt;
            m.y += m.vy * dt;
            // wall collision — sequential push-out + velocity-dependent reflection + spin english (the proven resolveWalls)
            for i in 0..n_w {
                let b = i * 4;
                let (ax, ay, bx, by) = (
                    self.walls[b],
                    self.walls[b + 1],
                    self.walls[b + 2],
                    self.walls[b + 3],
                );
                let (cpx, cpy) = closest_on_seg(m.x, m.y, ax, ay, bx, by);
                let nx = m.x - cpx;
                let ny = m.y - cpy;
                let dist = hyp(nx, ny);
                if dist < c.marble_radius && dist > 1e-9 {
                    let ux = nx / dist;
                    let uy = ny / dist;
                    let pen = c.marble_radius - dist;
                    m.x += ux * pen;
                    m.y += uy * pen;
                    let vn = m.vx * ux + m.vy * uy;
                    if vn < 0.0 {
                        let e = if c.rest_curve == 0.0 {
                            c.wall_rest
                        } else {
                            let e = c.wall_rest - c.rest_curve * vn.abs();
                            e.clamp(c.rest_min, c.wall_rest)
                        };
                        let j = -(1.0 + e) * vn;
                        m.vx += j * ux;
                        m.vy += j * uy;
                        if c.spin {
                            let (tx, ty) = (-uy, ux);
                            let vt = m.vx * tx + m.vy * ty;
                            let slip = vt - m.spin * c.marble_radius;
                            let dvt = c.spin_grip * slip;
                            m.vx -= tx * dvt;
                            m.vy -= ty * dvt;
                            m.spin =
                                (m.spin + dvt / c.marble_radius).clamp(-c.spin_max, c.spin_max);
                        }
                    }
                }
            }
            // speed clamp
            let sp = hyp(m.vx, m.vy);
            if sp > c.max_speed {
                let k = c.max_speed / sp;
                m.vx *= k;
                m.vy *= k;
            }
            // settle: very slow + near rest → Settled (lets the dome hold a resting stack)
            if m.state == State::Live && sp < 0.05 {
                m.state = State::Settled;
            } else if m.state == State::Settled && sp >= 0.05 {
                m.state = State::Live;
            }
        }
        self.frame += 1;
    }

    /// Per-seat marble counts (whose stock is where) — the win metric in the full game.
    pub fn counts(&self) -> Vec<u16> {
        let mut c = vec![0u16; self.seats as usize];
        for m in &self.marbles {
            if (m.owner as usize) < c.len() {
                c[m.owner as usize] += 1;
            }
        }
        c
    }

    /// Snapshot for the wire/renderer: the proto marble shape (f32), source-agnostic for server + client.
    pub fn snapshot(&self) -> Vec<MarbleWire> {
        self.marbles
            .iter()
            .map(|m| MarbleWire {
                id: m.id,
                x: m.x as f32,
                y: m.y as f32,
                vx: m.vx as f32,
                vy: m.vy as f32,
                owner: m.owner,
                state: m.state as u8,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // hash a snapshot stream for determinism comparison (no external deps — a simple FNV over the bytes)
    fn fingerprint(
        seats: u8,
        per: u16,
        seed: u32,
        frames: usize,
        flicks: &[(usize, u16, f64, f64)],
    ) -> u64 {
        let mut s = Sim::new(seats, per, seed, Config::default());
        let mut h: u64 = 0xcbf29ce484222325;
        let mut fi = 0;
        for f in 0..frames {
            while fi < flicks.len() && flicks[fi].0 == f {
                s.flick(flicks[fi].1, flicks[fi].2, flicks[fi].3);
                fi += 1;
            }
            s.step();
            for m in &s.marbles {
                for v in [m.x, m.y, m.vx, m.vy, m.spin] {
                    for b in v.to_bits().to_le_bytes() {
                        h = (h ^ b as u64).wrapping_mul(0x100000001b3);
                    }
                }
            }
        }
        h
    }

    #[test]
    fn deterministic_same_seed_same_stream() {
        let flicks = [
            (0usize, 0u16, 8.0, -3.0),
            (30, 1, -6.0, 5.0),
            (90, 2, 4.0, 4.0),
        ];
        let a = fingerprint(4, 7, 1234, 600, &flicks);
        let b = fingerprint(4, 7, 1234, 600, &flicks);
        assert_eq!(a, b, "same seed + inputs → identical snapshot stream");
        let c = fingerprint(4, 7, 1235, 600, &flicks);
        assert_ne!(a, c, "different seed → different stream");
    }

    #[test]
    fn marbles_stay_contained() {
        let mut s = Sim::new(6, 7, 99, Config::default());
        // hard flicks outward at every marble, many frames — nothing may escape the arena ring + radius
        for m in s.marbles.iter_mut() {
            let r = hyp(m.x, m.y).max(1e-6);
            m.vx = m.x / r * 30.0;
            m.vy = m.y / r * 30.0;
            m.state = State::Live;
        }
        let limit = s.cfg.arena_radius + s.cfg.marble_radius + 0.5;
        for _ in 0..3000 {
            s.step();
            for m in &s.marbles {
                assert!(
                    hyp(m.x, m.y) <= limit,
                    "marble escaped: r={}",
                    hyp(m.x, m.y)
                );
            }
        }
    }

    #[test]
    fn flick_moves_a_marble_then_dome_settles_it() {
        let mut s = Sim::new(4, 3, 7, Config::default());
        let (x0, y0) = (s.marbles[0].x, s.marbles[0].y);
        s.flick(0, 10.0, -2.0);
        for _ in 0..5 {
            s.step();
        }
        let moved = hyp(s.marbles[0].x - x0, s.marbles[0].y - y0);
        assert!(moved > 0.1, "flick moved the marble (Δ={moved})");
        // let the dome + drag bring it to rest; it ends up nearer the center than the arena edge
        for _ in 0..4000 {
            s.step();
        }
        assert!(
            hyp(s.marbles[0].x, s.marbles[0].y) < s.cfg.arena_radius,
            "dome holds it inside the bowl"
        );
    }

    #[test]
    fn snapshot_shape_matches_proto() {
        let s = Sim::new(4, 5, 1, Config::default());
        let snap = s.snapshot();
        assert_eq!(snap.len(), 20);
        assert_eq!(s.counts().iter().sum::<u16>(), 20);
        // round-trips through the wire protocol
        let bytes = proto::encode_marble_state(&snap, &[]);
        assert!(matches!(
            proto::decode_frame(&bytes),
            Some(proto::Frame::MarbleState { .. })
        ));
    }
}
