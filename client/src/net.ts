// Online session with the game server: WebSocket, handshake, rooms, prediction of the local fighter and
// interpolation of the opponent (docs/NETWORKING.md). No rendering here.
import { SnapshotInterpolator } from '../../shared/interpolation.ts';
import { LagSimulator, type LagOptions } from '../../shared/lag.ts';
import { MAPS, type MapId } from '../../shared/maps.ts';
import { Predictor } from '../../shared/prediction.ts';
import { createThrower, pressFire, tickThrower } from '../../shared/snowball.ts';
import {
  KEY_FIRE,
  parseServerMessage,
  parseStatus,
  PROTOCOL_VERSION,
  type ClientMessage,
  type EndReason,
  type GameEvent,
  type Pose,
  type RejectReason,
  type ServerMessage,
  type StatusResponse,
} from '../../shared/protocol.ts';

export interface SessionHandlers {
  onRoom(code: string, seat: 0 | 1): void;
  /** A match or a rematch starts after a countdown of `go` seconds. */
  onStart(you: Pose, opp: Pose, go: number, map: MapId, score: [number, number]): void;
  onOver(score: [number, number], winner: 'you' | 'opp'): void;
  onRematchWanted(): void;
  onSnapshot(tick: number, score: [number, number], events: GameEvent[]): void;
  onReject(reason: RejectReason, seconds: number): void;
  onEnd(reason: EndReason): void;
  onClosed(): void;
  /** Our connection dropped during a match; the session is trying to get the seat back. */
  onReconnecting(): void;
  /** The opponent's connection dropped: the match is paused for up to `seconds`. */
  onOpponentAway(seconds: number): void;
}

/** How long the client keeps trying to get its seat back (a bit longer than the server's default hold). */
export const RECONNECT_WINDOW_MS = 20_000;
const RECONNECT_RETRY_MS = 1000;

export interface NetStats {
  rttMs: number;
  delayMs: number;
  jitterMs: number;
  starvations: number;
  corrections: number;
  lastCorrection: number;
}

/** GET /status; null when there is no game server (opened from a file, or on static hosting). */
export async function fetchStatus(): Promise<StatusResponse | null> {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return null;
  try {
    const res = await fetch('/status', { cache: 'no-store' });
    if (!res.ok) return null;
    return parseStatus(await res.json());
  } catch {
    return null;
  }
}

const nowSec = () => performance.now() / 1000;

/** Runs callbacks at given times, strictly in the order they were added (setTimeout alone can reorder them,
 * because browsers round delays to whole milliseconds). Used only by the lag simulator. */
class DelayQueue {
  private readonly items: Array<{ at: number; run: () => void }> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly lag: LagSimulator;

  constructor(lag: LagSimulator) {
    this.lag = lag;
  }

  push(run: () => void): void {
    this.items.push({ at: this.lag.deliveryTime(performance.now()), run });
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== null || this.items.length === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      const now = performance.now();
      while (this.items.length > 0 && this.items[0]!.at <= now) this.items.shift()!.run();
      this.schedule();
    }, Math.max(0, this.items[0]!.at - performance.now()));
  }
}

export class OnlineSession {
  predictor: Predictor | null = null;
  interp = new SnapshotInterpolator();
  private ws: WebSocket | null = null;
  private readonly handlers: SessionHandlers;
  private readonly outLag: DelayQueue | null;
  private readonly inLag: DelayQueue | null;
  private readonly sentAt = new Map<number, number>();
  private rtt = 0;
  private finished = false;
  /** The room and the secret that lets us take our seat back after a dropped connection. */
  private code: string | null = null;
  private token: string | null = null;
  /** A match is running (started, not over): only then is a dropped connection resumed. */
  private inMatch = false;
  /** Retrying until this time (performance.now() ms), or null when connected. */
  private reconnectUntil: number | null = null;
  /** Local copy of the throwing rules, so our own snowballs leave the hand at once. The server's stock is the truth. */
  private thrower = createThrower();
  /** Inputs not yet acknowledged that threw a snowball. */
  private readonly pendingThrows = new Set<number>();
  /** Snowballs and seconds to the next one, from the latest snapshot. */
  serverAmmo = 0;
  nextSnowball = 0;

  constructor(handlers: SessionHandlers, lag: LagOptions | null) {
    this.handlers = handlers;
    this.outLag = lag ? new DelayQueue(new LagSimulator(lag, Math.random)) : null;
    this.inLag = lag ? new DelayQueue(new LagSimulator(lag, Math.random)) : null;
  }

  /** Opens the socket and completes the handshake; resolves false if the server cannot be reached. */
  connect(): Promise<boolean> {
    return new Promise((resolve) => this.open(() => resolve(true), () => resolve(false)));
  }

  /** Opens a socket and sends `hello`; `onWelcome` runs after the server's welcome, `onFail` if it never comes. */
  private open(onWelcome: () => void, onFail: () => void): void {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://${location.host}/ws`);
    this.ws = ws;
    let welcomed = false;
    ws.onopen = () => this.send({ t: 'hello', v: PROTOCOL_VERSION });
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      const text = e.data;
      const deliver = () => {
        if (this.ws !== ws) return;
        const msg = parseServerMessage(text);
        if (!msg) return;
        if (msg.t === 'welcome' && !welcomed) {
          welcomed = true;
          onWelcome();
          return;
        }
        this.handle(msg);
      };
      if (this.inLag) this.inLag.push(deliver);
      else deliver();
    };
    ws.onclose = () => {
      const closed = () => {
        if (this.ws !== ws || this.finished) return;
        if (!welcomed) onFail();
        else this.lost();
      };
      // With simulated lag the close must not overtake messages still "in flight" (such as "end").
      if (this.inLag) this.inLag.push(closed);
      else closed();
    };
  }

  /** The connection dropped: during a match try to take the seat back, otherwise give up. */
  private lost(): void {
    if (!this.inMatch || this.code === null || this.token === null) return this.giveUp();
    // Stop predicting and sending until the server restarts the match with a new "start".
    this.predictor = null;
    if (this.reconnectUntil === null) {
      const until = performance.now() + RECONNECT_WINDOW_MS;
      this.reconnectUntil = until;
      this.handlers.onReconnecting();
      // A connection attempt can hang; give up at the deadline whatever it is doing.
      setTimeout(() => {
        if (this.reconnectUntil === until) this.giveUp();
      }, RECONNECT_WINDOW_MS + 100);
    }
    this.retry();
  }

  private retry(): void {
    if (this.finished) return;
    if (this.reconnectUntil !== null && performance.now() > this.reconnectUntil) return this.giveUp();
    const code = this.code!;
    const token = this.token!;
    this.open(
      () => this.send({ t: 'resume', code, token }),
      () => setTimeout(() => this.retry(), RECONNECT_RETRY_MS),
    );
  }

  private giveUp(): void {
    if (this.finished) return;
    this.finished = true;
    this.ws?.close();
    this.handlers.onClosed();
  }

  create(map: MapId): void {
    this.send({ t: 'create', map });
  }

  join(code: string): void {
    this.send({ t: 'join', code });
  }

  /** One client tick: predict locally and send the input. Returns true when this tick throws a snowball. */
  tick(keys: number, dt: number): boolean {
    if (!this.predictor) return false;
    const input = this.predictor.step(keys);
    this.sentAt.set(input.s, performance.now());
    this.send({ t: 'in', s: input.s, k: input.k });
    tickThrower(this.thrower, dt);
    this.thrower.ammo = this.ammo;
    const threw = pressFire(this.thrower, (keys & KEY_FIRE) !== 0);
    if (threw) this.pendingThrows.add(input.s);
    return threw;
  }

  /** Snowballs we have, counting throws the server has not confirmed yet. */
  get ammo(): number {
    return Math.max(0, this.serverAmmo - this.pendingThrows.size);
  }

  /** After a finished match: ask for a rematch. */
  rematch(): void {
    this.send({ t: 'rematch' });
  }

  leave(): void {
    this.finished = true;
    this.send({ t: 'leave' });
    this.ws?.close();
  }

  get stats(): NetStats {
    return {
      rttMs: this.rtt,
      delayMs: this.interp.delay * 1000,
      jitterMs: this.interp.jitterEstimate * 1000,
      starvations: this.interp.starvations,
      corrections: this.predictor?.corrections ?? 0,
      lastCorrection: this.predictor?.lastCorrection ?? 0,
    };
  }

  private send(msg: ClientMessage): void {
    const ws = this.ws;
    if (!ws) return;
    const text = JSON.stringify(msg);
    const go = () => {
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    };
    if (this.outLag) this.outLag.push(go);
    else go();
  }

  private handle(msg: ServerMessage): void {
    switch (msg.t) {
      case 'room':
        this.code = msg.code;
        this.token = msg.token;
        if (this.reconnectUntil !== null) {
          // Our seat is back; a "wait" (the opponent is away too) or a "start" follows.
          this.reconnectUntil = null;
          return;
        }
        this.handlers.onRoom(msg.code, msg.seat);
        return;
      case 'wait':
        this.predictor = null;
        this.handlers.onOpponentAway(msg.s);
        return;
      case 'start':
        // A rematch starts from tick 0 again, a resumed match from where it paused: everything local is reset.
        this.inMatch = true;
        this.predictor = new Predictor(msg.you, MAPS[msg.map], msg.seq);
        this.interp = new SnapshotInterpolator();
        this.thrower = createThrower();
        this.pendingThrows.clear();
        this.sentAt.clear();
        this.serverAmmo = this.thrower.ammo;
        this.interp.push(msg.tick, msg.opp, true, nowSec());
        this.handlers.onStart(msg.you, msg.opp, msg.go, msg.map, msg.score);
        return;
      case 'over':
        this.inMatch = false;
        this.handlers.onOver(msg.score, msg.winner);
        return;
      case 'rematch':
        this.handlers.onRematchWanted();
        return;
      case 'snap': {
        if (!this.predictor) return;
        const sent = this.sentAt.get(msg.ack);
        if (sent !== undefined) {
          const sample = performance.now() - sent;
          this.rtt = this.rtt === 0 ? sample : this.rtt + 0.1 * (sample - this.rtt);
          for (const s of this.sentAt.keys()) if (s <= msg.ack) this.sentAt.delete(s);
        }
        this.predictor.reconcile(msg.ack, msg.you);
        for (const s of this.pendingThrows) if (s <= msg.ack) this.pendingThrows.delete(s);
        this.serverAmmo = msg.ammo;
        this.nextSnowball = msg.next;
        const oppTeleported = msg.ev.some((e) => e.k === 'spawn' && e.who === 'opp');
        this.interp.push(msg.tick, msg.opp, oppTeleported, nowSec());
        this.handlers.onSnapshot(msg.tick, msg.score, msg.ev);
        return;
      }
      case 'reject':
        // A refused resume: the seat is gone (the hold ran out or the room closed).
        if (this.reconnectUntil !== null) return this.giveUp();
        this.handlers.onReject(msg.reason, msg.reason === 'cooldown' ? msg.s : 0);
        return;
      case 'end':
        this.finished = true;
        this.handlers.onEnd(msg.reason);
        return;
      case 'welcome':
        return;
    }
  }
}
