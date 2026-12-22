import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ServerMessage } from '../shared/protocol.ts';
import { seededRng } from '../shared/rng.ts';
import { RoomManager, type Player } from './rooms.ts';

class FakePlayer implements Player {
  inbox: ServerMessage[] = [];
  ended = false;
  send(msg: ServerMessage): void {
    this.inbox.push(msg);
  }
  end(): void {
    this.ended = true;
  }
  last<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }> | undefined {
    return this.inbox.filter((m) => m.t === t).pop() as Extract<ServerMessage, { t: T }> | undefined;
  }
}

const timeouts = { waitingRoomTimeoutMs: 1000, idleTimeoutMs: 2000, matchMaxMs: 10_000, rematchTimeoutMs: 5000, reconnectHoldMs: 3000, roomCooldownMs: 600, countdownSeconds: 0 };
const manager = (max = 1) => {
  const rng = seededRng(1);
  return new RoomManager(max, timeouts, rng, (n) => Math.floor(rng() * n));
};

test('one room by default: a second create is refused as busy', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  assert.equal(rooms.busy, true);
  assert.deepEqual(rooms.create(new FakePlayer(), 'host', 0), { ok: false, reason: 'busy' });
});

test('MAX_ROOMS > 1 allows more rooms', () => {
  const rooms = manager(2);
  assert.ok(rooms.create(new FakePlayer(), 'host', 0).ok);
  assert.equal(rooms.busy, false);
  assert.ok(rooms.create(new FakePlayer(), 'host', 0).ok);
  assert.equal(rooms.busy, true);
});

test('joining starts the match for both; a third player gets "full"; a wrong code "bad_code"', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  assert.deepEqual(rooms.join(new FakePlayer(), 'ZZZZZ', 0), { ok: false, reason: 'bad_code' });
  assert.deepEqual(rooms.join(b, r.code, 0), { ok: true });
  assert.ok(a.last('start') && b.last('start'));
  assert.deepEqual(rooms.join(new FakePlayer(), r.code, 0), { ok: false, reason: 'full' });
});

test('every tick sends each player a snapshot', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  rooms.tick(10);
  rooms.tick(43);
  assert.equal(a.inbox.filter((m) => m.t === 'snap').length, 2);
  assert.equal(b.last('snap')?.tick, 2);
});

test('a waiting room expires and frees the slot', () => {
  const rooms = manager();
  const a = new FakePlayer();
  rooms.create(a, 'host', 0);
  rooms.tick(999);
  assert.equal(rooms.busy, true);
  rooms.tick(1000);
  assert.equal(rooms.busy, false);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'room_expired' });
  assert.equal(a.ended, true);
});

test('leaving ends the match for the opponent and frees the slot', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  rooms.leave(b, 0);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'opponent_left' });
  assert.equal(rooms.busy, false);
  rooms.leave(b, 0); // leaving twice is harmless
});

test('an idle player is disconnected', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  let s = 0;
  for (let t = 0; t <= 2100; t += 33) {
    rooms.input(b, s++, 1); // b keeps walking, a does nothing
    rooms.tick(t);
    if (!rooms.busy) break;
  }
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'idle' });
  assert.deepEqual(b.last('end'), { t: 'end', reason: 'opponent_left' });
});

test('a match ends at the time limit', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  rooms.tick(10_000);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'time_limit' });
  assert.deepEqual(b.last('end'), { t: 'end', reason: 'time_limit' });
});

function finishedRoom(): { rooms: RoomManager; a: FakePlayer; b: FakePlayer } {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  // Let seat 0 win: put the score one short and land a snowball.
  const found = rooms.roomOf(a)!;
  const match = found.room.match!;
  match.score[0] = 9;
  match.players[0].state.pos = { x: 5, z: 6 };
  match.players[0].state.yaw = 0;
  match.players[1].state.pos = { x: 5, z: -2 };
  rooms.input(a, 0, 64);
  for (let t = 0; t < 60 && found.room.overAt === null; t++) rooms.tick(100 + t);
  return { rooms, a, b };
}

test('reaching WIN_SCORE ends the match for both, with the score and the winner, and keeps the room', () => {
  const { rooms, a, b } = finishedRoom();
  assert.deepEqual(a.last('over'), { t: 'over', score: [10, 0], winner: 'you' });
  assert.deepEqual(b.last('over'), { t: 'over', score: [0, 10], winner: 'opp' });
  assert.equal(a.ended, false);
  assert.equal(rooms.busy, true);
  const snaps = a.inbox.filter((m) => m.t === 'snap').length;
  rooms.tick(1000);
  assert.equal(a.inbox.filter((m) => m.t === 'snap').length, snaps, 'no more snapshots after the end');
});

test('a rematch starts when both ask; the first request is shown to the opponent', () => {
  const { rooms, a, b } = finishedRoom();
  const starts = a.inbox.filter((m) => m.t === 'start').length;
  assert.equal(rooms.requestRematch(a, 2000), true);
  assert.deepEqual(b.last('rematch'), { t: 'rematch' });
  assert.equal(rooms.requestRematch(a, 2001), false, 'asking twice changes nothing');
  assert.equal(rooms.requestRematch(b, 2002), true);
  assert.equal(a.inbox.filter((m) => m.t === 'start').length, starts + 1);
  assert.deepEqual(rooms.roomOf(a)!.room.match!.score, [0, 0]);
});

test('without a rematch the finished room closes after the timeout', () => {
  const { rooms, a, b } = finishedRoom();
  rooms.requestRematch(a, 2000);
  rooms.tick(100_000);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'room_expired' });
  assert.deepEqual(b.last('end'), { t: 'end', reason: 'room_expired' });
  assert.equal(rooms.busy, false);
});

test('a rematch request during a running match is ignored', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(new FakePlayer(), r.code, 0);
  assert.equal(rooms.requestRematch(a, 1), false);
});

test('the host picks the arena; both players learn it from start', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0, 'moat');
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  assert.equal(a.last('start')?.map, 'moat');
  assert.equal(b.last('start')?.map, 'moat');
  assert.equal(rooms.roomOf(a)!.room.match!.map.id, 'moat');
});

// ---------- Reconnect (docs/NETWORKING.md §10) ----------

function runningRoom(): { rooms: RoomManager; a: FakePlayer; b: FakePlayer; code: string } {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'host', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 0);
  return { rooms, a, b, code: r.code };
}

test('every seat gets its own random resume token', () => {
  const { a, b } = runningRoom();
  const ta = a.last('room')!.token;
  const tb = b.last('room')!.token;
  assert.match(ta, /^[0-9a-f]{32}$/);
  assert.match(tb, /^[0-9a-f]{32}$/);
  assert.notEqual(ta, tb);
});

test('a dropped player is held: the match pauses, the opponent waits, and the seat comes back with the score', () => {
  const { rooms, a, b, code } = runningRoom();
  rooms.tick(10);
  const match = rooms.roomOf(a)!.room.match!;
  match.score[0] = 4;
  match.score[1] = 2;
  const token = b.last('room')!.token;
  rooms.drop(b, 100);
  assert.deepEqual(a.last('wait'), { t: 'wait', s: 3 });
  assert.equal(a.ended, false);
  assert.equal(rooms.busy, true);

  // Paused: no ticks, no snapshots.
  const snaps = a.inbox.filter((m) => m.t === 'snap').length;
  rooms.tick(500);
  rooms.tick(2000);
  assert.equal(a.inbox.filter((m) => m.t === 'snap').length, snaps);
  assert.equal(match.tick, 1);

  // A wrong token is refused; the right one gets the seat back with a fresh token.
  const b2 = new FakePlayer();
  assert.deepEqual(rooms.resume(b2, code, a.last('room')!.token.replace(/./, (c) => (c === '0' ? '1' : '0')), 2100), {
    ok: false, reason: 'bad_code',
  });
  assert.deepEqual(rooms.resume(b2, 'ZZZZZ', token, 2100), { ok: false, reason: 'bad_code' });
  assert.deepEqual(rooms.resume(b2, code, token, 2100), { ok: true });
  const room = b2.last('room')!;
  assert.equal(room.seat, 1);
  assert.notEqual(room.token, token);
  assert.deepEqual(rooms.resume(new FakePlayer(), code, token, 2100), { ok: false, reason: 'bad_code' }, 'old token is spent');

  // Both get a fresh start with the score from their own side and a new input sequence.
  const startA = a.last('start')!;
  const startB = b2.last('start')!;
  assert.deepEqual(startA.score, [4, 2]);
  assert.deepEqual(startB.score, [2, 4]);
  assert.equal(startB.tick, 1);
  assert.ok(startB.seq > 0);
  assert.deepEqual(startB.you, match.pose(1));

  // Play goes on with the new player; the old one is forgotten.
  rooms.tick(2200);
  assert.equal(match.tick, 2);
  assert.ok(b2.last('snap'));
  assert.equal(rooms.input(b2, startB.seq, 1), true);
  assert.equal(rooms.roomOf(b), null);
});

test('the pause does not count towards the match time limit', () => {
  const { rooms, a, b, code } = runningRoom();
  const token = b.last('room')!.token;
  rooms.drop(b, 9000);
  rooms.resume(new FakePlayer(), code, token, 11_000);
  rooms.tick(10_500);
  assert.equal(a.last('end'), undefined);
  rooms.tick(12_000);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'time_limit' });
});

test('when the hold runs out the room closes and the opponent is told', () => {
  const { rooms, a, b } = runningRoom();
  rooms.drop(b, 100);
  rooms.tick(3099);
  assert.equal(rooms.busy, true);
  rooms.tick(3100);
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'opponent_left' });
  assert.equal(a.ended, true);
  assert.equal(b.last('end'), undefined, 'nothing is sent to the dropped connection');
  assert.equal(rooms.busy, false);
});

test('a resume while the server still thinks the old connection is alive replaces it', () => {
  const { rooms, a, b, code } = runningRoom();
  const token = a.last('room')!.token;
  const a2 = new FakePlayer();
  assert.deepEqual(rooms.resume(a2, code, token, 50), { ok: true });
  assert.equal(a.ended, true);
  assert.equal(rooms.roomOf(a), null);
  assert.equal(rooms.roomOf(a2)?.seat, 0);
  assert.ok(a2.last('start') && b.inbox.filter((m) => m.t === 'start').length === 2);
  rooms.drop(a, 60); // the old socket's close arrives later: harmless
  assert.equal(b.last('wait'), undefined);
  assert.equal(rooms.roomOf(a2)?.room.away[0], null);
});

test('both players away: the first one back waits for the other', () => {
  const { rooms, a, b, code } = runningRoom();
  const ta = a.last('room')!.token;
  const tb = b.last('room')!.token;
  rooms.drop(a, 100);
  rooms.drop(b, 200);
  const a2 = new FakePlayer();
  rooms.resume(a2, code, ta, 1100);
  assert.deepEqual(a2.last('wait'), { t: 'wait', s: 2.1 });
  assert.equal(a2.last('start'), undefined);
  const b2 = new FakePlayer();
  rooms.resume(b2, code, tb, 1500);
  assert.ok(a2.last('start') && b2.last('start'));
});

test('a held seat that leaves for good, or a drop outside a running match, closes the room as before', () => {
  {
    const { rooms, a, b } = runningRoom();
    rooms.drop(b, 100);
    rooms.leave(a, 0);
    assert.equal(rooms.busy, false);
    assert.equal(b.last('end'), undefined);
  }
  {
    const rooms = manager();
    const a = new FakePlayer();
    rooms.create(a, 'host', 0);
    rooms.drop(a, 10); // waiting room: nothing to hold
    assert.equal(rooms.busy, false);
  }
  {
    const { rooms, a, b } = finishedRoom();
    const code = rooms.roomOf(a)!.room.code;
    rooms.drop(b, 500); // match over: no hold
    assert.deepEqual(a.last('end'), { t: 'end', reason: 'opponent_left' });
    assert.deepEqual(rooms.resume(new FakePlayer(), code, b.last('room')!.token, 600), { ok: false, reason: 'bad_code' });
  }
});

test('a host whose room expired unused waits before creating another; others need not', () => {
  const rooms = manager();
  assert.ok(rooms.create(new FakePlayer(), 'x', 0).ok);
  rooms.tick(1000);
  assert.equal(rooms.busy, false);
  assert.deepEqual(rooms.create(new FakePlayer(), 'x', 1000), { ok: false, reason: 'cooldown', s: 1 });
  assert.ok(rooms.create(new FakePlayer(), 'y', 1000).ok);
  // The cool-down (600 ms here) is over, but the slot is taken: the refusal says so.
  assert.deepEqual(rooms.create(new FakePlayer(), 'x', 1600), { ok: false, reason: 'busy' });
});

test('cancelling a waiting room costs only as long as it was held', () => {
  const rooms = manager();
  const a = new FakePlayer();
  assert.ok(rooms.create(a, 'x', 0).ok);
  rooms.leave(a, 100);
  assert.equal(rooms.create(new FakePlayer(), 'x', 199).ok, false);
  assert.ok(rooms.create(new FakePlayer(), 'x', 200).ok);
});

test('a dropped host of a waiting room gets the cool-down too', () => {
  const rooms = manager();
  const a = new FakePlayer();
  assert.ok(rooms.create(a, 'x', 0).ok);
  rooms.drop(a, 900);
  assert.equal(rooms.create(new FakePlayer(), 'x', 1499).ok, false);
  assert.ok(rooms.create(new FakePlayer(), 'x', 1500).ok);
});

test('a played match leaves no cool-down; an idle one does', () => {
  const rooms = manager();
  const a = new FakePlayer();
  const b = new FakePlayer();
  const r = rooms.create(a, 'x', 0);
  assert.ok(r.ok);
  rooms.join(b, r.code, 500);
  rooms.leave(b, 900);
  const again = rooms.create(a, 'x', 900);
  assert.ok(again.ok);
  rooms.join(b, again.code, 900);
  let t = 900;
  while (rooms.busy && t < 5000) rooms.tick((t += 33)); // nobody presses a key
  assert.deepEqual(a.last('end'), { t: 'end', reason: 'idle' });
  assert.deepEqual(rooms.create(new FakePlayer(), 'x', t), { ok: false, reason: 'cooldown', s: 1 });
});
