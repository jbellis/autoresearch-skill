import test from 'node:test';
import assert from 'node:assert/strict';
import { MetricCollector, parseMetricsFromText, isAutoresearchShCommand } from '../skills/autoresearch/scripts/lib/metrics.mjs';
test('streaming and prototype keys', () => {
  const c = new MetricCollector();
  c.feed('METRIC good=4\nMETRIC __proto__=3\n');
  for (let i = 0; i < 300; i++) c.feed('x'.repeat(4096));
  c.feed('\nMETRIC good=5\n');
  assert.deepEqual(c.finish(), {
    good: 5
  });
  assert.deepEqual(parseMetricsFromText('METRIC constructor=1\nMETRIC v=Infinity\n'), {});
});
test('measure commands reject legacy and chains', () => {
  for (const c of ['.auto/measure.sh', 'env X=1 time nice -n 3 bash .auto/measure.sh']) assert.equal(isAutoresearchShCommand(c), true, c);
  for (const c of ['autoresearch.sh', '.auto/measure.sh && true', '.auto/measure.sh | cat']) assert.equal(isAutoresearchShCommand(c), false, c);
});
