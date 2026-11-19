//! marble-arena-native client — a three-d/wgpu window that renders the sim and takes flick input.
//!
//! First increment = LOCAL play, proving the sim→render→input loop: a dark arena floor + seat-colored marble spheres, an
//! orbit camera, the sim stepped at its fixed TICK (catching up to real time), and a mouse FLICK (click the floor → the
//! player's nearest marble is slung toward that point). Next: wire the net client to the server (`proto` frames) for MP.
//!
//! Run: `cargo run -p client --release` (opens a window). Drag to orbit, scroll to zoom, left-click to flick.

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

fn main() {
    let window = Window::new(WindowSettings {
        title: "Marble Arena (native)".to_string(),
        max_size: Some((1280, 800)),
        ..Default::default()
    })
    .unwrap();
    let context = window.gl();

    let mut sim = Sim::new(4, 7, 1234, Config::default());
    let r = sim.cfg.marble_radius as f32;
    let arena_r = sim.cfg.arena_radius as f32;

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
            &CpuMaterial { albedo: Srgba::new(18, 20, 32, 255), metallic: 0.0, roughness: 0.9, ..Default::default() },
        ),
    );
    floor.set_transformation(Mat4::from_angle_x(degrees(-90.0)) * Mat4::from_scale(arena_r * 1.3));

    // marbles: one seat-colored sphere Gm each (≤60 marbles → non-instanced is fine)
    let sphere = CpuMesh::sphere(16);
    let mut marbles: Vec<Gm<Mesh, PhysicalMaterial>> = sim
        .marbles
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

    let light0 = DirectionalLight::new(&context, 2.2, Srgba::WHITE, &vec3(-0.5, -1.0, -0.3));
    let light1 = DirectionalLight::new(&context, 1.0, Srgba::WHITE, &vec3(0.4, -0.7, 0.5));
    let ambient = AmbientLight::new(&context, 0.45, Srgba::WHITE);

    let local_seat: u8 = 0; // the human plays seat 0
    let mut accum = 0.0f64;

    window.render_loop(move |mut frame_input| {
        camera.set_viewport(frame_input.viewport);
        control.handle_events(&mut camera, &mut frame_input.events);

        // FLICK on left-click: pick the floor → world point → sling the local seat's nearest marble toward it
        for ev in frame_input.events.iter() {
            if let Event::MousePress { button: MouseButton::Left, position, .. } = ev {
                if let Some(hit) = pick(&context, &camera, *position, &floor) {
                    let (tx, ty) = (hit.x as f64, hit.z as f64);
                    if let Some(m) = sim
                        .marbles
                        .iter()
                        .filter(|m| m.owner == local_seat && m.state != State::InStock)
                        .min_by(|a, b| {
                            let da = (a.x - tx).hypot(a.y - ty);
                            let db = (b.x - tx).hypot(b.y - ty);
                            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
                        })
                        .map(|m| (m.id, m.x, m.y))
                    {
                        let (dx, dy) = (tx - m.1, ty - m.2);
                        let d = dx.hypot(dy).max(1e-6);
                        let power = (d * 4.0).min(26.0); // slingshot: farther click = harder, capped
                        sim.flick(m.0, dx / d * power, dy / d * power);
                    }
                }
            }
        }

        // step the sim at its fixed tick, catching up to elapsed real time (elapsed_time is ms)
        accum += (frame_input.elapsed_time * 0.001).clamp(0.0, 0.1);
        while accum >= TICK {
            sim.step();
            accum -= TICK;
        }
        // update marble transforms from the sim (three-space: x, radius, sim-y)
        for (gm, m) in marbles.iter_mut().zip(sim.marbles.iter()) {
            gm.set_transformation(Mat4::from_translation(vec3(m.x as f32, r, m.y as f32)) * Mat4::from_scale(r));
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
