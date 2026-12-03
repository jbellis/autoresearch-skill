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

test('noise floor and relative noise band handle boundaries', async () => {
  const {computeNoiseFloor, isWithinNoiseBand} = await import('../skills/autoresearch/scripts/lib/confidence.mjs');
  const runs = [100, 102, 101].map(metric => ({metric, status:'keep', segment:0}));
  assert.equal(computeNoiseFloor(runs,0),1);
  assert.equal(isWithinNoiseBand(105,100,5),true);
  assert.equal(isWithinNoiseBand(107,100,7),true);
  assert.equal(isWithinNoiseBand(106,100,5),false);
  assert.equal(isWithinNoiseBand(0,0,5),true);
  assert.equal(isWithinNoiseBand(1,0,5),false);
  assert.equal(isWithinNoiseBand(100,100,Infinity),false);
});
