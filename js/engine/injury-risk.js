/**
 * Logistic Injury-Risk Models + Calibration Validator
 *
 * Fits/evaluates two logistic injury-risk models:
 *   1. ACWR-Only Baseline: [1, acwr - 1, (acwr - 1)^2]
 *   2. Multi-Feature Workload Model:
 *      [1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]
 *
 * Computes Brier score, ROC-AUC, 95% bootstrap CIs, and precision/recall
 * at configurable alert thresholds. Supports deterministic gradient-descent
 * fitting with L2 regularization, chronological temporal held-out evaluation,
 * and Leave-One-Athlete-Out cross-validation (LOAO-CV).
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
  // P1-4: Exclude null labels before fitting
  const [x, y] = dropNullLabels(acwrValues, labels);
  const n = x.length;
  if (n === 0) {
    return { b0: -2.5, b1: 0, b2: 3.0 };
  }

  // Build feature matrix
  const X = x.map((a) => acwrFeatures(a));

  // Initialize coefficients to zero
  let w = [0, 0, 0];

  for (let iter = 0; iter < iterations; iter++) {
    const grad = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const z = w[0] * X[i][0] + w[1] * X[i][1] + w[2] * X[i][2];
      const p = sigmoid(z);
      const err = p - y[i];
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
 * Mulberry32 seeded PRNG. Returns a function producing floats in [0, 1).
 * Duplicated here to avoid a circular import with datasets.js.
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Chronological temporal train/test split.
 * The first `floor(n * trainFraction)` samples (earliest days) go to
 * training; the strictly future remaining samples go to testing.
 * Zero future leakage: the model never sees test-period data during
 * fitting. This matches time-ordered validation used in winning
 * sports-analytics submissions.
 *
 * @param {number[]} acwrValues - ACWR values in chronological order
 * @param {number[]} labels - binary injury labels in chronological order
 * @param {number} [trainFraction=0.6] - fraction of earliest days for training
 * @returns {{trainX: number[], trainY: number[], testX: number[], testY: number[], trainSize: number, testSize: number}}
 */
export function trainTestSplit(acwrValues, labels, trainFraction = 0.6) {
  const n = acwrValues.length;
  const trainSize = Math.floor(n * trainFraction);
  return {
    trainX: acwrValues.slice(0, trainSize),
    trainY: labels.slice(0, trainSize),
    testX: acwrValues.slice(trainSize),
    testY: labels.slice(trainSize),
    trainSize,
    testSize: n - trainSize,
  };
}

/**
 * Calendar-first chronological train/test split with null-label masking.
 *
 * v26 (P1): splits the FULL calendar first (null outcomes included), then
 * masks null outcomes inside the train split (for fitting) and leaves the
 * test split unmasked (nulls are masked only when scoring metrics). This
 * matches the live app's calendar-first semantics exactly: the train/test
 * boundary is always at floor(calendarN * trainFraction) calendar days,
 * never at a compressed label-observed subsequence position. Dropping
 * missing outcomes before splitting would compress calendar time (seven
 * remaining observations could span far more than seven calendar days).
 *
 * This is the single source of truth for held-out splitting, shared by
 * the standalone evaluators (evaluateModelHeldOut, evaluateMultiFeatureHeldOut)
 * and the live app (evaluateHeldOut, evaluateMultiHeldOut in main.js).
 *
 * @param {Array} values - feature values in chronological order (full calendar)
 * @param {Array} labels - binary labels in chronological order (may contain nulls)
 * @param {number} [trainFraction=0.6] - fraction of earliest calendar days for training
 * @param {number} [warmupDays=0] - leading calendar days to exclude from fitting
 * @returns {{fitX: Array, fitY: Array, calTrainX: Array, calTrainY: Array, testX: Array, testY: Array, trainSize: number, testSize: number, warmupDays: number}}
 */
export function calendarHeldOutSplit(values, labels, trainFraction = 0.6, warmupDays = 0) {
  const n = values.length;
  const trainSize = Math.floor(n * trainFraction);
  const start = warmupDays > 0 && trainSize > warmupDays ? warmupDays : 0;

  // Calendar slices (nulls included) - the split boundary is a calendar index
  const calTrainX = values.slice(0, trainSize);
  const calTrainY = labels.slice(0, trainSize);
  const testX = values.slice(trainSize);
  const testY = labels.slice(trainSize);

  // Mask nulls inside the train split only, after warmup slicing on calendar
  // indices. The test split keeps nulls; they are masked at scoring time.
  const [fitX, fitY] = dropNullLabels(calTrainX.slice(start), calTrainY.slice(start));

  return {
    fitX,
    fitY,
    calTrainX,
    calTrainY,
    testX,
    testY,
    trainSize,
    testSize: n - trainSize,
    warmupDays: start,
  };
}

/**
 * Deterministic seeded block bootstrap confidence intervals for AUC and Brier.
 *
 * P2-2: Resamples contiguous 7-day blocks (not i.i.d. single-day pairs) to
 * respect daily autocorrelation in athlete workload data. Each bootstrap
 * replicate concatenates ceil(n/7) randomly-selected 7-day blocks drawn with
 * replacement from the observed sequence.
 *
 * P1-4: Rows with null labels are excluded from point estimates. When 0 injury
 * events remain, AUC and BSS are null (never a fake 0.5), since they are
 * undefined for a single-class split.
 *
 * v25 (P1-1): blocks are resampled in calendar time FIRST and missing outcomes
 * are masked only inside each resample, so a block always spans 7 consecutive
 * calendar days. With zero observed outcomes every metric is null (never a
 * fabricated 0.0000 on 0/0 observations).
 *
 * @param {number[]} predictions - predicted probabilities
 * @param {number[]} labels - binary outcomes (0/1), may contain nulls
 * @param {object} [opts]
 * @param {number} [opts.iterations=1000] - bootstrap resample count
 * @param {number} [opts.seed=42] - PRNG seed for determinism
 * @param {number} [opts.level=0.95] - confidence level (e.g. 0.95 for 95% CI)
 * @param {number} [opts.blockLength=7] - contiguous block length in days
 * @returns {{auc: {point: number|null, low: number|null, high: number|null}, brier: {point: number, low: number, high: number}, nEvents: number, nSamples: number, lowConfidence: boolean, method: string}}
 */
export function bootstrapCI(predictions, labels, opts = {}) {
  const { iterations = 1000, seed = 42, level = 0.95, blockLength = 7 } = opts;

  // v25 (P1-1): block resampling happens in CALENDAR TIME first (blocks always
  // span blockLength consecutive calendar days), and missing outcomes are
  // masked only inside each resample. Dropping missing days before sampling
  // would compress calendar time (seven remaining observations could span
  // far more than seven calendar days).
  const n = predictions.length;
  const [preds, labs] = dropNullLabels(predictions, labels);
  const m = preds.length;
  const nEvents = labs.reduce((a, b) => a + b, 0);

  const pointAuc = rocAUC(preds, labs);
  const pointBrier = m > 0 ? brierScore(preds, labs) : null;

  if (m === 0) {
    // v25: with zero observed outcomes every metric is undefined (null),
    // never a fabricated 0.0000 on 0/0 observations.
    return {
      auc: { point: null, low: null, high: null },
      brier: { point: null, low: null, high: null },
      nEvents: 0,
      nSamples: 0,
      lowConfidence: true,
      method: `${blockLength}-day block bootstrap`,
    };
  }

  // P1-4: When 0 events, AUC and BSS are undefined. Return null, never 0.5.
  // P1-3 (v29): Brier CI is computed from nonempty resamples INDEPENDENTLY of
  // AUC. When no events occur, the Brier point estimate is still defined (it
  // measures squared error against all-zero labels), so the CI proceeds through
  // the normal bootstrap path below rather than collapsing to [point, point].
  if (nEvents === 0) {
    // Fall through to the bootstrap below: Brier is defined even with 0 events.
    // AUC stays null (single-class), but Brier resamples normally.
  }

  const rng = mulberry32(seed);
  const aucSamples = [];
  const brierSamples = [];

  // P2-2: 7-day block bootstrap in calendar time. Number of blocks needed to
  // cover n calendar days.
  const numBlocks = Math.ceil(n / blockLength);
  // Pre-compute all possible contiguous block start indices
  const maxStart = Math.max(0, n - blockLength);

  for (let it = 0; it < iterations; it++) {
    const bootPred = [];
    const bootLabels = [];
    for (let b = 0; b < numBlocks; b++) {
      const start = Math.floor(rng() * (maxStart + 1));
      const end = Math.min(start + blockLength, n);
      for (let i = start; i < end; i++) {
        bootPred.push(predictions[i]);
        bootLabels.push(labels[i]);
      }
    }
    // Trim to the original calendar length for comparability, THEN mask
    // missing outcomes inside the resample (v25: mask after resampling).
    const calLen = Math.min(bootPred.length, n);
    const [bp, bl] = dropNullLabels(bootPred.slice(0, calLen), bootLabels.slice(0, calLen));
    const len = bp.length;
    if (len === 0) continue; // replicate drew only unlabeled days
    let posCount = 0;
    for (const l of bl) { if (l === 1) posCount++; }
    // Skip single-class resamples for AUC (ROC-AUC is undefined when a resample
    // contains only positives or only negatives; pushing 0.5 biases the CI).
    if (posCount > 0 && posCount < len) {
      const a = rocAUC(bp, bl);
      if (a !== null) aucSamples.push(a);
    }
    brierSamples.push(brierScore(bp, bl));
  }

  aucSamples.sort((a, b) => a - b);
  brierSamples.sort((a, b) => a - b);

  const alpha = (1 - level) / 2;

  let aucLow = pointAuc;
  let aucHigh = pointAuc;
  if (aucSamples.length > 0) {
    const aucLoIdx = Math.floor(alpha * aucSamples.length);
    const aucHiIdx = Math.min(aucSamples.length - 1, Math.ceil((1 - alpha) * aucSamples.length) - 1);
    aucLow = aucSamples[aucLoIdx];
    aucHigh = aucSamples[aucHiIdx];
  }

  let brierLow = pointBrier;
  let brierHigh = pointBrier;
  if (brierSamples.length > 0) {
    const brierLoIdx = Math.floor(alpha * brierSamples.length);
    const brierHiIdx = Math.min(brierSamples.length - 1, Math.ceil((1 - alpha) * brierSamples.length) - 1);
    brierLow = brierSamples[brierLoIdx];
    brierHigh = brierSamples[brierHiIdx];
  }

  // P1-3 (v29): low-confidence flag gates on BOTH classes. Fewer than 10
  // positives OR fewer than 10 negatives (including the 12/12 all-positive
  // case) means a class is too sparse for reliable inference. Also flags when
  // the AUC CI is wide.
  const nNonEvents = m - nEvents;
  const lowConfidence = nEvents < 10 || nNonEvents < 10
    || (aucHigh !== null && aucLow !== null && (aucHigh - aucLow) > 0.25);

  return {
    auc: { point: pointAuc, low: aucLow, high: aucHigh },
    brier: { point: pointBrier, low: brierLow, high: brierHigh },
    nEvents,
    nSamples: m,
    lowConfidence,
    method: `${blockLength}-day block bootstrap`,
  };
}

/**
 * Leave-One-Athlete-Out Cross-Validation (LOAO-CV).
 * For each athlete, train the logistic model on all OTHER athletes'
 * full seasons, then evaluate on the completely unseen held-out athlete.
 * This tests true cross-athlete generalization: the model has never seen
 * the test athlete's data during fitting.
 *
 * @param {object[]} athleteData - array of { acwrValues: number[], labels: number[], name?: string }
 * @param {object} [opts]
 * @param {object} [opts.fitOpts] - options passed to fitLogisticRegression
 * @param {number} [opts.bootstrapIterations=1000] - bootstrap CI iterations
 * @param {number} [opts.bootstrapSeed=42] - bootstrap PRNG seed
 * @returns {object[]} per-athlete results with metrics and bootstrap CIs
 */
export function loaoCrossValidate(athleteData, opts = {}) {
  const { fitOpts = {}, bootstrapIterations = 1000, bootstrapSeed = 42, warmupDays = 0 } = opts;
  // v24: LOAO is undefined with fewer than 2 athletes (zero training
  // athletes would fabricate scores). Return no results instead.
  if (!Array.isArray(athleteData) || athleteData.length < 2) return [];
  const results = [];

  for (let i = 0; i < athleteData.length; i++) {
    const testAthlete = athleteData[i];
    const trainAthletes = athleteData.filter((_, j) => j !== i);

    // Pool training data from all other athletes (excluding optional warm-up days)
    const trainX = [];
    const trainY = [];
    for (const a of trainAthletes) {
      const start = warmupDays > 0 && a.labels.length > warmupDays ? warmupDays : 0;
      trainX.push(...a.acwrValues.slice(start));
      trainY.push(...a.labels.slice(start));
    }

    const testStart = warmupDays > 0 && testAthlete.labels.length > warmupDays ? warmupDays : 0;
    const testX = testAthlete.acwrValues.slice(testStart);
    const labels = testAthlete.labels.slice(testStart);

    const coef = fitLogisticRegression(trainX, trainY, fitOpts);
    const predicted = predictRisks(testX, coef);

    const ci = bootstrapCI(predicted, labels, {
      iterations: bootstrapIterations,
      seed: bootstrapSeed + i,
    });
    const baselineBrier = causalReferenceBrier(trainY, labels);
    // P2-1 (v29): mask null outcomes before prevalence and ECE. Raw trainY
    // and labels can contain nulls; without masking, nulls coerce to 0 in
    // the prevalence sum and in computeCalibrationCurve's sumActual,
    // fabricating a lower prevalence and a non-zero ECE on missing days.
    const [trainYMasked] = dropNullLabels(trainY);
    const [predMasked, labelsMasked] = dropNullLabels(predicted, labels);
    const trainPrevalence = trainYMasked.length > 0 ? trainYMasked.reduce((a, b) => a + b, 0) / trainYMasked.length : 0;
    const calCurve = computeCalibrationCurve(predMasked, labelsMasked, 10);

    results.push({
      name: testAthlete.name || `Athlete ${i + 1}`,
      coef,
      predicted,
      actual: labels,
      auc: ci.auc.point,
      aucCI: ci.auc,
      brier: ci.brier.point,
      brierCI: ci.brier,
      baselineBrier,
      trainPrevalence,
      bss: brierSkillScore(ci.brier.point, baselineBrier),
      ece: calCurve.ece,
      calibrationCurve: calCurve.bins,
      beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
      nEvents: ci.nEvents,
      nSamples: ci.nSamples,
      lowConfidence: ci.lowConfidence,
      trainAthleteCount: trainAthletes.length,
    });
  }

  return results;
}

/**
 * Base-rate baseline Brier score: the Brier score achieved by always
 * predicting the observed injury base rate.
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
 * Causal training-prevalence reference Brier score: mean((p_train - testY)^2),
 * where p_train is computed strictly from training labels with zero future leakage.
 *
 * @param {number[]} trainLabels - binary training labels (0/1)
 * @param {number[]} testLabels - binary test labels (0/1)
 * @returns {number} causal climatology reference Brier score on testLabels
 */
export function causalReferenceBrier(trainLabels, testLabels) {
  if (!Array.isArray(testLabels) || testLabels.length === 0) return 0;
  // P1-4: Exclude null labels from each array independently (different lengths)
  const tr = Array.isArray(trainLabels) ? trainLabels.filter((v) => v !== null && v !== undefined) : [];
  const te = testLabels.filter((v) => v !== null && v !== undefined);
  if (te.length === 0) return 0;
  const pTrain = tr.length > 0
    ? tr.reduce((a, b) => a + b, 0) / tr.length
    : 0;
  let sum = 0;
  for (const l of te) {
    const diff = pTrain - l;
    sum += diff * diff;
  }
  return sum / te.length;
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
 * Drop entries where the label is null from parallel arrays.
 * P1-4: null injury labels are excluded from training and evaluation,
 * never coerced to 0.
 *
 * @param {Array[]} arrays - parallel arrays (last one is labels)
 * @returns {Array[]} filtered parallel arrays
 */
export function dropNullLabels(...arrays) {
  const labels = arrays[arrays.length - 1];
  const keep = [];
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== null && labels[i] !== undefined) keep.push(i);
  }
  return arrays.map((arr) => keep.map((i) => arr[i]));
}

/**
 * Outcome-label coverage statistics for one split.
 * v25 (P1-1): fitting and scoring are gated on these stats so an empty or
 * single-class split never yields invented metrics.
 *
 * @param {Array} labels - binary labels, may contain null/undefined
 * @returns {{observed: number, events: number, hasBothClasses: boolean}}
 */
export function labelStats(labels) {
  const clean = (Array.isArray(labels) ? labels : []).filter((v) => v === 0 || v === 1);
  const events = clean.reduce((a, b) => a + b, 0);
  return {
    observed: clean.length,
    events,
    hasBothClasses: clean.length > 0 && events > 0 && events < clean.length,
  };
}

/**
 * Compute ROC-AUC using the trapezoidal rule.
 * AUC = probability that a random positive ranks above a random negative.
 *
 * P1-4: Returns null (not a fake 0.5) when there are 0 positives or 0
 * negatives, since AUC is undefined in that case.
 *
 * @param {number[]} scores - predicted scores/probabilities
 * @param {number[]} labels - binary labels (0 or 1)
 * @returns {number|null} AUC in [0, 1], or null when undefined
 */
export function rocAUC(scores, labels) {
  if (scores.length !== labels.length) {
    throw new Error('scores and labels must have same length');
  }
  const n = scores.length;
  if (n === 0) return null;

  // Count positives and negatives
  let pos = 0;
  let neg = 0;
  for (const l of labels) {
    if (l === 1) pos++;
    else neg++;
  }
  if (pos === 0 || neg === 0) return null; // P1-4: undefined, return null not 0.5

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
 * P1-3 (v29): undefined fractional metrics return null (displayed as N/A),
 * never 0.000 on a 0/0 denominator. Precision is null when no positive
 * predictions were made (tp+fp=0); recall is null when there are no actual
 * positives (tp+fn=0); F1 is null when either input is null.
 *
 * @param {number[]} scores - predicted probabilities
 * @param {number[]} labels - binary labels
 * @param {number} threshold - classification threshold
 * @returns {{precision: number|null, recall: number|null, f1: number|null, tp: number, fp: number, tn: number, fn: number}}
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
  const precision = tp + fp === 0 ? null : tp / (tp + fp);
  const recall = tp + fn === 0 ? null : tp / (tp + fn);
  const f1 = precision === null || recall === null || precision + recall === 0
    ? null
    : (2 * precision * recall) / (precision + recall);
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
  if (pos === 0 || neg === 0) return { fpr: [], tpr: [], thresholds: [] };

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
 * Compute a deterministic out-of-sample binned calibration curve.
 * Groups predictions into equal-width bins over [0, 1], computing the
 * mean predicted probability and observed event frequency per bin.
 * Used for publication-grade reliability diagrams.
 *
 * @param {number[]} predicted - predicted probabilities in [0, 1]
 * @param {number[]} actual - binary outcomes (0/1)
 * @param {number} [numBins=10] - number of equal-width bins
 * @returns {{bins: {bin: number, binLower: number, binUpper: number, meanPredicted: number, observedFreq: number, count: number}[], ece: number}}
 */
export function computeCalibrationCurve(predicted, actual, numBins = 10) {
  if (predicted.length !== actual.length) {
    throw new Error('predicted and actual must have same length');
  }
  const bins = [];
  for (let b = 0; b < numBins; b++) {
    bins.push({
      bin: b,
      binLower: b / numBins,
      binUpper: (b + 1) / numBins,
      sumPred: 0,
      sumActual: 0,
      count: 0,
    });
  }
  for (let i = 0; i < predicted.length; i++) {
    let b = Math.floor(predicted[i] * numBins);
    if (b >= numBins) b = numBins - 1;
    if (b < 0) b = 0;
    bins[b].sumPred += predicted[i];
    bins[b].sumActual += actual[i];
    bins[b].count++;
  }
  const nonEmpty = bins
    .filter((b) => b.count > 0)
    .map((b) => ({
      bin: b.bin,
      binLower: b.binLower,
      binUpper: b.binUpper,
      meanPredicted: b.sumPred / b.count,
      observedFreq: b.sumActual / b.count,
      count: b.count,
    }));

  // ECE: weighted average of |meanPredicted - observedFreq| across bins
  let ece = 0;
  const n = predicted.length;
  if (n > 0) {
    for (const b of nonEmpty) {
      ece += (b.count / n) * Math.abs(b.meanPredicted - b.observedFreq);
    }
  }

  return { bins: nonEmpty, ece };
}

/**
 * Compute the Brier Skill Score (BSS) against a climatology reference.
 * BSS = 1 - (modelBrier / climatologyBrier).
 * BSS > 0 means the model beats climatology; BSS = 1 is perfect.
 *
 * P1-4: Returns null when either input is null (e.g. 0 events in split).
 * P1-3 (v29): Returns null (not 0) when the reference Brier is zero or
 * negative, since BSS is undefined with a zero denominator. BSS is defined
 * whenever both Brier scores are finite and the reference is positive,
 * independently of whether AUC is defined.
 *
 * @param {number|null} modelBrier - model Brier score
 * @param {number|null} climatologyBrier - climatology (base-rate) Brier score
 * @returns {number|null} Brier Skill Score (can be negative), or null
 */
export function brierSkillScore(modelBrier, climatologyBrier) {
  if (modelBrier === null || modelBrier === undefined) return null;
  if (climatologyBrier === null || climatologyBrier === undefined) return null;
  if (!Number.isFinite(modelBrier) || !Number.isFinite(climatologyBrier)) return null;
  if (!(climatologyBrier > 0)) return null;
  return 1 - modelBrier / climatologyBrier;
}

/**
 * Compute the Expected Calibration Error (ECE).
 * ECE = sum over bins of (binCount / n) * |meanPredicted - observedFreq|.
 * Lower is better; 0 is perfectly calibrated.
 *
 * @param {number[]} predicted - predicted probabilities
 * @param {number[]} actual - binary outcomes (0/1)
 * @param {number} [numBins=10] - number of equal-width bins
 * @returns {number} ECE in [0, 1]
 */
export function expectedCalibrationError(predicted, actual, numBins = 10) {
  return computeCalibrationCurve(predicted, actual, numBins).ece;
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
 * Temporal held-out evaluation: fit logistic regression on the first
 * `trainFraction` of chronologically ordered data (earliest days), then
 * evaluate all metrics out-of-sample on the strictly future held-out
 * portion. Includes deterministic bootstrap 95% confidence intervals
 * and a low-confidence flag for small event counts or wide intervals.
 *
 * @param {number[]} acwrValues - ACWR values in chronological order
 * @param {number[]} injuryLabels - binary labels in chronological order
 * @param {object} [opts]
 * @param {number[]} [opts.thresholds=[0.1, 0.2, 0.3]]
 * @param {number} [opts.trainFraction=0.6]
 * @param {object} [opts.fitOpts] - options passed to fitLogisticRegression
 * @param {number} [opts.bootstrapIterations=1000]
 * @param {number} [opts.bootstrapSeed=42]
 * @returns {object} evaluation metrics with bootstrap CIs
 */
export function evaluateModelHeldOut(acwrValues, injuryLabels, opts = {}) {
  const {
    thresholds = [0.1, 0.2, 0.3],
    trainFraction = 0.6,
    fitOpts = {},
    bootstrapIterations = 1000,
    bootstrapSeed = 42,
    warmupDays = 0,
  } = opts;

  // v26 (P1): calendar-first split. Split the FULL calendar first (nulls
  // included), then mask nulls inside the train split for fitting. The test
  // split keeps nulls; they are masked only when scoring display metrics.
  // This matches the live app's evaluateHeldOut semantics exactly.
  const {
    fitX: fitTrainX,
    fitY: fitTrainY,
    testX,
    testY,
    trainSize,
    testSize,
    warmupDays: start,
  } = calendarHeldOutSplit(acwrValues, injuryLabels, trainFraction, warmupDays);

  // v25 (P1-1): gate fitting and scoring separately. An empty or single-class
  // training split cannot support a fit (no model output at all); an empty
  // test split cannot support scored metrics (nulls, never 0.0000 on 0/0).
  const trainStats = labelStats(fitTrainY);
  const testStats = labelStats(testY);
  const hasFit = trainStats.hasBothClasses;
  const hasTest = testStats.observed > 0;

  // Fit on post-warm-up training data only (earliest days, zero future leakage)
  const coef = hasFit ? fitLogisticRegression(fitTrainX, fitTrainY, fitOpts) : null;

  // Evaluate out-of-sample on strictly future held-out test data.
  // Predictions cover the full test calendar slice; nulls are masked for scoring.
  const predicted = hasFit ? predictRisks(testX, coef) : [];
  const [pMasked, yMasked] = hasFit ? dropNullLabels(predicted, testY) : [[], []];
  const ci = hasFit && hasTest
    ? bootstrapCI(predicted, testY, { iterations: bootstrapIterations, seed: bootstrapSeed })
    : {
        auc: { point: null, low: null, high: null },
        brier: { point: null, low: null, high: null },
        nEvents: testStats.events,
        nSamples: testStats.observed,
        lowConfidence: true,
        method: '7-day block bootstrap',
      };
  const baselineBrier = hasFit && hasTest ? causalReferenceBrier(fitTrainY, testY) : null;
  const trainPrevalence = hasFit && fitTrainY.length > 0 ? fitTrainY.reduce((a, b) => a + b, 0) / fitTrainY.length : null;
  const curve = hasFit && hasTest ? rocCurve(pMasked, yMasked) : { fpr: [], tpr: [], thresholds: [] };
  const bins = hasFit && hasTest ? calibrationBins(pMasked, yMasked, 10) : [];
  const calCurve = hasFit && hasTest ? computeCalibrationCurve(pMasked, yMasked, 10) : { bins: [], ece: null };
  // P1-4: When 0 events in the evaluation split, BSS is null (not a fake number)
  const bss = brierSkillScore(ci.brier.point, baselineBrier);
  const prAtThresholds = hasFit && hasTest
    ? thresholds.map((t) => ({
        threshold: t,
        ...precisionRecallAtThreshold(pMasked, yMasked, t),
      }))
    : thresholds.map((t) => ({ threshold: t, precision: null, recall: null, f1: null, tp: 0, fp: 0, tn: 0, fn: 0 }));

  return {
    coef,
    predicted,
    actual: hasFit ? testY : [],
    brier: ci.brier.point,
    brierCI: ci.brier,
    baselineBrier,
    trainPrevalence,
    bss,
    ece: calCurve.ece,
    calibrationCurve: calCurve.bins,
    beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
    auc: ci.auc.point,
    aucCI: ci.auc,
    nEvents: ci.nEvents,
    nSamples: ci.nSamples,
    lowConfidence: ci.lowConfidence,
    curve,
    bins,
    prAtThresholds,
    trainSize,
    fitTrainSize: fitTrainY.length,
    testSize,
    warmupDays: start,
    splitType: 'temporal',
    hasFit,
    hasTest,
    trainObserved: trainStats.observed,
    trainEvents: trainStats.events,
    testObserved: testStats.observed,
    testEvents: testStats.events,
  };
}

/* ============================================================
   Multi-Feature Workload Logistic Model
   Strictly causal features:
     [1, acwr - 1, (acwr - 1)^2, causalFatigue14 - 1, max(0, causalMonotony7 - 1.5)]
   ============================================================ */

/**
 * Build the 5-element multi-feature workload vector for a single day.
 * All inputs must be strictly causal (computed using only days 0..d).
 *
 * @param {number} acwr - causal EWMA ACWR
 * @param {number} fatigue14 - causal 14-day EWMA of normalized load
 * @param {number} monotony7 - causal trailing 7-day Foster (1998) training monotony
 * @returns {number[]} [1, acwr - 1, (acwr - 1)^2, fatigue14 - 1, max(0, monotony7 - 1.5)]
 */
export function multiFeatures(acwr, fatigue14, monotony7) {
  const x = acwr - 1.0;
  return [1, x, x * x, fatigue14 - 1.0, Math.max(0, monotony7 - 1.5)];
}

/**
 * Build a full daily feature matrix from causal ACWR, 14-day fatigue,
 * and 7-day Foster (1998) monotony series.
 *
 * @param {(number|null)[]} acwrSeries
 * @param {number[]} fatigueSeries
 * @param {number[]} monotonySeries
 * @returns {number[][]} feature matrix (n x 5)
 */
export function buildMultiFeatureMatrix(acwrSeries, fatigueSeries, monotonySeries) {
  const n = acwrSeries.length;
  const matrix = new Array(n);
  for (let i = 0; i < n; i++) {
    const acwr = acwrSeries[i] === null ? 1.0 : acwrSeries[i];
    matrix[i] = multiFeatures(acwr, fatigueSeries[i], monotonySeries[i]);
  }
  return matrix;
}

/**
 * Predict injury probability for a single feature vector given weight vector.
 *
 * @param {number[]} features
 * @param {number[]} weights
 * @returns {number} probability in (0, 1)
 */
export function multiFeatureRisk(features, weights) {
  let z = 0;
  for (let j = 0; j < features.length; j++) {
    z += weights[j] * features[j];
  }
  return sigmoid(z);
}

/**
 * Predict injury probabilities for a matrix of feature vectors.
 *
 * @param {number[][]} featureMatrix
 * @param {number[]} weights
 * @returns {number[]}
 */
export function predictMultiFeatureRisks(featureMatrix, weights) {
  return featureMatrix.map((row) => multiFeatureRisk(row, weights));
}

/**
 * Deterministic L2-regularized batch gradient descent for multi-feature
 * logistic regression. Does not regularize the intercept term w[0].
 *
 * @param {number[][]} featureMatrix - n x p matrix (row[0] should be bias 1)
 * @param {number[]} labels - binary injury labels (0/1)
 * @param {object} [opts]
 * @param {number} [opts.learningRate=0.1]
 * @param {number} [opts.iterations=2000]
 * @param {number} [opts.l2=0.01]
 * @returns {number[]} fitted weight vector of length p
 */
export function fitMultiFeatureLogistic(featureMatrix, labels, opts = {}) {
  const { learningRate = 0.1, iterations = 2000, l2 = 0.01 } = opts;
  // P1-4: Exclude null labels before fitting
  const [X, y] = dropNullLabels(featureMatrix, labels);
  const n = X.length;
  if (n === 0) {
    return [0, 0, 0, 0, 0];
  }
  const p = X[0].length;
  const w = new Array(p).fill(0);

  for (let iter = 0; iter < iterations; iter++) {
    const grad = new Array(p).fill(0);
    for (let i = 0; i < n; i++) {
      const row = X[i];
      let z = 0;
      for (let j = 0; j < p; j++) {
        z += w[j] * row[j];
      }
      const err = sigmoid(z) - y[i];
      for (let j = 0; j < p; j++) {
        grad[j] += err * row[j];
      }
    }
    // Average gradient + L2 regularization (skip intercept w[0])
    w[0] -= learningRate * (grad[0] / n);
    for (let j = 1; j < p; j++) {
      w[j] -= learningRate * (grad[j] / n + l2 * w[j]);
    }
  }

  return w;
}

/**
 * Temporal held-out evaluation for the Multi-Feature Workload Logistic Model.
 * Fits ONLY on the earliest `trainFraction` chronological days (zero future
 * leakage), then evaluates strictly out-of-sample on future days with
 * deterministic 95% bootstrap confidence intervals.
 *
 * @param {number[][]} featureMatrix - chronological n x p feature matrix
 * @param {number[]} injuryLabels - chronological binary labels (0/1)
 * @param {object} [opts]
 * @param {number[]} [opts.thresholds=[0.1, 0.2, 0.3]]
 * @param {number} [opts.trainFraction=0.6]
 * @param {object} [opts.fitOpts]
 * @param {number} [opts.bootstrapIterations=1000]
 * @param {number} [opts.bootstrapSeed=42]
 * @returns {object} evaluation metrics with bootstrap CIs
 */
export function evaluateMultiFeatureHeldOut(featureMatrix, injuryLabels, opts = {}) {
  const {
    thresholds = [0.1, 0.2, 0.3],
    trainFraction = 0.6,
    fitOpts = {},
    bootstrapIterations = 1000,
    bootstrapSeed = 42,
    warmupDays = 0,
  } = opts;

  // v26 (P1): calendar-first split (see evaluateModelHeldOut). Split the full
  // calendar first, then mask nulls inside the train split for fitting.
  const {
    fitX: fitTrainX,
    fitY: fitTrainY,
    testX,
    testY,
    trainSize,
    testSize,
    warmupDays: start,
  } = calendarHeldOutSplit(featureMatrix, injuryLabels, trainFraction, warmupDays);

  // v25 (P1-1): gate fitting and scoring separately (see evaluateModelHeldOut).
  const trainStats = labelStats(fitTrainY);
  const testStats = labelStats(testY);
  const hasFit = trainStats.hasBothClasses;
  const hasTest = testStats.observed > 0;

  const weights = hasFit ? fitMultiFeatureLogistic(fitTrainX, fitTrainY, fitOpts) : null;
  const predicted = hasFit ? predictMultiFeatureRisks(testX, weights) : [];
  const [pMasked, yMasked] = hasFit ? dropNullLabels(predicted, testY) : [[], []];
  const ci = hasFit && hasTest
    ? bootstrapCI(predicted, testY, {
        iterations: bootstrapIterations,
        seed: bootstrapSeed,
      })
    : {
        auc: { point: null, low: null, high: null },
        brier: { point: null, low: null, high: null },
        nEvents: testStats.events,
        nSamples: testStats.observed,
        lowConfidence: true,
        method: '7-day block bootstrap',
      };
  const baselineBrier = hasFit && hasTest ? causalReferenceBrier(fitTrainY, testY) : null;
  const trainPrevalence = hasFit && fitTrainY.length > 0 ? fitTrainY.reduce((a, b) => a + b, 0) / fitTrainY.length : null;
  const curve = hasFit && hasTest ? rocCurve(pMasked, yMasked) : { fpr: [], tpr: [], thresholds: [] };
  const bins = hasFit && hasTest ? calibrationBins(pMasked, yMasked, 10) : [];
  const calCurve = hasFit && hasTest ? computeCalibrationCurve(pMasked, yMasked, 10) : { bins: [], ece: null };
  // P1-4: When 0 events in the evaluation split, BSS is null
  const bss = brierSkillScore(ci.brier.point, baselineBrier);
  const prAtThresholds = hasFit && hasTest
    ? thresholds.map((t) => ({
        threshold: t,
        ...precisionRecallAtThreshold(pMasked, yMasked, t),
      }))
    : thresholds.map((t) => ({ threshold: t, precision: null, recall: null, f1: null, tp: 0, fp: 0, tn: 0, fn: 0 }));

  return {
    weights,
    predicted,
    actual: hasFit ? testY : [],
    brier: ci.brier.point,
    brierCI: ci.brier,
    baselineBrier,
    trainPrevalence,
    bss,
    ece: calCurve.ece,
    calibrationCurve: calCurve.bins,
    beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
    auc: ci.auc.point,
    aucCI: ci.auc,
    nEvents: ci.nEvents,
    nSamples: ci.nSamples,
    lowConfidence: ci.lowConfidence,
    curve,
    bins,
    prAtThresholds,
    trainSize,
    fitTrainSize: fitTrainY.length,
    testSize,
    warmupDays: start,
    splitType: 'temporal',
    modelType: 'multi-feature',
    hasFit,
    hasTest,
    trainObserved: trainStats.observed,
    trainEvents: trainStats.events,
    testObserved: testStats.observed,
    testEvents: testStats.events,
  };
}

/**
 * Leave-One-Athlete-Out Cross-Validation (LOAO-CV) for the Multi-Feature
 * Workload Logistic Model. For each athlete, fits strictly on the other
 * athletes' causal feature matrices and labels, then evaluates on the
 * completely unseen held-out athlete.
 *
 * @param {object[]} athleteData - array of { featureMatrix: number[][], labels: number[], name?: string }
 * @param {object} [opts]
 * @param {object} [opts.fitOpts]
 * @param {number} [opts.bootstrapIterations=1000]
 * @param {number} [opts.bootstrapSeed=42]
 * @param {number} [opts.warmupDays=0]
 * @returns {object[]} per-athlete LOAO results with bootstrap CIs
 */
export function loaoCrossValidateMultiFeature(athleteData, opts = {}) {
  const { fitOpts = {}, bootstrapIterations = 1000, bootstrapSeed = 42, warmupDays = 0 } = opts;
  // v24: LOAO is undefined with fewer than 2 athletes (zero training
  // athletes would fabricate scores). Return no results instead.
  if (!Array.isArray(athleteData) || athleteData.length < 2) return [];
  const results = [];

  for (let i = 0; i < athleteData.length; i++) {
    const testAthlete = athleteData[i];
    const trainAthletes = athleteData.filter((_, j) => j !== i);

    const trainX = [];
    const trainY = [];
    for (const a of trainAthletes) {
      const start = warmupDays > 0 && a.labels.length > warmupDays ? warmupDays : 0;
      trainX.push(...a.featureMatrix.slice(start));
      trainY.push(...a.labels.slice(start));
    }

    const testStart = warmupDays > 0 && testAthlete.labels.length > warmupDays ? warmupDays : 0;
    const testX = testAthlete.featureMatrix.slice(testStart);
    const labels = testAthlete.labels.slice(testStart);

    const weights = fitMultiFeatureLogistic(trainX, trainY, fitOpts);
    const predicted = predictMultiFeatureRisks(testX, weights);

    const ci = bootstrapCI(predicted, labels, {
      iterations: bootstrapIterations,
      seed: bootstrapSeed + i,
    });
    const baselineBrier = causalReferenceBrier(trainY, labels);
    // P2-1 (v29): mask null outcomes before prevalence and ECE (see
    // loaoCrossValidate above for the rationale).
    const [trainYMasked] = dropNullLabels(trainY);
    const [predMasked, labelsMasked] = dropNullLabels(predicted, labels);
    const trainPrevalence = trainYMasked.length > 0 ? trainYMasked.reduce((a, b) => a + b, 0) / trainYMasked.length : 0;
    const calCurve = computeCalibrationCurve(predMasked, labelsMasked, 10);

    results.push({
      name: testAthlete.name || `Athlete ${i + 1}`,
      weights,
      predicted,
      actual: labels,
      auc: ci.auc.point,
      aucCI: ci.auc,
      brier: ci.brier.point,
      brierCI: ci.brier,
      baselineBrier,
      trainPrevalence,
      bss: brierSkillScore(ci.brier.point, baselineBrier),
      ece: calCurve.ece,
      calibrationCurve: calCurve.bins,
      beatsBaseline: ci.brier.point !== null && baselineBrier !== null ? ci.brier.point < baselineBrier : null,
      nEvents: ci.nEvents,
      nSamples: ci.nSamples,
      lowConfidence: ci.lowConfidence,
      trainAthleteCount: trainAthletes.length,
      modelType: 'multi-feature',
    });
  }

  return results;
}
