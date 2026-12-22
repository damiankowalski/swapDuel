import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClientMessage, parseServerMessage, parseStatus, KEY_MASK, MAX_SEQ } from './protocol.ts';

test('valid client messages pass', () => {
  assert.deepEqual(parseClientMessage('{"t":"hello","v":1}'), { t: 'hello', v: 1 });
  assert.deepEqual(parseClientMessage('{"t":"create"}'), { t: 'create' });
  assert.deepEqual(parseClientMessage('{"t":"join","code":"AB2CZ"}'), { t: 'join', code: 'AB2CZ' });
  assert.deepEqual(parseClientMessage(`{"t":"in","s":${MAX_SEQ},"k":${KEY_MASK}}`), { t: 'in', s: MAX_SEQ, k: KEY_MASK });
  assert.deepEqual(parseClientMessage('{"t":"leave"}'), { t: 'leave' });
});

test('anything else from a client is refused', () => {
  for (const bad of [
    '', 'nope', '[]', 'null', '42', '{}', '{"t":"x"}',
    '{"t":"hello"}', '{"t":"hello","v":1.5}', '{"t":"hello","v":"1"}', '{"t":"hello","v":1,"x":1}',
    '{"t":"create","code":"AB2CZ"}',
    '{"t":"join","code":"ab2cz"}', '{"t":"join","code":"AB0CZ"}', '{"t":"join","code":"AB2CZZ"}', '{"t":"join"}',
    '{"t":"in","s":-1,"k":0}', '{"t":"in","s":0,"k":128}', '{"t":"in","s":0.5,"k":0}', '{"t":"in","s":0}',
    `{"t":"in","s":${MAX_SEQ + 1},"k":0}`,
    '{"t":"in","s":1e400,"k":0}',
    '{"__proto__":{"t":"create"}}',
    '{"t":"create","__proto__":{"x":1}}',
    'x'.repeat(2000),
  ]) {
    assert.equal(parseClientMessage(bad), null, bad.slice(0, 60));
  }
});

test('server messages are validated by the client too', () => {
  const snap = {
    t: 'snap', tick: 5, ack: 3,
    you: { x: 1, z: 2, yaw: 0.5 }, opp: { x: -1, z: -2, yaw: -3 },
    score: [1, 0],
    ammo: 4,
    next: 7.5,
    ev: [
      { k: 'throw', by: 'you', id: 7, from: [0, 1.5, 0], vel: [0, 2.78, -19.8] },
      { k: 'splat', id: 7, at: [0, 0.15, -9.6] },
      { k: 'hit', by: 'opp' },
      { k: 'spawn', who: 'you', x: 3, z: 4 },
    ],
  };
  assert.deepEqual(parseServerMessage(JSON.stringify(snap)), snap);
  assert.equal(parseServerMessage(JSON.stringify({ ...snap, you: { x: 1e9, z: 0, yaw: 0 } })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...snap, ev: [{ k: 'boom' }] })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...snap, ammo: -1 })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...snap, next: 11 })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...snap, ev: [{ k: 'throw', by: 'you', id: 1, from: [0, 0, 0], vel: [999, 0, 0] }] })), null);
  assert.deepEqual(parseServerMessage('{"t":"reject","reason":"busy"}'), { t: 'reject', reason: 'busy' });
  assert.equal(parseServerMessage('{"t":"reject","reason":"whatever"}'), null);
  assert.deepEqual(parseServerMessage('{"t":"reject","reason":"cooldown","s":42}'), { t: 'reject', reason: 'cooldown', s: 42 });
  assert.equal(parseServerMessage('{"t":"reject","reason":"cooldown"}'), null);
  assert.deepEqual(parseServerMessage('{"t":"end","reason":"room_expired"}'), { t: 'end', reason: 'room_expired' });
});

test('status responses are validated', () => {
  assert.deepEqual(parseStatus({ state: 'busy', protocol: 1 }), { state: 'busy', protocol: 1 });
  assert.equal(parseStatus({ state: 'maybe', protocol: 1 }), null);
});

test('protocol v3: rematch, start with countdown, over', () => {
  assert.deepEqual(parseClientMessage('{"t":"rematch"}'), { t: 'rematch' });
  assert.equal(parseClientMessage('{"t":"rematch","x":1}'), null);
  const start = { t: 'start', tick: 0, you: { x: 0, z: 6, yaw: 0 }, opp: { x: 0, z: -6, yaw: 3 }, go: 3, map: 'classic', score: [0, 0], seq: 0 };
  assert.deepEqual(parseServerMessage(JSON.stringify(start)), start);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, go: -1 })), null);
  assert.deepEqual(parseServerMessage('{"t":"over","score":[10,7],"winner":"you"}'), { t: 'over', score: [10, 7], winner: 'you' });
  assert.equal(parseServerMessage('{"t":"over","score":[10],"winner":"you"}'), null);
  assert.deepEqual(parseServerMessage('{"t":"rematch"}'), { t: 'rematch' });
});

test('protocol v4: arenas and falls', () => {
  assert.deepEqual(parseClientMessage('{"t":"create","map":"moat"}'), { t: 'create', map: 'moat' });
  assert.deepEqual(parseClientMessage('{"t":"create"}'), { t: 'create' });
  assert.equal(parseClientMessage('{"t":"create","map":"lava"}'), null);
  const start = { t: 'start', tick: 0, you: { x: 0, z: 13, yaw: 0 }, opp: { x: 0, z: -6, yaw: 3 }, go: 3, map: 'moat', score: [0, 0], seq: 0 };
  assert.deepEqual(parseServerMessage(JSON.stringify(start)), start);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, map: 'lava' })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, you: { x: 0, z: 16, yaw: 0 } })), null);
});

test('protocol v5: resume tokens, resume, wait, start with score and sequence', () => {
  const token = '0123456789abcdef0123456789abcdef';
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'resume', code: 'ABCDE', token })), { t: 'resume', code: 'ABCDE', token });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'resume', code: 'ABCDE', token: token.toUpperCase() })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'resume', code: 'ABCDE', token: token + '0' })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'resume', code: 'ABCDE' })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'resume', code: 'abcde', token })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'resume', code: 'ABCDE', token, x: 1 })), null);

  assert.deepEqual(parseServerMessage(JSON.stringify({ t: 'room', code: 'ABCDE', seat: 1, token })), { t: 'room', code: 'ABCDE', seat: 1, token });
  assert.equal(parseServerMessage(JSON.stringify({ t: 'room', code: 'ABCDE', seat: 1 })), null);

  assert.deepEqual(parseServerMessage('{"t":"wait","s":15}'), { t: 'wait', s: 15 });
  assert.equal(parseServerMessage('{"t":"wait","s":-1}'), null);
  assert.equal(parseServerMessage('{"t":"wait"}'), null);

  const start = { t: 'start', tick: 900, you: { x: 0, z: 6, yaw: 0 }, opp: { x: 0, z: -6, yaw: 3 }, go: 3, map: 'classic', score: [4, 7], seq: 1912 };
  assert.deepEqual(parseServerMessage(JSON.stringify(start)), start);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, score: [4] })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, seq: -1 })), null);
  assert.equal(parseServerMessage(JSON.stringify({ ...start, seq: undefined })), null);
});
