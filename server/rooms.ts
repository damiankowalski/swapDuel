// Rooms: codes, the room limit (MAX_ROOMS), timeouts and the 30 Hz tick of every match (docs/NETWORKING.md §4).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { COUNTDOWN } from '../shared/constants.ts';
import { MAPS, type MapId } from '../shared/maps.ts';
import { createRoomCode, type RandomInt } from '../shared/room-code.ts';
import { type EndReason, type ServerMessage } from '../shared/protocol.ts';
import type { Rng } from '../shared/rng.ts';
import { RoomCooldown } from './limits.ts';
import { Match, type Seat } from './match.ts';

/** What a room needs from a connection; the WebSocket layer implements it. */
export interface Player {
  send(msg: ServerMessage): void;
  /** Ends the connection after the queued messages. */
  end(): void;
}

export interface RoomTimeouts {
  waitingRoomTimeoutMs: number;
  idleTimeoutMs: number;
  matchMaxMs: number;
  /** How long a finished match waits for both players to ask for a rematch. */
  rematchTimeoutMs: number;
  /** How long the seat of a player whose connection dropped is held during a match (docs/NETWORKING.md §10). */
  reconnectHoldMs: number;
  /** Longest wait before the host of a room that closed unplayed may create another (docs/NETWORKING.md §4). */
  roomCooldownMs: number;
  /** Countdown before a match starts or resumes (s); tests use 0. */
  countdownSeconds?: number;
}

/** A fresh resume token: 128 random bits, hex. */
export const newResumeToken = (): string => randomBytes(16).toString('hex');

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

interface Room {
  code: string;
  /** Who created it, for the room cool-down (`addressGroup` of the client IP); never logged. */
  host: string;
  seats: [Player, Player | null];
  createdAt: number;
  match: Match | null;
  startedAt: number;
  /** Set when the match is over (someone reached WIN_SCORE); the room then waits for a rematch. */
  overAt: number | null;
  rematch: [boolean, boolean];
  /** The arena the host chose. */
  map: MapId;
  /** Secret per seat for taking it back after a dropped connection. */
  tokens: [string, string | null];
  /** When each seat's connection dropped (ms), while it is held; the match is paused while any seat is away. */
  away: [number | null, number | null];
  /** When the current pause began. */
  pausedAt: number | null;
}

export type CreateResult = { ok: true; code: string } | { ok: false; reason: 'busy' } | { ok: false; reason: 'cooldown'; s: number };
export type JoinResult = { ok: true } | { ok: false; reason: 'bad_code' | 'full' };
export type ResumeResult = { ok: true } | { ok: false; reason: 'bad_code' };

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly byPlayer = new Map<Player, Room>();
  private readonly maxRooms: number;
  private readonly timeouts: RoomTimeouts;
  private readonly rng: Rng;
  private readonly randomInt: RandomInt;
  private readonly newToken: () => string;
  private readonly cooldown: RoomCooldown;
  onEvent: (event: string, fields?: Record<string, unknown>) => void = () => {};

  constructor(maxRooms: number, timeouts: RoomTimeouts, rng: Rng, randomInt: RandomInt, newToken = newResumeToken) {
    this.maxRooms = maxRooms;
    this.timeouts = timeouts;
    this.rng = rng;
    this.randomInt = randomInt;
    this.newToken = newToken;
    this.cooldown = new RoomCooldown(timeouts.roomCooldownMs);
  }

  private get countdown(): number {
    return this.timeouts.countdownSeconds ?? COUNTDOWN;
  }

  get busy(): boolean {
    return this.rooms.size >= this.maxRooms;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  roomOf(player: Player): { room: Room; seat: Seat } | null {
    const room = this.byPlayer.get(player);
    if (!room) return null;
    return { room, seat: room.seats[0] === player ? 0 : 1 };
  }

  /** `host` identifies the client across connections (its address group), for the cool-down. */
  create(player: Player, host: string, now: number, map: MapId = 'classic'): CreateResult {
    if (this.busy) return { ok: false, reason: 'busy' };
    const wait = this.cooldown.remaining(host, now);
    if (wait > 0) return { ok: false, reason: 'cooldown', s: Math.ceil(wait / 1000) };
    let code: string;
    do code = createRoomCode(this.randomInt);
    while (this.rooms.has(code));
    const room: Room = {
      code, host, seats: [player, null], createdAt: now, match: null, startedAt: 0, overAt: null, rematch: [false, false], map,
      tokens: [this.newToken(), null], away: [null, null], pausedAt: null,
    };
    this.rooms.set(code, room);
    this.byPlayer.set(player, room);
    player.send({ t: 'room', code, seat: 0, token: room.tokens[0] });
    this.onEvent('room_created', { rooms: this.rooms.size });
    return { ok: true, code };
  }

  join(player: Player, code: string, now: number): JoinResult {
    const room = this.rooms.get(code);
    if (!room) return { ok: false, reason: 'bad_code' };
    if (room.seats[1] || room.seats[0] === player) return { ok: false, reason: 'full' };
    room.seats[1] = player;
    room.tokens[1] = this.newToken();
    this.byPlayer.set(player, room);
    player.send({ t: 'room', code, seat: 1, token: room.tokens[1] });
    this.startMatch(room, now);
    return { ok: true };
  }

  private startMatch(room: Room, now: number): void {
    const match = new Match(this.rng, this.countdown, MAPS[room.map]);
    room.match = match;
    room.startedAt = now;
    room.overAt = null;
    room.rematch = [false, false];
    this.sendStart(room, this.countdown);
    this.onEvent('match_started');
  }

  /** Tells both players where the match stands and when play (re)starts. */
  private sendStart(room: Room, go: number): void {
    const match = room.match!;
    for (const seat of [0, 1] as const) {
      const other = seat === 0 ? 1 : 0;
      room.seats[seat]!.send({
        t: 'start', tick: match.tick, you: match.pose(seat), opp: match.pose(other), go, map: room.map,
        score: [match.score[seat], match.score[other]], seq: match.nextSeq(seat),
      });
    }
  }

  /** True while the match runs (started, not over); only then is a dropped seat held. */
  private running(room: Room): boolean {
    return room.match !== null && room.overAt === null;
  }

  /**
   * A player's connection dropped without a "leave". During a running match the seat is held for
   * `reconnectHoldMs` and the match pauses; otherwise this is the same as leaving.
   */
  drop(player: Player, now: number): void {
    const found = this.roomOf(player);
    if (!found) return;
    const { room, seat } = found;
    if (!this.running(room)) return this.leave(player, now);
    this.byPlayer.delete(player);
    room.away[seat] = now;
    room.pausedAt ??= now;
    const other = seat === 0 ? 1 : 0;
    if (room.away[other] === null) room.seats[other]!.send({ t: 'wait', s: this.timeouts.reconnectHoldMs / 1000 });
    this.onEvent('player_away');
  }

  /**
   * A new connection takes a seat back with its resume token. If the server has not noticed the old connection
   * dropping yet, the old one is closed. Play resumes with a countdown once both seats are connected again.
   */
  resume(player: Player, code: string, token: string, now: number): ResumeResult {
    const room = this.rooms.get(code);
    if (!room || !this.running(room) || this.byPlayer.has(player)) return { ok: false, reason: 'bad_code' };
    const seat = ([0, 1] as const).find((s) => {
      const t = room.tokens[s];
      return t !== null && sameToken(t, token);
    });
    if (seat === undefined) return { ok: false, reason: 'bad_code' };
    const old = room.seats[seat]!;
    if (room.away[seat] === null) {
      // The old connection still looks alive here: it is replaced.
      this.byPlayer.delete(old);
      old.end();
      room.pausedAt ??= now;
    }
    room.seats[seat] = player;
    room.away[seat] = null;
    room.tokens[seat] = this.newToken();
    this.byPlayer.set(player, room);
    player.send({ t: 'room', code, seat, token: room.tokens[seat] });
    this.onEvent('player_resumed');
    const other = seat === 0 ? 1 : 0;
    const otherAway = room.away[other];
    if (otherAway !== null) {
      player.send({ t: 'wait', s: Math.max(0, Math.round((otherAway + this.timeouts.reconnectHoldMs - now) / 100) / 10) });
      return { ok: true };
    }
    // Both are back: the pause does not count towards the match time limit.
    room.startedAt += now - (room.pausedAt ?? now);
    room.pausedAt = null;
    room.match!.resync(this.countdown);
    this.sendStart(room, this.countdown);
    return { ok: true };
  }

  /** A player asks for a rematch after a finished match. Returns false when the match is not over (ignored). */
  requestRematch(player: Player, now: number): boolean {
    const found = this.roomOf(player);
    if (!found || found.room.overAt === null || found.room.rematch[found.seat]) return false;
    const { room, seat } = found;
    room.rematch[seat] = true;
    if (room.rematch[0] && room.rematch[1]) this.startMatch(room, now);
    else room.seats[seat === 0 ? 1 : 0]?.send({ t: 'rematch' });
    return true;
  }

  /** Queues an input; false = protocol violation (sequence did not grow) or not in a match. */
  input(player: Player, s: number, k: number): boolean {
    const found = this.roomOf(player);
    if (!found || !found.room.match) return false;
    return found.room.match.pushInput(found.seat, s, k);
  }

  /** A player left (or broke the protocol): the room closes. */
  leave(player: Player, now: number): void {
    const found = this.roomOf(player);
    if (!found) return;
    const other = found.seat === 0 ? 1 : 0;
    const opponent = found.room.away[other] === null ? found.room.seats[other] : null;
    this.close(found.room, opponent ? new Map([[opponent, 'opponent_left' as EndReason]]) : new Map(), 'left', now);
  }

  /** One 30 Hz tick: timeouts, then every running match steps and sends snapshots. */
  tick(now: number): void {
    for (const room of [...this.rooms.values()]) {
      if (!room.match) {
        if (now - room.createdAt >= this.timeouts.waitingRoomTimeoutMs) {
          this.close(room, new Map([[room.seats[0], 'room_expired' as EndReason]]), 'room_expired', now);
        }
        continue;
      }
      if (room.away[0] !== null || room.away[1] !== null) {
        // Paused: a seat is held for a reconnect. It ends the room when the hold runs out.
        const expired = room.away.some((t) => t !== null && now - t >= this.timeouts.reconnectHoldMs);
        if (expired) {
          const notify = new Map<Player, EndReason>();
          for (const s of [0, 1] as const) if (room.away[s] === null) notify.set(room.seats[s]!, 'opponent_left');
          this.close(room, notify, 'reconnect_timeout', now);
        }
        continue;
      }
      if (room.overAt !== null) {
        if (now - room.overAt >= this.timeouts.rematchTimeoutMs) this.closeAll(room, 'room_expired', now);
        continue;
      }
      if (now - room.startedAt >= this.timeouts.matchMaxMs) {
        this.closeAll(room, 'time_limit', now);
        continue;
      }
      const idleSeat = ([0, 1] as const).find((s) => room.match!.idleSeconds(s) * 1000 >= this.timeouts.idleTimeoutMs);
      if (idleSeat !== undefined) {
        const idle = room.seats[idleSeat]!;
        const other = room.seats[idleSeat === 0 ? 1 : 0]!;
        this.close(room, new Map<Player, EndReason>([[idle, 'idle'], [other, 'opponent_left']]), 'idle', now);
        continue;
      }
      const match = room.match;
      match.step();
      for (const seat of [0, 1] as const) room.seats[seat]!.send(match.snapshot(seat));
      if (match.winner !== null) {
        room.overAt = now;
        for (const seat of [0, 1] as const) {
          const other = seat === 0 ? 1 : 0;
          room.seats[seat]!.send({
            t: 'over', score: [match.score[seat], match.score[other]], winner: match.winner === seat ? 'you' : 'opp',
          });
        }
        this.onEvent('match_over', { ticks: match.tick });
      }
    }
  }

  /** Ends every room (server shutdown). */
  shutdown(now: number): void {
    for (const room of [...this.rooms.values()]) this.closeAll(room, 'server_shutdown', now);
  }

  private closeAll(room: Room, reason: EndReason, now: number): void {
    const notify = new Map<Player, EndReason>();
    for (const s of [0, 1] as const) {
      const p = room.seats[s];
      if (p && room.away[s] === null) notify.set(p, reason);
    }
    this.close(room, notify, reason, now);
  }

  private close(room: Room, notify: Map<Player, EndReason>, why: string, now: number): void {
    this.rooms.delete(room.code);
    // Nobody joined, or a player never moved: the slot was held for nothing.
    if (!room.match || why === 'idle') this.cooldown.start(room.host, now - room.createdAt, now);
    for (const p of room.seats) if (p) this.byPlayer.delete(p);
    for (const [p, reason] of notify) {
      p.send({ t: 'end', reason });
      p.end();
    }
    this.onEvent('room_closed', { why, ticks: room.match?.tick ?? 0, rooms: this.rooms.size });
  }
}
