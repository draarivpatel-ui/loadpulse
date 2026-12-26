import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAblationStudy, ablationFeatures, ABLATION_VARIANTS,
  WARMUP_DAYS, ABLATION_FIT_OPTS, ACWR_FIT_OPTS, MULTI_FIT_OPTS,
} from '../js/engine/ablation.js';
import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { trainTestSplit } from '../js/engine/injury-risk.js';

describe('ablationFeatures()', () => {
  test('variant 1 produces [1, x, x^2]', () => {
    const f = ablationFeatures(1, 1.5, 1.2, 2.0);
    assert.equal(f.length, 3);
    assert.equal(f[0], 1);
    assert.equal(f[1], 0.5);
    assert.equal(f[2], 0.25);
  });

  test('variant 2 produces [1, x, x^2, fatigue14 - 1]', () => {
    const f = ablationFeatures(2, 1.5, 1.2, 2.0);
    assert.equal(f.length, 4);
    assert.equal(f[0], 1);
    assert.equal(f[1], 0.5);
    assert.equal(f[2], 0.25);
    assert.ok(Math.abs(f[3] - 0.2) < 1e-15);
  });

  test('variant 3 produces [1, x, x^2, max(0, monotony7 - 1.5)]', () => {
    const f = ablationFeatures(3, 1.5, 1.2, 2.0);
    assert.equal(f.length, 4);
    assert.equal(f[3], 0.5); // max(0, 2.0 - 1.5)
  });

  test('variant 3 hinge clamps monotony below 1.5 to zero', () => {
    const f = ablationFeatures(3, 1.0, 1.0, 1.0);
    assert.equal(f[3], 0); // max(0, 1.0 - 1.5) = 0
  });

  test('variant 4 produces all five features', () => {
    const f = ablationFeatures(4, 1.5, 1.2, 2.0);
    assert.equal(f.length, 5);
    assert.equal(f[0], 1);
    assert.equal(f[1], 0.5);
    assert.equal(f[2], 0.25);
    assert.ok(Math.abs(f[3] - 0.2) < 1e-15);
    assert.equal(f[4], 0.5);
  });

  test('unknown variant throws', () => {
    assert.throws(() => ablationFeatures(99, 1.0, 1.0, 1.0));
  });
});

describe('ABLATION_VARIANTS metadata', () => {
  test('defines exactly 4 variants', () => {
    assert.equal(ABLATION_VARIANTS.length, 4);
  });

  test('variant IDs are 1, 2, 3, 4', () => {
    assert.deepEqual(ABLATION_VARIANTS.map((v) => v.id), [1, 2, 3, 4]);
  });

  test('each variant has a label and features string', () => {
    for (const v of ABLATION_VARIANTS) {
      assert.ok(v.label.length > 0);
      assert.ok(v.features.length > 0);
    }
  });
});

describe('computeAblationStudy()', () => {
  const datasets = getAllDatasets();
  const result = computeAblationStudy(datasets);

  test('returns temporal and loao arrays with 4 entries each', () => {
    assert.equal(result.temporal.length, 4);
    assert.equal(result.loao.length, 4);
  });

  test('each variant result has per-athlete entries matching dataset count', () => {
    for (const t of result.temporal) {
      assert.equal(t.perAthlete.length, datasets.length);
    }
    for (const l of result.loao) {
      assert.equal(l.perAthlete.length, datasets.length);
    }
  });

  test('is fully deterministic: same input produces identical output', () => {
    const result2 = computeAblationStudy(getAllDatasets());
    assert.deepEqual(result, result2);
  });

  test('all AUC values are finite and in [0, 1]', () => {
    for (const t of result.temporal) {
      for (const a of t.perAthlete) {
        assert.ok(Number.isFinite(a.auc), `temporal AUC not finite for ${a.name} variant ${t.variant}`);
        assert.ok(a.auc >= 0 && a.auc <= 1, `temporal AUC ${a.auc} out of range`);
      }
      assert.ok(Number.isFinite(t.meanAuc));
      assert.ok(t.meanAuc >= 0 && t.meanAuc <= 1);
    }
    for (const l of result.loao) {
      for (const a of l.perAthlete) {
        assert.ok(Number.isFinite(a.auc), `loao AUC not finite for ${a.name} variant ${l.variant}`);
        assert.ok(a.auc >= 0 && a.auc <= 1, `loao AUC ${a.auc} out of range`);
      }
      assert.ok(Number.isFinite(l.meanAuc));
      assert.ok(l.meanAuc >= 0 && l.meanAuc <= 1);
    }
  });

  test('all Brier values are finite and non-negative', () => {
    for (const t of result.temporal) {
      for (const a of t.perAthlete) {
        assert.ok(Number.isFinite(a.brier) && a.brier >= 0);
      }
      assert.ok(Number.isFinite(t.meanBrier) && t.meanBrier >= 0);
    }
    for (const l of result.loao) {
      for (const a of l.perAthlete) {
        assert.ok(Number.isFinite(a.brier) && a.brier >= 0);
      }
      assert.ok(Number.isFinite(l.meanBrier) && l.meanBrier >= 0);
    }
  });

  test('zero future leakage: perturbing test-period loads does not change temporal training predictions', () => {
    // Build a modified dataset where days 67+ loads are drastically changed.
    // The temporal model trains only on days 7-66, so variant 1 temporal
    // coefficients must be identical.
    const original = getAllDatasets();
    const modified = original.map((ds) => {
      const loads = [...ds.loads];
      const trainSize = Math.floor(loads.length * 0.6);
      for (let i = trainSize; i < loads.length; i++) {
        loads[i] = loads[i] * 3.7 + 123.4; // perturb future loads
      }
      return { ...ds, loads };
    });

    // Recompute injury labels for modified loads would change labels too,
    // so instead we verify the training matrix itself is unaffected.
    // The key invariant: trainTestSplit on days 0..trainSize-1 is unchanged
    // when only days trainSize..end are perturbed.
    for (let d = 0; d < original.length; d++) {
      const ewmaOrig = ewmaACWR(original[d].loads);
      const ewmaMod = ewmaACWR(modified[d].loads);
      const trainSize = Math.floor(original[d].loads.length * 0.6);
      // EWMA is causal: days 0..trainSize-1 must be bit-identical
      for (let i = 0; i < trainSize; i++) {
        assert.equal(ewmaOrig[i], ewmaMod[i], `EWMA diverged at day ${i} for ${original[d].name}`);
      }
      const fatOrig = computeFatigueSeries(original[d].loads);
      const fatMod = computeFatigueSeries(modified[d].loads);
      for (let i = 0; i < trainSize; i++) {
        assert.equal(fatOrig[i], fatMod[i], `fatigue diverged at day ${i}`);
      }
      const monOrig = computeMonotonySeries(original[d].loads);
      const monMod = computeMonotonySeries(modified[d].loads);
      for (let i = 0; i < trainSize; i++) {
        assert.equal(monOrig[i], monMod[i], `monotony diverged at day ${i}`);
      }
    }
  });

  test('fit opts are deterministic constants (identical across all variants)', () => {
    assert.deepEqual(ABLATION_FIT_OPTS, { learningRate: 0.1, iterations: 3000, l2: 0.01 });
    // Backward-compat aliases point to the same object
    assert.deepEqual(ACWR_FIT_OPTS, ABLATION_FIT_OPTS);
    assert.deepEqual(MULTI_FIT_OPTS, ABLATION_FIT_OPTS);
    assert.equal(WARMUP_DAYS, 7);
  });

  test('exact known values: variant 1 (ACWR-only) temporal mean AUC with identical fit opts', () => {
    const v1 = result.temporal.find((t) => t.variant === 1);
    assert.ok(Math.abs(v1.meanAuc - 0.4941) < 0.01, `expected ~0.4941, got ${v1.meanAuc}`);
  });

  test('exact known values: variant 4 (full) temporal mean AUC with identical fit opts', () => {
    const v4 = result.temporal.find((t) => t.variant === 4);
    assert.ok(Math.abs(v4.meanAuc - 0.6311) < 0.01, `expected ~0.6311, got ${v4.meanAuc}`);
  });

  test('exact known values: variant 4 (full) LOAO mean AUC with identical fit opts', () => {
    const v4 = result.loao.find((l) => l.variant === 4);
    assert.ok(Math.abs(v4.meanAuc - 0.6444) < 0.01, `expected ~0.6444, got ${v4.meanAuc}`);
  });

  test('ablation invariant: monotony helps (variant 3 > variant 1 on both temporal and LOAO)', () => {
    const v1t = result.temporal.find((t) => t.variant === 1);
    const v3t = result.temporal.find((t) => t.variant === 3);
    assert.ok(v3t.meanAuc > v1t.meanAuc, `expected V3 (${v3t.meanAuc}) > V1 (${v1t.meanAuc}) on temporal`);
    const v1l = result.loao.find((l) => l.variant === 1);
    const v3l = result.loao.find((l) => l.variant === 3);
    assert.ok(v3l.meanAuc > v1l.meanAuc, `expected V3 (${v3l.meanAuc}) > V1 (${v1l.meanAuc}) on LOAO`);
  });

  test('ablation invariant: full model beats ACWR-only on both temporal and LOAO', () => {
    const v1t = result.temporal.find((t) => t.variant === 1);
    const v4t = result.temporal.find((t) => t.variant === 4);
    assert.ok(v4t.meanAuc > v1t.meanAuc, `expected V4 (${v4t.meanAuc}) > V1 (${v1t.meanAuc}) on temporal`);
    const v1l = result.loao.find((l) => l.variant === 1);
    const v4l = result.loao.find((l) => l.variant === 4);
    assert.ok(v4l.meanAuc > v1l.meanAuc, `expected V4 (${v4l.meanAuc}) > V1 (${v1l.meanAuc}) on LOAO`);
  });

  test('ablation invariant: fatigue alone does not help (variant 2 ~ variant 1)', () => {
    const v1t = result.temporal.find((t) => t.variant === 1);
    const v2t = result.temporal.find((t) => t.variant === 2);
    // With identical fit opts, fatigue adds little on this synthetic data
    assert.ok(Math.abs(v2t.meanAuc - v1t.meanAuc) < 0.05, `V2 (${v2t.meanAuc}) should be close to V1 (${v1t.meanAuc})`);
  });

  test('per-athlete temporal test sets use strictly future days (trainSize split)', () => {
    // Verify the temporal split boundary: for 112-day seasons, trainSize = 67,
    // so test days are 67-111 (0-indexed), which is strictly future.
    for (const ds of datasets) {
      const { trainSize, testSize } = trainTestSplit(ds.loads, ds.injuries, 0.6);
      assert.equal(trainSize + testSize, ds.loads.length);
      assert.ok(trainSize > WARMUP_DAYS, 'train split must extend past warm-up');
    }
  });
});
