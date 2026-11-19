//! marble-arena-native wire protocol — the binary MP channel, a faithful port of the legacy `net/protocol.mjs`.
//!
//! Every frame is `[build:u8][type:u8][payload…]`, BIG-ENDIAN (matching the JS `DataView` default), so a native client and
//! the legacy JS client speak the same bytes. The hot path (MarbleState) is packed, not JSON. Control/lobby frames
//! (create/join/list room, roster) are JSON text frames handled in the server, NOT here — this crate is ONLY the binary channel.
//!
//! Server packs snapshots → bytes; clients decode → the same marble shape the renderer reads, so the renderer is source-agnostic.
#![forbid(unsafe_code)]

/// 1-byte build id on every binary frame — bump on any wire change (so a stale client is rejected, never mis-parsed).
pub const BUILD: u8 = 1;

pub mod t {
    pub const FLICK: u8 = 0x01; // client → server
    pub const PADDLE_TARGET: u8 = 0x02; // client → server (goalie steer)
    pub const TICK: u8 = 0x04; // host → server (Model-C host-driven tick; a dedicated opcode so junk is never a tick)
    pub const MARBLE_STATE: u8 = 0x11; // server → clients (broadcast)
    pub const CAPTURE: u8 = 0x12;
    pub const COUNTS: u8 = 0x13;
    pub const MATCH_OVER: u8 = 0x14;
    pub const PADDLES: u8 = 0x15; // server → clients (per-seat paddle positions)
    pub const REJOIN: u8 = 0x1f;
}

/// One marble on the wire (matches the legacy `sim.snapshot()` marble shape the renderer reads).
#[derive(Debug, Clone, PartialEq)]
pub struct MarbleWire {
    pub id: u16,
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub owner: u8,
    pub state: u8,
}

/// A marble currently riding a rail — the rail-tube lift data (id, rail index, arc-length d).
#[derive(Debug, Clone, PartialEq)]
pub struct Rider {
    pub id: u16,
    pub rail_idx: u16,
    pub d: f32,
}

/// A decoded frame. Junk/wrong-build/short frames map to the `Bad*`/`Unknown`/`Corrupt` variants (never a panic).
#[derive(Debug, Clone, PartialEq)]
pub enum Frame {
    Flick {
        marble_id: u16,
        imp_x: f32,
        imp_y: f32,
    },
    PaddleTarget {
        pos: f32,
    },
    Tick,
    Paddles(Vec<(u8, f32)>),
    MarbleState {
        marbles: Vec<MarbleWire>,
        riders: Vec<Rider>,
    },
    Capture {
        id: u16,
        from: u8,
        to: u8,
    },
    Counts(Vec<(u8, u16)>),
    MatchOver {
        winner_seat: u8,
    },
    Rejoin,
    BadBuild(u8),
    Unknown(u8),
    Corrupt,
}

// ── a tiny big-endian writer (mirrors the JS DataView default endianness) ───────────────────────
struct W(Vec<u8>);
impl W {
    fn new(cap: usize) -> Self {
        W(Vec::with_capacity(cap))
    }
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn u16(&mut self, v: u16) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn f32(&mut self, v: f32) {
        self.0.extend_from_slice(&v.to_be_bytes());
    }
    fn head(&mut self, ty: u8) {
        self.u8(BUILD);
        self.u8(ty);
    }
}

// ── client → server ─────────────────────────────────────────────────────────────────────────────
pub fn encode_flick(marble_id: u16, imp_x: f32, imp_y: f32) -> Vec<u8> {
    let mut w = W::new(12);
    w.head(t::FLICK);
    w.u16(marble_id);
    w.f32(if imp_x.is_finite() { imp_x } else { 0.0 });
    w.f32(if imp_y.is_finite() { imp_y } else { 0.0 });
    w.0
}
pub fn encode_paddle_target(pos: f32) -> Vec<u8> {
    let mut w = W::new(6);
    w.head(t::PADDLE_TARGET);
    w.f32(if pos.is_finite() { pos } else { 0.0 });
    w.0
}
pub fn encode_tick() -> Vec<u8> {
    let mut w = W::new(2);
    w.head(t::TICK);
    w.0
}

// ── server → clients ──────────────────────────────────────────────────────────────────────────
pub fn encode_paddles(paddles: &[f32]) -> Vec<u8> {
    let mut w = W::new(3 + paddles.len() * 5);
    w.head(t::PADDLES);
    w.u8(paddles.len() as u8);
    for (s, &p) in paddles.iter().enumerate() {
        w.u8(s as u8);
        w.f32(p);
    }
    w.0
}
pub fn encode_marble_state(marbles: &[MarbleWire], riders: &[Rider]) -> Vec<u8> {
    let mut w = W::new(4 + marbles.len() * 20 + 2 + riders.len() * 8);
    w.head(t::MARBLE_STATE);
    w.u16(marbles.len() as u16);
    for m in marbles {
        w.u16(m.id);
        w.f32(m.x);
        w.f32(m.y);
        w.f32(m.vx);
        w.f32(m.vy);
        w.u8(m.owner);
        w.u8(m.state);
    }
    w.u16(riders.len() as u16);
    for r in riders {
        w.u16(r.id);
        w.u16(r.rail_idx);
        w.f32(r.d);
    }
    w.0
}
pub fn encode_capture(id: u16, from: u8, to: u8) -> Vec<u8> {
    let mut w = W::new(6);
    w.head(t::CAPTURE);
    w.u16(id);
    w.u8(from);
    w.u8(to);
    w.0
}
pub fn encode_counts(counts: &[u16]) -> Vec<u8> {
    let mut w = W::new(3 + counts.len() * 3);
    w.head(t::COUNTS);
    w.u8(counts.len() as u8);
    for (s, &c) in counts.iter().enumerate() {
        w.u8(s as u8);
        w.u16(c);
    }
    w.0
}
pub fn encode_match_over(winner_seat: u8) -> Vec<u8> {
    let mut w = W::new(3);
    w.head(t::MATCH_OVER);
    w.u8(winner_seat);
    w.0
}

// ── decode any binary frame → a tagged Frame (None for null/empty; Bad*/Unknown/Corrupt for junk) ─
fn be_u16(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*b.get(o)?, *b.get(o + 1)?]))
}
fn be_f32(b: &[u8], o: usize) -> Option<f32> {
    Some(f32::from_be_bytes([
        *b.get(o)?,
        *b.get(o + 1)?,
        *b.get(o + 2)?,
        *b.get(o + 3)?,
    ]))
}

pub fn decode_frame(u: &[u8]) -> Option<Frame> {
    if u.len() < 2 {
        return None;
    }
    let build = u[0];
    let ty = u[1];
    if build != BUILD {
        return Some(Frame::BadBuild(build));
    }
    // closure returns None on any short read → mapped to Corrupt (never panics)
    let parsed = (|| -> Option<Frame> {
        Some(match ty {
            t::FLICK => Frame::Flick {
                marble_id: be_u16(u, 2)?,
                imp_x: be_f32(u, 4)?,
                imp_y: be_f32(u, 8)?,
            },
            t::PADDLE_TARGET => Frame::PaddleTarget { pos: be_f32(u, 2)? },
            t::TICK => Frame::Tick,
            t::REJOIN => Frame::Rejoin,
            t::PADDLES => {
                let n = *u.get(2)? as usize;
                let mut v = vec![0.0f32; n];
                let mut o = 3;
                for _ in 0..n {
                    let s = *u.get(o)? as usize;
                    let p = be_f32(u, o + 1)?;
                    if s < v.len() {
                        v[s] = p;
                    }
                    o += 5;
                }
                Frame::Paddles(
                    v.into_iter()
                        .enumerate()
                        .map(|(s, p)| (s as u8, p))
                        .collect(),
                )
            }
            t::MARBLE_STATE => {
                let n = be_u16(u, 2)? as usize;
                let mut marbles = Vec::with_capacity(n);
                let mut o = 4;
                for _ in 0..n {
                    marbles.push(MarbleWire {
                        id: be_u16(u, o)?,
                        x: be_f32(u, o + 2)?,
                        y: be_f32(u, o + 6)?,
                        vx: be_f32(u, o + 10)?,
                        vy: be_f32(u, o + 14)?,
                        owner: *u.get(o + 18)?,
                        state: *u.get(o + 19)?,
                    });
                    o += 20;
                }
                // RIDERS block is optional + junk-safe: read only if the bytes are there (a short/legacy frame → no riders).
                let mut riders = Vec::new();
                if let Some(rn) = be_u16(u, o) {
                    o += 2;
                    for _ in 0..rn as usize {
                        match (be_u16(u, o), be_u16(u, o + 2), be_f32(u, o + 4)) {
                            (Some(id), Some(rail_idx), Some(d)) => {
                                riders.push(Rider { id, rail_idx, d });
                                o += 8;
                            }
                            _ => break,
                        }
                    }
                }
                Frame::MarbleState { marbles, riders }
            }
            t::CAPTURE => Frame::Capture {
                id: be_u16(u, 2)?,
                from: *u.get(4)?,
                to: *u.get(5)?,
            },
            t::COUNTS => {
                let n = *u.get(2)? as usize;
                let mut counts = vec![0u16; n];
                let mut o = 3;
                for _ in 0..n {
                    let s = *u.get(o)? as usize;
                    let c = be_u16(u, o + 1)?;
                    if s < counts.len() {
                        counts[s] = c;
                    }
                    o += 3;
                }
                Frame::Counts(
                    counts
                        .into_iter()
                        .enumerate()
                        .map(|(s, c)| (s as u8, c))
                        .collect(),
                )
            }
            t::MATCH_OVER => Frame::MatchOver {
                winner_seat: *u.get(2)?,
            },
            other => Frame::Unknown(other),
        })
    })();
    Some(parsed.unwrap_or(Frame::Corrupt))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn near(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-3
    }

    #[test]
    fn flick_round_trips() {
        match decode_frame(&encode_flick(1234, -5.5, 12.25)) {
            Some(Frame::Flick {
                marble_id,
                imp_x,
                imp_y,
            }) => {
                assert_eq!(marble_id, 1234);
                assert!(near(imp_x, -5.5) && near(imp_y, 12.25));
            }
            f => panic!("flick decode: {f:?}"),
        }
    }

    #[test]
    fn marble_state_round_trips_with_riders() {
        let marbles = vec![
            MarbleWire {
                id: 1,
                owner: 0,
                x: 1.5,
                y: -2.25,
                vx: 3.0,
                vy: -4.0,
                state: 1,
            },
            MarbleWire {
                id: 65535,
                owner: 7,
                x: -9.9,
                y: 9.9,
                vx: 0.0,
                vy: 0.0,
                state: 2,
            },
        ];
        // no riders → empty riders vec
        match decode_frame(&encode_marble_state(&marbles, &[])) {
            Some(Frame::MarbleState { marbles: m, riders }) => {
                assert_eq!(m, marbles);
                assert!(riders.is_empty());
            }
            f => panic!("marble_state decode: {f:?}"),
        }
        // with riders
        let riders = vec![
            Rider {
                id: 1,
                rail_idx: 0,
                d: 4.5,
            },
            Rider {
                id: 65535,
                rail_idx: 3,
                d: 11.75,
            },
        ];
        match decode_frame(&encode_marble_state(&marbles, &riders)) {
            Some(Frame::MarbleState {
                marbles: m,
                riders: r,
            }) => {
                assert_eq!(m, marbles);
                assert_eq!(r, riders);
            }
            f => panic!("marble_state+riders decode: {f:?}"),
        }
    }

    #[test]
    fn control_frames_round_trip() {
        assert!(matches!(
            decode_frame(&encode_capture(42, 0, 3)),
            Some(Frame::Capture {
                id: 42,
                from: 0,
                to: 3
            })
        ));
        match decode_frame(&encode_counts(&[7, 3, 0, 9])) {
            Some(Frame::Counts(c)) => assert_eq!(c, vec![(0, 7), (1, 3), (2, 0), (3, 9)]),
            f => panic!("counts: {f:?}"),
        }
        assert!(matches!(
            decode_frame(&encode_match_over(2)),
            Some(Frame::MatchOver { winner_seat: 2 })
        ));
        assert!(matches!(decode_frame(&encode_tick()), Some(Frame::Tick)));
    }

    #[test]
    fn junk_is_safe() {
        assert_eq!(decode_frame(&[]), None);
        assert_eq!(decode_frame(&[BUILD]), None);
        assert!(matches!(decode_frame(&[9, 9, 9]), Some(Frame::BadBuild(9))));
        assert!(matches!(
            decode_frame(&[BUILD, 0x77]),
            Some(Frame::Unknown(0x77))
        ));
    }

    #[test]
    fn big_state_is_compact() {
        let marbles: Vec<_> = (0..60)
            .map(|i| MarbleWire {
                id: i,
                owner: (i % 8) as u8,
                x: 0.0,
                y: 0.0,
                vx: 0.0,
                vy: 0.0,
                state: 1,
            })
            .collect();
        assert!(encode_marble_state(&marbles, &[]).len() < 1300);
    }
}
