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
import { injuryRisk, multiFeatureRisk, multiFeatures, mulberry32 } from './injury-risk.js';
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

/**
 * Compute the Safe Daily Load Ceiling (AU) for the next N days.
 * For each future day, binary-searches the maximum daily load that keeps
 * the model-predicted injury risk at or below a target threshold.
 * Also computes a deterministic upper 95% bootstrap CI on the predicted
 * risk at each ceiling load by resampling historical one-step-ahead
 * prediction errors with a seeded PRNG.
 *
 * @param {number[]} historicalLoads - past daily loads (at least 28 days recommended)
 * @param {object} [opts]
 * @param {number} [opts.days=7] - planning horizon
 * @param {number} [opts.targetRisk=0.20] - maximum acceptable predicted injury risk
 * @param {string} [opts.modelType='acwr'] - 'acwr' or 'multi'
 * @param {{b0: number, b1: number, b2: number}} [opts.coef] - ACWR-only model coefficients
 * @param {number[]} [opts.weights] - multi-feature model weights (length 5)
 * @param {number} [opts.floorPct=0.3] - min load as fraction of recent avg
 * @param {number} [opts.maxCap] - absolute max daily load cap
 * @param {number} [opts.bootstrapIterations=500] - bootstrap resamples for risk CI
 * @param {number} [opts.bootstrapSeed=42] - PRNG seed for determinism
 * @returns {{ceilings: object[], targetRisk: number, modelType: string, message: string}}
 */
export function computeSafeDailyLoadCeiling(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetRisk = 0.20,
    modelType = 'acwr',
    coef = { b0: -2.5, b1: 0, b2: 3.0 },
    weights = [0, 0, 0, 0, 0],
    floorPct = 0.3,
    maxCap = null,
    bootstrapIterations = 500,
    bootstrapSeed = 42,
  } = opts;

  if (!Array.isArray(historicalLoads) || historicalLoads.length === 0) {
    return {
      ceilings: [],
      targetRisk,
      modelType,
      message: 'No historical load data provided.',
    };
  }

  const hLen = historicalLoads.length;

  // Compute causal feature series for historical data
  const histAcwr = ewmaACWR(historicalLoads);
  const histFatigue = computeFatigueSeries(historicalLoads);
  const histMonotony = computeMonotonySeries(historicalLoads);

  // Base load for floor/cap
  const chronicHist = ewma(historicalLoads, LAMBDA_CHRONIC);
  let baseAvg = chronicHist[hLen - 1];
  if (baseAvg < 1) {
    const nonZero = historicalLoads.filter((l) => l > 0);
    baseAvg = nonZero.length > 0 ? nonZero.reduce((a, b) => a + b, 0) / nonZero.length : 100;
  }
  const loadFloor = Math.max(baseAvg * floorPct, 1);
  const absMax = maxCap ?? baseAvg * 2.5;

  // Build a risk prediction function for a candidate extended load series.
  // Given historical + planned loads, returns predicted risk for the LAST day.
  const predictRiskForLoads = (extendedLoads) => {
    const n = extendedLoads.length;
    const acwrSeries = ewmaACWR(extendedLoads);
    const acwr = acwrSeries[n - 1];
    const effectiveAcwr = acwr === null ? 1.0 : acwr;
    if (modelType === 'multi') {
      const fatSeries = computeFatigueSeries(extendedLoads);
      const monSeries = computeMonotonySeries(extendedLoads);
      const features = multiFeatures(effectiveAcwr, fatSeries[n - 1], monSeries[n - 1]);
      return multiFeatureRisk(features, weights);
    }
    return injuryRisk(effectiveAcwr, coef);
  };

  // Compute historical one-step-ahead prediction errors for bootstrap CI.
  // For each historical day d >= 28, predict risk using only data up to d-1,
  // then compare to the actual risk prediction using data up to d.
  // The residual distribution estimates one-step-ahead prediction uncertainty.
  const residuals = [];
  for (let d = 28; d < hLen; d++) {
    const prevLoads = historicalLoads.slice(0, d);
    const currLoads = historicalLoads.slice(0, d + 1);
    const prevRisk = predictRiskForLoads(prevLoads);
    const currRisk = predictRiskForLoads(currLoads);
    residuals.push(currRisk - prevRisk);
  }

  // Deterministic bootstrap: resample residuals to estimate upper CI bound
  // on the one-step-ahead risk change, then apply to point predictions.
  const rng = mulberry32(bootstrapSeed);
  const bootRiskDeltas = [];
  for (let it = 0; it < bootstrapIterations; it++) {
    let sumDelta = 0;
    const sampleSize = Math.min(residuals.length, 14);
    for (let s = 0; s < sampleSize; s++) {
      const idx = Math.floor(rng() * residuals.length);
      sumDelta += residuals[idx];
    }
    bootRiskDeltas.push(sumDelta / sampleSize);
  }
  bootRiskDeltas.sort((a, b) => a - b);
  const ciIdx = Math.min(bootRiskDeltas.length - 1, Math.ceil(0.95 * bootRiskDeltas.length) - 1);
  const upperRiskDelta = bootRiskDeltas.length > 0 ? Math.max(0, bootRiskDeltas[ciIdx]) : 0;

  // Binary-search the ceiling load for each future day
  const ceilings = [];
  const plannedLoads = [];

  for (let d = 0; d < days; d++) {
    let lo = loadFloor;
    let hi = absMax;
    let bestLoad = loadFloor;

    for (let iter = 0; iter < 60; iter++) {
      const mid = (lo + hi) / 2;
      const candidateLoads = [...historicalLoads, ...plannedLoads, mid];
      const risk = predictRiskForLoads(candidateLoads);
      if (risk <= targetRisk) {
        bestLoad = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const ceilingLoad = Math.round(bestLoad * 10) / 10;
    const finalCandidateLoads = [...historicalLoads, ...plannedLoads, ceilingLoad];
    const pointRisk = predictRiskForLoads(finalCandidateLoads);
    const upperRisk = Math.min(1, pointRisk + upperRiskDelta);
    const projectedAcwrSeries = ewmaACWR(finalCandidateLoads);
    const projectedAcwr = projectedAcwrSeries[projectedAcwrSeries.length - 1];

    ceilings.push({
      day: d + 1,
      ceilingLoad,
      predictedRisk: pointRisk,
      predictedRiskUpper95: upperRisk,
      projectedACWR: projectedAcwr,
      withinTarget: pointRisk <= targetRisk,
    });

    plannedLoads.push(ceilingLoad);
  }

  const avgCeiling = ceilings.reduce((s, c) => s + c.ceilingLoad, 0) / ceilings.length;
  const allWithin = ceilings.every((c) => c.withinTarget);

  let message;
  if (allWithin) {
    message = `Safe Daily Load Ceiling: avg ${avgCeiling.toFixed(0)} AU/day keeps predicted risk at or below ${(targetRisk * 100).toFixed(0)}% for all ${days} days.`;
  } else {
    message = `Warning: even at minimum safe load, some days exceed the ${(targetRisk * 100).toFixed(0)}% risk target. Consider rest days.`;
  }

  return {
    ceilings,
    targetRisk,
    modelType,
    avgCeiling: Math.round(avgCeiling * 10) / 10,
    allWithinTarget: allWithin,
    message,
  };
}
