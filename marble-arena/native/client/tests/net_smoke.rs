//! Headless end-to-end proof of the MP wire — the factory-build "prove the wire" gate for the net seam.
//!
//! It runs the REAL server library on an ephemeral port and drives TWO REAL `client::net` clients through it, asserting the
//! whole path a networked match depends on: connect → create room → list sees it → join by code → a peer's flick reaches the
//! host (decoded to `Frame::Flick`) → the host's `MARBLE_STATE` reaches the peer (decoded back to the same marbles). No window,
//! no graphics — just the lobby + binary relay a real match sits on.

use client::net::{FromNet, Net};
use proto::{decode_frame, encode_marble_state, Frame, MarbleWire};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::{Duration, Instant};

/// Drain events until one satisfies `pred` (returning it) or we time out. Non-matching events are discarded — fine here
/// because each step awaits a distinct event type in order.
fn recv_until(rx: &Receiver<FromNet>, pred: impl Fn(&FromNet) -> bool) -> Option<FromNet> {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        match rx.try_recv() {
            Ok(ev) if pred(&ev) => return Some(ev),
            Ok(_) => {}
            Err(TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(5)),
            Err(TryRecvError::Disconnected) => return None,
        }
    }
    None
}

#[test]
fn full_mp_relay_end_to_end() {
    // ── real server on an ephemeral port ───────────────────────────────────────────────────────
    let rt = tokio::runtime::Runtime::new().unwrap();
    let listener =
        rt.block_on(async { tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap() });
    let addr = listener.local_addr().unwrap();
    rt.spawn(server::serve(listener));
    let url = format!("ws://{addr}");

    // ── host connects + creates a room ───────────────────────────────────────────────────────────
    let host = Net::connect(&url).expect("host connect");
    assert!(
        recv_until(&host.rx, |e| matches!(e, FromNet::Hello { .. })).is_some(),
        "host hello"
    );
    host.create_room("Smoke", 4);
    let code = match recv_until(&host.rx, |e| matches!(e, FromNet::Joined { .. })) {
        Some(FromNet::Joined {
            code,
            host: is_host,
            seat,
            ..
        }) => {
            assert!(is_host, "creator is host");
            assert_eq!(seat, 0, "host seat 0");
            assert_eq!(code.len(), 4, "4-char room code");
            code
        }
        other => panic!("host joined: {other:?}"),
    };

    // ── peer connects, sees the room in the lobby, joins by code ──────────────────────────────────
    let peer = Net::connect(&url).expect("peer connect");
    assert!(
        recv_until(&peer.rx, |e| matches!(e, FromNet::Hello { .. })).is_some(),
        "peer hello"
    );
    peer.list_rooms();
    match recv_until(&peer.rx, |e| matches!(e, FromNet::Rooms(_))) {
        Some(FromNet::Rooms(rooms)) => {
            assert!(
                rooms.iter().any(|r| r.code == code),
                "lobby lists the created room"
            );
        }
        other => panic!("peer rooms: {other:?}"),
    }
    peer.join_room(&code, "p2");
    match recv_until(&peer.rx, |e| matches!(e, FromNet::Joined { .. })) {
        Some(FromNet::Joined {
            seat,
            host: is_host,
            ..
        }) => {
            assert!(!is_host, "joiner is not host");
            assert_eq!(seat, 1, "joiner seat 1");
        }
        other => panic!("peer joined: {other:?}"),
    }
    // the host is told a peer joined
    assert!(
        recv_until(&host.rx, |e| matches!(e, FromNet::PeerJoin { .. })).is_some(),
        "host sees peer_join"
    );

    // ── a peer's flick reaches the host (host-authoritative input routing) ────────────────────────
    peer.send_game(proto::encode_flick(5, 3.5, -2.25));
    match recv_until(&host.rx, |e| matches!(e, FromNet::Game(_))) {
        Some(FromNet::Game(bytes)) => match decode_frame(&bytes) {
            Some(Frame::Flick {
                marble_id,
                imp_x,
                imp_y,
            }) => {
                assert_eq!(marble_id, 5);
                assert!((imp_x - 3.5).abs() < 1e-3 && (imp_y + 2.25).abs() < 1e-3);
            }
            f => panic!("host decoded peer frame as {f:?}, expected Flick"),
        },
        other => panic!("host receives peer game frame: {other:?}"),
    }

    // ── the host's snapshot reaches the peer (broadcast) ──────────────────────────────────────────
    let marbles = vec![
        MarbleWire {
            id: 1,
            owner: 0,
            x: 1.5,
            y: -2.0,
            vx: 0.0,
            vy: 0.0,
            state: 1,
        },
        MarbleWire {
            id: 2,
            owner: 1,
            x: -3.0,
            y: 4.0,
            vx: 1.0,
            vy: 0.0,
            state: 1,
        },
    ];
    host.send_game(encode_marble_state(&marbles, &[]));
    match recv_until(&peer.rx, |e| matches!(e, FromNet::Game(_))) {
        Some(FromNet::Game(bytes)) => match decode_frame(&bytes) {
            Some(Frame::MarbleState { marbles: got, .. }) => {
                assert_eq!(got, marbles, "peer gets the host's marbles verbatim")
            }
            f => panic!("peer decoded host frame as {f:?}, expected MarbleState"),
        },
        other => panic!("peer receives host broadcast: {other:?}"),
    }
}
