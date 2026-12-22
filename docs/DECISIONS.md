# Architecture decisions

Each record: date, status, decision, alternatives, reason. New decisions get the next number; a decision that
changes is superseded by a new record, not edited away.

---

## ADR-001 - Three.js in the browser, not the Penumbra engine

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** Keep Three.js in the browser as the engine.

**Alternatives.** The owner's own engine from another project (Penumbra: C++20 and Direct3D 12).

**Reason.** Penumbra runs only on Windows, cannot run in a browser and has no networking. The game must run on macOS,
Windows and in any browser, with online play. From that project we take only the way of working: an `AGENTS.md`
contract, a roadmap in packages (one package = one pull request), mandatory tests and a headless simulation.

---

## ADR-002 - Authoritative WebSocket server instead of P2P with TURN

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** Replace PeerJS (WebRTC P2P) with an authoritative game server reached over WebSocket (`wss://`, port
443). The server simulates movement and decides hits.

**Alternatives.** (a) Keep P2P and add a TURN server (e.g. coturn) for double NAT / CGNAT. (b) A hosted relay service.

**Reason.** Both clients connect *outbound* on 443, so NAT no longer matters and no TURN server (with its own ports,
credentials and abuse surface) is needed. P2P with TURN still leaves hits decided by the shooter's client, which is
trivially forged; a server decides them once, the same for both players. A 1v1 duel at 30 Hz is a few KB/s, so the
server cost is negligible. The price: latency to the server instead of between players, handled by prediction and
interpolation (`NETWORKING.md`).

---

## ADR-003 - Vite + TypeScript; Node runs the server's TypeScript directly

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** Client: Vite + TypeScript, built to one `index.html` with `vite-plugin-singlefile`. Server: TypeScript
run directly by Node.js 26 LTS (type stripping, stable and without flags), so no server build step; `tsc --noEmit`
checks types; tests with `node:test`. Dependencies: `three`, `ws`, `vite`, `vite-plugin-singlefile`, `typescript`
(plus type packages).

**Alternatives.** Plain JavaScript (no types); a bundler for the server (esbuild, tsup); `tsx`/`ts-node`; Jest or
Vitest for tests.

**Reason.** The protocol and the simulation are shared by client and server; types catch mismatches at compile time
instead of during a match. Node 26 removes the need for a server build or a TS runner, and `node:test` needs no
dependency. Constraint accepted: only erasable TypeScript (no `enum`, `namespace` or parameter properties),
enforced with `erasableSyntaxOnly`; relative imports name the `.ts` extension.

---

## ADR-004 - Game files and game server on one host, not GitHub Pages + server

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** One Node process serves the built client, the WebSocket `/ws` and `GET /status` under one HTTPS origin
(`https://swapduel.damiankowalski.pl`). GitHub Pages is switched off (or turned into a redirect) after the deployment
in P3 (done on 24 Nov 2026: the Pages workflow was removed and the site deleted). The `index.html` attached to GitHub releases is an archive copy: downloaded, it runs only the bot mode.

**Alternatives.** Client on GitHub Pages, only the WebSocket on the server.

**Reason.** (1) Client and server are always the same version: with Pages, a merge publishes a new client at once
while the server waits for a manual deployment, and players get an incompatible pair. (2) One origin: the server
accepts only its own `Origin`, no CORS. (3) The extra traffic (a few hundred KB per visit) is negligible.

---

## ADR-005 - One match at a time (configurable), with timeouts

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** The server runs at most `MAX_ROOMS` rooms (default `1`); the code handles N rooms. Further create or
join attempts get a clear "server busy" refusal. Timeouts free the slot: waiting room 3 min, idle player 60 s, dead
socket about 10 s (heartbeat), match at most 20 min. `GET /status` returns `free` or `busy`, shown in the menu.
At most 2 sockets per match; caps per IP and on pending handshakes.

**Alternatives.** Unlimited rooms; a matchmaking queue.

**Reason.** Not capacity (the server could run dozens), but a smaller attack surface (no room-creation floods), a
simpler and more debuggable PoC, and the room code acting as a password. The timeouts prevent one abandoned tab from
holding the only slot. Raising the limit is one variable.

---

## ADR-006 - The agent has no server access; deployment by runbook

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** Coding agents never get SSH or any credentials for the server or DNS. They read the private
infrastructure repository, prepare read-only check commands and deployment runbooks; the owner runs them and pastes
results back.

**Alternatives.** SSH for the agent; automatic deployment from GitHub Actions.

**Reason.** The server hosts other applications with private data. Keeping every server change in the owner's hands
(and every runbook reviewable) is worth more than the convenience. Automatic deployment can be reconsidered later.

---

## ADR-007 - Deployment as a hardened container behind an outbound tunnel

**Date:** 2026-11-14 · **Status:** accepted (owner, 2026-11-14)

**Decision.** The game server runs as a container in its own compose project with no published ports. An outbound
tunnel connector (a second container) is the only way in. The game container sits only on an *internal* network
shared with the connector, so it has no route to the internet, the host or other services. Inside the container the
server binds `0.0.0.0:8080`; locally it defaults to `127.0.0.1`.

**Alternatives.** The kickoff's design: a host process (systemd unit) on `127.0.0.1` behind an existing reverse proxy.

**Reason.** The reconnaissance showed the target server's convention is containers behind per-application outbound
tunnels, with no reverse proxy and no web ports open. Following it avoids a new runtime and a new ingress path on the
host. It also adds what a host process would not have: no outbound network at all for the game process. The
original intent (reachable only through the front door, never directly) is kept. Consequence for P2: the server
must take the client IP from a configurable trusted header (`CLIENT_IP_HEADER`), because every socket arrives from
the connector.

---

## ADR-008 - Keep the P2P online mode through P1 (PeerJS from npm, temporary)

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** P1 moves the game to Vite + TypeScript without dropping the existing P2P online mode: `peerjs` becomes
an npm dependency of the client until P2 replaces it with the game server, then it is removed.

**Alternatives.** Drop online play in P1 and ship only the bot mode until P2.

**Reason.** `main` must always run (AGENTS.md); keeping a working online mode costs one temporary dependency and no
new design. The dependency is bundled at build time, so no CDN is used at runtime.

---

## ADR-009 - Invite-only access gate for the first deployment

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** For P3 and the first online tests, an access gate at the edge (players sign in with a one-time e-mail
code) sits in front of the whole game host. Opening the game to the public is a later, separate decision.

**Alternatives.** Public from day one, relying on the game's own limits.

**Reason.** Unauthenticated visitors never reach the game process, which shrinks the main threat (an exploit in
message handling, `SECURITY.md` T1) to invited players, and makes squatting the only match slot impractical. It
costs no code: the gate's cookie travels with the same-origin WebSocket upgrade. The game's own protections stay in
place unchanged, so removing the gate later needs no redesign.

---

## ADR-010 - Container image built by GitHub Actions and published to GHCR

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** A tag `vX.Y.Z` triggers a GitHub Actions workflow that builds the image and publishes it as a public
package `ghcr.io/damiankowalski/swapduel:X.Y.Z`. The server only pulls a named version.

**Alternatives.** Build the image on the server from the clone.

**Reason.** The same image is tested and deployed; the server needs no build tools and no registry login (public
repository, public package); rollback is pulling the previous tag.

---

## ADR-011 - Keep v0.1.0's library versions during the restructure

**Date:** 2026-11-14 · **Status:** accepted

**Decision.** P1 pins `three` at 0.160.0 and `peerjs` at 1.5.4 (exact versions, as v0.1.0 loaded them from the CDN).
Upgrades come later as separate pull requests (Dependabot proposes them).

**Alternatives.** Move to the latest Three.js in the same pull request.

**Reason.** P1 must not change the game; newer Three.js releases change rendering defaults and APIs, which would mix
a visual change into a structural one. A separate upgrade is easy to review and to revert.

---

## ADR-012 - P2 scope: no "ready" step, no reconnect yet, starvation threshold

**Date:** 2026-11-14 · **Status:** accepted (owner's review of P2)

**Decision.** (1) The match starts when the second player joins; there is no `ready` message. (2) A dropped socket
ends the match for both with a clear message; reconnecting into a running match moves to the "Later" list.
(3) The camera requirement is "smooth" (jitter ratio and jump limits in `NETWORKING.md` §12) with rare, bridged
buffer starvations, not "zero starvations".

**Alternatives.** The full design from P0: a `ready` handshake, a 15 s seat hold with a resume token, zero
starvations at 150 ms ± 30 ms.

**Reason.** (1) The start screen already gates local input, and the idle timeout covers a player who never starts,
so `ready` adds protocol for nothing. (2) Reconnect needs tokens, seat holds and resynchronisation; it is not needed
to prove the server works and is easier to add once the deployment is real. (3) Zero starvations at ± 30 ms needs a
much longer delay (more latency for everyone); the measured starvations are bridged by at most 100 ms of
extrapolation and do not show in the camera metrics.

---

## ADR-013 - Snowballs instead of the hit-scan laser

**Date:** 2026-11-14 · **Status:** accepted (owner's request; ahead of the P4 gameplay package)

**Decision.** Players throw snowballs: ballistic projectiles with gravity (20 m/s, 8° up, about 18 m of range),
one per press of fire, at least 0.3 s apart. Each player starts with 5 and gets one more every 10 s; the stock has
no cap (`MAX_AMMO = Infinity`, the owner's choice; one constant to change). The server simulates the flight and
decides hits; protocol v2 sends `throw` and `splat` events instead of laser tracers, and the stock in snapshots.

**Alternatives.** Keep the laser; a cap on the stock (5 or 10 were discussed); ammo reset on respawn.

**Reason.** The instant laser made hits too easy. A visible, slow, arcing projectile is harder to land, readable
from the opponent's view (the dashed arc shows where it will land), and suits the second-person idea. The flight is
deterministic, so it costs two small events per throw instead of a position per tick. Uncapped stock may reward
hiding; the owner tests it before changing the constant.

---

## ADR-014 - Match rules: first to 10, rematch, countdown, spawn protection

**Date:** 2026-11-24 · **Status:** accepted (owner chose P4a)

**Decision.** A match ends when a player reaches 10 points; both see an end screen and can ask for a rematch, which
starts when both asked (the room waits 60 s, then closes). Every match starts with a 3 s countdown during which inputs
are ignored by the server. After a respawn a fighter is protected for 1.5 s (snowballs fly through it; it blinks).
Your own fighter has a ring on the ground. The training bot aims (with an error) and throws under the same rules.
Protocol v3: `start` carries the countdown, new messages `over` and `rematch` both ways.

**Alternatives.** Endless matches until the 20-minute limit; rounds; a rematch that needs a new room code; protection
by a separate flag in every snapshot.

**Reason.** A clear goal and an end make a duel feel finished, and the rematch keeps the same two players without
codes or the busy server limit getting in the way. The countdown and protection remove unfair moments (moving before
the other is ready, being hit while finding yourself after a respawn), which matters more with the swapped camera.
Protection needs no protocol field: the `spawn` event already tells clients when it starts.

---

## ADR-015 - Arenas, and a ditch that scores for the opponent

**Date:** 2026-11-24 · **Status:** accepted (owner's idea, package P4b)

**Decision.** Arenas are data (`shared/maps.ts`): size, crates, an optional ditch along the walls. Two arenas: the
classic 20 x 20 m one with one crate, and "Frozen moat", 28 x 28 m with a 1.6 m wide ditch along the walls and three
smaller crates. Falling into the ditch gives the opponent a point, exactly like being hit (respawn and protection
included). The host picks the arena when creating a game (`create { map }`); `start` tells both players. Training uses
the arena chosen in the menu; the bot only walks between safe points, so it never falls in. Protocol v4.

**Alternatives.** A separate game mode; losing a point instead of giving one; a ditch the player can climb out of.

**Reason.** The swapped camera makes it easy to back into danger without seeing it, so a ditch adds tension and
tactics without any new control. Treating a fall as a point for the opponent reuses the scoring, respawn and
protection rules, so the first-to-10 match stays the same. Default arguments keep the classic arena's behaviour
unchanged everywhere.

---

## ADR-016 - Winter look: locally generated textures, code-built snowmen, synthesised sound

**Date:** 2026-11-25 · **Status:** accepted (package P4c)

**Decision.** Four textures (snow, snow-block wall, ice, wooden crate) are generated on the owner's machine with
Z-Image-Turbo (Tongyi-MAI, Apache-2.0; run through mflux, 4-bit), saved as 512 px JPEG (about 230 kB in all) in
`client/assets/` and inlined into the single-file build. They do not tile, so they repeat mirrored. The sky is a
canvas gradient and the falling snow is a particle cloud. The fighters are snowmen built from spheres, cones and
cylinders, with team-coloured hats and scarves; the animations are curves in code (`client/src/anim.ts`, tested).
All sounds are synthesised with Web Audio at run time; `M` mutes and the choice is kept in `localStorage`. Three.js
goes from 0.160.0 to 0.187.0 (Dependabot's proposal; `Clock` replaced with `Timer`), ending ADR-011's pin.

**Alternatives.** Downloaded texture packs and sound effects (licences to track, bigger files); glTF models with
skeletal animation (an asset pipeline and a loader for two characters); procedural canvas textures only (smaller, but
flatter); keeping Three.js 0.160.

**Reason.** Generated images under a permissive licence need no attribution chain and stay small; shapes and code
animation keep the hit volumes and the look in step and add no tooling; synthesised sound adds nothing to download.
The build stays under 1 MB. The upgrade was a type-check-clean change, tested here with the new visuals.


## ADR-017 - The agent may approve and merge pull requests

**Date:** 2026-12-20 · **Status:** accepted (replaces the "agent never merges" part of the standing rules)

**Decision.** The owner delegates reviewing and merging to the agent. The agent merges a pull request (its own or
Dependabot's, squash) only after reading the diff, with CI green and `typecheck`, `test`, `build` and `sim` passing
on the result merged with `main`, and reports what it merged. Tagging, releases and deployment stay with the owner
(ADR-006 is unchanged). Undo is still `git revert` in a new pull request.

**Alternatives.** Keep every merge manual (the owner clicks Merge on pull requests the agent already checked);
GitHub auto-merge for Dependabot only.

**Reason.** Most open pull requests are dependency bumps and small chores that the agent already verifies end to
end; waiting for a click only delays security fixes such as `ws` 8.23.2. Releases remain the owner's checkpoint, so
nothing reaches players without the owner.

---

## ADR-018 - Reconnect into a running match: a held seat and a paused match

**Date:** 2026-12-20 · **Status:** accepted (agent's design, the "Later" item from ADR-012)

**Decision.** Protocol v5. Each seat gets a 128-bit resume token in `room`. A socket that drops during a running
match (not `leave`, not 1001 "going away") holds its seat for 15 s (`RECONNECT_HOLD_S`) and **pauses** the match;
the other player sees a waiting notice. The client retries `resume { code, token }` every second. When both are
back, the match resumes with the same positions, score and stocks after a new 3 s countdown and a fresh `start`
carrying `score` and a new input sequence (`seq`, 1000 ahead of the old one). Details in `NETWORKING.md` §10.

**Alternatives.** Let the match run on while a player is away (the opponent scores free points); replay missed
snapshots instead of restarting with a countdown (more protocol, and both players need a moment anyway); keep the
token in `sessionStorage` so a reload could resume (a token readable by any script on the page, for a rare case);
an epoch field in every `in` message instead of the sequence jump.

**Reason.** A pause is fair to both and needs no extra state on the client; a fresh `start` reuses the code path
every client already has. Holding for 15 s covers a Wi-Fi <-> mobile data switch (the heartbeat notices a dead
socket within about 10 s) without letting an abandoned tab block the only match slot for long. Closing the tab is
still leaving, so the opponent is not kept waiting for someone who is gone.

---

## ADR-019 - Graphics quality presets with Three.js post-processing

**Date:** 2026-12-20 · **Status:** proposed (package P4d, v0.10.0)

**Decision.** Three presets in `client/src/quality.ts`: Low (default; exactly the v0.8.0 look), High and Ultra.
High/Ultra use only what ships with Three.js 0.187 (`three/addons`): the `Sky` shader as the background and, through a
PMREM environment map, as the scene's light; ACES tone mapping; a low sun with a PCF shadow map (2048 / 4096); the
`EffectComposer` chain RenderPass -> GTAOPass -> UnrealBloomPass (threshold above lit snow) -> SMAAPass ->
OutputPass. Normal maps are derived at load time from the existing textures (Sobel on brightness) and snow glitters
through a small `onBeforeCompile` patch; lanterns, an instanced pine forest and hills are built in code. Falling snow
moves in a vertex shader in every preset. The choice is per player (`G`, the menu, `localStorage`); the opponent's
preset does not matter.

**Alternatives.** WebGPU renderer with TSL post-processing (newer, but browser support and the effects' maturity
vary); a third-party post-processing library such as `postprocessing` (a new dependency for what the built-in passes
already do); baked lighting and new textures (bigger build, an asset pipeline); one high-quality look for everybody
(too slow on the laptops and phones the second player may use).

**Reason.** No new dependency and no new assets: the build grows about 140 kB of code. Low stays the default so a
weak device never pays for effects; a dedicated card (RTX 3060 class) runs Ultra at an estimated 5-8 ms a frame at
1080p, measured in a standalone demo only by estimate, since the agent has no GPU.

---

## ADR-020 - Per-IP cool-down after an unplayed room

**Date:** 2026-12-22 · **Status:** accepted (the per-IP room limit from the "Later" list)

**Decision.** Protocol v6. When a room closes without a match having started, or because a player was idle, the client
that created it must wait before creating another: as long as the room was held, at most 60 s (`ROOM_COOLDOWN_S`).
The refusal carries the seconds left. Clients are identified by the trusted client IP; IPv6 addresses are grouped by
/64. Only `create` is affected.

**Alternatives.** A fixed cool-down (punishes a host who cancels at once to change the arena); a quota of rooms per
hour (blocks friends who play many short games, and still lets a slot be held for the whole quota); a longer, growing
penalty (more state and harsher on a household or mobile network sharing one address); a cool-down after every
unfinished match (punishes the host when the opponent quits).

**Reason.** The rule costs a normal player nothing or a few seconds, and leaves other players a gap in which to take
the slot. A /64 is what one subscriber usually gets, so changing addresses inside it must not help. Sham matches
played out on purpose are not covered: telling them from real ones is not worth the complexity with one slot.
