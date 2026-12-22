import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  sigmoid, injuryRisk, brierScore, rocAUC, precisionRecallAtThreshold,
  rocCurve, calibrationBins, evaluateModel,
} from '../js/engine/injury-risk.js';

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

  test('all same label returns 0.5 (undefined case)', () => {
    assert.equal(rocAUC([0.1, 0.2, 0.3], [1, 1, 1]), 0.5);
    assert.equal(rocAUC([0.1, 0.2, 0.3], [0, 0, 0]), 0.5);
  });

  test('empty input returns 0', () => {
    assert.equal(rocAUC([], []), 0);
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

  test('no positives predicted: precision is 0', () => {
    const r = precisionRecallAtThreshold([0.1, 0.2], [1, 1], 0.5);
    assert.equal(r.precision, 0);
    assert.equal(r.recall, 0);
  });

  test('no actual positives: recall is 0', () => {
    const r = precisionRecallAtThreshold([0.9, 0.8], [0, 0], 0.5);
    assert.equal(r.recall, 0);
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

  test('degenerate labels return simple curve', () => {
    const curve = rocCurve([0.5, 0.5], [1, 1]);
    assert.deepEqual(curve.fpr, [0, 1]);
    assert.deepEqual(curve.tpr, [0, 1]);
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
