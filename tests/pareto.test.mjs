import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyCandidate, classifyGeoMeanCandidate, computeGeoMeanScore, computeParetoFrontier, dominates, findCrossoverPair } from "../skills/autoresearch/scripts/lib/pareto.mjs";
const execFileAsync = promisify(execFile);
const OBJECTIVES = [{
  name: "c1_tps",
  unit: "tok/s",
  direction: "higher"
}, {
  name: "c4_tps",
  unit: "tok/s",
  direction: "higher"
}, {
  name: "ttft_ms",
  unit: "ms",
  direction: "lower"
}];
test("dominates handles mixed higher/lower objectives strictly", () => {
  assert.equal(dominates({
    c1_tps: 450,
    c4_tps: 800,
    ttft_ms: 90
  }, {
    c1_tps: 440,
    c4_tps: 800,
    ttft_ms: 90
  }, OBJECTIVES), true);
  // Better on c1_tps, worse on ttft_ms -> neither dominates
  assert.equal(dominates({
    c1_tps: 460,
    c4_tps: 800,
    ttft_ms: 110
  }, {
    c1_tps: 440,
    c4_tps: 800,
    ttft_ms: 90
  }, OBJECTIVES), false);
  // Exact tie does not strictly dominate
  assert.equal(dominates({
    c1_tps: 440,
    c4_tps: 800,
    ttft_ms: 90
  }, {
    c1_tps: 440,
    c4_tps: 800,
    ttft_ms: 90
  }, OBJECTIVES), false);
});
test("computeParetoFrontier retains complementary specialists, prunes dominated points, and finds crossover pair", () => {
  const runs = [{
    run: 1,
    commit: "aaa1111",
    description: "baseline",
    values: {
      c1_tps: 400,
      c4_tps: 600,
      ttft_ms: 120
    }
  },
  // Strictly improves everything -> replaces run 1
  {
    run: 2,
    commit: "bbb2222",
    description: "fused norm",
    values: {
      c1_tps: 430,
      c4_tps: 650,
      ttft_ms: 110
    }
  },
  // Specialist A: big c4_tps gain, slightly higher ttft_ms -> stays on frontier beside run 2
  {
    run: 3,
    commit: "ccc3333",
    description: "batch 4 dspark",
    values: {
      c1_tps: 425,
      c4_tps: 820,
      ttft_ms: 115
    }
  },
  // Dominated by run 3 on all objectives -> discarded
  {
    run: 4,
    commit: "ddd4444",
    description: "worse batch",
    values: {
      c1_tps: 410,
      c4_tps: 780,
      ttft_ms: 125
    }
  },
  // Specialist B: fastest ttft_ms and c1_tps, lower c4_tps -> dominates run 2, coexists with run 3!
  {
    run: 5,
    commit: "eee5555",
    description: "tc prefill",
    values: {
      c1_tps: 445,
      c4_tps: 660,
      ttft_ms: 85
    }
  }];
  const pf = computeParetoFrontier(runs, OBJECTIVES);
  assert.deepEqual(pf.frontier.map(p => p.run), [3, 5]);
  assert.equal(pf.champions.c1_tps.run, 5);
  assert.equal(pf.champions.ttft_ms.run, 5);
  assert.equal(pf.champions.c4_tps.run, 3);
  const pair = findCrossoverPair(pf);
  assert.ok(pair);
  assert.deepEqual([pair.left.run, pair.right.run].sort(), [3, 5]);

  // A unified crossover candidate that beats both #3 and #5 dominates the whole frontier!
  const unified = classifyCandidate({
    c1_tps: 450,
    c4_tps: 840,
    ttft_ms: 80
  }, pf.frontier, OBJECTIVES);
  assert.deepEqual(unified, {
    status: "keep",
    dominatedRuns: [3, 5]
  });
});
test('geomean rejects zero and cliff and ignores jitter', () => {
  const objectives = [{
    name: 'speed',
    direction: 'higher',
    minDeltaPercent: 1
  }, {
    name: 'quality',
    direction: 'higher'
  }];
  const kept = [{
    run: 1,
    values: {
      speed: 100,
      quality: 100
    }
  }];
  assert.equal(classifyGeoMeanCandidate({
    speed: 200,
    quality: 0
  }, kept, objectives, 20).status, 'discard');
  assert.equal(classifyGeoMeanCandidate({
    speed: 200,
    quality: 1
  }, kept, objectives, 20).status, 'discard');
  assert.equal(classifyGeoMeanCandidate({
    speed: 100.1,
    quality: 100
  }, kept, objectives, 20).status, 'discard');
});
test('Run 33 regression loses on geomean without regression floor', () => {
  const objectives = ['c1_decode_tps', 'c4_agg_decode_tps', 'prefill_tps'].map(name => ({
    name,
    direction: 'higher',
    weight: 1
  }));
  const base = {
    run: 1,
    values: {
      c1_decode_tps: 396.1,
      c4_agg_decode_tps: 528.2,
      prefill_tps: 22583.7
    }
  };
  const verdict = classifyGeoMeanCandidate({
    c1_decode_tps: 407,
    c4_agg_decode_tps: 224.4,
    prefill_tps: 21199.3
  }, [base], objectives);
  assert.equal(verdict.status, 'discard');
  assert.ok(verdict.score.deltaPct < -20);
});
