//! marble-arena-native client — a three-d/wgpu window that renders the sim and takes flick input, in three modes:
//!
//!   ma-client                 → LOCAL play (offline): own authoritative sim, render it, flick it.
//!   ma-client host [name]     → HOST a room: connect, create a room, print its 4-char CODE to share; run the authoritative
//!                               sim, apply peers' flicks, broadcast MARBLE_STATE snapshots every frame.
//!   ma-client join CODE       → PEER: connect, join by code; render the host's snapshots, send flicks to the host.
//!   ma-client list            → print the joinable public rooms and exit (the lobby browser, headless).
//!
//! Server URL = $MA_SERVER (default ws://127.0.0.1:8080); player name = $MA_NAME (default "player"). A failed/dropped
//! connection falls back to LOCAL play rather than exiting — you always have a game.
//!
//! The render loop reads ONE snapshot (`Vec<proto::MarbleWire>`) each frame — from the local/host sim, or from the latest
//! host broadcast when a peer — so rendering is identical in every mode (source-agnostic, exactly as the wire protocol intends).
//! Drag to orbit, scroll to zoom, left-click to flick.

use client::net::{FromNet, Net};
use proto::{decode_frame, encode_flick, encode_marble_state, Frame, MarbleWire};
use sim::{Config, Sim, State, TICK};
use three_d::*;

/// Seat colors (roughly the legacy SEAT_COLORS): red, green, amber, blue, orange, purple, cyan, pink.
const SEAT: [(u8, u8, u8); 8] = [
    (0xef, 0x53, 0x50),
    (0x66, 0xbb, 0x6a),
    (0xff, 0xca, 0x28),
    (0x42, 0xa5, 0xf5),
    (0xff, 0xa7, 0x26),
    (0xab, 0x47, 0xbc),
    (0x26, 0xc6, 0xda),
    (0xec, 0x40, 0x7a),
];

#[derive(Clone, Copy, PartialEq)]
enum Role {
    Local,      // offline: own sim is authoritative
    Connecting, // net up, waiting for the server's `joined`
    Host,       // own sim is authoritative; broadcast snapshots, apply peer flicks
    Peer,       // no local sim; render host snapshots, send flicks to the host
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mode = args.first().map(String::as_str).unwrap_or("");
    let url = std::env::var("MA_SERVER").unwrap_or_else(|_| "ws://127.0.0.1:8080".into());
    let name = std::env::var("MA_NAME").unwrap_or_else(|_| "player".into());

    // `list` is a headless lobby-browser query: connect, ask, print, exit (no window).
    if mode == "list" {
        list_rooms(&url);
        return;
    }

    // connect for host/join; anything else is local offline play
    let (mut net, mut role) = match mode {
        "host" => connect_as(&url, |n| {
            n.create_room(args.get(1).map(String::as_str).unwrap_or("Marble Arena"), 4)
        }),
        "join" => match args.get(1) {
            Some(code) => connect_as(&url, |n| n.join_room(code, &name)),
            None => {
                eprintln!("usage: ma-client join CODE");
                (None, Role::Local)
            }
        },
        _ => (None, Role::Local),
    };
    if role == Role::Local {
        println!("marble-arena: LOCAL play (offline).");
    }

    // ── render state ──────────────────────────────────────────────────────────────────────────────
    let window = Window::new(WindowSettings {
        title: "Marble Arena (native)".to_string(),
        max_size: Some((1280, 800)),
        ..Default::default()
    })
    .unwrap();
    let context = window.gl();

    let cfg = Config::default();
    let r = cfg.marble_radius as f32;
    let arena_r = cfg.arena_radius as f32;
    // the host/local authoritative sim (a peer ignores it and renders `view` instead)
    let mut sim = Sim::new(4, 7, 1234, cfg.clone());
    let mut view: Vec<MarbleWire> = sim.snapshot(); // a peer's render source (host broadcasts)
    let mut my_seat: u8 = 0;

    let mut camera = Camera::new_perspective(
        window.viewport(),
        vec3(0.0, arena_r * 1.6, arena_r * 2.0),
        vec3(0.0, 0.0, 0.0),
        vec3(0.0, 1.0, 0.0),
        degrees(45.0),
        0.1,
        1000.0,
    );
    let mut control = OrbitControl::new(*camera.target(), arena_r * 0.5, arena_r * 8.0);

    // floor: a flat dark quad (square in XY → rotate to lie in XZ), sized to the arena
    let mut floor = Gm::new(
        Mesh::new(&context, &CpuMesh::square()),
        PhysicalMaterial::new_opaque(
            &context,
            &CpuMaterial {
                albedo: Srgba::new(18, 20, 32, 255),
                metallic: 0.0,
                roughness: 0.9,
                ..Default::default()
            },
        ),
    );
    floor.set_transformation(Mat4::from_angle_x(degrees(-90.0)) * Mat4::from_scale(arena_r * 1.3));

    let sphere = CpuMesh::sphere(16);
    // marble spheres are (re)built to match the current snapshot's owners; `sphere_owners` detects when a rebuild is needed
    let mut marbles: Vec<Gm<Mesh, PhysicalMaterial>> = Vec::new();
    let mut sphere_owners: Vec<u8> = Vec::new();

    let light0 = DirectionalLight::new(&context, 2.2, Srgba::WHITE, &vec3(-0.5, -1.0, -0.3));
    let light1 = DirectionalLight::new(&context, 1.0, Srgba::WHITE, &vec3(0.4, -0.7, 0.5));
    let ambient = AmbientLight::new(&context, 0.45, Srgba::WHITE);

    let mut accum = 0.0f64;

    window.render_loop(move |mut frame_input| {
        camera.set_viewport(frame_input.viewport);
        control.handle_events(&mut camera, &mut frame_input.events);

        // ── pump network events ────────────────────────────────────────────────────────────────
        if let Some(n) = &net {
            while let Ok(ev) = n.rx.try_recv() {
                match ev {
                    FromNet::Hello { id } => println!("net: connected (id {id})"),
                    FromNet::Joined { code, seat, host, roster } => {
                        my_seat = seat as u8;
                        role = if host { Role::Host } else { Role::Peer };
                        if host {
                            sim = Sim::new(4, 7, 1234, cfg.clone()); // fresh authoritative match
                            println!("\n  ┌────────────────────────────┐");
                            println!("  │  ROOM CODE:  {code:<4}  (share it) │");
                            println!("  └────────────────────────────┘\n  you are the HOST (seat {seat}).");
                        } else {
                            view.clear();
                            println!("net: joined room {code} as PEER (seat {seat}); {} player(s).", roster.len());
                        }
                    }
                    FromNet::PeerJoin { name, seat, .. } => println!("net: {name} joined (seat {seat})"),
                    FromNet::PeerLeave { id, host } => println!("net: player {id} left (host is now {host})"),
                    FromNet::Rooms(rooms) => println!("net: {} room(s) open", rooms.len()),
                    FromNet::Game(bytes) => match (role, decode_frame(&bytes)) {
                        // host receives a peer's flick → apply it to the authoritative sim
                        (Role::Host, Some(Frame::Flick { marble_id, imp_x, imp_y })) => {
                            sim.flick(marble_id, imp_x as f64, imp_y as f64);
                        }
                        // peer receives the host's snapshot → it is the render source
                        (Role::Peer, Some(Frame::MarbleState { marbles: m, .. })) => view = m,
                        _ => {}
                    },
                    FromNet::Error(msg) => eprintln!("net error: {msg} — falling back to LOCAL play."),
                    FromNet::Disconnected => {
                        eprintln!("net: disconnected — LOCAL play.");
                        role = Role::Local;
                    }
                }
            }
            if role == Role::Local {
                net = None; // dropped → close the net thread
            }
        }

        // ── flick input ───────────────────────────────────────────────────────────────────────
        for ev in frame_input.events.iter() {
            if let Event::MousePress { button: MouseButton::Left, position, .. } = ev {
                if let Some(hit) = pick(&context, &camera, *position, &floor) {
                    let (tx, ty) = (hit.x as f64, hit.z as f64);
                    match role {
                        // local/host: flick the authoritative sim directly
                        Role::Local | Role::Host => {
                            if let Some((id, mx, my)) = nearest_own(sim.marbles.iter().map(wire_of), my_seat, tx, ty) {
                                let (ix, iy) = impulse(tx - mx, ty - my);
                                sim.flick(id, ix, iy);
                            }
                        }
                        // peer: pick from the host's view, send the flick to the host
                        Role::Peer => {
                            if let (Some((id, mx, my)), Some(n)) =
                                (nearest_own(view.iter().map(wire_tuple), my_seat, tx, ty), &net)
                            {
                                let (ix, iy) = impulse(tx - mx, ty - my);
                                n.send_game(encode_flick(id, ix as f32, iy as f32));
                            }
                        }
                        Role::Connecting => {}
                    }
                }
            }
        }

        // ── advance the authoritative sim (local/host only) ─────────────────────────────────────
        if matches!(role, Role::Local | Role::Host) {
            accum += (frame_input.elapsed_time * 0.001).clamp(0.0, 0.1);
            while accum >= TICK {
                sim.step();
                accum -= TICK;
            }
            // host broadcasts the fresh snapshot to peers
            if role == Role::Host {
                if let Some(n) = &net {
                    n.send_game(encode_marble_state(&sim.snapshot(), &[]));
                }
            }
        }

        // ── choose the render snapshot (source-agnostic) ────────────────────────────────────────
        let snap: Vec<MarbleWire> = match role {
            Role::Peer => view.clone(),
            _ => sim.snapshot(),
        };

        // (re)build spheres when the owner set changes (first frame, or a peer's first snapshot)
        let owners: Vec<u8> = snap.iter().map(|m| m.owner).collect();
        if owners != sphere_owners {
            marbles = snap
                .iter()
                .map(|m| {
                    let (cr, cg, cb) = SEAT[(m.owner as usize) % 8];
                    Gm::new(
                        Mesh::new(&context, &sphere),
                        PhysicalMaterial::new_opaque(
                            &context,
                            &CpuMaterial { albedo: Srgba::new(cr, cg, cb, 255), metallic: 0.35, roughness: 0.45, ..Default::default() },
                        ),
                    )
                })
                .collect();
            sphere_owners = owners;
        }
        for (gm, m) in marbles.iter_mut().zip(snap.iter()) {
            gm.set_transformation(Mat4::from_translation(vec3(m.x, r, m.y)) * Mat4::from_scale(r));
        }

        let mut objects: Vec<&dyn Object> = Vec::with_capacity(1 + marbles.len());
        objects.push(&floor);
        for gm in &marbles {
            objects.push(gm);
        }
        let lights: [&dyn Light; 3] = [&light0, &light1, &ambient];
        frame_input
            .screen()
            .clear(ClearState::color_and_depth(0.02, 0.02, 0.05, 1.0, 1.0))
            .render(&camera, objects, &lights);

        FrameOutput::default()
    });
}

/// A slingshot impulse from a drag vector (dx,dy): direction × (distance·4, capped at 26).
fn impulse(dx: f64, dy: f64) -> (f64, f64) {
    let d = (dx * dx + dy * dy).sqrt().max(1e-6);
    let power = (d * 4.0).min(26.0);
    (dx / d * power, dy / d * power)
}

/// The local seat's nearest live marble to (tx,ty), as (id, x, y). Takes an iterator of (id, owner, x, y, state_in_stock).
fn nearest_own(
    it: impl Iterator<Item = (u16, u8, f64, f64, bool)>,
    seat: u8,
    tx: f64,
    ty: f64,
) -> Option<(u16, f64, f64)> {
    it.filter(|&(_, owner, _, _, in_stock)| owner == seat && !in_stock)
        .min_by(|a, b| {
            let da = (a.2 - tx).hypot(a.3 - ty);
            let db = (b.2 - tx).hypot(b.3 - ty);
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(id, _, x, y, _)| (id, x, y))
}

fn wire_of(m: &sim::Marble) -> (u16, u8, f64, f64, bool) {
    (m.id, m.owner, m.x, m.y, m.state == State::InStock)
}
fn wire_tuple(m: &MarbleWire) -> (u16, u8, f64, f64, bool) {
    (
        m.id,
        m.owner,
        m.x as f64,
        m.y as f64,
        m.state == State::InStock as u8,
    )
}

/// Connect, run `setup` (create/join), return the live `Net` and the `Connecting` role — or fall back to LOCAL on failure.
fn connect_as(url: &str, setup: impl FnOnce(&Net)) -> (Option<Net>, Role) {
    match Net::connect(url) {
        Ok(n) => {
            setup(&n);
            (Some(n), Role::Connecting)
        }
        Err(e) => {
            eprintln!("net: could not reach {url} ({e}) — LOCAL play.");
            (None, Role::Local)
        }
    }
}

/// Headless lobby-browser query: connect, ask for the room list, print it, exit.
fn list_rooms(url: &str) {
    let Ok(net) = Net::connect(url) else {
        eprintln!("net: could not reach {url}");
        return;
    };
    net.list_rooms();
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1500);
    while std::time::Instant::now() < deadline {
        if let Ok(FromNet::Rooms(rooms)) = net.rx.try_recv() {
            if rooms.is_empty() {
                println!("no open rooms.");
            } else {
                println!("open rooms:");
                for r in rooms {
                    println!("  {}  {:<16} {}/{}", r.code, r.name, r.players, r.max);
                }
            }
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    eprintln!("net: no response (is the server running?)");
}
