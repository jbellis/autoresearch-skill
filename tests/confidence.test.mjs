import test from 'node:test';
import assert from 'node:assert/strict';
import { computeConfidence } from '../skills/autoresearch/scripts/lib/confidence.mjs';
test('marginal improvement after large gains uses local noise', () => {
  const a = [100, 80, 60, 59.9].map((metric, i) => ({
    metric,
    segment: 0,
    status: 'keep'
  }));
  assert.ok(computeConfidence(a, 0, 'lower') < 1);
});
test('upstream marginal confidence regression', () => {
  const vals = [179.55, 200.56, 225.71, 171.88, 233.91, 252.85, 253.35, 256.55, 261.59, 262.04, 264.62, 264.96];
  const runs = vals.map((metric, i) => ({
    metric,
    status: i === 3 ? 'discard' : 'keep',
    segment: 0
  }));
  assert.ok(computeConfidence(runs, 0, 'higher') < 1);
  const clean = [100, 100.1, 110].map(metric => ({
    metric,
    status: 'keep',
    segment: 0
  }));
  assert.ok(computeConfidence(clean, 0, 'higher') >= 2);
});
