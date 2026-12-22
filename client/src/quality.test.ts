import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_QUALITY,
  isQualityLevel,
  nextQuality,
  parseQuality,
  QUALITY,
  QUALITY_LEVELS,
  usesComposer,
} from './quality.ts';

test('the default is low, the look of v0.8.0', () => {
  assert.equal(DEFAULT_QUALITY, 'low');
  const low = QUALITY.low;
  assert.equal(low.pbr, false);
  assert.equal(low.shadowMapSize, 0);
  assert.equal(low.scenery, false);
  assert.equal(usesComposer(low), false);
});

test('a stored level is read back; anything else falls back to the default', () => {
  for (const l of QUALITY_LEVELS) assert.equal(parseQuality(l), l);
  for (const bad of [null, undefined, '', 'ULTRA', 'medium', '<script>']) assert.equal(parseQuality(bad), 'low');
  assert.equal(isQualityLevel(3), false);
});

test('G cycles low -> high -> ultra -> low', () => {
  assert.equal(nextQuality('low'), 'high');
  assert.equal(nextQuality('high'), 'ultra');
  assert.equal(nextQuality('ultra'), 'low');
});

test('each level costs at least as much as the one below it', () => {
  for (let i = 1; i < QUALITY_LEVELS.length; i++) {
    const lo = QUALITY[QUALITY_LEVELS[i - 1]!];
    const hi = QUALITY[QUALITY_LEVELS[i]!];
    assert.ok(hi.shadowMapSize >= lo.shadowMapSize);
    assert.ok(hi.snowflakes >= lo.snowflakes);
    for (const k of ['pbr', 'ambientOcclusion', 'bloom', 'smaa', 'scenery'] as const) assert.ok(!lo[k] || hi[k], k);
  }
  assert.ok(usesComposer(QUALITY.high) && usesComposer(QUALITY.ultra));
});
