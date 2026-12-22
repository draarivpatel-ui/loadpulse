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

import { ewma, LAMBDA_ACUTE, LAMBDA_CHRONIC } from './ewma.js';
import { banister } from './banister.js';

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
 * @returns {{plan: object[], finalACWR: number|null, fitnessPreserved: boolean, message: string}}
 */
export function suggestTaper(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetMax = SWEET_SPOT_MAX,
    targetMin = SWEET_SPOT_MIN,
    floorPct = 0.3,
    maxCap,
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

  // Recent average load (last 7 days) for floor calculation
  const recentWindow = historicalLoads.slice(-7);
  const recentAvg = recentWindow.reduce((a, b) => a + b, 0) / recentWindow.length;
  const loadFloor = recentAvg * floorPct;
  const absMax = maxCap ?? recentAvg * 2.0;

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

  for (let d = 0; d < days; d++) {
    // Binary search for the load that steers ACWR toward targetACWR.
    // Higher load -> higher ACWR (monotonic), so binary search is valid.
    let lo = loadFloor;
    let hi = absMax;
    let bestLoad = loadFloor;

    // If even the floor load pushes ACWR above target, use the floor.
    // If even the max load keeps ACWR below target, use the max.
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

    // Round to 1 decimal for practicality
    const suggestedLoad = Math.max(loadFloor, Math.min(absMax, Math.round(bestLoad * 10) / 10));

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

  return {
    plan,
    currentACWR,
    finalACWR,
    fitnessPreserved,
    currentFitness,
    projectedFitness: finalFitness,
    message,
  };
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
