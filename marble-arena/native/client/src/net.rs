//! Client-side network layer — a thin, render-free bridge to the `server` hub. It is deliberately engine-shaped, not
//! three-d-shaped: no graphics here, just the lobby JSON + binary `proto` game frames over one ws:// connection, exposed as
//! two channels (commands in, events out). That keeps it reusable (the three-d client, a headless bot, a future port) and
//! headlessly testable against the real server.
//!
//! Threading: a blocking `tungstenite` socket on its own thread. The thread loops — drain outbound commands, then read one
//! inbound frame with a short read-timeout so neither direction starves the other. Lobby frames are JSON text; game frames
//! are binary and pass through verbatim (we don't decode `proto` here — the host sim / renderer does, so this stays a pure pipe).

use serde_json::{json, Value};
use std::net::TcpStream;
use std::sync::mpsc::{channel, Receiver, Sender, TryRecvError};
use std::time::Duration;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

/// A joinable public room, as the lobby browser lists them.
#[derive(Debug, Clone)]
pub struct RoomInfo {
    pub code: String,
    pub name: String,
    pub players: u32,
    pub max: u32,
}

/// Commands the game/UI thread sends to the net thread.
#[derive(Debug, Clone)]
pub enum ToNet {
    ListRooms,
    CreateRoom {
        name: String,
        max: u8,
    },
    JoinRoom {
        code: String,
        name: String,
    },
    /// A binary `proto` game frame to send (a flick to the host, or a host's snapshot broadcast).
    Game(Vec<u8>),
    Disconnect,
}

/// Events the net thread hands back to the game/UI thread.
#[derive(Debug, Clone)]
pub enum FromNet {
    Hello {
        id: u64,
    },
    Rooms(Vec<RoomInfo>),
    Joined {
        code: String,
        seat: usize,
        host: bool,
        roster: Vec<(usize, u64, String)>,
    },
    PeerJoin {
        id: u64,
        name: String,
        seat: usize,
    },
    PeerLeave {
        id: u64,
        host: u64,
    },
    /// A binary `proto` game frame received (host→peer snapshot, or peer→host input).
    Game(Vec<u8>),
    Error(String),
    Disconnected,
}

/// A live connection: `tx` to send commands, `rx` to drain events (non-blocking `try_recv` each frame).
pub struct Net {
    pub tx: Sender<ToNet>,
    pub rx: Receiver<FromNet>,
}

impl Net {
    /// Connect to `url` (e.g. `ws://127.0.0.1:8080`) and spawn the net thread. Returns once the handshake succeeds.
    pub fn connect(url: &str) -> Result<Net, String> {
        let (sock, _resp) = tungstenite::connect(url).map_err(|e| format!("connect {url}: {e}"))?;
        // A short read-timeout turns the blocking read into a poll: tungstenite tolerates a timed-out read (WouldBlock/
        // TimedOut) and preserves partial-frame state, so we can interleave reads with outbound commands on one thread.
        if let MaybeTlsStream::Plain(s) = sock.get_ref() {
            let _ = s.set_read_timeout(Some(Duration::from_millis(16)));
            let _ = s.set_nodelay(true);
        }
        let (to_tx, to_rx) = channel::<ToNet>();
        let (from_tx, from_rx) = channel::<FromNet>();
        std::thread::spawn(move || run(sock, to_rx, from_tx));
        Ok(Net {
            tx: to_tx,
            rx: from_rx,
        })
    }

    // Convenience senders (ignore send errors — a dead net thread surfaces as a `Disconnected` event).
    pub fn list_rooms(&self) {
        let _ = self.tx.send(ToNet::ListRooms);
    }
    pub fn create_room(&self, name: &str, max: u8) {
        let _ = self.tx.send(ToNet::CreateRoom {
            name: name.into(),
            max,
        });
    }
    pub fn join_room(&self, code: &str, name: &str) {
        let _ = self.tx.send(ToNet::JoinRoom {
            code: code.into(),
            name: name.into(),
        });
    }
    pub fn send_game(&self, frame: Vec<u8>) {
        let _ = self.tx.send(ToNet::Game(frame));
    }
}

fn run(
    mut sock: WebSocket<MaybeTlsStream<TcpStream>>,
    to_rx: Receiver<ToNet>,
    from_tx: Sender<FromNet>,
) {
    loop {
        // 1) drain every pending outbound command
        loop {
            match to_rx.try_recv() {
                Ok(cmd) => {
                    if !send_cmd(&mut sock, cmd) {
                        let _ = from_tx.send(FromNet::Disconnected);
                        return;
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    // the game side dropped `Net` → close politely and end the thread
                    let _ = sock.close(None);
                    let _ = sock.flush();
                    return;
                }
            }
        }
        // 2) read one inbound frame (blocks up to the read-timeout)
        match sock.read() {
            Ok(Message::Text(txt)) => {
                if let Some(ev) = parse_lobby(&txt) {
                    if from_tx.send(ev).is_err() {
                        return;
                    }
                }
            }
            Ok(Message::Binary(bytes)) => {
                if from_tx.send(FromNet::Game(bytes)).is_err() {
                    return;
                }
            }
            Ok(Message::Close(_)) => {
                let _ = from_tx.send(FromNet::Disconnected);
                return;
            }
            Ok(_) => {} // Ping/Pong/Frame — tungstenite auto-answers pings on the next flush
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                // no data within the read window — loop back to service commands (not an error)
            }
            Err(_) => {
                let _ = from_tx.send(FromNet::Disconnected);
                return;
            }
        }
    }
}

fn send_cmd(sock: &mut WebSocket<MaybeTlsStream<TcpStream>>, cmd: ToNet) -> bool {
    let msg = match cmd {
        ToNet::ListRooms => Message::Text(json!({"op":"list"}).to_string()),
        ToNet::CreateRoom { name, max } => {
            Message::Text(json!({"op":"create","name":name,"max":max}).to_string())
        }
        ToNet::JoinRoom { code, name } => {
            Message::Text(json!({"op":"join","code":code,"name":name}).to_string())
        }
        ToNet::Game(bytes) => Message::Binary(bytes),
        ToNet::Disconnect => {
            let _ = sock.close(None);
            let _ = sock.flush();
            return false;
        }
    };
    sock.send(msg).is_ok()
}

fn parse_lobby(txt: &str) -> Option<FromNet> {
    let v: Value = serde_json::from_str(txt).ok()?;
    match v.get("op").and_then(Value::as_str)? {
        "hello" => Some(FromNet::Hello {
            id: v.get("id").and_then(Value::as_u64).unwrap_or(0),
        }),
        "rooms" => {
            let rooms = v
                .get("rooms")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(room_info).collect())
                .unwrap_or_default();
            Some(FromNet::Rooms(rooms))
        }
        "joined" => Some(FromNet::Joined {
            code: v
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            seat: v.get("seat").and_then(Value::as_u64).unwrap_or(0) as usize,
            host: v.get("host").and_then(Value::as_bool).unwrap_or(false),
            roster: v
                .get("roster")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .map(|m| {
                            (
                                m.get("seat").and_then(Value::as_u64).unwrap_or(0) as usize,
                                m.get("id").and_then(Value::as_u64).unwrap_or(0),
                                m.get("name")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                            )
                        })
                        .collect()
                })
                .unwrap_or_default(),
        }),
        "peer_join" => Some(FromNet::PeerJoin {
            id: v.get("id").and_then(Value::as_u64).unwrap_or(0),
            name: v
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            seat: v.get("seat").and_then(Value::as_u64).unwrap_or(0) as usize,
        }),
        "peer_leave" => Some(FromNet::PeerLeave {
            id: v.get("id").and_then(Value::as_u64).unwrap_or(0),
            host: v.get("host").and_then(Value::as_u64).unwrap_or(0),
        }),
        "error" => Some(FromNet::Error(
            v.get("msg")
                .and_then(Value::as_str)
                .unwrap_or("error")
                .to_string(),
        )),
        _ => None,
    }
}

fn room_info(v: &Value) -> RoomInfo {
    RoomInfo {
        code: v
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        name: v
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        players: v.get("players").and_then(Value::as_u64).unwrap_or(0) as u32,
        max: v.get("max").and_then(Value::as_u64).unwrap_or(0) as u32,
    }
}
