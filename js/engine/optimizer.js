/**
 * Rotation / Tapering Optimizer
 *
 * Interactive "What-If Next 7 Days" session planner.
 * Given a current load history and target ACWR zone, suggests daily
 * load caps for the next 7 days to bring a red-zone athlete back into
 * the sweet spot (0.8 - 1.3 ACWR) without losing fitness.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewma, ewmaACWR, LAMBDA_ACUTE, LAMBDA_CHRONIC } from './ewma.js';
import { banister } from './banister.js';
import {
  sigmoid, acwrFeatures, multiFeatures,
} from './injury-risk.js';
import { computeFatigueSeries, computeMonotonySeries } from './datasets.js';

export const SWEET_SPOT_MIN = 0.8;
export const SWEET_SPOT_MAX = 1.3;
export const DANGER_ZONE = 1.5;

/**
 * Project EWMA ACWR forward given existing loads and planned future loads.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {number[]} plannedLoads - next N days of planned loads
 * @returns {number[]} projected ACWR for each planned day
 */
export function projectACWR(historicalLoads, plannedLoads) {
  const all = [...historicalLoads, ...plannedLoads];
  const acute = ewma(all, LAMBDA_ACUTE);
  const chronic = ewma(all, LAMBDA_CHRONIC);
  const hLen = historicalLoads.length;
  const result = [];
  for (let i = hLen; i < all.length; i++) {
    result.push(chronic[i] === 0 ? null : acute[i] / chronic[i]);
  }
  return result;
}

/**
 * Project Banister fitness/fatigue forward.
 *
 * @param {number[]} historicalLoads
 * @param {number[]} plannedLoads
 * @param {object} [opts] - banister options
 * @returns {{fitness: number[], fatigue: number[], readiness: number[]}}
 */
export function projectBanister(historicalLoads, plannedLoads, opts = {}) {
  const all = [...historicalLoads, ...plannedLoads];
  const full = banister(all, opts);
  const hLen = historicalLoads.length;
  return {
    fitness: full.fitness.slice(hLen),
    fatigue: full.fatigue.slice(hLen),
    readiness: full.readiness.slice(hLen),
  };
}

/**
 * Suggest daily load caps for the next 7 days to bring ACWR into the
 * sweet spot while preserving fitness.
 *
 * Strategy:
 *   1. Compute current EWMA ACWR from history.
 *   2. Determine a target ACWR:
 *      - Above sweet spot: target just below targetMax (gradual reduction)
 *      - Below sweet spot: target just above targetMin (gradual build)
 *      - Inside sweet spot: maintain current ACWR
 *   3. For each future day, binary-search the load that steers projected
 *      ACWR toward the target.
 *   4. Enforce a minimum load floor to avoid fitness decay.
 *
 * @param {number[]} historicalLoads - past daily loads (at least 28 days recommended)
 * @param {object} [opts]
 * @param {number} [opts.days=7] - planning horizon
 * @param {number} [opts.targetMax=1.3] - target ACWR ceiling
 * @param {number} [opts.targetMin=0.8] - target ACWR floor
 * @param {number} [opts.floorPct=0.3] - min load as fraction of recent avg
 * @param {number} [opts.maxCap] - absolute max daily load cap
 * @param {number} [opts.maxDailyChangePct=0.35] - max day-over-day load change (smoothness cap)
 * @returns {{plan: object[], finalACWR: number|null, fitnessPreserved: boolean, message: string}}
 */
export function suggestTaper(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetMax = SWEET_SPOT_MAX,
    targetMin = SWEET_SPOT_MIN,
    floorPct = 0.3,
    maxCap,
    maxDailyChangePct = 0.35,
  } = opts;

  if (!Array.isArray(historicalLoads) || historicalLoads.length === 0) {
    return {
      plan: [],
      finalACWR: null,
      fitnessPreserved: false,
      message: 'No historical load data provided.',
    };
  }

  const hLen = historicalLoads.length;

  // Current EWMA states
  const acuteHist = ewma(historicalLoads, LAMBDA_ACUTE);
  const chronicHist = ewma(historicalLoads, LAMBDA_CHRONIC);
  let acuteState = acuteHist[hLen - 1];
  let chronicState = chronicHist[hLen - 1];

  const currentACWR = chronicState === 0 ? null : acuteState / chronicState;

  // Use the chronic EWMA state as the base load for floor/cap calculation.
  // This represents the long-term average load and is robust to short-term
  // spikes (e.g. a red-zone tournament week) or drops (e.g. a rest week).
  let baseAvg = chronicState;

  // Fix zero-load trap: when chronic state is zero or near-zero (e.g.
  // after a full rest week), fall back to the broader historical average
  // so the rebuild starts from a sensible non-zero base load.
  if (baseAvg < 1) {
    const nonZeroLoads = historicalLoads.filter((l) => l > 0);
    baseAvg = nonZeroLoads.length > 0
      ? nonZeroLoads.reduce((a, b) => a + b, 0) / nonZeroLoads.length
      : 100;
  }

  const loadFloor = Math.max(baseAvg * floorPct, 1);
  const absMax = maxCap ?? baseAvg * 2.0;

  // Last historical load for smoothness anchoring. If the last load is
  // an extreme outlier (> 3x chronic base), use the chronic base instead
  // to avoid anchoring the smoothness cap to a spike.
  const rawLastLoad = historicalLoads[hLen - 1];
  const lastLoad = rawLastLoad > 0 && rawLastLoad <= baseAvg * 3
    ? rawLastLoad
    : baseAvg;

  // Current fitness for preservation check
  const histBanister = banister(historicalLoads);
  const currentFitness = histBanister.fitness[hLen - 1];

  // Determine target ACWR for the plan
  let targetACWR;
  if (currentACWR === null) {
    targetACWR = 1.0;
  } else if (currentACWR > targetMax) {
    // Above sweet spot: aim just below the ceiling for gradual reduction
    targetACWR = targetMax - 0.05;
  } else if (currentACWR < targetMin) {
    // Below sweet spot: aim just above the floor for gradual build
    targetACWR = targetMin + 0.05;
  } else {
    // Inside sweet spot: maintain current ACWR
    targetACWR = currentACWR;
  }

  const plan = [];
  let projectedAcute = acuteState;
  let projectedChronic = chronicState;
  let prevLoad = lastLoad;

  for (let d = 0; d < days; d++) {
    // Binary search for the load that steers ACWR toward targetACWR.
    // Higher load -> higher ACWR (monotonic), so binary search is valid.
    let lo = loadFloor;
    let hi = absMax;
    let bestLoad = loadFloor;

    for (let iter = 0; iter < 50; iter++) {
      const mid = (lo + hi) / 2;
      const nextAcute = LAMBDA_ACUTE * mid + (1 - LAMBDA_ACUTE) * projectedAcute;
      const nextChronic = LAMBDA_CHRONIC * mid + (1 - LAMBDA_CHRONIC) * projectedChronic;
      const nextACWR = nextChronic === 0 ? 0 : nextAcute / nextChronic;
      if (nextACWR < targetACWR) {
        bestLoad = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    // Enforce smooth daily ramp/taper: limit day-over-day change to
    // maxDailyChangePct of the previous day's load. This prevents jarring
    // jumps (e.g. 427 -> 804 on Day 1) and ensures danger-zone tapers
    // monotonically reduce load rather than climb.
    const maxChange = prevLoad * maxDailyChangePct;
    const smoothMin = Math.max(loadFloor, prevLoad - maxChange);
    const smoothMax = Math.min(absMax, prevLoad + maxChange);

    let suggestedLoad = Math.max(smoothMin, Math.min(smoothMax, bestLoad));

    // When the current projected ACWR is in the danger zone (> DANGER_ZONE),
    // enforce monotonic reduction so load does not increase while still in danger.
    // Once projected ACWR drops to or below DANGER_ZONE, allow the binary search
    // to stabilize load inside the sweet spot without overshooting into undertraining.
    const currentProjectedACWR = projectedChronic === 0 ? null : projectedAcute / projectedChronic;
    if (currentProjectedACWR !== null && currentProjectedACWR > DANGER_ZONE) {
      suggestedLoad = Math.min(suggestedLoad, prevLoad);
    }

    // Clamp to [loadFloor, absMax] and round to 1 decimal for practicality
    suggestedLoad = Math.round(Math.max(loadFloor, Math.min(absMax, suggestedLoad)) * 10) / 10;

    // Update projected states
    projectedAcute = LAMBDA_ACUTE * suggestedLoad + (1 - LAMBDA_ACUTE) * projectedAcute;
    projectedChronic = LAMBDA_CHRONIC * suggestedLoad + (1 - LAMBDA_CHRONIC) * projectedChronic;
    const projectedDayACWR = projectedChronic === 0 ? null : projectedAcute / projectedChronic;

    plan.push({
      day: d + 1,
      suggestedLoad,
      projectedACWR: projectedDayACWR,
      zone: projectedDayACWR === null ? 'unknown'
        : projectedDayACWR < targetMin ? 'low'
        : projectedDayACWR <= targetMax ? 'sweet'
        : projectedDayACWR <= DANGER_ZONE ? 'caution'
        : 'danger',
    });

    prevLoad = suggestedLoad;
  }

  const finalACWR = plan.length > 0 ? plan[plan.length - 1].projectedACWR : currentACWR;

  // Check fitness preservation
  const plannedLoads = plan.map((p) => p.suggestedLoad);
  const projB = projectBanister(historicalLoads, plannedLoads);
  const finalFitness = projB.fitness.length > 0
    ? projB.fitness[projB.fitness.length - 1]
    : currentFitness;
  const fitnessPreserved = finalFitness >= currentFitness * 0.85; // within 15%

  let message;
  if (currentACWR === null) {
    message = 'Insufficient data to compute current ACWR.';
  } else if (currentACWR > DANGER_ZONE) {
    message = `Athlete is in the DANGER zone (ACWR ${currentACWR.toFixed(2)}). Follow the 7-day taper to return to the sweet spot.`;
  } else if (currentACWR > targetMax) {
    message = `Athlete is above the sweet spot (ACWR ${currentACWR.toFixed(2)}). Moderate reduction recommended.`;
  } else if (currentACWR < targetMin) {
    message = `Athlete is under-trained (ACWR ${currentACWR.toFixed(2)}). Consider gradual load increase.`;
  } else {
    message = `Athlete is in the sweet spot (ACWR ${currentACWR.toFixed(2)}). Maintain current loading pattern.`;
  }

  const closeCallDetail = evaluateCloseCall(currentACWR, { targetMin, targetMax });

  return {
    plan,
    currentACWR,
    finalACWR,
    fitnessPreserved,
    currentFitness,
    projectedFitness: finalFitness,
    closeCall: closeCallDetail.closeCall,
    closeCallDetail,
    message,
  };
}

/**
 * Determine whether an athlete's current ACWR sits within the uncertainty
 * margin of a sweet-spot decision threshold (targetMin or targetMax),
 * making the taper/build-vs-maintain call genuinely borderline.
 *
 * Clearly red-zone (> DANGER_ZONE), clearly safe (well inside sweet spot),
 * and clearly undertrained (well below targetMin) athletes return closeCall=false.
 *
 * @param {number|null} currentACWR
 * @param {object} [opts]
 * @param {number} [opts.targetMin=SWEET_SPOT_MIN]
 * @param {number} [opts.targetMax=SWEET_SPOT_MAX]
 * @param {number} [opts.margin=0.05] - half-width of decision-threshold uncertainty band
 * @returns {{closeCall: boolean, nearestThreshold: number|null, distance: number|null, reason: string}}
 */
export function evaluateCloseCall(currentACWR, opts = {}) {
  const {
    targetMin = SWEET_SPOT_MIN,
    targetMax = SWEET_SPOT_MAX,
    margin = 0.05,
  } = opts;

  if (currentACWR === null || currentACWR === undefined || Number.isNaN(currentACWR)) {
    return {
      closeCall: false,
      nearestThreshold: null,
      distance: null,
      reason: 'Insufficient ACWR data to evaluate threshold margin.',
    };
  }

  const distMin = Math.abs(currentACWR - targetMin);
  const distMax = Math.abs(currentACWR - targetMax);
  const nearestThreshold = distMin <= distMax ? targetMin : targetMax;
  const distance = Math.min(distMin, distMax);
  const closeCall = distance <= margin;

  const reason = closeCall
    ? `Current ACWR (${currentACWR.toFixed(2)}) is within +/-${margin.toFixed(2)} of the ${nearestThreshold.toFixed(2)} sweet-spot threshold (margin ${distance.toFixed(3)}).`
    : `Current ACWR (${currentACWR.toFixed(2)}) is clearly separated from sweet-spot thresholds (${targetMin.toFixed(2)} / ${targetMax.toFixed(2)}).`;

  return { closeCall, nearestThreshold, distance, reason };
}

/**
 * Validate a user-defined 7-day plan against safety constraints.
 *
 * @param {number[]} historicalLoads
 * @param {number[]} plannedLoads - user's proposed loads for next 7 days
 * @param {object} [opts]
 * @returns {{valid: boolean, violations: string[], projectedACWR: number[]}}
 */
export function validatePlan(historicalLoads, plannedLoads, opts = {}) {
  const { targetMax = SWEET_SPOT_MAX, hardCap = DANGER_ZONE } = opts;
  const violations = [];
  const projectedACWR = projectACWR(historicalLoads, plannedLoads);

  for (let i = 0; i < projectedACWR.length; i++) {
    const a = projectedACWR[i];
    if (a === null) continue;
    if (a > hardCap) {
      violations.push(`Day ${i + 1}: projected ACWR ${a.toFixed(2)} exceeds hard danger cap ${hardCap}`);
    } else if (a > targetMax) {
      violations.push(`Day ${i + 1}: projected ACWR ${a.toFixed(2)} above sweet spot max ${targetMax}`);
    }
  }

  // Check for zero-load days (complete rest is rarely optimal mid-taper)
  for (let i = 0; i < plannedLoads.length; i++) {
    if (plannedLoads[i] <= 0) {
      violations.push(`Day ${i + 1}: zero load day may accelerate fitness decay`);
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    projectedACWR,
  };
}

/* ============================================================
   Safe Daily Load Ceiling Prescription
   ============================================================ */

const FATIGUE_LAMBDA = 2 / (14 + 1);
const Z_975 = 1.96;

/**
 * Invert a small p x p positive-definite matrix using Gauss-Jordan
 * elimination with partial pivoting. Returns null if singular.
 *
 * @param {number[][]} matrix
 * @returns {number[][]|null}
 */
function invertMatrix(matrix) {
  const p = matrix.length;
  const aug = matrix.map((row, i) => {
    const r = new Array(2 * p).fill(0);
    for (let j = 0; j < p; j++) r[j] = row[j];
    r[p + i] = 1;
    return r;
  });

  for (let col = 0; col < p; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col][col]);
    for (let row = col + 1; row < p; row++) {
      const v = Math.abs(aug[row][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = row;
      }
    }
    if (maxAbs < 1e-12 || !Number.isFinite(maxAbs)) return null;
    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }
    const pivot = aug[col][col];
    for (let j = 0; j < 2 * p; j++) aug[col][j] /= pivot;
    for (let row = 0; row < p; row++) {
      if (row === col) continue;
      const factor = aug[row][col];
      if (factor === 0) continue;
      for (let j = 0; j < 2 * p; j++) {
        aug[row][j] -= factor * aug[col][j];
      }
    }
  }
  return aug.map((row) => row.slice(p));
}

/**
 * Compute penalized Fisher-information covariance matrix
 * Cov(w) = (X^T W X + Lambda)^(-1) for L2-regularized logistic regression,
 * where W = diag(p_i * (1 - p_i)) and Lambda = diag(eps, n*l2, ..., n*l2).
 *
 * @param {number[][]} featureMatrix - n x p design matrix
 * @param {number[]} weightVec - length p weight vector
 * @param {number} l2 - L2 regularization strength
 * @returns {number[][]|null} p x p covariance matrix
 */
function computeLogisticCovariance(featureMatrix, weightVec, l2) {
  const p = weightVec.length;
  const n = featureMatrix.length;
  const H = Array.from({ length: p }, () => new Array(p).fill(0));

  for (let i = 0; i < n; i++) {
    const row = featureMatrix[i];
    let eta = 0;
    for (let j = 0; j < p; j++) eta += weightVec[j] * row[j];
    const prob = sigmoid(eta);
    const w = Math.max(1e-6, prob * (1 - prob));
    for (let j = 0; j < p; j++) {
      const wXj = w * row[j];
      for (let k = j; k < p; k++) {
        H[j][k] += wXj * row[k];
      }
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) {
      H[j][k] = H[k][j];
    }
  }

  // Penalized Hessian diagonal + numerical stabilizer (never singular even on short/constant histories)
  const effectiveN = Math.max(1, n);
  H[0][0] += 1e-6;
  const ridge = Math.max(1e-4, effectiveN * Math.max(0, l2));
  for (let j = 1; j < p; j++) {
    H[j][j] += ridge;
  }

  return invertMatrix(H);
}

/**
 * Compute asymptotic delta-method upper 95% confidence bound on predicted
 * logistic probability: sigmoid(eta + 1.96 * sqrt(x^T Cov(w) x)).
 *
 * @param {number[]} features
 * @param {number[]} weightVec
 * @param {number[][]|null} covMatrix
 * @returns {{pointRisk: number, upper95: number, se: number}}
 */
function predictWithUpper95(features, weightVec, covMatrix) {
  let eta = 0;
  for (let j = 0; j < weightVec.length; j++) {
    eta += weightVec[j] * features[j];
  }
  const pointRisk = sigmoid(eta);

  let varEta = 0;
  if (covMatrix) {
    for (let j = 0; j < features.length; j++) {
      let rowSum = 0;
      for (let k = 0; k < features.length; k++) {
        rowSum += covMatrix[j][k] * features[k];
      }
      varEta += features[j] * rowSum;
    }
  }
  const se = Number.isFinite(varEta) && varEta > 0 ? Math.sqrt(varEta) : 0;
  const upper95 = Math.min(1, Math.max(pointRisk, sigmoid(eta + Z_975 * se)));
  return { pointRisk, upper95, se };
}

/**
 * Compute trailing 7-day Foster (1998) monotony for a window of 7 loads.
 * Matches computeMonotonySeries() bit-for-bit.
 *
 * @param {number[]} window7
 * @returns {number}
 */
function fosterMonotony7(window7) {
  if (window7.length < 7) return 0;
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += window7[i];
  const wMean = sum / 7;
  if (wMean <= 0) return 0;
  let varSum = 0;
  for (let i = 0; i < 7; i++) {
    const diff = window7[i] - wMean;
    varSum += diff * diff;
  }
  const wStd = Math.sqrt(varSum / 7);
  return Math.min(10, wMean / Math.max(wStd, wMean * 0.1));
}

/**
 * Compute the Safe Daily Load Ceiling (AU) for the next N days.
 *
 * Uses a deterministic dense grid scan + local refinement (NOT naive binary
 * search, because both quadratic ACWR-only and multi-feature monotony risk
 * surfaces are non-monotonic in daily load). Enforces BOTH:
 *   1. Model-predicted injury risk <= targetRisk
 *   2. Projected EWMA ACWR <= maxSafeACWR (default 1.30, never prescribing
 *      DANGER-zone spikes to a red-zone athlete)
 *
 * Quantizes chosen loads with Math.floor(load * 10) / 10 so rounding never
 * nudges predicted risk above targetRisk.
 *
 * Computes a statistically valid, deterministic 95% upper confidence bound
 * via the penalized Fisher-information / delta-method logit standard error:
 *   upper95 = sigmoid(eta + 1.96 * sqrt(x^T (X^T W X + Lambda)^(-1) x)).
 * Handles short histories (<= 28 days, down to 7 days or fewer) without NaN.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {object} [opts]
 * @param {number} [opts.days=7] - planning horizon
 * @param {number} [opts.targetRisk=0.20] - maximum acceptable predicted injury risk
 * @param {number} [opts.maxSafeACWR=SWEET_SPOT_MAX] - hard upper ACWR safety ceiling (default 1.30)
 * @param {string} [opts.modelType='acwr'] - 'acwr' or 'multi'
 * @param {{b0: number, b1: number, b2: number}} [opts.coef] - ACWR-only model coefficients
 * @param {number[]} [opts.weights] - multi-feature model weights (length 5)
 * @param {number[][]} [opts.trainingFeatures] - optional design matrix from model fitting for Fisher-info CI
 * @param {number} [opts.l2] - L2 regularization strength used in model fitting
 * @param {number} [opts.floorPct=0.3] - min load as fraction of chronic base
 * @param {number} [opts.maxCap] - absolute max daily load cap
 * @returns {{ceilings: object[], targetRisk: number, maxSafeACWR: number, modelType: string, avgCeiling: number, allWithinTarget: boolean, message: string}}
 */
export function computeSafeDailyLoadCeiling(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetRisk = 0.20,
    maxSafeACWR = SWEET_SPOT_MAX,
    modelType = 'acwr',
    coef = { b0: -2.5, b1: 0, b2: 3.0 },
    weights = [0, 0, 0, 0, 0],
    trainingFeatures = null,
    l2 = modelType === 'multi' ? 0.01 : 0.001,
    floorPct = 0.3,
    maxCap = null,
  } = opts;

  if (!Array.isArray(historicalLoads) || historicalLoads.length === 0) {
    return {
      ceilings: [],
      targetRisk,
      maxSafeACWR,
      modelType,
      avgCeiling: 0,
      allWithinTarget: false,
      message: 'No historical load data provided.',
    };
  }

  const hLen = historicalLoads.length;

  // Compute causal historical state once
  const acuteHist = ewma(historicalLoads, LAMBDA_ACUTE);
  const chronicHist = ewma(historicalLoads, LAMBDA_CHRONIC);
  const histAcwr = ewmaACWR(historicalLoads);
  const histFatigue = computeFatigueSeries(historicalLoads);
  const histMonotony = computeMonotonySeries(historicalLoads);

  // Base load for floor/cap
  let baseAvg = chronicHist[hLen - 1];
  if (baseAvg < 1) {
    const nonZero = historicalLoads.filter((l) => l > 0);
    baseAvg = nonZero.length > 0 ? nonZero.reduce((a, b) => a + b, 0) / nonZero.length : 100;
  }
  const loadFloor = Math.max(baseAvg * floorPct, 1);
  const absMax = maxCap ?? baseAvg * 2.5;

  const weightVec = modelType === 'multi'
    ? weights
    : [coef.b0 ?? -2.5, coef.b1 ?? 0, coef.b2 ?? 3.0];

  // Build Fisher-information design matrix for statistically valid delta-method 95% upper CI.
  // Prefer caller-supplied trainingFeatures (from pooled fit); otherwise build from
  // historicalLoads (skipping d < 7 warm-up only when history > 14 days so short
  // histories <= 28 days and down to 7 days always produce finite, well-conditioned CIs).
  let designMatrix;
  if (Array.isArray(trainingFeatures) && trainingFeatures.length > 0 && trainingFeatures[0].length === weightVec.length) {
    designMatrix = trainingFeatures;
  } else {
    const startIdx = hLen > 14 ? 7 : 0;
    designMatrix = [];
    for (let d = startIdx; d < hLen; d++) {
      const a = histAcwr[d] === null ? 1.0 : histAcwr[d];
      if (modelType === 'multi') {
        designMatrix.push(multiFeatures(a, histFatigue[d], histMonotony[d]));
      } else {
        designMatrix.push(acwrFeatures(a));
      }
    }
  }
  const covMatrix = computeLogisticCovariance(designMatrix, weightVec, l2);

  // Quantized search bounds: floor >= loadFloor, cap <= absMax
  let minSafeLoad = Math.ceil(loadFloor * 10) / 10;
  let maxSearchLoad = Math.floor(absMax * 10) / 10;
  if (maxSearchLoad < minSafeLoad) {
    minSafeLoad = Math.round(loadFloor * 10) / 10;
    maxSearchLoad = Math.max(minSafeLoad, Math.round(absMax * 10) / 10);
  }

  // Incremental causal state carried across planned days
  let curAcute = acuteHist[hLen - 1];
  let curChronic = chronicHist[hLen - 1];
  let curCumSum = historicalLoads.reduce((a, b) => a + b, 0);
  let curFatigue = histFatigue[hLen - 1];
  const recentWindow = historicalLoads.slice(Math.max(0, hLen - 6));

  const GRID_STEPS = 400;
  const REFINE_STEPS = 100;
  const ceilings = [];

  for (let d = 0; d < days; d++) {
    const dayIndex = hLen + d;

    const evaluateCandidate = (candLoad) => {
      const nextAcute = LAMBDA_ACUTE * candLoad + (1 - LAMBDA_ACUTE) * curAcute;
      const nextChronic = LAMBDA_CHRONIC * candLoad + (1 - LAMBDA_CHRONIC) * curChronic;
      const acwr = nextChronic === 0 ? null : nextAcute / nextChronic;
      const effectiveAcwr = acwr === null ? 1.0 : acwr;

      let features;
      let nextFatigue = curFatigue;
      if (modelType === 'multi') {
        const nextCumSum = curCumSum + candLoad;
        const runningMean = nextCumSum / (dayIndex + 1);
        const normLoad = runningMean > 0 ? candLoad / runningMean : 0;
        nextFatigue = FATIGUE_LAMBDA * normLoad + (1 - FATIGUE_LAMBDA) * curFatigue;
        const mon = dayIndex < 6 ? 0 : fosterMonotony7([...recentWindow, candLoad]);
        features = multiFeatures(effectiveAcwr, nextFatigue, mon);
      } else {
        features = acwrFeatures(effectiveAcwr);
      }

      const { pointRisk, upper95 } = predictWithUpper95(features, weightVec, covMatrix);
      const safeACWR = acwr === null || acwr <= maxSafeACWR;
      const feasible = safeACWR && pointRisk <= targetRisk;
      return {
        load: candLoad,
        risk: pointRisk,
        upper95,
        acwr,
        safeACWR,
        feasible,
        nextAcute,
        nextChronic,
        nextFatigue,
      };
    };

    // Build deterministic dense grid over [minSafeLoad, maxSearchLoad],
    // explicitly including the closed-form ACWR = maxSafeACWR boundary load.
    const gridLoads = [];
    const span = maxSearchLoad - minSafeLoad;
    for (let i = 0; i <= GRID_STEPS; i++) {
      gridLoads.push(minSafeLoad + (span * i) / GRID_STEPS);
    }
    const denom = LAMBDA_ACUTE - maxSafeACWR * LAMBDA_CHRONIC;
    if (Math.abs(denom) > 1e-12) {
      const acwrBoundaryLoad = (maxSafeACWR * (1 - LAMBDA_CHRONIC) * curChronic - (1 - LAMBDA_ACUTE) * curAcute) / denom;
      if (Number.isFinite(acwrBoundaryLoad) && acwrBoundaryLoad >= minSafeLoad && acwrBoundaryLoad <= maxSearchLoad) {
        gridLoads.push(acwrBoundaryLoad);
        const flooredBoundary = Math.floor(acwrBoundaryLoad * 10) / 10;
        if (flooredBoundary >= minSafeLoad && flooredBoundary <= maxSearchLoad) {
          gridLoads.push(flooredBoundary);
        }
      }
    }
    gridLoads.sort((a, b) => a - b);

    const gridEvals = gridLoads.map((l) => evaluateCandidate(l));

    // Find highest index satisfying BOTH risk <= targetRisk AND acwr <= maxSafeACWR
    let bestFeasibleIdx = -1;
    for (let i = 0; i < gridEvals.length; i++) {
      if (gridEvals[i].feasible) bestFeasibleIdx = i;
    }

    let chosenLoad;
    if (bestFeasibleIdx >= 0) {
      // Case A: feasible solution exists. Locally refine above bestFeasibleIdx.
      const refineLo = gridLoads[bestFeasibleIdx];
      const refineHi = bestFeasibleIdx + 1 < gridLoads.length ? gridLoads[bestFeasibleIdx + 1] : refineLo;
      let bestCont = refineLo;
      if (refineHi > refineLo) {
        for (let s = 1; s <= REFINE_STEPS; s++) {
          const cand = refineLo + ((refineHi - refineLo) * s) / REFINE_STEPS;
          const ev = evaluateCandidate(cand);
          if (ev.feasible) bestCont = cand;
        }
      }
      // Floor to 0.1 AU (never round up!) so rounding never pushes risk > targetRisk
      chosenLoad = Math.max(minSafeLoad, Math.min(maxSearchLoad, Math.floor(bestCont * 10) / 10));
      let checkEv = evaluateCandidate(chosenLoad);
      if (!checkEv.feasible) {
        // Step down by 0.1 AU within the local bracket if needed, else scan quantized feasible loads
        let found = false;
        for (let step = 1; step <= 20; step++) {
          const down = Math.round((chosenLoad - step * 0.1) * 10) / 10;
          if (down < minSafeLoad) break;
          const ev = evaluateCandidate(down);
          if (ev.feasible) {
            chosenLoad = down;
            found = true;
            break;
          }
        }
        if (!found) {
          // Check quantized grid loads from highest feasible downward
          for (let i = bestFeasibleIdx; i >= 0; i--) {
            if (!gridEvals[i].feasible) continue;
            const q = Math.max(minSafeLoad, Math.min(maxSearchLoad, Math.floor(gridLoads[i] * 10) / 10));
            if (evaluateCandidate(q).feasible) {
              chosenLoad = q;
              found = true;
              break;
            }
          }
        }
      }
    } else {
      // No grid point satisfies both constraints simultaneously.
      // Check if any grid point satisfies the ACWR safety ceiling.
      let bestSafeIdx = -1;
      for (let i = 0; i < gridEvals.length; i++) {
        if (!gridEvals[i].safeACWR) continue;
        if (bestSafeIdx < 0 || gridEvals[i].risk < gridEvals[bestSafeIdx].risk - 1e-12) {
          bestSafeIdx = i;
        }
      }

      if (bestSafeIdx >= 0) {
        // Case B: safe ACWR is achievable; pick minimum-risk load within safe ACWR.
        const loIdx = Math.max(0, bestSafeIdx - 1);
        const hiIdx = Math.min(gridLoads.length - 1, bestSafeIdx + 1);
        const refineLo = gridLoads[loIdx];
        const refineHi = gridLoads[hiIdx];
        let bestEv = gridEvals[bestSafeIdx];
        if (refineHi > refineLo) {
          for (let s = 0; s <= REFINE_STEPS; s++) {
            const cand = refineLo + ((refineHi - refineLo) * s) / REFINE_STEPS;
            const ev = evaluateCandidate(cand);
            if (ev.safeACWR && ev.risk < bestEv.risk - 1e-12) {
              bestEv = ev;
            }
          }
        }
        chosenLoad = Math.max(minSafeLoad, Math.min(maxSearchLoad, Math.floor(bestEv.load * 10) / 10));
        if (!evaluateCandidate(chosenLoad).safeACWR) {
          chosenLoad = minSafeLoad;
        }
      } else {
        // Case C: extreme red-zone where even minSafeLoad exceeds maxSafeACWR.
        // Pick the load minimizing projected ACWR (monotonic taper out of danger).
        let minAcwrIdx = 0;
        for (let i = 1; i < gridEvals.length; i++) {
          const aCur = gridEvals[i].acwr ?? Infinity;
          const aBest = gridEvals[minAcwrIdx].acwr ?? Infinity;
          if (aCur < aBest) minAcwrIdx = i;
        }
        chosenLoad = Math.max(minSafeLoad, Math.min(maxSearchLoad, Math.floor(gridLoads[minAcwrIdx] * 10) / 10));
      }
    }

    const finalEv = evaluateCandidate(chosenLoad);

    ceilings.push({
      day: d + 1,
      ceilingLoad: chosenLoad,
      predictedRisk: finalEv.risk,
      predictedRiskUpper95: finalEv.upper95,
      projectedACWR: finalEv.acwr,
      withinTarget: finalEv.feasible,
    });

    // Advance causal state for next day
    curAcute = finalEv.nextAcute;
    curChronic = finalEv.nextChronic;
    curCumSum += chosenLoad;
    curFatigue = finalEv.nextFatigue;
    recentWindow.push(chosenLoad);
    if (recentWindow.length > 6) recentWindow.shift();
  }

  const avgCeiling = ceilings.reduce((s, c) => s + c.ceilingLoad, 0) / ceilings.length;
  const allWithin = ceilings.every((c) => c.withinTarget);

  let message;
  if (allWithin) {
    message = `Safe Daily Load Ceiling: avg ${avgCeiling.toFixed(0)} AU/day keeps predicted risk at or below ${(targetRisk * 100).toFixed(0)}% and ACWR at or below ${maxSafeACWR.toFixed(2)} for all ${days} days.`;
  } else {
    message = `Warning: even at minimum safe load, some days exceed the ${(targetRisk * 100).toFixed(0)}% risk target or ${maxSafeACWR.toFixed(2)} ACWR ceiling. Consider rest days.`;
  }

  return {
    ceilings,
    targetRisk,
    maxSafeACWR,
    modelType,
    avgCeiling: Math.round(avgCeiling * 10) / 10,
    allWithinTarget: allWithin,
    message,
  };
}
