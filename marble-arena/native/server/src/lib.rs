//! marble-arena-native MP server — a single central WebSocket hub. The connect UX is deliberately the simplest possible:
//! clients open ONE ws:// connection to this server; from the lobby they either BROWSE public rooms or JOIN a private room by
//! a short 4-char CODE (shared via any app). No IP+port to type, no port-forwarding, no NAT traversal, no QR codes.
//!
//! Model (from the proven legacy net/ design): the server is a host-authoritative RELAY. The first client in a room is the
//! HOST (seat 0) and runs the authoritative sim (Model-C host-driven tick); it broadcasts MARBLE_STATE snapshots. The server
//! routes binary game frames: a non-host's input → the host; the host's snapshots → everyone else. (Running the sim ON the
//! server instead of the host is a later swap behind this same relay once the `sim` crate lands.)
//!
//! Lobby/control frames are JSON TEXT; game frames are BINARY (the `proto` crate). The hub logic lives here as a LIBRARY so it
//! is reusable and headlessly testable (`serve(listener)` takes a pre-bound listener — a test can bind an ephemeral port, read
//! `local_addr()`, and drive real clients through it); the `ma-server` binary is a thin `$MA_ADDR` wrapper over `run_from_env`.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::Message;

type Tx = mpsc::UnboundedSender<Message>;

struct Member {
    id: u64,
    name: String,
    tx: Tx,
}
struct Room {
    code: String,
    name: String,
    max: usize,
    members: Vec<Member>,
    host: u64,
}
#[derive(Default)]
struct Hub {
    rooms: HashMap<String, Room>,   // code → room
    where_is: HashMap<u64, String>, // client id → room code
    next_id: u64,
    rng: u64,
}

impl Hub {
    fn gen_code(&mut self) -> String {
        // 4 chars from an unambiguous alphabet (no O/0/I/1) → ~1M codes; regenerate on the rare collision.
        const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        loop {
            let mut s = String::with_capacity(4);
            for _ in 0..4 {
                self.rng = self
                    .rng
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                s.push(A[((self.rng >> 33) as usize) % A.len()] as char);
            }
            if !self.rooms.contains_key(&s) {
                return s;
            }
        }
    }
    fn send(&self, id: u64, v: Value) {
        if let Some(room) = self.where_is.get(&id).and_then(|c| self.rooms.get(c)) {
            if let Some(m) = room.members.iter().find(|m| m.id == id) {
                let _ = m.tx.send(Message::Text(v.to_string()));
            }
        }
    }
}

/// Bind `$MA_ADDR` (default `0.0.0.0:8080`) and serve forever. The binary's whole body.
pub async fn run_from_env() {
    let addr = std::env::var("MA_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let listener = TcpListener::bind(&addr).await.expect("bind");
    println!("ma-server: listening on ws://{addr}  (lobby browser + short room codes)");
    serve(listener).await;
}

/// Serve on an already-bound listener (so a caller/test controls the port and can read `local_addr()` first). Loops forever.
pub async fn serve(listener: TcpListener) {
    let hub = Arc::new(Mutex::new(Hub {
        rng: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E3779B97F4A7C15)
            | 1,
        ..Default::default()
    }));
    loop {
        let Ok((stream, _)) = listener.accept().await else {
            continue;
        };
        let hub = hub.clone();
        tokio::spawn(async move {
            let Ok(ws) = tokio_tungstenite::accept_async(stream).await else {
                return;
            };
            handle(ws, hub).await;
        });
    }
}

async fn handle(ws: tokio_tungstenite::WebSocketStream<TcpStream>, hub: Arc<Mutex<Hub>>) {
    let (mut sink, mut stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    // register the client (lobby, no room yet)
    let id = {
        let mut h = hub.lock().await;
        h.next_id += 1;
        h.next_id
    };
    // pump outbound frames to the socket
    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    });
    let _ = tx.send(Message::Text(json!({"op":"hello","id":id}).to_string()));

    // keep this client's tx reachable for the lobby (it isn't in a room's member list until it joins one)
    let mut my_tx = Some(tx.clone());

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(txt) => {
                let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);
                lobby_op(&hub, id, &v, &mut my_tx).await;
            }
            Message::Binary(bytes) => relay_game_frame(&hub, id, bytes).await,
            Message::Close(_) => break,
            Message::Ping(p) => {
                let _ = tx.send(Message::Pong(p));
            }
            _ => {}
        }
    }

    leave(&hub, id).await;
    writer.abort();
}

async fn lobby_op(hub: &Arc<Mutex<Hub>>, id: u64, v: &Value, my_tx: &mut Option<Tx>) {
    let op = v.get("op").and_then(Value::as_str).unwrap_or("");
    let mut h = hub.lock().await;
    match op {
        "list" => {
            let rooms: Vec<Value> = h
                .rooms
                .values()
                .filter(|r| r.members.len() < r.max) // only joinable public rooms
                .map(|r| json!({"code":r.code,"name":r.name,"players":r.members.len(),"max":r.max}))
                .collect();
            if let Some(tx) = my_tx {
                let _ = tx.send(Message::Text(
                    json!({"op":"rooms","rooms":rooms}).to_string(),
                ));
            }
        }
        "create" | "join" => {
            let name = v
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("player")
                .to_string();
            let Some(tx) = my_tx.clone() else { return };
            if h.where_is.contains_key(&id) {
                let _ = tx.send(Message::Text(
                    json!({"op":"error","msg":"already in a room"}).to_string(),
                ));
                return;
            }
            let code = if op == "create" {
                let code = h.gen_code();
                let room_name = v
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Marble Arena")
                    .to_string();
                let max = v
                    .get("max")
                    .and_then(Value::as_u64)
                    .unwrap_or(4)
                    .clamp(2, 8) as usize;
                h.rooms.insert(
                    code.clone(),
                    Room {
                        code: code.clone(),
                        name: room_name,
                        max,
                        members: Vec::new(),
                        host: id,
                    },
                );
                code
            } else {
                v.get("code")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_uppercase()
            };
            let Some(room) = h.rooms.get_mut(&code) else {
                let _ = tx.send(Message::Text(
                    json!({"op":"error","msg":"no such room"}).to_string(),
                ));
                return;
            };
            if room.members.len() >= room.max {
                let _ = tx.send(Message::Text(
                    json!({"op":"error","msg":"room full"}).to_string(),
                ));
                return;
            }
            let is_host = room.host == id || room.members.is_empty();
            if room.members.is_empty() {
                room.host = id;
            }
            let seat = room.members.len();
            room.members.push(Member {
                id,
                name: name.clone(),
                tx,
            });
            h.where_is.insert(id, code.clone());
            // tell the joiner (with the current roster: seat, id, name), and notify peers
            let roster: Vec<Value> = h.rooms[&code]
                .members
                .iter()
                .enumerate()
                .map(|(s, m)| json!({"seat":s,"id":m.id,"name":m.name}))
                .collect();
            h.send(
                id,
                json!({"op":"joined","code":code,"seat":seat,"host":is_host,"roster":roster}),
            );
            let peers: Vec<u64> = h.rooms[&code]
                .members
                .iter()
                .filter(|m| m.id != id)
                .map(|m| m.id)
                .collect();
            for p in peers {
                h.send(p, json!({"op":"peer_join","id":id,"name":name,"seat":seat}));
            }
        }
        _ => {}
    }
}

/// Route a binary game frame host-authoritatively: host → all peers; a peer → the host.
async fn relay_game_frame(hub: &Arc<Mutex<Hub>>, id: u64, bytes: Vec<u8>) {
    // drop empty / wrong-build / unparseable frames at the edge — never relay junk into a room
    if proto::decode_frame(&bytes).is_none() {
        return;
    }
    let h = hub.lock().await;
    let Some(code) = h.where_is.get(&id) else {
        return;
    };
    let Some(room) = h.rooms.get(code) else {
        return;
    };
    if room.host == id {
        for m in &room.members {
            if m.id != id {
                let _ = m.tx.send(Message::Binary(bytes.clone()));
            }
        }
    } else if let Some(host) = room.members.iter().find(|m| m.id == room.host) {
        let _ = host.tx.send(Message::Binary(bytes));
    }
}

async fn leave(hub: &Arc<Mutex<Hub>>, id: u64) {
    let mut h = hub.lock().await;
    let Some(code) = h.where_is.remove(&id) else {
        return;
    };
    let Some(room) = h.rooms.get_mut(&code) else {
        return;
    };
    room.members.retain(|m| m.id != id);
    if room.members.is_empty() {
        h.rooms.remove(&code);
        return;
    }
    // migrate host if the host left
    if room.host == id {
        room.host = room.members[0].id;
    }
    let (host, peers): (u64, Vec<u64>) = (room.host, room.members.iter().map(|m| m.id).collect());
    for p in peers {
        h.send(p, json!({"op":"peer_leave","id":id,"host":host}));
    }
}
