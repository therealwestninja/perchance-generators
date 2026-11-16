# MARBLE ARENA — Game Spec & Build Handout

> **Working codename:** `marble-arena` (final title TBD — see Open Decisions §12).
> **Elevator:** A mobile-first, full-screen 3D (three.js / WebGL) multiplayer **"Hungry
> Hungry Hippos, reimagined as a flick-battle."** You swipe-flick marbles out of your own
> stock, across a domed arena, into your opponents' goals. A marble that lands in a goal is
> added to **that** player's stock — so you're constantly shedding marbles while everyone
> flicks them back at you. **First to zero marbles wins.** Built for Perchance, with
> `server-plugin` for realtime multiplayer.

---

## 0 · START HERE (orientation for the next session / fresh agent)

This repo (`perchance-generators`) follows a **Rule-based methodology** — read these first:

- `RULE_0_-_Working_Guidelines.txt` — the `src/` doc scaffold + request flow (**research →
  clarify → plan → approval → build**), the "prove the wire" discipline, memory-cube recall.
- `RULE_M` (map the build), `RULE_F` (factory build — *sequential*), `RULE_C` (campaign),
  `RULE_P` / `RULE_X` (prove / force the wire), `RULE_H` (harness), `RULE_R` (red-room/attack).
- The owner asked for the **agents variant**: "factory-build with agents, then factory-debug
  with agents." I.e. fan-out independent pieces against a **frozen contract** (§6 below),
  then fan-out **adversarial** reviewers — but keep every Rule-F/P/X gate intact.

**Perchance platform knowledge** lives in the `perchance-api` skill and
`Perchance Ai Agent Skill/` (platform.md, dsl-and-plugins.md, ref/*). The two reference files
this spec was reverse-engineered from:
- `Perchance Ai Agent Skill/ref/server-plugin_1.txt` — the server-plugin **client** source
  (the WebSocket+RPC facade you get from `root.createServerSocket()`).
- `Perchance Ai Agent Skill/ref/multiplayer-minecraft-with-voice-chat.html` — a **working**
  three.js + server-plugin multiplayer generator. Our closest precedent. Key line refs:
  - L429+ : the `<script type="text/x-server-plugin">` server block (authoritative relay).
  - L981  : `self.rpc = { join({conn}, data){…} }`
  - L1006 : `self.onopen = ({conn}) => …`
  - L1015 : `self.onmessage = ({conn, data}) => …`
  - L1171 : `self.onclose = ({conn}) => …`
  - L1189 : `<script type="module"> import * as THREE from 'https://esm.sh/three@0.180.0';`
  - L9091+: the client connect flow (`await sock.opened; await sock.rpc.join(name)`).

**What is testable where (important):**
- The **three.js engine + flick + physics + rendering + juice** → fully testable **locally in
  headless Chromium** (Playwright is pre-installed in the cloud env; so is a local browser).
  No Perchance, no AI plugins needed for the core. **Build and prove the core here first.**
- **`server-plugin` multiplayer** → only runs on **perchance.org** (the socket is gated by a
  perchance-origin embed token; off-platform sockets are closed with code 4403). You must
  test multiplayer by pasting into a Perchance generator and opening real browser tabs. The
  unsaved editor runs a **local emulator** (`emulator.js`) that is a faithful stand-in while
  editing — use two browser tabs on the editor preview to smoke-test before saving.
- **No AI plugins are used by this game** (`ai-text-plugin` / `text-to-image-plugin` are
  irrelevant here) — simpler than a typical Perchance app.

---

## 1 · Core Game Loop (the rules)

1. Every player starts the match with a **stock** of marbles (default **7**, tunable).
2. On your turn-less, **simultaneous realtime** play: you **swipe-flick** a marble from your
   stock. Aim + power come from the swipe vector (a skill shot).
3. The arena floor has a **slight central dome** — marbles naturally roll **outward**, toward
   the rim where the goals are. Pinball-style physics (bounces off walls/bumpers).
4. A marble that enters an **opponent's goal mouth** is **captured** and **added to that
   opponent's stock** — they now have to flick it back out (at you or anyone else). Marbles
   are **conserved**: total marbles on the table never changes; ownership just moves.
5. **Win = be the first to own ZERO marbles** (none in stock, none of yours at rest on the
   floor, none of yours in flight). The instant your owned-count hits 0, you win.
6. **Match timer (fallback / optional):** if a time limit is set and expires, the player (or
   team) with the **fewest owned marbles** wins; ties → brief sudden-death.

> **Ownership model (frozen):** every marble has exactly **one owner** at all times. Your
> "stock to clear" = the number of marbles you own. You may only flick marbles you own. A
> marble's owner changes **only** when it is captured by a goal (→ becomes the goal-owner's).
> This conservation rule is what makes the match a tense hot-potato. **Confirm with owner
> before building scoring** (this is the interpretation chosen from their answer: *"adds to
> their own stock of marbles to flick back or to other opponents… be first to have no
> marbles."*)

### Teams (optional)
- Players may be **free-for-all** or in **teams**.
- Team seating: **teammates sit across from each other.** A **2-player team** occupies two
  **opposite** edges. A **3-player team** occupies **three contiguous edges** that together
  form one "side," with the opposing team's side across from it (e.g. 3v3 on a hexagon = two
  halves of 3 edges each, facing).
- A team wins when its **combined** owned-marble count reaches 0 (landing in a teammate's
  goal does **not** count against the team — tune: either teammate-goals are closed, or a
  marble in a teammate's goal is removed from play / re-served without penalty). **Confirm.**

---

## 2 · Arena Geometry

- **N players → regular N-gon arena** (one edge per player = one **goal mouth** per player).
  Supported counts are **even**: **4 → square, 6 → hexagon, 8 → octagon**, extensible to 10,
  12… "even numbers for larger fields."
- **2 players:** a degenerate N-gon — use a **rounded rectangle / lozenge** with two opposing
  goals on the short ends.
- Each **edge** is a wall with a central **goal opening**; behind it a shallow **goal pocket**
  that captures and holds-then-re-serves marbles to that edge's owner.
- **Dome:** the floor is a smooth radial height field, **high at center, low at the rim.**
  Keep it *slight* (owner: "slight dome… make marbles naturally roll toward goals"). Modeled
  in the 2D sim as a gentle **outward radial acceleration** proportional to local slope (see
  §4). Purely cosmetic bumps can be added in the 3D mesh without affecting the sim.
- **Future pinball furniture** (design for it, ship later): bumpers (restitution kick),
  point targets, spinners, rails/guides, launchers/kickers. Keep the sim's collider list
  data-driven so these drop in as new collider types.

### Seat → geometry mapping (frozen contract candidate)
```
seatIndex (0..N-1) → edge of the N-gon, counter-clockwise from +X.
edgeCenterAngle(i) = (i + 0.5) * (2π / N)
Each edge midpoint = arena rim point at that angle; goal mouth centered there.
Player's "launch zone" (where their stock sits / where they flick from) = just inside
their own edge. You flick AWAY from your own wall, toward the field.
```

---

## 3 · Controls & UX (mobile-first, minimum text)

- **Full-screen WebGL canvas.** No chrome while playing beyond tiny HUD: your remaining
  marble count, opponents' counts as small pips around the rim, a match timer if enabled.
- **Flick = touch-drag from a marble in your stock.** Drag back/aim like a slingshot or
  swipe-through like a shuffleboard push (pick one in playtest — default: **slingshot pull-back**,
  release to fire; power = pull distance clamped, aim = pull direction inverted).
- **Aim assist:** a short dotted trajectory arc while dragging (fades on release). Optional
  toggle for "pro" (no assist).
- **Haptics:** `navigator.vibrate` on flick, on goal-capture, on bumper hit (guard for
  unsupported). **Juice:** screen-shake on captures, particle burst at goal, marble trails,
  satisfying click/thock SFX, a "stock emptied / you win" celebration.
- **Camera:** top-down-ish 3/4 **tilted orthographic or gentle perspective**, auto-rotated so
  **your** goal is always at the **bottom** of your screen (each client rotates the shared
  arena to its own seat — the sim is seat-agnostic; only the camera/presentation rotates).
- **Orientation:** portrait-first; handle resize/safe-area insets. iOS Safari viewport patch
  (`maximum-scale=1`) to stop focus-zoom (see perchance-api skill §17).

---

## 4 · Physics Model

Run the authoritative simulation in **2D** (top-down plane); render in **3D**. Marbles are
uniform circles. A fixed-timestep integrator (e.g. **60 Hz**, accumulator pattern).

Per marble: `{ id, owner, x, y, vx, vy, state }` where `state ∈ {inStock, live, captured}`.

Forces / integration each step:
- **Dome / outward roll:** `aRadial = k_dome * slope(r)` directed from center outward.
  `slope(r)` from the dome height field; keep `k_dome` small (a nudge, not a slide).
- **Rolling friction / damping:** `v *= (1 - k_friction * dt)` so marbles settle.
- **Flick impulse:** on a validated flick, set the marble `live` and add
  `v += impulse` (impulse = clamped swipe vector × power scale).
- **Marble–marble collisions:** circle/circle, elastic-ish (restitution ~0.9), equal mass →
  simple impulse exchange. This is **why the sim must be single-authority** (see §5): two
  clients simulating the same collision will diverge.
- **Wall collisions:** reflect off each N-gon edge segment (minus the goal gap). Restitution
  ~0.6–0.8. Bumpers add extra outward impulse.
- **Goal capture:** if a `live` marble's center passes through a goal mouth's capture band →
  set `captured`, transfer `owner` to that edge's owner, increment their count, play FX, then
  **re-serve** it into the new owner's `inStock` after a short beat.
- **Rest detection:** when `|v| < ε` for M steps, mark settled (still `live`, still owned).

**Tunables (put in one config object):** `marbleRadius`, `startStock`, `k_dome`,
`k_friction`, `wallRestitution`, `marbleRestitution`, `maxFlickPower`, `flickCooldownMs`,
`captureBandDepth`, `tickHz`, `broadcastHz`.

---

## 5 · Multiplayer Architecture (`server-plugin`)

### 5.1 The verified API contract (from `server-plugin_1.txt` + the Minecraft example)

**Import (DSL / top editor):**
```
createServerSocket = {import:server-plugin}
```

**Client (HTML-panel JS):**
```js
const sock = root.createServerSocket();   // returns a WebSocket-like facade immediately
await sock.opened;                         // resolves when the socket is OPEN
const reply = await sock.rpc.join(name);   // RPC → returns the server method's return value
sock.addEventListener('message', (e) => { /* e.data: string | ArrayBuffer */ });
sock.send(bytesOrString);                  // fire-and-forget to the server
sock.closed.then((ev) => { /* reconnect on 1006/1011/1012/1013 */ });
// sock.rpc.<anyMethod>(oneArg)  → Promise of the server reply (string or ArrayBuffer)
//   (exactly ONE argument; arg is string | ArrayBuffer | ArrayBufferView)
```

**Server (HTML panel, a single `<script type="text/x-server-plugin">` block):**
```js
// ONE shared server instance per generator (all players connect to it).
// Globals available: a durable `state` Uint8Array (the Minecraft gen treats it as ~50 MiB;
// VERIFY sizing/availability — we likely need little/none, see §5.4), plus whatever you
// declare. Define these hooks on `self`:

self.rpc = {
  join({conn}, data) {            // called by client sock.rpc.join(arg)
    // conn.id   → stable unique id for this connection
    // conn.net  → array with network/identity grouping (conn.net[1], conn.net[3] used for
    //             anti-abuse/identity in the example; semantics undocumented)
    // conn.send(bytesOrString) → push a message to THIS client
    // return a string or ArrayBuffer → becomes the client's rpc reply
    return "ok";
  },
};
self.onopen    = ({conn}) => { /* new socket opened */ };
self.onmessage = ({conn, data}) => { /* data: string | ArrayBuffer (hot path = binary) */ };
self.onclose   = ({conn}) => { /* socket gone — remove from room, notify others */ };
```

- **Methods must not start with `@`**; max 128-byte method name; max payload ~1 MiB/frame.
- There is **no built-in room/lobby/broadcast** — you implement rooms yourself (a `Map` of
  matchId → match state; a `Map` of conn.id → player info) and broadcast by looping
  `for (const [id, info] of conns) info.conn.send(bytes)`.
- The example uses a **binary protocol** (1-byte message type + packed fields) on the hot
  path and avoids JSON — do the same for marble-state broadcasts.

### 5.2 Authority model — **RECOMMENDED: server-authoritative sim**

A **fair, competitive scoring game with marble–marble collisions must have a single
authority** or clients will desync on collisions/captures. Recommended:

- **Server owns the physics.** Clients send **inputs only** (`FLICK: marbleId, impulseX,
  impulseY`, plus position-independent aim). The server validates (is it your marble? is it
  flickable? cooldown ok?) and applies the impulse to the authoritative sim.
- **Server broadcasts marble state** at `broadcastHz` (~**20–30 Hz**): packed
  `n × (id:u16, x:f32, y:f32, vx:f16/f32, vy:…, owner:u8, state:u8)`. For ≤8 players ×
  ≤~80 marbles this is tiny.
- **Clients render + interpolate** (lerp between last two server snapshots; optionally
  client-side predict their own just-flicked marble for responsiveness, reconcile to server).
- **Server owns captures/scoring/win** — clients never self-report a goal (prevents cheating).

**Alternatives (documented, not recommended for v1):**
- *(B) Host-client authority:* one client (match creator) runs the sim via rAF and relays
  marble states; server is a relay + light validator. **Pro:** guaranteed 60 Hz clock (rAF).
  **Con:** host advantage/latency, host-migration on disconnect, trust issues.
- *(C) Server sim ticked by a host heartbeat:* server holds truth but a designated client
  sends a 30 Hz `TICK` RPC that steps the sim. Hybrid fallback if the server can't self-tick.

### 5.3 ⚠ #1 THING TO VERIFY on perchance.org: does the server block self-tick?
An authoritative sim needs a **steady tick even when no input arrives** (marbles keep
moving). The Minecraft server advances mob AI / time "every 150 ms / every second," but it
appears to do so **message-driven** (`if (now - last > 50) updateEnemies()` inside
`onmessage`), not necessarily via a true `setInterval`. **Verify first:**
- Can the server `<script type="text/x-server-plugin">` run `setInterval` / a persistent
  loop that fires with **no inbound messages**? 
  - **If YES →** model (A) as-is: server ticks the sim at 60 Hz, broadcasts at 20–30 Hz.
  - **If NO →** use model **(C)**: the match host client drives a 30 Hz `TICK` RPC (and/or
    every client's input messages opportunistically advance the sim). Keep the sim stepping
    logic identical; only the clock source changes.
This single answer decides the netcode shape — **resolve it before building §5**.

### 5.4 Match lifecycle (frozen contract candidate)
```
Lobby:   client → rpc.createMatch({maxPlayers, teams, startStock, timer}) → matchId (+ joinCode)
         client → rpc.joinMatch({matchId|joinCode, name, teamPref}) → {seatIndex, N, you, roster}
Ready:   server assigns seats (team seating rules §1); broadcasts roster + arena config.
Start:   when all ready / host starts → server seeds marbles into each seat's stock,
         broadcasts MATCH_START (arena N, seats, owners, tunables, RNG seed if any).
Play:    client → FLICK inputs;  server → periodic MARBLE_STATE broadcasts + CAPTURE events.
End:     server detects owner==0 (or timer) → broadcasts MATCH_OVER{winner}. 
Reconnect: on socket close+reopen, client re-rpc.rejoin({matchId, seatToken}) → full snapshot.
          (See Minecraft L1006/L9126 MSG_S_REJOIN pattern: server tells an unknown conn to rejoin.)
```
Persistence: matches are **ephemeral in-memory** on the server (lost on server restart —
acceptable for realtime matches). The durable `state` buffer is **not needed** for v1
(maybe later for leaderboards). Don't depend on `state` sizing until verified.

### 5.5 Netcode message set (draft binary protocol)
```
Client → Server (sock.send, 1-byte type):
  0x01 FLICK        marbleId:u16  impulseX:f32 impulseY:f32
  0x02 READY        (no payload)
  0x03 PING         t:f64
Client → Server (RPC, reply expected):
  createMatch / joinMatch / rejoin / leaveMatch / startMatch   (JSON args ok — cold path)
Server → Client (conn.send / broadcast, 1-byte type):
  0x10 MATCH_STATE  (roster/seat/arena config; JSON ok — infrequent)
  0x11 MARBLE_STATE n:u16 × (id:u16, x:f32, y:f32, vx:f32, vy:f32, owner:u8, state:u8)
  0x12 CAPTURE      marbleId:u16 fromOwner:u8 toOwner:u8   (for FX + authoritative count)
  0x13 COUNTS       n:u8 × (seat:u8, owned:u16)
  0x14 MATCH_OVER   winnerSeat:u8 / winnerTeam:u8
  0x1F REJOIN       (tell unknown conn to re-handshake)  ← mirror Minecraft 0x30
```
(Trim/pack to taste; `f16` for velocity is fine. Keep it versioned with a 1-byte build id.)

---

## 6 · three.js & rendering

- **Load (verified working pattern, Minecraft L1189):**
  ```html
  <script type="module">
  import * as THREE from 'https://esm.sh/three@0.180.0';
  // (add-ons similarly from esm.sh, e.g. 'https://esm.sh/three@0.180.0/examples/jsm/...')
  </script>
  ```
  The sandbox is `crossOriginIsolated: true` and permits cross-origin module import/fetch
  (perchance-api skill §1.1). **WebGPU is NOT viable** in the sandbox
  (`requestAdapter()` → null) — **use the WebGL renderer** (`THREE.WebGLRenderer`).
- **Scene:** one shared arena mesh (N-gon floor with the dome height field as a displaced /
  shaded disc), wall segments with goal gaps, per-marble instanced spheres (owner-colored),
  goal-pocket glows, rim pips for opponent counts.
- **Juice:** `InstancedMesh` for marbles; additive particle bursts on capture; a subtle
  bloom/fresnel on marbles; camera micro-shake; trail ribbons for fast marbles.
- **Each client rotates the arena** so its own seat is at bottom (presentation only; sim
  coordinates are shared/global).
- **Home Editor reuse:** the owner has a local **"Home Automation editor and DLC Games"** at
  `D:\Claude\` with engine/visuals/juice to borrow. **Not reachable from the cloud session**
  (no Remote-Control folder share was active). In the local session, pull its: renderer
  bootstrap, material/lighting setup, particle/juice helpers, input/gesture layer, and any
  reusable "arena/board" scaffolding. Adapt rather than rewrite where it fits the above.

---

## 7 · Perchance gotchas that will bite this build

(From the `perchance-api` skill — the ones relevant here.)
1. **HTML-panel parser eats `{word}` and `[word]`** in raw source **including inside
   `<script>`**. In string literals use `\{`, `\[` escapes, `String.fromCharCode`, or build
   markup via `innerHTML` at runtime. ES6 unicode escapes like `'\u{1F3B2}'` also break — use
   surrogate pairs / `String.fromCodePoint`. Array indexing `arr[i]` and object literals
   `{x:1}` are fine (don't match the DSL shape).
2. **`server-plugin` only works on perchance.org** (embed-token gate; off-platform sockets
   close with 4403). The **unsaved editor uses a local emulator** — good enough for 2-tab
   smoke tests while editing; **save** to get the real server, and re-save imports (CDN edge
   cache can serve stale builds — skill §1.3).
3. **Do NOT fork/vendor `server-plugin`** — import the official one and wrap it if you need to
   extend (its code is coupled to the server). The example and this spec only use its public
   surface.
4. **`root()` must never be called** — only `root.<prop>`. DSL function return values don't
   cross to panel JS (but imported-plugin `$output` returns **do** — that's how
   `createServerSocket` works).
5. **Storage/share** if ever needed: `uploadPlugin` for share links, boxed-String return
   quirks (`String(result.url)`), but **v1 needs none of this**.

---

## 8 · Deliverable file layout (Perchance generator)

A Perchance generator = **two editor panes**, stored here as two text files:
```
marble-arena/
  marble-arena-dsl.txt      # TOP editor pane: $meta + imports (createServerSocket, etc.)
  marble-arena-html.txt     # HTML panel: the whole game
                            #   - <script type="module"> three.js engine + game client
                            #   - <script type="text/x-server-plugin"> authoritative server
  src/                      # RULE_0 methodology scaffold (keep current as you build):
    SPEC.md                 # <- this file
    README.md               # what it is / how to run / how to test
    CHAT_LOG.md             # dated session log (requests, decisions, built/verified)
    TODO.md                 # handoff note: done / mid-flight / next step / open seam
    MEMORY_CUBE.md          # keyed recall index over the logs
    CODE_REFERENCE.md       # system→hooks map + seam map
    ISSUES_FIXES.md         # symptom→cause→fix→watch-outs
    change.log              # dated: what/why/verified
    treeshake-worklist.md   # scope + seam list (write before cutting code)
    tests/                  # runnable harness suites (Rule H) — local headless Chromium
```
> **DSL `$meta`** (title/description/image/tags) + `createServerSocket = {import:server-plugin}`
> is essentially all the top pane needs. Everything else is in the HTML panel.

---

## 9 · Build plan (agents: factory-build → factory-debug)

**Phase 0 — Freeze contracts & resolve the one open netcode question.**
- Write the frozen contracts to `src/treeshake-worklist.md`: seat↔geometry (§2), marble
  record + states (§4), netcode message set (§5.5), tunables (§4), match lifecycle (§5.4).
- **Verify server self-tick (§5.3)** in a throwaway Perchance gen → pick authority model.

**Phase 1 — Core engine vertical slice (LOCAL, fully testable, no server).**
Fan-out independent pieces against the frozen contract (each a Rule-F piece, proven alone):
- (a) Arena geometry builder (N-gon floor+dome mesh, walls with goal gaps, goal pockets).
- (b) 2D physics sim (integrator, dome force, friction, marble/marble, wall, capture, rest).
- (c) Renderer (instanced marbles, materials/lighting, seat-rotated camera).
- (d) Input/gesture → flick impulse (slingshot drag, aim arc, power clamp, haptics).
- (e) Juice layer (particles, shake, trails, SFX hooks) + HUD (counts/pips/timer).
- (f) **Local bots** so it's playable solo and the harness can drive a full match.
Wire in one pass; **prove every seam** (Rule P/X). Stand up a **Rule-H Playwright harness**
that drives flicks, asserts marble motion/captures/scoring, runs green in headless Chromium.
Screenshot it (deviceScaleFactor 2) and send to owner for game-feel sign-off.

**Phase 2 — Multiplayer (Perchance only).**
- Implement the `text/x-server-plugin` server (rooms, seats, authoritative sim or
  host-ticked per §5.3, broadcast, captures, win). Reuse the **same sim module** on both
  sides where possible (share stepping code; server is truth, client interpolates).
- Client: swap "local sim" for "send FLICK + render server MARBLE_STATE."
- Lobby/join/teams/reconnect (§5.4). Test with the editor emulator (2 tabs), then **save**
  and test real tabs. Prove the wire on perchance.org (socket open, rpc.join reply, state
  broadcast arriving, capture→count, win).

**Phase 3 — Factory-debug with agents (Rule C/R/X adversarial).**
- Fan-out reviewers: netcode desync/latency, cheat vectors (spoofed FLICK, foreign-marble
  flick, fake capture — must be server-rejected), physics edge cases (NaN velocity, marble
  escaping walls at the goal gap, tunneling at high speed → use swept/substepped collision),
  team-goal rules, reconnect/host-migration, mobile perf (InstancedMesh draw calls, GC).
- Red-room the untrusted surfaces: names (`<img onerror>` in player name → escape on render),
  malformed RPC args, 100k-marble spoof, disconnect spam. Fail loud, fail safe.

**Phase 4 — Polish & publish.** Pinball furniture (bumpers/targets/spinners) as data-driven
colliders; title/branding; `getGeneratorScreenshot` meta image; publish + share.

---

## 10 · Frozen contracts (copy these; don't drift mid-build — Rule F §1)

```
Marble      = { id:u16, owner:u8 (seat), x:f32, y:f32, vx:f32, vy:f32,
                state: 0 inStock | 1 live | 2 captured }
Seat        = { index:0..N-1, playerName, team?:u8, ownedCount, edgeAngle, goalMouth }
ArenaConfig = { N, radius, k_dome, wallRestitution, marbleRestitution, marbleRadius,
                startStock, maxFlickPower, flickCooldownMs, captureBandDepth,
                tickHz:60, broadcastHz:25, timerMs?:null }
RPC         : createMatch(cfg)→matchId ; joinMatch({matchId|code,name,teamPref})→seat ;
              rejoin({matchId,seatToken})→snapshot ; startMatch()→ok ; leaveMatch()→ok
Wire types  : see §5.5 (versioned, 1-byte build id prefix on every frame)
```

---

## 11 · Owner decisions captured so far (source of truth)

- Win condition: **first to zero owned marbles**; captured marbles **recycle into the
  capturer's stock** (conserved). ✔ (owner-stated)
- Up to **8 players**; **even** player counts; **N-gon** arena (sq/hex/oct…). ✔
- **Teams** optional: 2-player teams across; 3-player teams share a contiguous side; teams
  face across. ✔
- **Slight central dome**, marbles roll outward; **pinball physics**; **skill-shot** flicks;
  room for **bumpers/targets/spinners/rails/launchers** later. ✔
- **Mobile-first**, full-screen WebGL/three.js, **minimum text** while playing. ✔
- **Multiplayer via `server-plugin`.** ✔
- **Borrow from Home Editor** (`D:\Claude\`, "Home Automation editor and DLC Games") for
  engine/visuals/juice — reachable only in the local session. ✔
- **Factory-build with agents, then factory-debug with agents.** ✔

## 12 · OPEN decisions / TODO (resolve next session)

1. **[BLOCKER-netcode]** Does the `text/x-server-plugin` block support an independent
   `setInterval`/loop with no inbound messages? → picks authority model A vs C (§5.3).
2. **Final title / branding** (codename `marble-arena`). Marble art style? Hippo mascots kept
   or pure marbles-and-goals?
3. **Flick scheme:** slingshot pull-back (default) vs shuffleboard push-through — playtest.
4. **Team-goal rule:** are teammate goals closed, or do marbles in a teammate's goal leave
   play / re-serve without penalty?
5. **Match sizing defaults:** startStock (7?), match timer on/off, max players exposed (8?).
6. **Starting ownership on the board:** do all marbles start in stocks only, or some pre-
   placed on the dome? (Default: all in stocks.)
7. **High-speed tunneling at goal gaps** — plan swept/substepped collision from the start.
8. **Home Editor integration surface** — which modules to adopt (list once its code is in
   hand): renderer bootstrap, materials/lighting, particle/juice, gesture input, arena
   scaffolding.
9. **Reconnect / host-migration** policy (esp. if authority model B/C uses a host client).

---

_Handout prepared from: `server-plugin_1.txt`, `multiplayer-minecraft-with-voice-chat(.html)`,
the `perchance-api` skill, and the RULE_* methodology. Everything marked "verified" was read
from working source; everything marked "VERIFY/OPEN/confirm" is an honest unknown — don't
build on it until proven on perchance.org (Rule M: a stale map lies)._
