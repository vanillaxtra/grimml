'use strict';
/**
 * Play-style numbers from a stored profile: crosshair -> hit within 3 blocks (r3 sums from newer plugins) wins over
 * the per-window model feature, and older days without it still show the feature's number.
 */
const test = require('node:test');
const assert = require('node:assert');
const { style, derive } = require('../lib/profiles');

const day = (x, stats) => ({ checks: {}, stats: stats || {}, x, fights: 1, alerts: 0, wWin: 0, wFlag: 0 });

test('crosshair -> hit within reach', () => {
  // the model feature says 600 ms (tracked from far away); the 3-block hits say 100, 200 and 300 ms
  const feature = { reactMs: { w: 2, s: 1200, q: 720000 } };
  const r3 = { r3N: 3, r3S: 600, r3Q: 100 * 100 + 200 * 200 + 300 * 300, r3h2: 1, r3h4: 1, r3h6: 1 };
  const prof = { days: { '2026-12-01': day(r3, feature) }, hits: [] };
  const s = style(prof, '');
  assert.strictEqual(s.react3, true);
  assert.strictEqual(s.stats.reactMs.mean, 200, 'mean of the in-reach hits, not the feature');
  assert.strictEqual(Math.round(s.stats.reactMs.sd), 82, 'per-hit spread');
  assert.deepStrictEqual([s.react[2], s.react[4], s.react[6]], [1, 1, 1], 'histogram from the hits');
  assert.strictEqual(derive(r3).reactMs.mean, 200, 'per-day and per-fight numbers use it too');

  // an older plugin's day: the feature's number and histogram stay
  const old = style({ days: { '2026-11-01': day({ flkN: 1 }, feature) }, hits: [] }, '');
  assert.strictEqual(old.react3, false);
  assert.strictEqual(old.stats.reactMs.mean, 600);
});
