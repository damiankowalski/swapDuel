import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressGroup, ConnectionLimiter, RoomCooldown, TokenBucket } from './limits.ts';

test('a token bucket allows its burst, then its rate', () => {
  const b = new TokenBucket(3, 10, 0);
  assert.deepEqual([b.take(0), b.take(0), b.take(0), b.take(0)], [true, true, true, false]);
  assert.equal(b.take(50), false); // half a token
  assert.equal(b.take(100), true);
});

test('connections are capped per IP and in total, and released', () => {
  const l = new ConnectionLimiter(3, 2);
  assert.equal(l.admit('a'), 'ok');
  assert.equal(l.admit('a'), 'ok');
  assert.equal(l.admit('a'), 'too_many_from_ip');
  assert.equal(l.admit('b'), 'ok');
  assert.equal(l.admit('c'), 'too_many');
  l.release('a');
  assert.equal(l.admit('c'), 'ok');
  assert.equal(l.open, 3);
});

test('clients are grouped by IPv4 address or IPv6 /64', () => {
  assert.equal(addressGroup('203.0.113.7'), '203.0.113.7');
  assert.equal(addressGroup('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(addressGroup('2001:DB8:1:2:0:0:0:9'), '2001:db8:1:2::/64');
  assert.notEqual(addressGroup('2001:db8:1:3::1'), addressGroup('2001:db8:1:2::1'));
  assert.equal(addressGroup('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(addressGroup('::1'), '0:0:0:0::/64');
  assert.equal(addressGroup('fe80::1%eth0'), 'fe80:0:0:0::/64');
  // Mapped IPv4 must not collapse every IPv4 client into one group.
  assert.equal(addressGroup('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(addressGroup('not an address'), 'not an address');
});

test('the room cool-down lasts as long as the room was held, up to its cap, and is forgotten', () => {
  const c = new RoomCooldown(60_000);
  assert.equal(c.remaining('a', 0), 0);
  c.start('a', 5_000, 10_000);
  assert.equal(c.remaining('a', 10_000), 5_000);
  assert.equal(c.remaining('b', 10_000), 0);
  assert.equal(c.remaining('a', 15_000), 0);
  c.start('a', 180_000, 20_000);
  c.start('a', 1_000, 21_000); // a shorter one does not cut it
  assert.equal(c.remaining('a', 21_000), 59_000);
  c.start('b', 1_000, 90_000);
  assert.equal(c.size, 1);
});

test('a room cool-down of 0 is off', () => {
  const c = new RoomCooldown(0);
  c.start('a', 180_000, 0);
  assert.equal(c.remaining('a', 0), 0);
});
