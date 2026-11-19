//! JS bindings for `engine/collide.mjs`: generated from the signatures in `port.rs` by rust-anything.
//! Regenerate with `rust-anything refresh` after changing them.

use napi_derive::napi;

pub mod js;
pub mod port;
pub mod wire;

#[allow(unused_imports)]
use serde_json::Value;
pub mod utf16;

fn panic_message(payload: &(dyn std::any::Any + Send)) -> String {
    payload
        .downcast_ref::<&str>()
        .map(|s| (*s).to_string())
        .or_else(|| payload.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown panic".into())
}

#[allow(dead_code)]
fn run<T>(f: impl FnOnce() -> Result<T, String>) -> napi::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(result) => result.map_err(napi::Error::from_reason),
        Err(payload) => Err(napi::Error::from_reason(format!(
            "Rust panic: {}",
            panic_message(&*payload)
        ))),
    }
}

/// `resolveWalls`.
#[napi(js_name = "resolveWalls")]
pub fn resolve_walls(m: String, c: String, walls: String) -> napi::Result<String> {
    run(move || {
        let m = crate::js::from_json(&m)?;
        let c = crate::js::from_json(&c)?;
        let walls = crate::js::from_json(&walls)?;
        let out = port::resolve_walls(m, c, walls)?;
        crate::js::to_json(&out)
    })
}

/// `resolveWallsBatch` — the FLAT, zero-copy path (hand-written, not rust-anything-generated). Resolves EVERY marble
/// against the walls in ONE crossing over Float64Array views (no JSON, no per-value serialization). `marbles`
/// ([x,y,vx,vy,spin]×N) is mutated in place to the resolved state; `bounces` ([mi,bx,by]×cap) is filled; returns the
/// bounce count. This is the interface the per-marble JSON path could not provide — the real perf test.
#[napi(js_name = "resolveWallsBatch")]
pub fn resolve_walls_batch(
    mut marbles: napi::bindgen_prelude::Float64Array,
    cfg: napi::bindgen_prelude::Float64Array,
    walls: napi::bindgen_prelude::Float64Array,
    mut bounces: napi::bindgen_prelude::Float64Array,
) -> f64 {
    // SAFETY: the call is synchronous; JS does not touch these buffers until it returns.
    let m = unsafe { marbles.as_mut() };
    let bo = unsafe { bounces.as_mut() };
    port::resolve_walls_batch(m, &cfg, &walls, bo)
}

// ---- the binary wire ------------------------------------------------------------------------

type WireBuffers = (
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint8Array,
    napi::bindgen_prelude::Uint32Array,
);

thread_local! {
    static WIRE: std::cell::RefCell<Option<WireBuffers>> = const { std::cell::RefCell::new(None) };
    static PENDING: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    static SCRATCH: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Registers the argument, result and argument-length buffers `index.cjs` uses.
#[napi(js_name = "rustAnythingWireInit")]
pub fn rust_anything_wire_init(
    input: napi::bindgen_prelude::Uint8Array,
    output: napi::bindgen_prelude::Uint8Array,
    len: napi::bindgen_prelude::Uint32Array,
) {
    WIRE.with(|w| *w.borrow_mut() = Some((input, output, len)));
}

/// Copies a result that did not fit into the (now larger) result buffer.
#[napi(js_name = "rustAnythingWireFlush")]
pub fn rust_anything_wire_flush() -> f64 {
    let bytes = PENDING.with(|p| std::mem::take(&mut *p.borrow_mut()));
    WIRE.with(|w| {
        let mut w = w.borrow_mut();
        let Some((_, output, _)) = w.as_mut() else {
            return -1.0;
        };
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = bytes.len().min(out.len());
        out[..n].copy_from_slice(&bytes[..n]);
        n as f64
    })
}

/// Reads the argument bytes (`wLen[0]` of them), runs `f`, and writes its result; a negative
/// return is the size of a result that did not fit, kept for `rustAnythingWireFlush`.
fn wire_io(
    f: impl FnOnce(&mut wire::Reader, &mut wire::Writer) -> Result<(), String>,
) -> napi::Result<f64> {
    WIRE.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some((input, output, len)) = guard.as_mut() else {
            return Err(napi::Error::from_reason(
                "rust-anything: the wire buffers are not registered",
            ));
        };
        let len = (len.first().copied().unwrap_or(0) as usize).min(input.len());
        let mut w = wire::Writer(SCRATCH.with(|s| std::mem::take(&mut *s.borrow_mut())));
        w.0.clear();
        let result = run(|| f(&mut wire::Reader::new(&input[..len]), &mut w));
        let keep = |w: wire::Writer| SCRATCH.with(|s| *s.borrow_mut() = w.0);
        match result {
            // A result of another shape than the TS type: JS runs the call through JSON.
            Err(e) if e.reason.starts_with(wire::MISMATCH) => {
                keep(w);
                return Ok(f64::NAN);
            }
            Err(e) => {
                keep(w);
                let mut m = wire::Writer::default();
                m.string16(&e.reason);
                // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
                let out = unsafe { output.as_mut() };
                if m.0.len() > out.len() {
                    return Err(e);
                }
                out[..m.0.len()].copy_from_slice(&m.0);
                return Ok(f64::INFINITY);
            }
            Ok(()) => {}
        }
        // SAFETY: the call is synchronous; JS does not touch `output` until it returns.
        let out = unsafe { output.as_mut() };
        let n = w.0.len();
        if n > out.len() {
            PENDING.with(|p| *p.borrow_mut() = w.0);
            return Ok(-(n as f64));
        }
        out[..n].copy_from_slice(&w.0);
        keep(w);
        Ok(n as f64)
    })
}

static S_RESOLVE_WALLS_0: wire::Schema = wire::Schema::Dyn;
static S_RESOLVE_WALLS_1: wire::Schema = wire::Schema::Dyn;
static S_RESOLVE_WALLS_2: wire::Schema = wire::Schema::Dyn;
static S_RESOLVE_WALLS_OUT: wire::Schema = wire::Schema::Dyn;

/// `resolveWalls` over the binary wire.
#[napi(js_name = "resolveWallsWire")]
pub fn resolve_walls_wire() -> napi::Result<f64> {
    wire_io(|r, w| {
        let m: serde_json::Value = wire::read_value(r, &S_RESOLVE_WALLS_0)?;
        let c: serde_json::Value = wire::read_value(r, &S_RESOLVE_WALLS_1)?;
        let walls: serde_json::Value = wire::read_value(r, &S_RESOLVE_WALLS_2)?;
        let out = &port::resolve_walls(m, c, walls)?;
        wire::write_value(w, out, &S_RESOLVE_WALLS_OUT)?;
        Ok(())
    })
}
