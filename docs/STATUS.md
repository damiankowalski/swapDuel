# Status

**Version:** v0.11.0 candidate (per-IP room cool-down) · **Deployed:** v0.8.0 at
`https://swapduel.damiankowalski.pl` behind an invite-only access gate · **Updated:** 22 Dec 2026

## Works

- **Room cool-down per IP (v0.11.0, this version):** when a room closes without being played (nobody joined, or the
  match ended because a player was idle), its host waits as long as the room was held, at most 60 s
  (`ROOM_COOLDOWN_S`), before creating another; the menu says how long. Joining is never limited. Protocol v6 (ADR-020).
- **Graphics quality presets (P4d, v0.10.0):** Low (default, the v0.8.0 look), High and Ultra, chosen in the
  menu or with `G` in play and kept in `localStorage`. High/Ultra: physical sky that also lights the scene, a low warm
  sun with shadows (2048/4096 map), GTAO ambient occlusion, bloom, SMAA, normal maps from the textures, glittering
  snow, snow caps, lanterns, a pine forest and hills; falling snow now runs on the GPU in every preset (700 / 5000 /
  10000 flakes). Estimated cost on an RTX 3060 at 1080p: Ultra about 5-8 ms per frame. Build about 1.04 MB.
- **Reconnect (v0.9.0):** a dropped connection during a match pauses it and holds the seat for 15 s; the client
  reconnects by itself and the match resumes with the same score after a 3 s countdown. The other player sees
  "Your opponent's connection dropped". Closing the tab still ends the match at once. Protocol v5 (ADR-018).
- **Tunnel connector (v0.8.1):** `cloudflared` 2026.11.2 (was 2026.10.7); Dependabot now proposes updates of the
  compose file's images weekly, only releases at least 14 days old; `ws` 8.23.3 (fixes two remote DoS advisories in
  8.23.2), Vite 8.4.1. No game changes.
- **Winter look and sound (P4c, v0.8.0):** snowman fighters with team-coloured hats and scarves, animated in
  code (waddle, throwing arm, pop-in after a respawn, a ghost sinking into the ditch, snow bursts); textures generated
  locally (snow, snow-block walls, ice, wooden crates), a sky gradient and falling snow; Web Audio sounds (throw,
  splat, hit, hurt, fall, countdown, win/lose), `M` mutes. Three.js 0.187. Single-file build about 900 kB.
- **Online, deployed (v0.8.0; v0.6.0 first played):** hardened container behind an outbound tunnel; a match home Wi-Fi <-> mobile data
  worked. One match at a time (`MAX_ROOMS=1`); authoritative 30 Hz server; prediction, interpolation, filtered camera.
- **Snowballs:** arcing projectiles simulated by the server; 5 at the start, +1 every 10 s, no cap; HUD with the
  stock; a dashed arc and the reticle show the landing point.
- **Arenas (P4b):** Classic and Frozen moat (28 x 28 m, ditch along the walls: falling in gives the
  opponent a point; three crates); chosen in the menu, the host's choice counts online. Protocol v4.
- **Match rules (P4a):** first to 10 wins; end screen with Rematch (both must ask, 60 s); 3-2-1
  countdown; 1.5 s spawn protection with blinking; a ring under your own fighter; the training bot aims and throws.

- **Quality:** 144 tests (unit, socket integration, camera metrics under simulated lag); CI also starts the hardened
  image; release workflow publishes the image on a tag.

## Known problems

- **Reconnect limits:** a page reload, a drop on the end screen or a server restart still ends the match.
- **No lag compensation:** the thrower leads a moving target a bit more at high ping.
- **Own snowball vs server:** our own throw is predicted; near misses can look like hits until the server decides.
- **Uncapped stock** may reward hiding (`MAX_AMMO`); first-to-10 should limit it, to be judged in play.
- **The room cool-down is a brake, not a wall:** someone who plays out sham matches, or has many addresses, can still
  hold the only slot; the access gate, `MAX_ROOMS` and the edge's own rules remain the answer to that.
- **Presets not measured on real hardware:** the agent has no GPU; High/Ultra were checked in a software renderer
  (look, no errors), not for frame rate. The sun can glare when you look towards it in High/Ultra.
- **Textures repeat visibly** on large surfaces (P4c).

## Next step

Damian tags and deploys when he is ready (v0.9.0 to v0.11.0 are not deployed yet; protocol v6, so open tabs must
reload). To try on the real deployment: reconnect (switch one phone between Wi-Fi and mobile data mid-match), High/Ultra
look and frame rate on his own machine, and the cool-down message after an unused room. Then lag compensation, mouse aim.
