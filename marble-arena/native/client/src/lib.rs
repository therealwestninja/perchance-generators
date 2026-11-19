//! marble-arena-native client library — the render-free parts of the client (the net layer), split out from the three-d
//! `ma-client` binary so they are reusable (a headless bot, a future port) and headlessly testable against the real server.

pub mod net;
