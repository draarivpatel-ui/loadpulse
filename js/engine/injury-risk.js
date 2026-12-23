/**
 * Logistic Injury-Risk Model + Calibration Validator
 *
 * Fits/evaluates a logistic risk model on (ACWR, injury) pairs and
 * computes Brier score, ROC-AUC, and precision/recall at configurable
 * alert thresholds. Supports deterministic gradient-descent fitting
 * with L2 regularization and held-out (out-of-sample) evaluation.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

/**
 * Sigmoid (logistic) function.
 * @param {number} z
 * @returns {number} value in (0, 1)
 */
export function sigmoid(z) {
  return 1 / (1 + Math.exp(-z));
}

/**
 * Logistic injury-risk model.
 * risk = sigmoid(b0 + b1 * (acwr - 1.0) + b2 * (acwr - 1.0)^2)
 * The quadratic term captures the U-shaped risk curve (both under- and
 * over-training elevate risk).
 *
 * Default coefficients calibrated to sports-science literature:
 *   risk rises sharply above ACWR 1.3 and below 0.8.
 *
 * @param {number} acwr
 * @param {{b0?: number, b1?: number, b2?: number}} [coef]
 * @returns {number} injury probability in (0, 1)
 */
export function injuryRisk(acwr, coef = {}) {
  const { b0 = -2.5, b1 = 0, b2 = 3.0 } = coef;
  const x = acwr - 1.0;
  return sigmoid(b0 + b1 * x + b2 * x * x);
}

/**
 * Build the feature vector for a single ACWR value.
 * Features: [1, x, x^2] where x = acwr - 1.0 (centered).
 * @param {number} acwr
 * @returns {number[]}
 */
export function acwrFeatures(acwr) {
  const x = acwr - 1.0;
  return [1, x, x * x];
}

/**
 * Deterministic logistic regression fitting via batch gradient descent
 * with L2 regularization. Features are [1, x, x^2] where x = acwr - 1.0.
 *
 * @param {number[]} acwrValues - training ACWR values
 * @param {number[]} labels - binary injury labels (0/1)
 * @param {object} [opts]
 * @param {number} [opts.learningRate=0.1] - gradient descent step size
 * @param {number} [opts.iterations=2000] - number of GD iterations
 * @param {number} [opts.l2=0.01] - L2 regularization strength (lambda)
 * @returns {{b0: number, b1: number, b2: number}} fitted coefficients
 */
export function fitLogisticRegression(acwrValues, labels, opts = {}) {
  const { learningRate = 0.1, iterations = 2000, l2 = 0.01 } = opts;
  const n = acwrValues.length;
  if (n === 0 || n !== labels.length) {
    return { b0: -2.5, b1: 0, b2: 3.0 };
  }

  // Build feature matrix
  const X = acwrValues.map((a) => acwrFeatures(a));

  // Initialize coefficients to zero
  let w = [0, 0, 0];

  for (let iter = 0; iter < iterations; iter++) {
    const grad = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const z = w[0] * X[i][0] + w[1] * X[i][1] + w[2] * X[i][2];
      const p = sigmoid(z);
      const err = p - labels[i];
      grad[0] += err * X[i][0];
      grad[1] += err * X[i][1];
      grad[2] += err * X[i][2];
    }
    // Average gradient + L2 regularization (skip bias term w[0])
    w[0] -= learningRate * (grad[0] / n);
    w[1] -= learningRate * (grad[1] / n + l2 * w[1]);
    w[2] -= learningRate * (grad[2] / n + l2 * w[2]);
  }

  return { b0: w[0], b1: w[1], b2: w[2] };
}

/**
 * Deterministic train/test split using interleaved assignment.
 * Every sample where `i % 5 < 3` goes to training (~60%), the rest to
 * testing (~40%). This ensures both sets cover the full ACWR range
 * (early, mid, and late season) while remaining fully deterministic
 * and held-out: the model never sees test samples during fitting.
 *
 * @param {number[]} acwrValues
 * @param {number[]} labels
 * @param {number} [trainFraction=0.6] - approximate fraction for training
 * @returns {{trainX: number[], trainY: number[], testX: number[], testY: number[]}}
 */
export function trainTestSplit(acwrValues, labels, trainFraction = 0.6) {
  const n = acwrValues.length;
  // Use a 5-fold interleaved split: 3 folds train, 2 folds test (60/40)
  const trainX = [];
  const trainY = [];
  const testX = [];
  const testY = [];
  for (let i = 0; i < n; i++) {
    if (i % 5 < 3) {
      trainX.push(acwrValues[i]);
      trainY.push(labels[i]);
    } else {
      testX.push(acwrValues[i]);
      testY.push(labels[i]);
    }
  }
  return { trainX, trainY, testX, testY };
}

/**
 * Base-rate baseline Brier score: the Brier score achieved by always
 * predicting the observed injury base rate. A model is only useful if
 * its Brier score beats this baseline.
 *
 * @param {number[]} labels - binary outcomes (0/1)
 * @returns {number} baseline Brier score
 */
export function baseRateBrier(labels) {
  if (labels.length === 0) return 0;
  const baseRate = labels.reduce((a, b) => a + b, 0) / labels.length;
  let sum = 0;
  for (const l of labels) {
    const diff = baseRate - l;
    sum += diff * diff;
  }
  return sum / labels.length;
}

/**
 * Predict injury probabilities for an array of ACWR values using
 * fitted coefficients.
 * @param {number[]} acwrValues
 * @param {{b0: number, b1: number, b2: number}} coef
 * @returns {number[]}
 */
export function predictRisks(acwrValues, coef) {
  return acwrValues.map((a) => injuryRisk(a, coef));
}

/**
 * Compute Brier score: mean((predicted - actual)^2).
 * Lower is better. Range [0, 1].
 *
 * @param {number[]} predicted - predicted probabilities
 * @param {number[]} actual - actual binary outcomes (0 or 1)
 * @returns {number}
 */
export function brierScore(predicted, actual) {
  if (predicted.length !== actual.length) {
    throw new Error('predicted and actual must have same length');
  }
  if (predicted.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < predicted.length; i++) {
    const diff = predicted[i] - actual[i];
    sum += diff * diff;
  }
  return sum / predicted.length;
}

/**
 * Compute ROC-AUC using the trapezoidal rule.
 * AUC = probability that a random positive ranks above a random negative.
 *
 * @param {number[]} scores - predicted scores/probabilities
 * @param {number[]} labels - binary labels (0 or 1)
 * @returns {number} AUC in [0, 1]
 */
export function rocAUC(scores, labels) {
  if (scores.length !== labels.length) {
    throw new Error('scores and labels must have same length');
  }
  const n = scores.length;
  if (n === 0) return 0;

  // Count positives and negatives
  let pos = 0;
  let neg = 0;
  for (const l of labels) {
    if (l === 1) pos++;
    else neg++;
  }
  if (pos === 0 || neg === 0) return 0.5; // undefined; return neutral

  // Sort by score descending, track TPR/FPR
  const pairs = scores.map((s, i) => ({ s, l: labels[i] }));
  pairs.sort((a, b) => b.s - a.s || a.l - b.l);

  let auc = 0;
  let tp = 0;
  let fp = 0;
  let prevTp = 0;
  let prevFp = 0;

  for (let i = 0; i < n; i++) {
    if (pairs[i].l === 1) tp++;
    else fp++;
    // If next element has same score, wait to form a proper step
    if (i < n - 1 && pairs[i + 1].s === pairs[i].s) continue;
    const tpr = tp / pos;
    const fpr = fp / neg;
    auc += (fpr - prevFp) * (tpr + prevTp) / 2;
    prevTp = tpr;
    prevFp = fpr;
  }
  return auc;
}

/**
 * Compute precision, recall, and F1 at a given threshold.
 *
 * @param {number[]} scores - predicted probabilities
 * @param {number[]} labels - binary labels
 * @param {number} threshold - classification threshold
 * @returns {{precision: number, recall: number, f1: number, tp: number, fp: number, tn: number, fn: number}}
 */
export function precisionRecallAtThreshold(scores, labels, threshold) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < scores.length; i++) {
    const pred = scores[i] >= threshold ? 1 : 0;
    const actual = labels[i];
    if (pred === 1 && actual === 1) tp++;
    else if (pred === 1 && actual === 0) fp++;
    else if (pred === 0 && actual === 0) tn++;
    else fn++;
  }
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1, tp, fp, tn, fn };
}

/**
 * Full ROC curve data for plotting.
 * @param {number[]} scores
 * @param {number[]} labels
 * @returns {{fpr: number[], tpr: number[], thresholds: number[]}}
 */
export function rocCurve(scores, labels) {
  const pairs = scores.map((s, i) => ({ s, l: labels[i] }));
  pairs.sort((a, b) => b.s - a.s);

  let pos = 0, neg = 0;
  for (const l of labels) { if (l === 1) pos++; else neg++; }
  if (pos === 0 || neg === 0) return { fpr: [0, 1], tpr: [0, 1], thresholds: [1, 0] };

  const fpr = [0];
  const tpr = [0];
  const thresholds = [1];
  let tp = 0, fp = 0;

  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].l === 1) tp++;
    else fp++;
    if (i < pairs.length - 1 && pairs[i + 1].s === pairs[i].s) continue;
    fpr.push(fp / neg);
    tpr.push(tp / pos);
    thresholds.push(pairs[i].s);
  }
  return { fpr, tpr, thresholds };
}

/**
 * Calibration bins: group predictions into bins and compare mean
 * predicted probability vs observed frequency.
 *
 * @param {number[]} predicted
 * @param {number[]} actual
 * @param {number} [numBins=10]
 * @returns {{bin: number, meanPredicted: number, observedFreq: number, count: number}[]}
 */
export function calibrationBins(predicted, actual, numBins = 10) {
  const bins = [];
  for (let b = 0; b < numBins; b++) {
    bins.push({ bin: b, sumPred: 0, sumActual: 0, count: 0 });
  }
  for (let i = 0; i < predicted.length; i++) {
    let b = Math.floor(predicted[i] * numBins);
    if (b >= numBins) b = numBins - 1;
    if (b < 0) b = 0;
    bins[b].sumPred += predicted[i];
    bins[b].sumActual += actual[i];
    bins[b].count++;
  }
  return bins
    .filter((b) => b.count > 0)
    .map((b) => ({
      bin: b.bin,
      meanPredicted: b.sumPred / b.count,
      observedFreq: b.sumActual / b.count,
      count: b.count,
    }));
}

/**
 * Evaluate the injury-risk model across a dataset at multiple thresholds.
 *
 * @param {number[]} acwrValues
 * @param {number[]} injuryLabels - binary (0/1)
 * @param {number[]} [thresholds=[0.3, 0.5, 0.7]] - alert thresholds on probability
 * @param {object} [coef] - logistic model coefficients
 * @returns {object} evaluation metrics
 */
export function evaluateModel(acwrValues, injuryLabels, thresholds = [0.1, 0.2, 0.3], coef = {}) {
  const predicted = acwrValues.map((a) => injuryRisk(a, coef));
  const brier = brierScore(predicted, injuryLabels);
  const auc = rocAUC(predicted, injuryLabels);
  const curve = rocCurve(predicted, injuryLabels);
  const bins = calibrationBins(predicted, injuryLabels, 10);
  const prAtThresholds = thresholds.map((t) => ({
    threshold: t,
    ...precisionRecallAtThreshold(predicted, injuryLabels, t),
  }));
  return { predicted, brier, auc, curve, bins, prAtThresholds };
}

/**
 * Held-out evaluation: fit logistic regression on the first
 * `trainFraction` of the data, then evaluate all metrics out-of-sample
 * on the remaining held-out portion. Also computes the base-rate
 * baseline Brier score for comparison.
 *
 * @param {number[]} acwrValues
 * @param {number[]} injuryLabels
 * @param {object} [opts]
 * @param {number[]} [opts.thresholds=[0.1, 0.2, 0.3]]
 * @param {number} [opts.trainFraction=0.6]
 * @param {object} [opts.fitOpts] - options passed to fitLogisticRegression
 * @returns {object} evaluation metrics including fitted coefficients,
 *   held-out metrics, and base-rate baseline Brier
 */
export function evaluateModelHeldOut(acwrValues, injuryLabels, opts = {}) {
  const { thresholds = [0.1, 0.2, 0.3], trainFraction = 0.6, fitOpts = {} } = opts;

  const { trainX, trainY, testX, testY } = trainTestSplit(acwrValues, injuryLabels, trainFraction);

  // Fit on training data only
  const coef = fitLogisticRegression(trainX, trainY, fitOpts);

  // Evaluate out-of-sample on held-out test data
  const predicted = predictRisks(testX, coef);
  const brier = brierScore(predicted, testY);
  const baselineBrier = baseRateBrier(testY);
  const auc = rocAUC(predicted, testY);
  const curve = rocCurve(predicted, testY);
  const bins = calibrationBins(predicted, testY, 10);
  const prAtThresholds = thresholds.map((t) => ({
    threshold: t,
    ...precisionRecallAtThreshold(predicted, testY, t),
  }));

  return {
    coef,
    predicted,
    actual: testY,
    brier,
    baselineBrier,
    beatsBaseline: brier < baselineBrier,
    auc,
    curve,
    bins,
    prAtThresholds,
    trainSize: trainX.length,
    testSize: testX.length,
  };
}
