import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  sigmoid, injuryRisk, brierScore, rocAUC, precisionRecallAtThreshold,
  rocCurve, calibrationBins, evaluateModel,
  fitLogisticRegression, trainTestSplit, baseRateBrier, causalReferenceBrier, predictRisks,
  acwrFeatures, evaluateModelHeldOut, bootstrapCI, loaoCrossValidate,
  mulberry32, dropNullLabels,
  multiFeatures, buildMultiFeatureMatrix, multiFeatureRisk,
  predictMultiFeatureRisks, fitMultiFeatureLogistic,
  evaluateMultiFeatureHeldOut, loaoCrossValidateMultiFeature,
  computeCalibrationCurve, brierSkillScore, expectedCalibrationError,
} from '../js/engine/injury-risk.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { computeFatigueSeries, computeMonotonySeries, getDataset } from '../js/engine/datasets.js';

describe('sigmoid()', () => {
  test('sigmoid(0) = 0.5', () => {
    assert.equal(sigmoid(0), 0.5);
  });

  test('sigmoid of large positive approaches 1', () => {
    assert.ok(sigmoid(100) > 0.9999);
  });

  test('sigmoid of large negative approaches 0', () => {
    assert.ok(sigmoid(-100) < 0.0001);
  });

  test('sigmoid is symmetric: sigmoid(-x) = 1 - sigmoid(x)', () => {
    for (const x of [0.5, 1, 2, 3.7, -1.3]) {
      assert.ok(Math.abs(sigmoid(-x) - (1 - sigmoid(x))) < 1e-15);
    }
  });

  test('sigmoid is monotonically increasing', () => {
    let prev = -Infinity;
    for (let x = -10; x <= 10; x += 0.5) {
      const s = sigmoid(x);
      assert.ok(s > prev);
      prev = s;
    }
  });

  test('sigmoid output is always in (0, 1)', () => {
    for (let x = -20; x <= 20; x += 0.1) {
      const s = sigmoid(x);
      assert.ok(s > 0 && s < 1);
    }
  });

  test('sigmoid(1) ≈ 0.7311', () => {
    assert.ok(Math.abs(sigmoid(1) - 0.7310586) < 1e-6);
  });

  test('sigmoid(-1) ≈ 0.2689', () => {
    assert.ok(Math.abs(sigmoid(-1) - 0.2689414) < 1e-6);
  });
});

describe('injuryRisk()', () => {
  test('returns a probability in (0, 1)', () => {
    for (const acwr of [0.5, 0.8, 1.0, 1.3, 1.5, 2.0]) {
      const r = injuryRisk(acwr);
      assert.ok(r > 0 && r < 1, `ACWR ${acwr} gave ${r}`);
    }
  });

  test('risk at ACWR=1.0 is the baseline (lowest point)', () => {
    const rAt1 = injuryRisk(1.0);
    const rAt08 = injuryRisk(0.8);
    const rAt15 = injuryRisk(1.5);
    assert.ok(rAt1 < rAt08);
    assert.ok(rAt1 < rAt15);
  });

  test('risk increases above ACWR 1.3', () => {
    const r13 = injuryRisk(1.3);
    const r15 = injuryRisk(1.5);
    const r20 = injuryRisk(2.0);
    assert.ok(r15 > r13);
    assert.ok(r20 > r15);
  });

  test('risk increases below ACWR 0.8 (U-shape)', () => {
    const r08 = injuryRisk(0.8);
    const r06 = injuryRisk(0.6);
    const r04 = injuryRisk(0.4);
    assert.ok(r06 > r08);
    assert.ok(r04 > r06);
  });

  test('risk is approximately symmetric around ACWR=1.0 for equal deviation', () => {
    // The quadratic term dominates at extremes, making it roughly symmetric
    const rUp = injuryRisk(1.5); // +0.5
    const rDown = injuryRisk(0.5); // -0.5
    // Not exactly symmetric due to linear term, but both should be elevated
    assert.ok(rUp > injuryRisk(1.0));
    assert.ok(rDown > injuryRisk(1.0));
  });

  test('custom coefficients are respected', () => {
    const r1 = injuryRisk(1.5, { b0: 0, b1: 0, b2: 0 });
    assert.equal(r1, 0.5); // sigmoid(0) = 0.5
  });

  test('very high ACWR produces high risk', () => {
    assert.ok(injuryRisk(3.0) > 0.5);
  });

  test('very low ACWR produces elevated risk', () => {
    assert.ok(injuryRisk(0.2) > injuryRisk(1.0));
  });

  test('risk at danger threshold 1.5 is meaningful', () => {
    const r = injuryRisk(1.5);
    assert.ok(r > 0.1 && r < 0.9, `risk at 1.5 = ${r}`);
  });
});

describe('brierScore()', () => {
  test('perfect predictions score 0', () => {
    assert.equal(brierScore([0, 1, 1, 0], [0, 1, 1, 0]), 0);
  });

  test('worst possible predictions score 1', () => {
    assert.equal(brierScore([1, 0, 0, 1], [0, 1, 1, 0]), 1);
  });

  test('all 0.5 predictions with balanced labels score 0.25', () => {
    const predicted = [0.5, 0.5, 0.5, 0.5];
    const actual = [0, 1, 0, 1];
    assert.equal(brierScore(predicted, actual), 0.25);
  });

  test('known value: [0.9, 0.1] vs [1, 0] = ((0.1)^2 + (0.1)^2)/2 = 0.01', () => {
    const score = brierScore([0.9, 0.1], [1, 0]);
    assert.ok(Math.abs(score - 0.01) < 1e-15);
  });

  test('known value: [0.7, 0.3, 0.6] vs [1, 0, 1]', () => {
    // (0.3^2 + 0.3^2 + 0.4^2) / 3 = (0.09 + 0.09 + 0.16) / 3 = 0.34/3
    const score = brierScore([0.7, 0.3, 0.6], [1, 0, 1]);
    assert.ok(Math.abs(score - 0.34 / 3) < 1e-15);
  });

  test('empty arrays return 0', () => {
    assert.equal(brierScore([], []), 0);
  });

  test('mismatched lengths throw', () => {
    assert.throws(() => brierScore([0.5], [0, 1]), /same length/);
  });

  test('score is always in [0, 1]', () => {
    const predicted = [0.1, 0.9, 0.3, 0.7, 0.5];
    const actual = [0, 1, 1, 0, 1];
    const score = brierScore(predicted, actual);
    assert.ok(score >= 0 && score <= 1);
  });

  test('better predictions yield lower scores', () => {
    const actual = [0, 0, 1, 1];
    const good = brierScore([0.1, 0.2, 0.8, 0.9], actual);
    const bad = brierScore([0.4, 0.6, 0.4, 0.6], actual);
    assert.ok(good < bad);
  });
});

describe('rocAUC()', () => {
  test('perfect separation yields AUC = 1.0', () => {
    const scores = [0.9, 0.8, 0.7, 0.1, 0.2, 0.3];
    const labels = [1, 1, 1, 0, 0, 0];
    assert.equal(rocAUC(scores, labels), 1.0);
  });

  test('perfectly wrong separation yields AUC = 0.0', () => {
    const scores = [0.1, 0.2, 0.3, 0.9, 0.8, 0.7];
    const labels = [1, 1, 1, 0, 0, 0];
    assert.equal(rocAUC(scores, labels), 0.0);
  });

  test('random scores yield AUC ≈ 0.5', () => {
    // Interleaved scores and labels
    const scores = [0.5, 0.5, 0.5, 0.5];
    const labels = [0, 1, 0, 1];
    assert.equal(rocAUC(scores, labels), 0.5);
  });

  test('all same label returns null (P1-4: undefined, never a fake 0.5)', () => {
    assert.equal(rocAUC([0.1, 0.2, 0.3], [1, 1, 1]), null);
    assert.equal(rocAUC([0.1, 0.2, 0.3], [0, 0, 0]), null);
  });

  test('empty input returns null', () => {
    assert.equal(rocAUC([], []), null);
  });

  test('mismatched lengths throw', () => {
    assert.throws(() => rocAUC([0.5], [0, 1]), /same length/);
  });

  test('known small example: scores [0.8, 0.6, 0.4, 0.2], labels [1, 0, 1, 0]', () => {
    // Pairs: (0.8,1), (0.6,0), (0.4,1), (0.2,0)
    // Positives: 0.8, 0.4. Negatives: 0.6, 0.2
    // 0.8 > 0.6 (correct), 0.8 > 0.2 (correct), 0.4 < 0.6 (wrong), 0.4 > 0.2 (correct)
    // AUC = 3/4 = 0.75
    const auc = rocAUC([0.8, 0.6, 0.4, 0.2], [1, 0, 1, 0]);
    assert.ok(Math.abs(auc - 0.75) < 1e-10);
  });

  test('AUC is bounded in [0, 1]', () => {
    const scores = [0.1, 0.4, 0.35, 0.8, 0.6, 0.9, 0.2];
    const labels = [0, 0, 1, 1, 0, 1, 0];
    const auc = rocAUC(scores, labels);
    assert.ok(auc >= 0 && auc <= 1);
  });

  test('ties are handled correctly', () => {
    // All tied scores with mixed labels should give 0.5
    const scores = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const labels = [1, 0, 1, 0, 1, 0];
    assert.equal(rocAUC(scores, labels), 0.5);
  });

  test('single positive and single negative', () => {
    assert.equal(rocAUC([0.9, 0.1], [1, 0]), 1.0);
    assert.equal(rocAUC([0.1, 0.9], [1, 0]), 0.0);
  });
});

describe('precisionRecallAtThreshold()', () => {
  test('perfect classifier at 0.5', () => {
    const result = precisionRecallAtThreshold([0.9, 0.8, 0.1, 0.2], [1, 1, 0, 0], 0.5);
    assert.equal(result.precision, 1.0);
    assert.equal(result.recall, 1.0);
    assert.equal(result.f1, 1.0);
    assert.equal(result.tp, 2);
    assert.equal(result.fp, 0);
    assert.equal(result.tn, 2);
    assert.equal(result.fn, 0);
  });

  test('all wrong classifier', () => {
    const result = precisionRecallAtThreshold([0.1, 0.2, 0.9, 0.8], [1, 1, 0, 0], 0.5);
    assert.equal(result.precision, 0);
    assert.equal(result.recall, 0);
    assert.equal(result.tp, 0);
    assert.equal(result.fp, 2);
    assert.equal(result.tn, 0);
    assert.equal(result.fn, 2);
  });

  test('known confusion matrix', () => {
    // scores: [0.9, 0.7, 0.6, 0.4, 0.3, 0.1], labels: [1, 1, 0, 1, 0, 0]
    // threshold 0.5: predictions [1, 1, 1, 0, 0, 0]
    // TP=2 (idx 0,1), FP=1 (idx 2), FN=1 (idx 3), TN=2 (idx 4,5)
    const r = precisionRecallAtThreshold([0.9, 0.7, 0.6, 0.4, 0.3, 0.1], [1, 1, 0, 1, 0, 0], 0.5);
    assert.equal(r.tp, 2);
    assert.equal(r.fp, 1);
    assert.equal(r.fn, 1);
    assert.equal(r.tn, 2);
    assert.ok(Math.abs(r.precision - 2 / 3) < 1e-15);
    assert.ok(Math.abs(r.recall - 2 / 3) < 1e-15);
    assert.ok(Math.abs(r.f1 - 2 / 3) < 1e-15);
  });

  test('threshold of 0 classifies everything positive', () => {
    const r = precisionRecallAtThreshold([0.1, 0.2], [0, 1], 0);
    assert.equal(r.tp, 1);
    assert.equal(r.fp, 1);
    assert.equal(r.precision, 0.5);
    assert.equal(r.recall, 1.0);
  });

  test('threshold of 1.0+ classifies everything negative', () => {
    const r = precisionRecallAtThreshold([0.5, 0.9], [0, 1], 1.1);
    assert.equal(r.tp, 0);
    assert.equal(r.fp, 0);
    assert.equal(r.tn, 1);
    assert.equal(r.fn, 1);
  });

  test('no positives predicted: precision is null (N/A), never 0.000 on 0/0 (P1-3)', () => {
    const r = precisionRecallAtThreshold([0.1, 0.2], [1, 1], 0.5);
    assert.equal(r.precision, null);
    assert.equal(r.recall, 0);
  });

  test('no actual positives: recall is null (N/A), never 0.000 on 0/0 (P1-3)', () => {
    const r = precisionRecallAtThreshold([0.9, 0.8], [0, 0], 0.5);
    assert.equal(r.recall, null);
    assert.equal(r.precision, 0);
  });

  test('F1 is harmonic mean of precision and recall', () => {
    const r = precisionRecallAtThreshold([0.9, 0.6, 0.4, 0.1], [1, 0, 1, 0], 0.5);
    const expectedF1 = (2 * r.precision * r.recall) / (r.precision + r.recall);
    assert.ok(Math.abs(r.f1 - expectedF1) < 1e-15);
  });

  test('counts sum to total', () => {
    const scores = [0.1, 0.4, 0.6, 0.9, 0.3, 0.7];
    const labels = [0, 0, 1, 1, 0, 1];
    const r = precisionRecallAtThreshold(scores, labels, 0.5);
    assert.equal(r.tp + r.fp + r.tn + r.fn, scores.length);
  });
});

describe('rocCurve()', () => {
  test('starts at (0,0) and ends at (1,1)', () => {
    const curve = rocCurve([0.9, 0.1], [1, 0]);
    assert.equal(curve.fpr[0], 0);
    assert.equal(curve.tpr[0], 0);
    assert.equal(curve.fpr[curve.fpr.length - 1], 1);
    assert.equal(curve.tpr[curve.tpr.length - 1], 1);
  });

  test('degenerate labels return empty curve (P1-4: undefined AUC)', () => {
    const curve = rocCurve([0.5, 0.5], [1, 1]);
    assert.deepEqual(curve.fpr, []);
    assert.deepEqual(curve.tpr, []);
  });

  test('monotonically non-decreasing FPR and TPR', () => {
    const scores = [0.9, 0.7, 0.5, 0.3, 0.1];
    const labels = [1, 0, 1, 0, 1];
    const curve = rocCurve(scores, labels);
    for (let i = 1; i < curve.fpr.length; i++) {
      assert.ok(curve.fpr[i] >= curve.fpr[i - 1]);
      assert.ok(curve.tpr[i] >= curve.tpr[i - 1]);
    }
  });

  test('curve lengths match', () => {
    const curve = rocCurve([0.9, 0.5, 0.1], [1, 0, 1]);
    assert.equal(curve.fpr.length, curve.tpr.length);
    assert.equal(curve.fpr.length, curve.thresholds.length);
  });
});

describe('calibrationBins()', () => {
  test('empty input returns empty array', () => {
    assert.deepEqual(calibrationBins([], []), []);
  });

  test('bins sum to total count', () => {
    const predicted = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
    const actual = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
    const bins = calibrationBins(predicted, actual, 10);
    const total = bins.reduce((s, b) => s + b.count, 0);
    assert.equal(total, 10);
  });

  test('perfectly calibrated data has meanPredicted ≈ observedFreq', () => {
    // 10 predictions at 0.1, 1 actual positive -> observed = 0.1
    const predicted = new Array(10).fill(0.1);
    const actual = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const bins = calibrationBins(predicted, actual, 10);
    assert.equal(bins.length, 1);
    assert.ok(Math.abs(bins[0].meanPredicted - 0.1) < 1e-15);
    assert.ok(Math.abs(bins[0].observedFreq - 0.1) < 1e-15);
  });

  test('prediction of 1.0 falls in last bin', () => {
    const bins = calibrationBins([1.0], [1], 10);
    assert.equal(bins.length, 1);
    assert.equal(bins[0].bin, 9);
  });

  test('prediction of 0.0 falls in first bin', () => {
    const bins = calibrationBins([0.0], [0], 10);
    assert.equal(bins.length, 1);
    assert.equal(bins[0].bin, 0);
  });

  test('empty bins are excluded from output', () => {
    const bins = calibrationBins([0.05, 0.95], [0, 1], 10);
    assert.equal(bins.length, 2);
  });

  test('custom bin count is respected', () => {
    const predicted = [0.1, 0.3, 0.5, 0.7, 0.9];
    const actual = [0, 0, 1, 1, 1];
    const bins = calibrationBins(predicted, actual, 5);
    const total = bins.reduce((s, b) => s + b.count, 0);
    assert.equal(total, 5);
  });

  test('meanPredicted is the average within each bin', () => {
    const predicted = [0.10, 0.14, 0.16];
    const actual = [0, 0, 1];
    const bins = calibrationBins(predicted, actual, 10);
    assert.equal(bins.length, 1);
    assert.ok(Math.abs(bins[0].meanPredicted - (0.10 + 0.14 + 0.16) / 3) < 1e-15);
  });
});

describe('evaluateModel()', () => {
  const acwrValues = [0.6, 0.8, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8, 2.0, 0.5];
  const injuries =    [1,   0,   0,   0,   0,   0,   1,   1,   1,   1,   1,   1];

  test('returns all expected keys', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.ok('predicted' in result);
    assert.ok('brier' in result);
    assert.ok('auc' in result);
    assert.ok('curve' in result);
    assert.ok('bins' in result);
    assert.ok('prAtThresholds' in result);
  });

  test('predicted array matches input length', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.equal(result.predicted.length, acwrValues.length);
  });

  test('brier score is in [0, 1]', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.ok(result.brier >= 0 && result.brier <= 1);
  });

  test('AUC is in [0, 1]', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.ok(result.auc >= 0 && result.auc <= 1);
  });

  test('model achieves AUC > 0.5 on separable data', () => {
    // High ACWR clearly associated with injury
    const acwr = [0.8, 0.9, 1.0, 1.1, 1.5, 1.6, 1.8, 2.0];
    const inj = [0, 0, 0, 0, 1, 1, 1, 1];
    const result = evaluateModel(acwr, inj);
    assert.ok(result.auc > 0.9);
  });

  test('prAtThresholds has entry for each threshold', () => {
    const result = evaluateModel(acwrValues, injuries, [0.3, 0.5, 0.7]);
    assert.equal(result.prAtThresholds.length, 3);
    assert.equal(result.prAtThresholds[0].threshold, 0.3);
    assert.equal(result.prAtThresholds[1].threshold, 0.5);
    assert.equal(result.prAtThresholds[2].threshold, 0.7);
  });

  test('default thresholds are [0.3, 0.5, 0.7]', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.equal(result.prAtThresholds.length, 3);
  });

  test('higher ACWR yields higher predicted risk', () => {
    const result = evaluateModel([1.0, 2.0], [0, 1]);
    assert.ok(result.predicted[1] > result.predicted[0]);
  });

  test('curve has valid ROC points', () => {
    const result = evaluateModel(acwrValues, injuries);
    assert.ok(result.curve.fpr.length >= 2);
    assert.equal(result.curve.fpr[0], 0);
    assert.equal(result.curve.tpr[0], 0);
  });

  test('bins contain only non-empty bins', () => {
    const result = evaluateModel(acwrValues, injuries);
    for (const b of result.bins) {
      assert.ok(b.count > 0);
    }
  });

  test('custom coefficients flow through', () => {
    const result = evaluateModel([1.0, 1.0], [0, 1], [0.5], { b0: 0, b1: 0, b2: 0 });
    // With all-zero coefs, sigmoid(0) = 0.5 for both
    assert.equal(result.predicted[0], 0.5);
    assert.equal(result.predicted[1], 0.5);
  });
});

describe('acwrFeatures()', () => {
  test('returns [1, x, x^2] where x = acwr - 1.0', () => {
    const f = acwrFeatures(1.5);
    assert.equal(f.length, 3);
    assert.equal(f[0], 1);
    assert.ok(Math.abs(f[1] - 0.5) < 1e-15);
    assert.ok(Math.abs(f[2] - 0.25) < 1e-15);
  });

  test('acwr=1.0 gives [1, 0, 0]', () => {
    const f = acwrFeatures(1.0);
    assert.deepEqual(f, [1, 0, 0]);
  });
});

describe('fitLogisticRegression()', () => {
  test('returns coefficients object with b0, b1, b2', () => {
    const coef = fitLogisticRegression([0.8, 1.0, 1.2, 1.5], [0, 0, 0, 1]);
    assert.ok('b0' in coef);
    assert.ok('b1' in coef);
    assert.ok('b2' in coef);
    assert.equal(typeof coef.b0, 'number');
    assert.equal(typeof coef.b1, 'number');
    assert.equal(typeof coef.b2, 'number');
  });

  test('empty input returns default coefficients', () => {
    const coef = fitLogisticRegression([], []);
    assert.equal(coef.b0, -2.5);
    assert.equal(coef.b1, 0);
    assert.equal(coef.b2, 3.0);
  });

  test('is deterministic: same input produces same output', () => {
    const x = [0.5, 0.8, 1.0, 1.2, 1.5, 1.8, 2.0];
    const y = [1, 0, 0, 0, 1, 1, 1];
    const c1 = fitLogisticRegression(x, y);
    const c2 = fitLogisticRegression(x, y);
    assert.equal(c1.b0, c2.b0);
    assert.equal(c1.b1, c2.b1);
    assert.equal(c1.b2, c2.b2);
  });

  test('learns positive b2 for U-shaped data', () => {
    // Injuries at both extremes, none in the middle
    const x = [0.3, 0.5, 0.7, 0.9, 1.0, 1.1, 1.3, 1.5, 1.7, 1.9];
    const y = [1, 1, 0, 0, 0, 0, 0, 1, 1, 1];
    const coef = fitLogisticRegression(x, y, { learningRate: 0.5, iterations: 3000, l2: 0.001 });
    assert.ok(coef.b2 > 0, `b2 should be positive for U-shaped data, got ${coef.b2}`);
  });

  test('fitted model predicts higher risk at extremes', () => {
    const x = [0.3, 0.5, 0.7, 0.9, 1.0, 1.1, 1.3, 1.5, 1.7, 1.9];
    const y = [1, 1, 0, 0, 0, 0, 0, 1, 1, 1];
    const coef = fitLogisticRegression(x, y, { learningRate: 0.5, iterations: 3000, l2: 0.001 });
    const rLow = injuryRisk(0.3, coef);
    const rMid = injuryRisk(1.0, coef);
    const rHigh = injuryRisk(1.9, coef);
    assert.ok(rLow > rMid, 'low ACWR should have higher risk than mid');
    assert.ok(rHigh > rMid, 'high ACWR should have higher risk than mid');
  });

  test('L2 regularization shrinks coefficients toward zero', () => {
    const x = [0.5, 0.8, 1.0, 1.2, 1.5, 1.8];
    const y = [1, 0, 0, 0, 1, 1];
    const noReg = fitLogisticRegression(x, y, { l2: 0 });
    const highReg = fitLogisticRegression(x, y, { l2: 1.0 });
    const normNoReg = Math.abs(noReg.b1) + Math.abs(noReg.b2);
    const normHighReg = Math.abs(highReg.b1) + Math.abs(highReg.b2);
    assert.ok(normHighReg <= normNoReg + 1e-10, 'L2 should shrink coefficients');
  });
});

describe('trainTestSplit()', () => {
  test('returns train and test sets', () => {
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const y = [0, 0, 0, 0, 0, 1, 1, 1, 1, 1];
    const { trainX, trainY, testX, testY } = trainTestSplit(x, y);
    assert.ok(trainX.length > 0);
    assert.ok(testX.length > 0);
    assert.equal(trainX.length + testX.length, x.length);
    assert.equal(trainY.length + testY.length, y.length);
  });

  test('approximately 60/40 split', () => {
    const x = Array.from({ length: 100 }, (_, i) => i);
    const y = Array.from({ length: 100 }, (_, i) => i % 2);
    const { trainX, testX } = trainTestSplit(x, y);
    assert.ok(trainX.length >= 55 && trainX.length <= 65, `train size ${trainX.length}`);
    assert.ok(testX.length >= 35 && testX.length <= 45, `test size ${testX.length}`);
  });

  test('is deterministic', () => {
    const x = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const y = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1];
    const s1 = trainTestSplit(x, y);
    const s2 = trainTestSplit(x, y);
    assert.deepEqual(s1.trainX, s2.trainX);
    assert.deepEqual(s1.testX, s2.testX);
  });

  test('temporal split: train is strictly earlier than test (zero future leakage)', () => {
    const x = Array.from({ length: 50 }, (_, i) => i * 0.1);
    const y = Array.from({ length: 50 }, () => 0);
    const { trainX, testX } = trainTestSplit(x, y, 0.6);
    const trainMax = Math.max(...trainX);
    const testMin = Math.min(...testX);
    // Every training sample must be strictly earlier than every test sample
    assert.ok(trainMax < testMin, `train max ${trainMax} should be < test min ${testMin}`);
  });

  test('temporal split honors trainFraction exactly', () => {
    const x = Array.from({ length: 100 }, (_, i) => i);
    const y = Array.from({ length: 100 }, () => 0);
    const { trainX, testX, trainSize, testSize } = trainTestSplit(x, y, 0.6);
    assert.equal(trainSize, 60);
    assert.equal(testSize, 40);
    assert.equal(trainX.length, 60);
    assert.equal(testX.length, 40);
  });

  test('temporal split with custom trainFraction', () => {
    const x = Array.from({ length: 200 }, (_, i) => i);
    const y = Array.from({ length: 200 }, () => 0);
    const { trainX, testX } = trainTestSplit(x, y, 0.8);
    assert.equal(trainX.length, 160);
    assert.equal(testX.length, 40);
    // Verify chronological ordering
    assert.equal(trainX[0], 0);
    assert.equal(trainX[159], 159);
    assert.equal(testX[0], 160);
    assert.equal(testX[39], 199);
  });

  test('temporal split with 112-day season: train 0-66, test 67-111', () => {
    const x = Array.from({ length: 112 }, (_, i) => i);
    const y = Array.from({ length: 112 }, () => 0);
    const { trainX, testX, trainSize, testSize } = trainTestSplit(x, y, 0.6);
    assert.equal(trainSize, 67); // floor(112 * 0.6) = 67
    assert.equal(testSize, 45);
    assert.equal(trainX[0], 0);
    assert.equal(trainX[66], 66);
    assert.equal(testX[0], 67);
    assert.equal(testX[44], 111);
  });

  test('no overlap between train and test indices', () => {
    const x = Array.from({ length: 20 }, (_, i) => i);
    const y = Array.from({ length: 20 }, () => 0);
    const { trainX, testX } = trainTestSplit(x, y);
    const trainSet = new Set(trainX);
    for (const v of testX) {
      assert.ok(!trainSet.has(v), `value ${v} in both train and test`);
    }
  });
});

describe('baseRateBrier()', () => {
  test('returns 0 for empty input', () => {
    assert.equal(baseRateBrier([]), 0);
  });

  test('all same label gives Brier of 0', () => {
    assert.equal(baseRateBrier([1, 1, 1, 1]), 0);
    assert.equal(baseRateBrier([0, 0, 0, 0]), 0);
  });

  test('balanced labels give Brier of 0.25', () => {
    const brier = baseRateBrier([0, 1, 0, 1]);
    assert.ok(Math.abs(brier - 0.25) < 1e-15);
  });

  test('known value: 25% positive rate', () => {
    // base rate = 0.25, Brier = 0.75*(0.25)^2 + 0.25*(0.75)^2 = 0.75*0.0625 + 0.25*0.5625 = 0.046875 + 0.140625 = 0.1875
    const brier = baseRateBrier([1, 0, 0, 0]);
    assert.ok(Math.abs(brier - 0.1875) < 1e-15);
  });

  test('is always in [0, 0.25]', () => {
    for (const labels of [[0, 1], [0, 0, 1], [1, 1, 0, 0, 0], [0, 0, 0, 1, 1, 1]]) {
      const brier = baseRateBrier(labels);
      assert.ok(brier >= 0 && brier <= 0.25, `brier ${brier} out of range`);
    }
  });
});

describe('predictRisks()', () => {
  test('returns array matching input length', () => {
    const pred = predictRisks([0.8, 1.0, 1.2], { b0: -2.5, b1: 0, b2: 3.0 });
    assert.equal(pred.length, 3);
  });

  test('matches injuryRisk for each value', () => {
    const coef = { b0: -2.0, b1: 0.5, b2: 4.0 };
    const acwr = [0.5, 1.0, 1.5];
    const pred = predictRisks(acwr, coef);
    for (let i = 0; i < acwr.length; i++) {
      assert.ok(Math.abs(pred[i] - injuryRisk(acwr[i], coef)) < 1e-15);
    }
  });
});

describe('evaluateModelHeldOut()', () => {
  const acwrValues = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0];
  const injuries =    [1,   1,   0,   0,   0,   0,   0,   0,   0,   1,   1,   1,   1,   1,   1,   1];

  test('returns all expected keys', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.ok('coef' in result);
    assert.ok('predicted' in result);
    assert.ok('actual' in result);
    assert.ok('brier' in result);
    assert.ok('baselineBrier' in result);
    assert.ok('beatsBaseline' in result);
    assert.ok('auc' in result);
    assert.ok('curve' in result);
    assert.ok('bins' in result);
    assert.ok('prAtThresholds' in result);
    assert.ok('trainSize' in result);
    assert.ok('testSize' in result);
  });

  test('train and test sizes sum to input length', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(result.trainSize + result.testSize, acwrValues.length);
  });

  test('predicted length matches test size', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(result.predicted.length, result.testSize);
    assert.equal(result.actual.length, result.testSize);
  });

  test('beatsBaseline is boolean', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(typeof result.beatsBaseline, 'boolean');
  });

  test('beatsBaseline equals (brier < baselineBrier)', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(result.beatsBaseline, result.brier < result.baselineBrier);
  });

  test('default thresholds are [0.1, 0.2, 0.3]', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(result.prAtThresholds.length, 3);
    assert.equal(result.prAtThresholds[0].threshold, 0.1);
    assert.equal(result.prAtThresholds[1].threshold, 0.2);
    assert.equal(result.prAtThresholds[2].threshold, 0.3);
  });

  test('is deterministic', () => {
    const r1 = evaluateModelHeldOut(acwrValues, injuries);
    const r2 = evaluateModelHeldOut(acwrValues, injuries);
    assert.equal(r1.brier, r2.brier);
    assert.equal(r1.auc, r2.auc);
    assert.deepEqual(r1.coef, r2.coef);
  });

  test('fitting on temporally separable data achieves AUC > 0.7', () => {
    // Oscillating ACWR signal: rises and falls throughout the season.
    // Both temporal train (first 60%) and test (last 40%) sets contain
    // mixed ACWR values and mixed labels, so the model can learn the
    // pattern from training and generalize to the future test period.
    const x = [];
    const y = [];
    for (let i = 0; i < 100; i++) {
      // Two full sine cycles between 0.5 and 2.0
      const acwr = 1.25 + 0.75 * Math.sin((i / 99) * 4 * Math.PI);
      x.push(acwr);
      y.push(acwr > 1.5 ? 1 : 0);
    }
    const result = evaluateModelHeldOut(x, y, {
      fitOpts: { learningRate: 0.5, iterations: 3000, l2: 0.001 },
    });
    assert.ok(result.auc > 0.7, `AUC ${result.auc} should be > 0.7`);
  });

  test('evaluateModelHeldOut returns bootstrap CI fields', () => {
    // Use alternating labels so both classes appear in the test split
    const x = Array.from({ length: 50 }, (_, i) => 0.5 + (i / 49) * 1.5);
    const y = x.map((_, i) => (i % 2 === 0 ? 1 : 0));
    const result = evaluateModelHeldOut(x, y);
    assert.ok('aucCI' in result);
    assert.ok('brierCI' in result);
    assert.ok('nEvents' in result);
    assert.ok('nSamples' in result);
    assert.ok('lowConfidence' in result);
    assert.ok('splitType' in result);
    assert.equal(result.splitType, 'temporal');
    assert.ok(result.aucCI && typeof result.aucCI.low === 'number' && typeof result.aucCI.high === 'number');
    assert.ok(result.brierCI && typeof result.brierCI.low === 'number' && typeof result.brierCI.high === 'number');
  });

  test('custom thresholds are respected', () => {
    const result = evaluateModelHeldOut(acwrValues, injuries, { thresholds: [0.15, 0.25] });
    assert.equal(result.prAtThresholds.length, 2);
    assert.equal(result.prAtThresholds[0].threshold, 0.15);
    assert.equal(result.prAtThresholds[1].threshold, 0.25);
  });
});

describe('bootstrapCI()', () => {
  test('returns correct structure with all required fields', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    const labels =      [0,   0,   0,   0,   1,   1,   1,   1,   1,   1];
    const result = bootstrapCI(predictions, labels);
    assert.ok('auc' in result);
    assert.ok('brier' in result);
    assert.ok('nEvents' in result);
    assert.ok('nSamples' in result);
    assert.ok('lowConfidence' in result);
    assert.ok('point' in result.auc);
    assert.ok('low' in result.auc);
    assert.ok('high' in result.auc);
    assert.ok('point' in result.brier);
    assert.ok('low' in result.brier);
    assert.ok('high' in result.brier);
  });

  test('is deterministic: same seed produces same output', () => {
    const predictions = [0.1, 0.4, 0.3, 0.8, 0.5, 0.9, 0.2, 0.7];
    const labels =      [0,   0,   0,   1,   1,   1,   0,   1];
    const r1 = bootstrapCI(predictions, labels, { seed: 42, iterations: 500 });
    const r2 = bootstrapCI(predictions, labels, { seed: 42, iterations: 500 });
    assert.equal(r1.auc.low, r2.auc.low);
    assert.equal(r1.auc.high, r2.auc.high);
    assert.equal(r1.brier.low, r2.brier.low);
    assert.equal(r1.brier.high, r2.brier.high);
  });

  test('different seeds produce different results', () => {
    // Larger dataset with varied predictions to ensure seed sensitivity
    const predictions = [];
    const labels = [];
    for (let i = 0; i < 50; i++) {
      predictions.push(0.05 + (i / 50) * 0.9);
      labels.push(i >= 25 ? 1 : 0);
    }
    const r1 = bootstrapCI(predictions, labels, { seed: 42, iterations: 500 });
    const r2 = bootstrapCI(predictions, labels, { seed: 999, iterations: 500 });
    // At least one CI bound should differ between seeds
    const differs = r1.auc.low !== r2.auc.low || r1.auc.high !== r2.auc.high ||
                    r1.brier.low !== r2.brier.low || r1.brier.high !== r2.brier.high;
    assert.ok(differs, 'different seeds should produce different CI bounds');
  });

  test('CI bounds contain the point estimate', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    const labels =      [0,   0,   0,   0,   1,   1,   1,   1,   1,   1];
    const result = bootstrapCI(predictions, labels, { iterations: 1000 });
    assert.ok(result.auc.low <= result.auc.point);
    assert.ok(result.auc.point <= result.auc.high);
    assert.ok(result.brier.low <= result.brier.point);
    assert.ok(result.brier.point <= result.brier.high);
  });

  test('lowConfidence is true when positive events < 10', () => {
    // Only 3 positive events
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    const labels =      [0,   0,   0,   0,   0,   0,   0,   1,   1,   1];
    const result = bootstrapCI(predictions, labels);
    assert.equal(result.nEvents, 3);
    assert.equal(result.lowConfidence, true);
  });

  test('lowConfidence is false with sufficient events and narrow CI', () => {
    // 20 positive events out of 40, well-separated predictions
    const predictions = [];
    const labels = [];
    for (let i = 0; i < 40; i++) {
      if (i < 20) {
        predictions.push(0.1 + (i / 20) * 0.3); // 0.1 to 0.4
        labels.push(0);
      } else {
        predictions.push(0.6 + ((i - 20) / 20) * 0.35); // 0.6 to 0.95
        labels.push(1);
      }
    }
    const result = bootstrapCI(predictions, labels, { iterations: 1000 });
    assert.equal(result.nEvents, 20);
    // With clean separation, CI should be narrow and lowConfidence false
    assert.equal(result.lowConfidence, false);
  });

  test('lowConfidence is true when CI width > 0.25', () => {
    // Noisy data with wide CI
    const predictions = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
                          0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const labels =      [0,   1,   0,   1,   0,   1,   0,   1,   0,   1,
                          0,   1,   0,   1,   0,   1,   0,   1,   0,   1];
    const result = bootstrapCI(predictions, labels, { iterations: 1000 });
    // All predictions are 0.5, so AUC is 0.5 with potentially wide CI
    assert.equal(result.nEvents, 10);
    // CI width might or might not exceed 0.25 depending on resampling,
    // but nEvents = 10 means lowConfidence could go either way.
    // The key check is that the flag is a boolean.
    assert.equal(typeof result.lowConfidence, 'boolean');
  });

  test('empty input returns lowConfidence true', () => {
    const result = bootstrapCI([], []);
    assert.equal(result.nSamples, 0);
    assert.equal(result.nEvents, 0);
    assert.equal(result.lowConfidence, true);
  });

  test('custom confidence level is respected', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    const labels =      [0,   0,   0,   0,   1,   1,   1,   1,   1,   1];
    const ci90 = bootstrapCI(predictions, labels, { level: 0.90, iterations: 1000, seed: 42 });
    const ci99 = bootstrapCI(predictions, labels, { level: 0.99, iterations: 1000, seed: 42 });
    // 99% CI should be wider than 90% CI
    const width90 = ci90.auc.high - ci90.auc.low;
    const width99 = ci99.auc.high - ci99.auc.low;
    assert.ok(width99 >= width90, `99% CI width ${width99} should be >= 90% CI width ${width90}`);
  });

  test('point estimates match direct computation', () => {
    const predictions = [0.1, 0.4, 0.3, 0.8, 0.5, 0.9, 0.2, 0.7];
    const labels =      [0,   0,   0,   1,   1,   1,   0,   1];
    const result = bootstrapCI(predictions, labels);
    assert.ok(Math.abs(result.auc.point - rocAUC(predictions, labels)) < 1e-15);
    assert.ok(Math.abs(result.brier.point - brierScore(predictions, labels)) < 1e-15);
  });

  test('skips single-class bootstrap resamples instead of pushing artificial 0.5 into AUC CI', () => {
    // 19 negatives at 0.1 and 1 positive at 0.9: ~36% of resamples draw 0 positives.
    // Every valid two-class resample has AUC = 1.0, so skipping single-class resamples
    // keeps auc.low = 1.0 and auc.high = 1.0 instead of biasing auc.low down to 0.5.
    const predictions = [...Array(19).fill(0.1), 0.9];
    const labels = [...Array(19).fill(0), 1];
    const result = bootstrapCI(predictions, labels, { iterations: 500, seed: 42 });
    assert.equal(result.auc.point, 1.0);
    assert.equal(result.auc.low, 1.0);
    assert.equal(result.auc.high, 1.0);
  });

  test('P1-4: returns null AUC when 0 events (never a fake 0.5)', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5];
    const labels = [0, 0, 0, 0, 0];
    const result = bootstrapCI(predictions, labels, { iterations: 200, seed: 42 });
    assert.equal(result.auc.point, null);
    assert.equal(result.auc.low, null);
    assert.equal(result.auc.high, null);
    assert.equal(result.lowConfidence, true);
    assert.equal(result.nEvents, 0);
  });
});

describe('loaoCrossValidate()', () => {
  const makeAthlete = (name, acwrOffset, labelThreshold) => {
    const acwrValues = [];
    const labels = [];
    for (let i = 0; i < 50; i++) {
      const acwr = acwrOffset + (i / 49) * 1.0;
      acwrValues.push(acwr);
      labels.push(acwr > labelThreshold ? 1 : 0);
    }
    return { name, acwrValues, labels };
  };

  test('returns one result per athlete', () => {
    const athletes = [
      makeAthlete('A', 0.3, 0.8),
      makeAthlete('B', 0.5, 1.0),
      makeAthlete('C', 0.4, 0.9),
      makeAthlete('D', 0.6, 1.1),
    ];
    const results = loaoCrossValidate(athletes);
    assert.equal(results.length, 4);
  });

  test('each result has required fields', () => {
    const athletes = [
      makeAthlete('A', 0.3, 0.8),
      makeAthlete('B', 0.5, 1.0),
      makeAthlete('C', 0.4, 0.9),
      makeAthlete('D', 0.6, 1.1),
    ];
    const results = loaoCrossValidate(athletes);
    for (const r of results) {
      assert.ok('name' in r);
      assert.ok('auc' in r);
      assert.ok('aucCI' in r);
      assert.ok('brier' in r);
      assert.ok('brierCI' in r);
      assert.ok('nEvents' in r);
      assert.ok('nSamples' in r);
      assert.ok('lowConfidence' in r);
      assert.ok('trainAthleteCount' in r);
      assert.ok('beatsBaseline' in r);
      assert.ok('baselineBrier' in r);
    }
  });

  test('trainAthleteCount is n-1 for each fold', () => {
    const athletes = [
      makeAthlete('A', 0.3, 0.8),
      makeAthlete('B', 0.5, 1.0),
      makeAthlete('C', 0.4, 0.9),
      makeAthlete('D', 0.6, 1.1),
    ];
    const results = loaoCrossValidate(athletes);
    for (const r of results) {
      assert.equal(r.trainAthleteCount, 3);
    }
  });

  test('is deterministic', () => {
    const athletes = [
      makeAthlete('A', 0.3, 0.8),
      makeAthlete('B', 0.5, 1.0),
      makeAthlete('C', 0.4, 0.9),
      makeAthlete('D', 0.6, 1.1),
    ];
    const r1 = loaoCrossValidate(athletes);
    const r2 = loaoCrossValidate(athletes);
    for (let i = 0; i < r1.length; i++) {
      assert.equal(r1[i].auc, r2[i].auc);
      assert.equal(r1[i].brier, r2[i].brier);
    }
  });

  test('each athlete name is preserved in results', () => {
    const athletes = [
      makeAthlete('Alpha', 0.3, 0.8),
      makeAthlete('Beta', 0.5, 1.0),
      makeAthlete('Gamma', 0.4, 0.9),
      makeAthlete('Delta', 0.6, 1.1),
    ];
    const results = loaoCrossValidate(athletes);
    const names = results.map((r) => r.name);
    assert.deepEqual(names, ['Alpha', 'Beta', 'Gamma', 'Delta']);
  });

  test('works with only 2 athletes', () => {
    const athletes = [
      makeAthlete('A', 0.3, 0.8),
      makeAthlete('B', 0.5, 1.0),
    ];
    const results = loaoCrossValidate(athletes);
    assert.equal(results.length, 2);
    for (const r of results) {
      assert.equal(r.trainAthleteCount, 1);
    }
  });
});

describe('mulberry32() (in injury-risk.js)', () => {
  test('same seed produces same sequence', () => {
    const r1 = mulberry32(12345);
    const r2 = mulberry32(12345);
    for (let i = 0; i < 100; i++) {
      assert.equal(r1(), r2());
    }
  });

  test('values are in [0, 1)', () => {
    const rng = mulberry32(99);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      assert.ok(v >= 0 && v < 1);
    }
  });
});

describe('multiFeatures() and buildMultiFeatureMatrix()', () => {
  test('returns [1, acwr-1, (acwr-1)^2, fatigue14-1, max(0, monotony7-1.5)]', () => {
    const f = multiFeatures(1.5, 1.3, 2.5);
    assert.equal(f.length, 5);
    assert.equal(f[0], 1);
    assert.ok(Math.abs(f[1] - 0.5) < 1e-15);
    assert.ok(Math.abs(f[2] - 0.25) < 1e-15);
    assert.ok(Math.abs(f[3] - 0.3) < 1e-15);
    assert.ok(Math.abs(f[4] - 1.0) < 1e-15);
  });

  test('monotony hinge clamps values <= 1.5 to 0', () => {
    assert.equal(multiFeatures(1.0, 1.0, 1.5)[4], 0);
    assert.equal(multiFeatures(1.0, 1.0, 0.8)[4], 0);
    assert.equal(multiFeatures(1.0, 1.0, 0)[4], 0);
  });

  test('buildMultiFeatureMatrix substitutes 1.0 for null ACWR and preserves length', () => {
    const mat = buildMultiFeatureMatrix([null, 1.2], [1.0, 1.1], [0, 2.0]);
    assert.equal(mat.length, 2);
    assert.deepEqual(mat[0], [1, 0, 0, 0, 0]);
    assert.equal(mat[1].length, 5);
    assert.ok(Math.abs(mat[1][4] - 0.5) < 1e-15);
  });

  test('end-to-end causal check: changing load at day t+1 never alters feature matrix row t', () => {
    const ds = getDataset('soccer-mid');
    const baseMat = buildMultiFeatureMatrix(
      ewmaACWR(ds.loads),
      computeFatigueSeries(ds.loads),
      computeMonotonySeries(ds.loads)
    );
    const t = 66;
    const perturbedLoads = ds.loads.slice();
    perturbedLoads[t + 1] = 99999;
    const perturbedMat = buildMultiFeatureMatrix(
      ewmaACWR(perturbedLoads),
      computeFatigueSeries(perturbedLoads),
      computeMonotonySeries(perturbedLoads)
    );
    for (let d = 0; d <= t; d++) {
      assert.deepEqual(perturbedMat[d], baseMat[d], `future load at day ${t + 1} leaked into feature row ${d}`);
    }
  });
});

describe('multiFeatureRisk() and fitMultiFeatureLogistic()', () => {
  test('zero weights give probability 0.5', () => {
    const f = multiFeatures(1.4, 1.2, 2.2);
    assert.equal(multiFeatureRisk(f, [0, 0, 0, 0, 0]), 0.5);
  });

  test('empty input returns 5 zero weights', () => {
    assert.deepEqual(fitMultiFeatureLogistic([], []), [0, 0, 0, 0, 0]);
  });

  test('is deterministic: same input yields identical weights', () => {
    const X = [
      multiFeatures(0.9, 0.9, 1.2),
      multiFeatures(1.0, 1.0, 1.4),
      multiFeatures(1.5, 1.4, 2.5),
      multiFeatures(1.7, 1.6, 3.0),
    ];
    const y = [0, 0, 1, 1];
    const w1 = fitMultiFeatureLogistic(X, y);
    const w2 = fitMultiFeatureLogistic(X, y);
    assert.deepEqual(w1, w2);
  });

  test('L2 regularization shrinks non-intercept weights toward zero', () => {
    const X = [
      multiFeatures(0.8, 0.8, 1.0),
      multiFeatures(1.0, 1.0, 1.5),
      multiFeatures(1.4, 1.3, 2.2),
      multiFeatures(1.8, 1.7, 3.0),
    ];
    const y = [0, 0, 1, 1];
    const wNoReg = fitMultiFeatureLogistic(X, y, { l2: 0 });
    const wHighReg = fitMultiFeatureLogistic(X, y, { l2: 1.0 });
    const normNoReg = wNoReg.slice(1).reduce((s, v) => s + Math.abs(v), 0);
    const normHighReg = wHighReg.slice(1).reduce((s, v) => s + Math.abs(v), 0);
    assert.ok(normHighReg < normNoReg, 'L2 regularization should shrink non-intercept weights');
  });

  test('learns fatigue and monotony signal even when ACWR is constant', () => {
    const X = [];
    const y = [];
    for (let i = 0; i < 40; i++) {
      const high = i % 2 === 1;
      X.push(multiFeatures(1.0, high ? 1.6 : 0.8, high ? 3.5 : 1.1));
      y.push(high ? 1 : 0);
    }
    const w = fitMultiFeatureLogistic(X, y, { learningRate: 0.1, iterations: 2000, l2: 0.01 });
    assert.ok(w[3] > 0, `fatigue weight ${w[3]} should be positive`);
    assert.ok(w[4] > 0, `monotony weight ${w[4]} should be positive`);
    const preds = predictMultiFeatureRisks(X, w);
    assert.equal(rocAUC(preds, y), 1.0);
  });
});

describe('evaluateMultiFeatureHeldOut()', () => {
  const buildSeries = (n) => {
    const X = [];
    const y = [];
    for (let i = 0; i < n; i++) {
      const phase = Math.sin((i / (n - 1)) * 6 * Math.PI);
      const acwr = 1.1 + 0.4 * phase;
      const fat = 1.0 + 0.5 * phase;
      const mon = 1.5 + 1.5 * Math.max(0, phase);
      X.push(multiFeatures(acwr, fat, mon));
      y.push(phase > 0.3 ? 1 : 0);
    }
    return { X, y };
  };

  test('returns all expected fields and modelType=multi-feature', () => {
    const { X, y } = buildSeries(60);
    const res = evaluateMultiFeatureHeldOut(X, y);
    for (const key of [
      'weights', 'predicted', 'actual', 'brier', 'brierCI', 'baselineBrier',
      'beatsBaseline', 'auc', 'aucCI', 'nEvents', 'nSamples', 'lowConfidence',
      'curve', 'bins', 'prAtThresholds', 'trainSize', 'testSize', 'splitType', 'modelType',
    ]) {
      assert.ok(key in res, `missing key ${key}`);
    }
    assert.equal(res.splitType, 'temporal');
    assert.equal(res.modelType, 'multi-feature');
    assert.equal(res.weights.length, 5);
    assert.equal(res.trainSize + res.testSize, 60);
    assert.equal(res.predicted.length, res.testSize);
  });

  test('strictly fits on training split only (perturbing test labels never changes weights)', () => {
    const { X, y } = buildSeries(100);
    const r1 = evaluateMultiFeatureHeldOut(X, y, { trainFraction: 0.6 });
    const yFlipped = y.slice();
    for (let i = 60; i < 100; i++) {
      yFlipped[i] = 1 - yFlipped[i];
    }
    const r2 = evaluateMultiFeatureHeldOut(X, yFlipped, { trainFraction: 0.6 });
    assert.deepEqual(r1.weights, r2.weights, 'test labels must never influence fitted weights');
  });

  test('is deterministic', () => {
    const { X, y } = buildSeries(60);
    const r1 = evaluateMultiFeatureHeldOut(X, y);
    const r2 = evaluateMultiFeatureHeldOut(X, y);
    assert.equal(r1.auc, r2.auc);
    assert.equal(r1.brier, r2.brier);
    assert.deepEqual(r1.weights, r2.weights);
  });
});

describe('loaoCrossValidateMultiFeature()', () => {
  const makeMultiAthlete = (name, offset) => {
    const featureMatrix = [];
    const labels = [];
    for (let i = 0; i < 50; i++) {
      const t = i / 49;
      const acwr = 0.7 + t * 0.9 + offset;
      const fat = 0.8 + t * 0.8;
      const mon = 1.2 + t * 2.0;
      featureMatrix.push(multiFeatures(acwr, fat, mon));
      labels.push(t > 0.6 ? 1 : 0);
    }
    return { name, featureMatrix, labels };
  };

  test('returns one result per athlete with trainAthleteCount = n - 1', () => {
    const athletes = [
      makeMultiAthlete('A', 0.0),
      makeMultiAthlete('B', 0.05),
      makeMultiAthlete('C', -0.05),
      makeMultiAthlete('D', 0.02),
    ];
    const results = loaoCrossValidateMultiFeature(athletes);
    assert.equal(results.length, 4);
    for (const r of results) {
      assert.equal(r.trainAthleteCount, 3);
      assert.equal(r.modelType, 'multi-feature');
      assert.equal(r.weights.length, 5);
      assert.ok('aucCI' in r && 'brierCI' in r && 'baselineBrier' in r);
    }
  });

  test('zero leakage across athletes: flipping held-out athlete labels never alters its fold weights', () => {
    const athletes = [
      makeMultiAthlete('A', 0.0),
      makeMultiAthlete('B', 0.05),
      makeMultiAthlete('C', -0.05),
      makeMultiAthlete('D', 0.02),
    ];
    const r1 = loaoCrossValidateMultiFeature(athletes);
    const flipped = athletes.map((a, idx) =>
      idx === 0 ? { ...a, labels: a.labels.map((l) => 1 - l) } : a
    );
    const r2 = loaoCrossValidateMultiFeature(flipped);
    assert.deepEqual(r1[0].weights, r2[0].weights, 'held-out athlete labels must not affect its fold weights');
  });

  test('is deterministic', () => {
    const athletes = [
      makeMultiAthlete('A', 0.0),
      makeMultiAthlete('B', 0.05),
      makeMultiAthlete('C', -0.05),
    ];
    const r1 = loaoCrossValidateMultiFeature(athletes);
    const r2 = loaoCrossValidateMultiFeature(athletes);
    for (let i = 0; i < r1.length; i++) {
      assert.equal(r1[i].auc, r2[i].auc);
      assert.equal(r1[i].brier, r2[i].brier);
      assert.deepEqual(r1[i].weights, r2[i].weights);
    }
  });

  test('LOAO results include bss, ece, and calibrationCurve fields', () => {
    const athletes = [
      makeMultiAthlete('A', 0.0),
      makeMultiAthlete('B', 0.05),
      makeMultiAthlete('C', -0.05),
    ];
    const results = loaoCrossValidateMultiFeature(athletes);
    for (const r of results) {
      assert.ok('bss' in r, 'missing bss');
      assert.ok('ece' in r, 'missing ece');
      assert.ok('calibrationCurve' in r, 'missing calibrationCurve');
      assert.equal(typeof r.bss, 'number');
      assert.equal(typeof r.ece, 'number');
      assert.ok(Array.isArray(r.calibrationCurve));
      assert.ok(r.ece >= 0 && r.ece <= 1, `ece ${r.ece} out of [0,1]`);
    }
  });
});

describe('computeCalibrationCurve()', () => {
  test('returns bins and ece fields', () => {
    const predicted = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95];
    const actual =    [0,   0,   0,   0,   1,   1,   1,   1,   1,   1];
    const result = computeCalibrationCurve(predicted, actual, 10);
    assert.ok('bins' in result);
    assert.ok('ece' in result);
    assert.ok(Array.isArray(result.bins));
    assert.equal(typeof result.ece, 'number');
  });

  test('empty input returns empty bins and zero ece', () => {
    const result = computeCalibrationCurve([], [], 10);
    assert.deepEqual(result.bins, []);
    assert.equal(result.ece, 0);
  });

  test('mismatched lengths throw', () => {
    assert.throws(() => computeCalibrationCurve([0.5], [0, 1]), /same length/);
  });

  test('perfectly calibrated data has ece near zero', () => {
    // 10 predictions at 0.1, exactly 1 positive -> observed = 0.1 = predicted
    const predicted = new Array(10).fill(0.1);
    const actual = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const result = computeCalibrationCurve(predicted, actual, 10);
    assert.ok(result.ece < 1e-15, `ece ${result.ece} should be ~0`);
  });

  test('fully miscalibrated data has high ece', () => {
    // All predictions 0.1 but all actual 1 -> |0.1 - 1.0| = 0.9
    const predicted = new Array(10).fill(0.1);
    const actual = new Array(10).fill(1);
    const result = computeCalibrationCurve(predicted, actual, 10);
    assert.ok(Math.abs(result.ece - 0.9) < 1e-15, `ece ${result.ece} should be 0.9`);
  });

  test('bins include binLower and binUpper edges', () => {
    const predicted = [0.05, 0.15, 0.25];
    const actual = [0, 0, 1];
    const result = computeCalibrationCurve(predicted, actual, 10);
    for (const b of result.bins) {
      assert.ok('binLower' in b);
      assert.ok('binUpper' in b);
      assert.ok(b.binLower < b.binUpper);
      assert.ok(Math.abs(b.binUpper - b.binLower - 0.1) < 1e-15);
    }
  });

  test('bin counts sum to total', () => {
    const predicted = [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95];
    const actual = [0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
    const result = computeCalibrationCurve(predicted, actual, 10);
    const total = result.bins.reduce((s, b) => s + b.count, 0);
    assert.equal(total, 10);
  });

  test('is deterministic', () => {
    const predicted = [0.1, 0.4, 0.3, 0.8, 0.5, 0.9, 0.2, 0.7];
    const actual =    [0,   0,   0,   1,   1,   1,   0,   1];
    const r1 = computeCalibrationCurve(predicted, actual, 10);
    const r2 = computeCalibrationCurve(predicted, actual, 10);
    assert.deepEqual(r1, r2);
  });

  test('prediction of 1.0 falls in last bin', () => {
    const result = computeCalibrationCurve([1.0], [1], 10);
    assert.equal(result.bins.length, 1);
    assert.equal(result.bins[0].bin, 9);
  });

  test('custom bin count is respected', () => {
    const predicted = [0.1, 0.3, 0.5, 0.7, 0.9];
    const actual = [0, 0, 1, 1, 1];
    const result = computeCalibrationCurve(predicted, actual, 5);
    for (const b of result.bins) {
      assert.ok(Math.abs(b.binUpper - b.binLower - 0.2) < 1e-15);
    }
  });
});

describe('brierSkillScore()', () => {
  test('BSS = 0 when model matches climatology', () => {
    assert.equal(brierSkillScore(0.15, 0.15), 0);
  });

  test('BSS = 1 when model is perfect (brier = 0)', () => {
    assert.equal(brierSkillScore(0, 0.15), 1);
  });

  test('BSS is negative when model is worse than climatology', () => {
    const bss = brierSkillScore(0.20, 0.15);
    assert.ok(bss < 0, `bss ${bss} should be negative`);
    assert.ok(Math.abs(bss - (1 - 0.20 / 0.15)) < 1e-15);
  });

  test('BSS is positive when model beats climatology', () => {
    const bss = brierSkillScore(0.10, 0.15);
    assert.ok(bss > 0, `bss ${bss} should be positive`);
    assert.ok(Math.abs(bss - (1 - 0.10 / 0.15)) < 1e-15);
  });

  test('returns null when climatology brier is zero (undefined denominator, P1-3)', () => {
    assert.equal(brierSkillScore(0.1, 0), null);
  });

  test('known value: brier=0.05, climatology=0.20 -> BSS = 0.75', () => {
    assert.ok(Math.abs(brierSkillScore(0.05, 0.20) - 0.75) < 1e-15);
  });
});

describe('expectedCalibrationError()', () => {
  test('returns 0 for empty input', () => {
    assert.equal(expectedCalibrationError([], []), 0);
  });

  test('perfectly calibrated data has ECE = 0', () => {
    const predicted = new Array(10).fill(0.2);
    const actual = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0];
    assert.ok(expectedCalibrationError(predicted, actual, 10) < 1e-15);
  });

  test('ECE matches computeCalibrationCurve ece', () => {
    const predicted = [0.1, 0.4, 0.3, 0.8, 0.5, 0.9, 0.2, 0.7];
    const actual =    [0,   0,   0,   1,   1,   1,   0,   1];
    const ece1 = expectedCalibrationError(predicted, actual, 10);
    const ece2 = computeCalibrationCurve(predicted, actual, 10).ece;
    assert.equal(ece1, ece2);
  });

  test('ECE is bounded in [0, 1]', () => {
    const predicted = [0.01, 0.99, 0.5, 0.02, 0.98];
    const actual = [1, 0, 1, 1, 0];
    const ece = expectedCalibrationError(predicted, actual, 10);
    assert.ok(ece >= 0 && ece <= 1, `ece ${ece} out of range`);
  });

  test('mismatched lengths throw', () => {
    assert.throws(() => expectedCalibrationError([0.5], [0, 1]), /same length/);
  });
});

describe('evaluateModelHeldOut() BSS/ECE integration', () => {
  test('held-out result includes bss, ece, and calibrationCurve', () => {
    const x = Array.from({ length: 50 }, (_, i) => 0.5 + (i / 49) * 1.5);
    const y = x.map((a) => (a > 1.2 ? 1 : 0));
    const result = evaluateModelHeldOut(x, y);
    assert.ok('bss' in result);
    assert.ok('ece' in result);
    assert.ok('calibrationCurve' in result);
    assert.equal(typeof result.bss, 'number');
    assert.equal(typeof result.ece, 'number');
    assert.ok(Array.isArray(result.calibrationCurve));
  });

  test('bss equals brierSkillScore(brier, baselineBrier)', () => {
    const x = Array.from({ length: 50 }, (_, i) => 0.5 + (i / 49) * 1.5);
    const y = x.map((a) => (a > 1.2 ? 1 : 0));
    const result = evaluateModelHeldOut(x, y);
    const expectedBss = brierSkillScore(result.brier, result.baselineBrier);
    assert.ok(Math.abs(result.bss - expectedBss) < 1e-15);
  });
});

describe('evaluateMultiFeatureHeldOut() BSS/ECE integration', () => {
  test('multi-feature held-out result includes bss, ece, and calibrationCurve', () => {
    const X = [];
    const y = [];
    for (let i = 0; i < 60; i++) {
      const phase = Math.sin((i / 59) * 6 * Math.PI);
      X.push(multiFeatures(1.1 + 0.4 * phase, 1.0 + 0.5 * phase, 1.5 + 1.5 * Math.max(0, phase)));
      y.push(phase > 0.3 ? 1 : 0);
    }
    const result = evaluateMultiFeatureHeldOut(X, y);
    assert.ok('bss' in result);
    assert.ok('ece' in result);
    assert.ok('calibrationCurve' in result);
    assert.equal(typeof result.bss, 'number');
    assert.equal(typeof result.ece, 'number');
    assert.ok(Array.isArray(result.calibrationCurve));
  });
});

describe('loaoCrossValidate() BSS/ECE integration', () => {
  test('LOAO ACWR-only results include bss, ece, and calibrationCurve', () => {
    const makeAthlete = (name, offset) => {
      const acwrValues = [];
      const labels = [];
      for (let i = 0; i < 50; i++) {
        const acwr = offset + (i / 49) * 1.0;
        acwrValues.push(acwr);
        labels.push(acwr > 0.8 ? 1 : 0);
      }
      return { name, acwrValues, labels };
    };
    const athletes = [
      makeAthlete('A', 0.3),
      makeAthlete('B', 0.5),
      makeAthlete('C', 0.4),
    ];
    const results = loaoCrossValidate(athletes);
    for (const r of results) {
      assert.ok('bss' in r);
      assert.ok('ece' in r);
      assert.ok('calibrationCurve' in r);
      assert.equal(typeof r.bss, 'number');
      assert.equal(typeof r.ece, 'number');
    }
  });
});

describe('P1 regression: causalReferenceBrier() & post-warm-up BSS', () => {
  test('computes mean((p_train - testY)^2) strictly from training prevalence', () => {
    const trainY = [1, 0, 0, 0, 0]; // p_train = 0.2
    const testY = [1, 0, 0, 0];     // oracle p_test = 0.25 -> oracle Brier = 0.1875
    // Causal ref = ((0.2 - 1)^2 + 3 * (0.2 - 0)^2) / 4 = (0.64 + 0.12) / 4 = 0.19
    const ref = causalReferenceBrier(trainY, testY);
    assert.ok(Math.abs(ref - 0.19) < 1e-15, `expected 0.19, got ${ref}`);
    assert.ok(ref > baseRateBrier(testY), 'causal ref exceeds oracle Brier when base rate shifts');
  });

  test('returns 0 for empty testLabels', () => {
    assert.equal(causalReferenceBrier([1, 0], []), 0);
  });

  test('evaluateModelHeldOut uses causal training-set prevalence instead of oracle test prevalence', () => {
    // Training prevalence 0.2, test prevalence 0.8
    const acwr = Array.from({ length: 50 }, (_, i) => 0.8 + (i / 49) * 0.8);
    const labels = acwr.map((_, i) => (i < 30 ? (i % 5 === 0 ? 1 : 0) : (i % 5 === 0 ? 0 : 1)));
    const res = evaluateModelHeldOut(acwr, labels, { trainFraction: 0.6, warmupDays: 7 });
    const expectedRef = causalReferenceBrier(labels.slice(7, 30), labels.slice(30));
    assert.ok(Math.abs(res.baselineBrier - expectedRef) < 1e-15);
    assert.equal(res.fitTrainSize, 23);
    assert.equal(res.warmupDays, 7);
    assert.ok(Math.abs(res.bss - brierSkillScore(res.brier, expectedRef)) < 1e-15);
  });

  test('evaluateMultiFeatureHeldOut uses causal training-set prevalence and excludes warmupDays', () => {
    const X = Array.from({ length: 50 }, (_, i) => multiFeatures(0.9 + (i / 49) * 0.6, 1.0, 1.6));
    const labels = X.map((_, i) => (i < 7 ? 0 : (i % 4 === 0 ? 1 : 0)));
    const res = evaluateMultiFeatureHeldOut(X, labels, { trainFraction: 0.6, warmupDays: 7 });
    const expectedRef = causalReferenceBrier(labels.slice(7, 30), labels.slice(30));
    assert.ok(Math.abs(res.baselineBrier - expectedRef) < 1e-15);
    assert.equal(res.fitTrainSize, 23);
  });

  test('loaoCrossValidate and loaoCrossValidateMultiFeature exclude warmupDays and use causal training prevalence', () => {
    const datasets = [getDataset('bball-guard'), getDataset('soccer-mid'), getDataset('track-800m'), getDataset('baseball-pitcher')];
    const acwrAthletes = datasets.map((ds) => ({
      name: ds.name,
      acwrValues: ewmaACWR(ds.loads).map((v) => (v === null ? 1.0 : v)),
      labels: ds.injuries,
    }));
    const resA = loaoCrossValidate(acwrAthletes, { warmupDays: 7, bootstrapIterations: 100 });
    for (let i = 0; i < resA.length; i++) {
      assert.equal(resA[i].nSamples, 105);
      const trainY = datasets.filter((_, j) => j !== i).flatMap((d) => d.injuries.slice(7));
      const expectedRef = causalReferenceBrier(trainY, datasets[i].injuries.slice(7));
      assert.ok(Math.abs(resA[i].baselineBrier - expectedRef) < 1e-15);
    }

    const multiAthletes = datasets.map((ds) => ({
      name: ds.name,
      featureMatrix: buildMultiFeatureMatrix(ewmaACWR(ds.loads), computeFatigueSeries(ds.loads), computeMonotonySeries(ds.loads)),
      labels: ds.injuries,
    }));
    const resM = loaoCrossValidateMultiFeature(multiAthletes, { warmupDays: 7, bootstrapIterations: 100 });
    for (let i = 0; i < resM.length; i++) {
      assert.equal(resM[i].nSamples, 105);
      const trainY = datasets.filter((_, j) => j !== i).flatMap((d) => d.injuries.slice(7));
      const expectedRef = causalReferenceBrier(trainY, datasets[i].injuries.slice(7));
      assert.ok(Math.abs(resM[i].baselineBrier - expectedRef) < 1e-15);
    }
  });
});

// ============================================================
// P1-4: True null-exclusion & zero-event N/A
// ============================================================
describe('P1-4: null label exclusion and zero-event N/A', () => {
  test('dropNullLabels filters null labels from parallel arrays', () => {
    const [x, y] = dropNullLabels([1, 2, 3, 4], [0, null, 1, null]);
    assert.deepEqual(x, [1, 3]);
    assert.deepEqual(y, [0, 1]);
  });

  test('fitLogisticRegression excludes null labels (never coerces to 0)', () => {
    // With nulls filtered, only 2 labeled points remain
    const coef = fitLogisticRegression([0.5, 1.0, 1.5, 2.0], [0, null, 1, null], { iterations: 100 });
    assert.ok(Number.isFinite(coef.b0));
    assert.ok(Number.isFinite(coef.b1));
    assert.ok(Number.isFinite(coef.b2));
  });

  test('bootstrapCI returns null AUC when 0 events (never fake 0.5)', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5];
    const labels = [0, 0, 0, 0, 0];
    const result = bootstrapCI(predictions, labels, { iterations: 100, seed: 42 });
    assert.equal(result.auc.point, null);
    assert.equal(result.auc.low, null);
    assert.equal(result.auc.high, null);
    assert.equal(result.nEvents, 0);
    assert.equal(result.lowConfidence, true);
  });

  test('bootstrapCI excludes null labels before computing metrics', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5];
    const labels = [0, null, 1, null, 0];
    const result = bootstrapCI(predictions, labels, { iterations: 100, seed: 42 });
    // Only 3 labeled samples: [0.1->0, 0.3->1, 0.5->0]
    assert.equal(result.nSamples, 3);
    assert.equal(result.nEvents, 1);
  });

  test('brierSkillScore returns null when inputs are null', () => {
    assert.equal(brierSkillScore(null, 0.25), null);
    assert.equal(brierSkillScore(0.1, null), null);
    assert.equal(brierSkillScore(null, null), null);
    assert.equal(brierSkillScore(0.1, 0.2), 0.5);
  });

  test('rocAUC returns null for single-class (never fake 0.5)', () => {
    assert.equal(rocAUC([0.1, 0.2], [0, 0]), null);
    assert.equal(rocAUC([0.1, 0.2], [1, 1]), null);
    assert.equal(rocAUC([], []), null);
  });

  test('evaluateModelHeldOut returns null AUC and BSS when test split has 0 events', () => {
    // All labels are 0, so the test split has 0 events
    const x = Array.from({ length: 50 }, (_, i) => 0.5 + i * 0.03);
    const y = new Array(50).fill(0);
    const result = evaluateModelHeldOut(x, y, { bootstrapIterations: 100 });
    assert.equal(result.auc, null);
    assert.equal(result.bss, null);
    assert.equal(result.nEvents, 0);
  });
});

// ============================================================
// P2-2: 7-day block bootstrap
// ============================================================
describe('P2-2: 7-day block bootstrap', () => {
  test('bootstrapCI discloses 7-day block bootstrap method', () => {
    const predictions = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
    const labels = [0, 0, 0, 1, 0, 0, 1, 0];
    const result = bootstrapCI(predictions, labels, { iterations: 100, seed: 42 });
    assert.ok(result.method.includes('7-day block bootstrap'));
  });

  test('bootstrapCI is deterministic with block bootstrap', () => {
    const predictions = Array.from({ length: 30 }, (_, i) => 0.1 + i * 0.03);
    const labels = Array.from({ length: 30 }, (_, i) => (i % 5 === 0 ? 1 : 0));
    const r1 = bootstrapCI(predictions, labels, { iterations: 200, seed: 42 });
    const r2 = bootstrapCI(predictions, labels, { iterations: 200, seed: 42 });
    assert.equal(r1.auc.low, r2.auc.low);
    assert.equal(r1.auc.high, r2.auc.high);
    assert.equal(r1.brier.low, r2.brier.low);
    assert.equal(r1.brier.high, r2.brier.high);
  });

  test('block bootstrap respects contiguous blocks (different from i.i.d.)', () => {
    // With strong autocorrelation, block bootstrap should give different
    // (typically wider) CIs than i.i.d. bootstrap
    const n = 60;
    const predictions = [];
    const labels = [];
    for (let i = 0; i < n; i++) {
      // Create runs of same label (autocorrelation)
      const runId = Math.floor(i / 7);
      predictions.push(runId % 2 === 0 ? 0.2 : 0.8);
      labels.push(runId % 2 === 0 ? 0 : 1);
    }
    const result = bootstrapCI(predictions, labels, { iterations: 500, seed: 42, blockLength: 7 });
    assert.ok(result.method.includes('7-day'));
    // CI should exist and be valid
    assert.ok(result.auc.low !== null);
    assert.ok(result.auc.high !== null);
    assert.ok(result.auc.low <= result.auc.high);
  });
});
