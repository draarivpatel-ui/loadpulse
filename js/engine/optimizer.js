/**
 * Rotation / Tapering Optimizer
 *
 * Interactive "What-If Next 7 Days" session planner.
 * Given a current load history and target ACWR zone, suggests daily
 * load caps for the next 7 days to bring a red-zone athlete back into
 * the sweet spot (0.8 - 1.3 ACWR) without losing fitness.
 *
 * v13: The headline ceiling is driven by TRANSPARENT LOAD RULES ONLY
 * (ACWR planning band, personal cap, ramp limit). Model-predicted risk
 * is displayed as "experimental, not used for the cap". The app always
 * runs rule-based in this build (ruleBasedOnly: true, modelGated: false
 * at every call site); the modelGated option exists for future gated use.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewma, ewmaACWR, LAMBDA_ACUTE, LAMBDA_CHRONIC } from './ewma.js';
import { banister } from './banister.js';
import {
  sigmoid, acwrFeatures, multiFeatures, buildMultiFeatureMatrix, predictMultiFeatureRisks,
} from './injury-risk.js';
import { computeFatigueSeries, computeMonotonySeries } from './datasets.js';

export const SWEET_SPOT_MIN = 0.8;
export const SWEET_SPOT_MAX = 1.3;
export const DANGER_ZONE = 1.5;
export const TARGET_RISK = 0.20;
export const CEILING_SEARCH_MULTIPLIER = 2.5;
export const PERSONAL_CAP_EXCLUDE_DAYS = 14;
export const PRE_SPIKE_ACWR_THRESHOLD = 1.30;

/** Format a load in AU, always rounding down so display never exceeds a limit. */
export function formatCeiling(load) {
  return typeof load === 'number' && Number.isFinite(load) ? Math.floor(load).toLocaleString('en-US') : 'N/A';
}

/**
 * Compute the personal cap: 95th percentile of the athlete's historical
 * daily loads, excluding the most recent PERSONAL_CAP_EXCLUDE_DAYS days
 * (so a current spike does not inflate the cap). This represents the
 * highest load the athlete has previously sustained without issue.
 *
 * @param {number[]} loads - historical daily loads
 * @returns {number} personal cap in AU, or Infinity if insufficient data
 */
export function computePersonalCap(loads) {
  if (!Array.isArray(loads) || loads.length === 0) return Infinity;
  const excludeFrom = Math.max(0, loads.length - PERSONAL_CAP_EXCLUDE_DAYS);
  const baseline = loads.slice(0, excludeFrom);
  if (baseline.length === 0) return Infinity;
  const sorted = [...baseline].sort((a, b) => a - b);
  const idx = Math.ceil(0.95 * sorted.length) - 1;
  const cap = sorted[Math.max(0, idx)];
  // v24: a zero cap means no positive load was ever sustained in the
  // baseline window, i.e. insufficient data, not "the athlete cannot
  // train". Treat it as undefined so the cap never blocks a first plan.
  return cap > 0 ? cap : Infinity;
}

/**
 * Compute the pre-spike median daily load: the median of the athlete's
 * loads over the window BEFORE the current acute spike. Used when
 * starting ACWR > 1.30 to cap any planned day at the athlete's own
 * pre-spike normal level.
 *
 * @param {number[]} loads - historical daily loads
 * @param {number} [windowDays=28] - lookback window for the median
 * @returns {number} pre-spike median in AU, or Infinity if insufficient data
 */
export function computePreSpikeMedian(loads, windowDays = 28) {
  if (!Array.isArray(loads) || loads.length === 0) return Infinity;
  // Use the window from (length - 14 - windowDays) to (length - 14),
  // i.e., the windowDays before the last 14 days (the "spike" period).
  const end = Math.max(0, loads.length - PERSONAL_CAP_EXCLUDE_DAYS);
  const start = Math.max(0, end - windowDays);
  const window = loads.slice(start, end);
  if (window.length === 0) return Infinity;
  const sorted = [...window].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

/**
 * Compute the previous 7-day total load (the 7 days before the planning horizon).
 * @param {number[]} loads - historical daily loads
 * @returns {number} sum of the last 7 days
 */
export function computePrevious7DayTotal(loads) {
  if (!Array.isArray(loads) || loads.length === 0) return 0;
  return loads.slice(-7).reduce((a, b) => a + b, 0);
}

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
 * @param {object} [opts.limits] - risk-model options for computeSafeDailyLoadCeiling.
 *   When given, every planned day also respects that day's ceiling, so Day 1 can
 *   never exceed the ceiling shown on the triage board. The ceiling wins over the
 *   smooth-ramp rule and the load floor. If no load meets the limits on a day, the
 *   plan uses the recovery load closest to them and lists the day in `shortfalls`.
 * @param {number} [opts.paceACWR] - steer toward this ACWR instead of the default target
 * @returns {{plan: object[], finalACWR: number|null, fitnessPreserved: boolean, message: string, shortfalls: object[]}}
 */
export function suggestTaper(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetMax = SWEET_SPOT_MAX,
    targetMin = SWEET_SPOT_MIN,
    floorPct = 0.3,
    maxCap,
    maxDailyChangePct = 0.35,
    limits = null,
    paceACWR = null,
  } = opts;

  if (!Array.isArray(historicalLoads) || historicalLoads.length === 0) {
    return {
      plan: [],
      finalACWR: null,
      fitnessPreserved: false,
      shortfalls: [],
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

  // v13: Personal cap = 95th percentile of loads excluding the last 14 days.
  // The absolute max never exceeds what the athlete has previously sustained.
  const personalCap = computePersonalCap(historicalLoads);
  const preSpikeMedian = computePreSpikeMedian(historicalLoads);
  const prev7DayTotal = computePrevious7DayTotal(historicalLoads);
  const startingACWR = currentACWR;
  const isPostSpike = startingACWR !== null && startingACWR > PRE_SPIKE_ACWR_THRESHOLD;

  // absMax respects both the caller's cap and the personal cap
  const requestedCap = maxCap ?? baseAvg * 2.0;
  let absMax = Math.min(requestedCap, personalCap);

  // When starting ACWR > 1.30, no planned day may exceed the pre-spike median
  if (isPostSpike) {
    absMax = Math.min(absMax, preSpikeMedian);
  }

  // v24: when the load floor sits above the hard caps (e.g. a low personal
  // cap after a spike), the floor yields to the caps so no planned day can
  // ever exceed them.
  const dayFloor = Math.min(loadFloor, absMax);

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
  if (paceACWR !== null) targetACWR = paceACWR;

  const plan = [];
  const shortfalls = [];
  let projectedAcute = acuteState;
  let projectedChronic = chronicState;
  let prevLoad = lastLoad;

  for (let d = 0; d < days; d++) {
    // Binary search for the load that steers ACWR toward targetACWR.
    // Higher load -> higher ACWR (monotonic), so binary search is valid.
    let lo = dayFloor;
    let hi = absMax;
    let bestLoad = dayFloor;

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
    const smoothMin = Math.max(dayFloor, prevLoad - maxChange);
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

    // Clamp to [dayFloor, absMax] and round to 1 decimal for practicality
    suggestedLoad = Math.round(Math.max(dayFloor, Math.min(absMax, suggestedLoad)) * 10) / 10;

    if (limits) {
      const [limit] = computeSafeDailyLoadCeiling(
        [...historicalLoads, ...plan.map((p) => p.suggestedLoad)], { ...limits, days: 1 }
      ).ceilings;
      suggestedLoad = nearestLoadWithinLimit(suggestedLoad, limit);
      if (!limit.withinTarget) shortfalls.push({ ...limit, day: d + 1 });
    }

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

    // Any sub-floor day, including rest, restarts the next ramp at the floor.
    prevLoad = Math.max(suggestedLoad, dayFloor);
  }

  const finalACWR = plan.length > 0 ? plan[plan.length - 1].projectedACWR : currentACWR;

  // Check fitness preservation
  const plannedLoads = plan.map((p) => p.suggestedLoad);
  const projB = projectBanister(historicalLoads, plannedLoads);
  const finalFitness = projB.fitness.length > 0
    ? projB.fitness[projB.fitness.length - 1]
    : currentFitness;
  const fitnessPreserved = finalFitness >= currentFitness * 0.85; // within 15%

  // P1-7 (v29): generate the coaching sentence from the ACTUAL projected
  // endpoint (finalACWR), not the starting value alone. The old text promised
  // "return to the sweet spot" whenever the athlete started in danger, even
  // when the plan landed at 0.79848 (below the 0.8 floor) with fitness
  // preservation false. Describe where the plan actually lands and flag
  // rounding near thresholds.
  const landsInBand = finalACWR !== null && finalACWR >= targetMin && finalACWR <= targetMax;
  const nearThreshold = finalACWR !== null && Number.isFinite(finalACWR)
    && (Math.abs(finalACWR - targetMin) < 0.01 || Math.abs(finalACWR - targetMax) < 0.01);
  const endpointText = finalACWR === null || !Number.isFinite(finalACWR)
    ? 'the projected Day 7 ACWR is undefined (zero chronic denominator)'
    : `the projected Day 7 ACWR is ${finalACWR.toFixed(5)}${nearThreshold ? ' (near a band edge; rounding at display precision can cross it)' : ''}`;

  let message;
  if (currentACWR === null) {
    message = 'Insufficient data to compute current ACWR.';
  } else if (currentACWR > DANGER_ZONE) {
    message = landsInBand
      ? `Athlete starts in the DANGER zone (ACWR ${currentACWR.toFixed(2)}). This plan lands in the sweet spot: ${endpointText}.`
      : `Athlete starts in the DANGER zone (ACWR ${currentACWR.toFixed(2)}). This plan does NOT reach the sweet spot: ${endpointText}.`;
  } else if (currentACWR > targetMax) {
    message = landsInBand
      ? `Athlete starts above the sweet spot (ACWR ${currentACWR.toFixed(2)}). This plan lands in the sweet spot: ${endpointText}.`
      : `Athlete starts above the sweet spot (ACWR ${currentACWR.toFixed(2)}). This plan does NOT reach the sweet spot: ${endpointText}.`;
  } else if (currentACWR < targetMin) {
    message = landsInBand
      ? `Athlete starts under-trained (ACWR ${currentACWR.toFixed(2)}). This plan lands in the sweet spot: ${endpointText}.`
      : `Athlete starts under-trained (ACWR ${currentACWR.toFixed(2)}). This plan does NOT reach the sweet spot: ${endpointText}.`;
  } else {
    message = `Athlete starts in the sweet spot (ACWR ${currentACWR.toFixed(2)}). ${endpointText}.`;
  }
  if (!fitnessPreserved && currentACWR !== null) {
    message += ' Fitness preservation target (>= 85% of current) is NOT met by this plan.';
  }

  const closeCallDetail = evaluateCloseCall(currentACWR, { targetMin, targetMax });

  // Risk limits can squeeze the last days so hard that the plan leaves the sweet
  // spot. If so, retry with nearby pacing targets and keep the closest that lands.
  const lands = (acwr) => acwr !== null && acwr >= targetMin && acwr <= targetMax;
  if (limits && paceACWR === null && !lands(finalACWR)) {
    const paces = [];
    for (let i = 1; targetMin + i * 0.05 < targetMax - 1e-9; i++) paces.push(targetMin + i * 0.05);
    paces.sort((a, b) => Math.abs(a - targetACWR) - Math.abs(b - targetACWR));
    for (const pace of paces) {
      const retry = suggestTaper(historicalLoads, { ...opts, paceACWR: pace });
      if (lands(retry.finalACWR) && retry.fitnessPreserved && retry.shortfalls.length <= shortfalls.length) return retry;
    }
  }

  return {
    plan,
    currentACWR,
    finalACWR,
    fitnessPreserved,
    currentFitness,
    projectedFitness: finalFitness,
    closeCall: closeCallDetail.closeCall,
    closeCallDetail,
    shortfalls,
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
 * v13 rules:
 *   1. Projected ACWR <= hardCap (danger) and <= targetMax (sweet spot)
 *   2. No planned day exceeds the personal cap (95th percentile of
 *      historical loads excluding the last 14 days)
 *   3. When starting ACWR > 1.30: no planned day exceeds the pre-spike
 *      median, AND the planned 7-day total is strictly below the
 *      previous 7-day total
 *   4. Model-risk limits (only when provided AND modelGated AND NOT ruleBasedOnly).
 *      When ruleBasedOnly / !modelGated, experimental model risk is displayed
 *      separately as informational and never fails validation (P0-2).
 *   5. No zero-load days (unless rest is prescribed)
 *
 * @param {number[]} historicalLoads
 * @param {number[]} plannedLoads - user's proposed loads for next 7 days
 * @param {object} [opts]
 * @param {object} [opts.limits] - risk-model options (weights, targetRisk, ...). When
 *   given with modelGated=true and ruleBasedOnly=false, days above the modeled risk
 *   target are violations too, and a zero-load day is accepted when that day's limits
 *   call for full rest. When ruleBasedOnly=true or modelGated=false, model risk is
 *   informational only and never fails validation.
 * @returns {{valid: boolean, violations: string[], projectedACWR: number[]}}
 */
export function validatePlan(historicalLoads, plannedLoads, opts = {}) {
  const { targetMax = SWEET_SPOT_MAX, hardCap = DANGER_ZONE, limits = null } = opts;
  const violations = [];
  const projectedACWR = projectACWR(historicalLoads, plannedLoads);

  // Rule 1: ACWR projections
  for (let i = 0; i < projectedACWR.length; i++) {
    const a = projectedACWR[i];
    if (a === null) continue;
    if (a > hardCap) {
      violations.push(`Day ${i + 1}: projected ACWR ${a.toFixed(2)} exceeds hard danger cap ${hardCap}`);
    } else if (a > targetMax) {
      violations.push(`Day ${i + 1}: projected ACWR ${fmtOver(a, targetMax, 2)} above sweet spot max ${targetMax}`);
    }
  }

  // v25 (P1-3): starting caps computed ONCE from the original history. The
  // ceiling search, the manual validator and the prescribed-rest check all use
  // these same bounds (recomputing them from history+plan would shift the
  // rolling windows as plan days are appended and let the validator disagree
  // with the planner).
  const acuteHist = ewma(historicalLoads, LAMBDA_ACUTE);
  const chronicHist = ewma(historicalLoads, LAMBDA_CHRONIC);
  const hLen = historicalLoads.length;
  const startingACWR = chronicHist[hLen - 1] === 0 ? null : acuteHist[hLen - 1] / chronicHist[hLen - 1];
  const startingPersonalCap = computePersonalCap(historicalLoads);
  const startingPreSpikeMedian = computePreSpikeMedian(historicalLoads);
  const startingIsPostSpike = startingACWR !== null && startingACWR > PRE_SPIKE_ACWR_THRESHOLD;
  const startingCaps = {
    personalCap: startingPersonalCap,
    preSpikeMedian: startingPreSpikeMedian,
    isPostSpike: startingIsPostSpike,
  };

  // Rule 2: Personal cap (exact bounds: no 0.1 AU slack)
  if (Number.isFinite(startingPersonalCap)) {
    for (let i = 0; i < plannedLoads.length; i++) {
      if (plannedLoads[i] > startingPersonalCap + 1e-9) {
        violations.push(`Day ${i + 1}: planned load ${plannedLoads[i].toFixed(1)} AU exceeds personal cap ${formatCeiling(startingPersonalCap)} AU (95th percentile of your historical loads)`);
      }
    }
  }

  // Rule 3: Post-spike rules (starting ACWR > 1.30)
  if (startingIsPostSpike) {
    if (Number.isFinite(startingPreSpikeMedian)) {
      for (let i = 0; i < plannedLoads.length; i++) {
        if (plannedLoads[i] > startingPreSpikeMedian + 1e-9) {
          violations.push(`Day ${i + 1}: planned load ${plannedLoads[i].toFixed(1)} AU exceeds pre-spike median ${formatCeiling(startingPreSpikeMedian)} AU (starting ACWR ${startingACWR.toFixed(2)} > ${PRE_SPIKE_ACWR_THRESHOLD})`);
        }
      }
    }

    const prev7DayTotal = computePrevious7DayTotal(historicalLoads);
    const planned7DayTotal = plannedLoads.reduce((a, b) => a + b, 0);
    if (planned7DayTotal >= prev7DayTotal) {
      violations.push(`Planned 7-day total ${formatCeiling(planned7DayTotal)} AU must be strictly below the previous 7-day total ${formatCeiling(prev7DayTotal)} AU (starting ACWR ${startingACWR.toFixed(2)} > ${PRE_SPIKE_ACWR_THRESHOLD})`);
    }
  }

  // Rule 4: Model-risk limits (only when the model is gated AND not rule-based-only).
  // P0-2: When ruleBasedOnly / !modelGated, experimental model risk must NOT
  // fail validation. Validate strictly against the transparent load rules above.
  if (limits && Array.isArray(limits.weights) && !limits.ruleBasedOnly && limits.modelGated) {
    const { weights, targetRisk = TARGET_RISK } = limits;
    projectDailyRisk(historicalLoads, plannedLoads, weights).forEach((p, i) => {
      if (p > targetRisk) {
        violations.push(`Day ${i + 1}: modeled injury risk ${fmtOver(p * 100, targetRisk * 100, 1)}% above the ${(targetRisk * 100).toFixed(0)}% target`);
      }
    });
  }

  // Rule 5: Zero-load days (excused only when the starting-caps ceiling
  // prescribes full rest for that day)
  for (let i = 0; i < plannedLoads.length; i++) {
    if (plannedLoads[i] <= 0 && !(limits && restIsPrescribed(historicalLoads, plannedLoads.slice(0, i), limits, startingCaps))) {
      violations.push(`Day ${i + 1}: zero load day may accelerate fitness decay`);
    }
  }

  return {
    valid: violations.length === 0,
    violations,
    projectedACWR,
  };
}

/** Modeled daily injury risk for each planned day (multi-feature model). */
export function projectDailyRisk(historicalLoads, plannedLoads, weights) {
  const all = [...historicalLoads, ...plannedLoads];
  const matrix = buildMultiFeatureMatrix(ewmaACWR(all), computeFatigueSeries(all), computeMonotonySeries(all));
  return predictMultiFeatureRisks(matrix.slice(historicalLoads.length), weights);
}

/** Format a value that breaks a limit without rounding it back onto the limit. */
function fmtOver(value, limit, decimals) {
  let text = value.toFixed(decimals);
  for (let d = decimals + 1; value > limit && Number(text) <= limit && d <= 6; d++) text = value.toFixed(d);
  return text;
}

/** True when the limits leave no better option than full rest on the next day.
 *  v25 (P1-3): uses the starting caps (computed from the original history) so
 *  the prescribed-rest check agrees with the planner instead of recomputing
 *  caps from history+plan whose rolling windows shift as days are appended. */
function restIsPrescribed(historicalLoads, earlierPlan, limits, startingCaps) {
  const [limit] = computeSafeDailyLoadCeiling([...historicalLoads, ...earlierPlan], { ...limits, days: 1, ruleCaps: startingCaps }).ceilings;
  return limit.withinTarget ? limit.ceilingLoad < 1 : limit.recoveryLoad === 0;
}

/**
 * Move a planned load onto the nearest load that meets one day's limits.
 * Prefers stepping down; only steps up when every lower load breaks the limits.
 */
function nearestLoadWithinLimit(load, limit) {
  if (!limit.withinTarget) return limit.recoveryLoad;
  if (load >= limit.ceilingLoad) return limit.ceilingLoad;
  const gap = limit.gaps.find((g) => load > (g.below ?? -1) && load < g.above);
  return gap ? gap.below ?? gap.above : load;
}

/* ============================================================
   Safe Daily Load Ceiling Prescription
   ============================================================ */

/** Plain-language reason a day has no acceptable load. Shared by board, planner and exports. */
export function describeShortfall(c, { targetRisk = TARGET_RISK, maxSafeACWR = SWEET_SPOT_MAX, riskApplied = true } = {}) {
  // v25: null risk/ACWR (no usable model fit) renders as N/A, never 0.0%.
  // v33: saturated scores (logit outside the training logit range) also
  // render as N/A; an extrapolated percentage is not a measurement.
  const reading = (risk, acwr, extrapolated) => `${Number.isFinite(risk) && !extrapolated ? `${fmtOver(risk * 100, targetRisk * 100, 1)}% risk` : 'risk N/A'}, ACWR ${acwr === null || acwr === undefined ? 'N/A' : fmtOver(acwr, maxSafeACWR, 2)}`;
  // v25 (P1-3): only promise the risk limit when it is actually applied.
  const limitText = riskApplied
    ? `no load meets \u2264 ${(targetRisk * 100).toFixed(0)}% risk and ACWR \u2264 ${maxSafeACWR.toFixed(2)}. `
    : `no load meets ACWR \u2264 ${maxSafeACWR.toFixed(2)} within the hard caps. `;
  // P0-1: reference the actual fallback action and its residual ACWR. When
  // full rest is the fallback, say so directly instead of naming a "minimum
  // tested" load that ignores the tested zero.
  if (c.fallbackAction === 'full_rest') {
    return limitText
      + `Even full rest yields ${reading(c.restRisk, c.restACWR, c.restRiskExtrapolated)}; the residual excess above the bound is unavoidable.`;
  }
  const shownLoad = c.fallbackLoad ?? c.ceilingLoad;
  return limitText
    + `The lowest tested load ${formatCeiling(shownLoad)} AU yields ${reading(c.predictedRisk, c.projectedACWR, c.riskExtrapolated)}; `
    + `full rest yields ${reading(c.restRisk, c.restACWR, c.restRiskExtrapolated)}.`;
}

/** Whole-AU ranges below the ceiling that break the limits, e.g. "550 to 1,197 AU"; '' if none. */
export function describeGaps(c) {
  return (c.gaps ?? [])
    .map((g) => [g.below === null ? 0 : Math.floor(g.below) + 1, Math.ceil(g.above) - 1])
    .filter(([low, high]) => high >= low)
    .map(([low, high]) => `${formatCeiling(low)} to ${formatCeiling(high)} AU`)
    .join(' and ');
}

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
 * Find load ranges in [0, ceiling] that break the limits. Edges are bisected and
 * quantized to 0.1 AU on the acceptable side.
 *
 * @param {number} ceiling - a load known to meet the limits
 * @param {(load: number) => boolean} meetsLimits
 * @returns {{below: number|null, above: number}[]} last acceptable load under each
 *   gap (null when the gap starts at full rest) and first acceptable load over it
 */
function findGaps(ceiling, meetsLimits) {
  const STEPS = 400;
  const edge = (good, bad) => {
    for (let i = 0; i < 30; i++) {
      const mid = (good + bad) / 2;
      if (meetsLimits(mid)) good = mid;
      else bad = mid;
    }
    return good;
  };
  const gaps = [];
  let open = null;
  let prev = 0;
  for (let i = 0; i <= STEPS; i++) {
    const load = i === STEPS ? ceiling : (ceiling * i) / STEPS;
    const ok = meetsLimits(load);
    if (!ok && !open) {
      open = { below: i === 0 ? null : Math.max(0, Math.floor(edge(prev, load) * 10) / 10) };
    } else if (ok && open) {
      gaps.push({ ...open, above: Math.min(ceiling, Math.ceil(edge(load, prev) * 10) / 10) });
      open = null;
    }
    prev = load;
  }
  return gaps;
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
 * The ceiling is the highest qualifying load found within the search cap
 * (default 2.5x the starting chronic average). Lower loads can fail too.
 * `gaps` lists the ranges below it that break the limits. Loads under
 * the floor (down to full rest) are searched only when nothing above it qualifies,
 * so `withinTarget: false` means no tested load met both limits. In that case
 * `ceilingLoad` is the least-bad load tested, and `recoveryLoad` is whichever of
 * that load or full rest sits closer to the limits.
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
 * @param {boolean} [opts.ruleBasedOnly=false] - when true, the ceiling is driven by
 *   transparent load rules ONLY (ACWR band, personal cap, pre-spike median, ramp limit).
 *   Model-predicted risk is computed for display but NEVER constrains the cap.
 * @param {boolean} [opts.modelGated=false] - legacy flag, always false in this build.
 *   The cap is always rule-based; model risk is labeled "experimental, not used for the cap".
 * @param {boolean} [opts.riskSupported=true] - v25 (P1-1): when false, no usable model
 *   fit exists (blank outcomes or an empty/single-class training split), so every
 *   modeled-risk field is null (never an invented 50.0% / 97.7% from zero weights).
 * @param {object} [opts.ruleCaps] - v25 (P1-3): optional {personalCap, preSpikeMedian,
 *   isPostSpike} computed from the ORIGINAL history, used instead of caps recomputed
 *   from history+plan so the validator and planner agree on exact bounds.
 * @returns {{ceilings: object[], targetRisk: number, maxSafeACWR: number, modelType: string, avgCeiling: number, allWithinTarget: boolean, message: string, ruleBasedOnly: boolean, modelGated: boolean, personalCap: number, preSpikeMedian: number}}
 */
export function computeSafeDailyLoadCeiling(historicalLoads, opts = {}) {
  const {
    days = 7,
    targetRisk = TARGET_RISK,
    maxSafeACWR = SWEET_SPOT_MAX,
    modelType = 'acwr',
    coef = { b0: -2.5, b1: 0, b2: 3.0 },
    weights = [0, 0, 0, 0, 0],
    trainingFeatures = null,
    l2 = modelType === 'multi' ? 0.01 : 0.001,
    floorPct = 0.3,
    maxCap = null,
    ruleBasedOnly = false,
    modelGated = false,
    riskSupported = true,
    ruleCaps = null,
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
      ruleBasedOnly,
      modelGated,
      riskSupported,
      personalCap: Infinity,
      preSpikeMedian: Infinity,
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

  // v13: Personal cap and pre-spike median constrain the search ceiling.
  // The headline ceiling is driven by transparent load rules ONLY.
  // v25 (P1-3): when ruleCaps is provided (validator / prescribed-rest checks),
  // use those starting caps instead of recomputing from history+plan.
  const personalCap = ruleCaps ? ruleCaps.personalCap : computePersonalCap(historicalLoads);
  const preSpikeMedian = ruleCaps ? ruleCaps.preSpikeMedian : computePreSpikeMedian(historicalLoads);
  const acuteHistForRule = ewma(historicalLoads, LAMBDA_ACUTE);
  const chronicHistForRule = ewma(historicalLoads, LAMBDA_CHRONIC);
  const startingACWRForRule = chronicHistForRule[hLen - 1] === 0 ? null
    : acuteHistForRule[hLen - 1] / chronicHistForRule[hLen - 1];
  const isPostSpike = ruleCaps ? ruleCaps.isPostSpike
    : (startingACWRForRule !== null && startingACWRForRule > PRE_SPIKE_ACWR_THRESHOLD);

  const requestedCap = maxCap ?? baseAvg * CEILING_SEARCH_MULTIPLIER;
  let absMax = Math.min(requestedCap, personalCap);
  if (isPostSpike) {
    absMax = Math.min(absMax, preSpikeMedian);
  }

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

  // v33 (P1): saturation gate for modeled-risk display. A logistic score is
  // only meaningful inside the range of logits the model produced on its own
  // training rows; past that range the sigmoid saturates toward 0 or 1 and
  // the percentage is an extrapolation artifact, not a measurement (a planned
  // near-uniform week, for example, drives the Foster monotony feature far
  // past anything seen in training). Flag candidates whose point or upper-CI
  // logit falls outside the training logit range, widened by 10% of its width
  // on each side for confidence-bound overshoot, so displays can render N/A
  // instead of a fabricated-looking precision (same principle as the v25
  // gating of unsupported fits to null). The raw score is still emitted next
  // to the flag for audit; only rendering is gated.
  let trainEtaLo = Infinity;
  let trainEtaHi = -Infinity;
  for (const row of designMatrix) {
    let eta = 0;
    for (let j = 0; j < weightVec.length; j++) eta += weightVec[j] * row[j];
    if (!Number.isFinite(eta)) continue;
    if (eta < trainEtaLo) trainEtaLo = eta;
    if (eta > trainEtaHi) trainEtaHi = eta;
  }
  const etaMargin = Number.isFinite(trainEtaLo) && Number.isFinite(trainEtaHi)
    ? (trainEtaHi - trainEtaLo) * 0.1
    : 0;
  const outsideTrainEta = (eta) => !Number.isFinite(trainEtaLo) || !Number.isFinite(trainEtaHi)
    ? false
    : !Number.isFinite(eta) || eta < trainEtaLo - etaMargin - 1e-9 || eta > trainEtaHi + etaMargin + 1e-9;

  // Quantized search bounds: floor >= loadFloor, cap <= absMax.
  // When the bounds cross (e.g. the personal cap sits below the load floor),
  // never raise the search maximum above the hard caps: search the full
  // range down to zero instead, so no emitted ceiling can exceed the cap.
  let minSafeLoad = Math.ceil(loadFloor * 10) / 10;
  let maxSearchLoad = Math.floor(absMax * 10) / 10;
  if (maxSearchLoad < minSafeLoad) {
    minSafeLoad = 0;
    maxSearchLoad = Math.max(0, Math.floor(absMax * 10) / 10);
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

      const { pointRisk, upper95, se } = predictWithUpper95(features, weightVec, covMatrix);
      // v33: saturation gate on the point and upper-CI logits.
      let pointEta = 0;
      for (let j = 0; j < weightVec.length; j++) pointEta += weightVec[j] * features[j];
      const extrapolated = outsideTrainEta(pointEta) || outsideTrainEta(pointEta + Z_975 * se);
      const safeACWR = acwr === null || acwr <= maxSafeACWR;
      // v24: enforce BOTH hard caps inside the predicate, so no candidate
      // above the personal cap (or the pre-spike median when post-spike)
      // can ever qualify, even if a caller widens the search bounds.
      const withinPersonalCap = !Number.isFinite(personalCap) || candLoad <= personalCap + 1e-9;
      const withinPreSpikeMedian = !isPostSpike || !Number.isFinite(preSpikeMedian) || candLoad <= preSpikeMedian + 1e-9;
      const withinHardCaps = withinPersonalCap && withinPreSpikeMedian;
      // v13: When ruleBasedOnly, feasibility is determined by transparent load
      // rules ONLY (ACWR band + personal cap + pre-spike median, already
      // enforced via absMax). Model risk is displayed but never constrains.
      // When not ruleBasedOnly, model risk also constrains (legacy behavior),
      // except when no usable fit exists (v25: riskSupported false).
      const feasible = withinHardCaps && (ruleBasedOnly
        ? safeACWR
        : safeACWR && (!riskSupported || pointRisk <= targetRisk));
      return {
        load: candLoad,
        risk: pointRisk,
        upper95,
        acwr,
        safeACWR,
        withinHardCaps,
        feasible,
        extrapolated,
        nextAcute,
        nextChronic,
        nextFatigue,
      };
    };

    // Build deterministic dense grid over [searchMin, maxSearchLoad],
    // explicitly including the closed-form ACWR = maxSafeACWR boundary load.
    let searchMin = minSafeLoad;
    let gridLoads = [];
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

    let gridEvals = gridLoads.map((l) => evaluateCandidate(l));

    // Find highest index satisfying BOTH risk <= targetRisk AND acwr <= maxSafeACWR
    let bestFeasibleIdx = -1;
    for (let i = 0; i < gridEvals.length; i++) {
      if (gridEvals[i].feasible) bestFeasibleIdx = i;
    }

    // Nothing at or above the floor qualifies: look below it, down to full rest.
    if (bestFeasibleIdx < 0) {
      const lowLoads = Array.from({ length: GRID_STEPS + 1 }, (_, i) => (minSafeLoad * i) / GRID_STEPS);
      const lowEvals = lowLoads.map((l) => evaluateCandidate(l));
      let lowBest = -1;
      for (let i = lowEvals.length - 1; i >= 0; i--) {
        if (lowEvals[i].feasible) { lowBest = i; break; }
      }
      if (lowBest >= 0) {
        searchMin = 0;
        gridLoads = lowLoads;
        gridEvals = lowEvals;
        bestFeasibleIdx = lowBest;
      }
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
      chosenLoad = Math.max(searchMin, Math.min(maxSearchLoad, Math.floor(bestCont * 10) / 10));
      let checkEv = evaluateCandidate(chosenLoad);
      if (!checkEv.feasible) {
        // Step down by 0.1 AU within the local bracket if needed, else scan quantized feasible loads
        let found = false;
        for (let step = 1; step <= 20; step++) {
          const down = Math.round((chosenLoad - step * 0.1) * 10) / 10;
          if (down < searchMin) break;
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
            const q = Math.max(searchMin, Math.min(maxSearchLoad, Math.floor(gridLoads[i] * 10) / 10));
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
      // Check if any grid point satisfies the ACWR safety ceiling within the hard caps.
      let bestSafeIdx = -1;
      for (let i = 0; i < gridEvals.length; i++) {
        if (!gridEvals[i].safeACWR || !gridEvals[i].withinHardCaps) continue;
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
            if (ev.safeACWR && ev.withinHardCaps && ev.risk < bestEv.risk - 1e-12) {
              bestEv = ev;
            }
          }
        }
        chosenLoad = Math.max(minSafeLoad, Math.min(maxSearchLoad, Math.floor(bestEv.load * 10) / 10));
        const chosenEv = evaluateCandidate(chosenLoad);
        if (!chosenEv.safeACWR || !chosenEv.withinHardCaps) {
          chosenLoad = minSafeLoad;
        }
      } else {
        // Case C: extreme red-zone where no tested load meets the ACWR bound.
        // P0-1: evaluate full rest explicitly alongside the grid and pick the
        // load minimizing the projected ACWR (monotonic taper out of danger).
        // Rest is always a candidate, even below the floor.
        const restEvalC = evaluateCandidate(0);
        let bestLoadC = 0;
        let bestAcwrC = restEvalC.acwr ?? Infinity;
        for (let i = 0; i < gridEvals.length; i++) {
          const aCur = gridEvals[i].acwr ?? Infinity;
          if (aCur < bestAcwrC) { bestAcwrC = aCur; bestLoadC = gridLoads[i]; }
        }
        chosenLoad = Math.max(0, Math.min(maxSearchLoad, Math.floor(bestLoadC * 10) / 10));
      }
    }

    const finalEv = evaluateCandidate(chosenLoad);
    const restEv = evaluateCandidate(0);

    // P0-1: rule-only purity. In ruleBasedOnly / unsupported-risk mode, NEVER
    // read model probabilities for the decision. The fallback is chosen
    // deterministically from the transparent rule violation (ACWR excess)
    // alone. Model risk is displayed separately and never constrains.
    const ruleExcess = (e) => Math.max(0, (e.acwr ?? 0) / maxSafeACWR - 1);
    const excess = ruleBasedOnly
      ? ruleExcess
      : (e) => Math.max(0, e.risk / targetRisk - 1) + ruleExcess(e);

    // P0-1: unified infeasible result. When no load meets the rules, the safe
    // ceiling is null (never a number presented as safe in tables/exports).
    // The fallback action and projected residual ACWR are stored separately,
    // distinguishing unavoidable residual excess from a coach exceeding a
    // feasible cap.
    const feasible = finalEv.feasible;
    const restStrictlyBetter = excess(restEv) < excess(finalEv) - 1e-12;
    const fallbackLoad = feasible ? null : (restStrictlyBetter ? 0 : chosenLoad);
    const fallbackEv = feasible ? null : (restStrictlyBetter ? restEv : finalEv);
    // P0-1: the fallback action is full rest whenever the fallback load is 0,
    // whether rest won the comparison or the min-ACWR candidate was already 0.
    const fallbackAction = feasible ? null : (fallbackLoad === 0 ? 'full_rest' : 'recovery');

    // v25 (P1-1): with no usable model fit, every modeled-risk field is null
    // (never an invented percentage from unfitted zero weights).
    // v33 (P1): riskExtrapolated flags scores whose logit falls outside the
    // training logit range (saturated extrapolation); the raw value stays
    // emitted for audit, but displays must render N/A instead of a saturated
    // percentage.
    ceilings.push({
      day: d + 1,
      ceilingLoad: chosenLoad,
      safeCeiling: feasible ? chosenLoad : null,
      predictedRisk: riskSupported ? finalEv.risk : null,
      predictedRiskUpper95: riskSupported ? finalEv.upper95 : null,
      riskExtrapolated: riskSupported ? finalEv.extrapolated : false,
      projectedACWR: finalEv.acwr,
      withinTarget: feasible,
      gaps: feasible ? findGaps(chosenLoad, (load) => evaluateCandidate(load).feasible) : [],
      restRisk: riskSupported ? restEv.risk : null,
      restRiskExtrapolated: riskSupported ? restEv.extrapolated : false,
      restACWR: restEv.acwr,
      recoveryLoad: feasible ? chosenLoad : fallbackLoad,
      fallbackAction,
      fallbackLoad,
      residualACWR: feasible ? null : fallbackEv.acwr,
    });

    // P0-1: advance the projection on the ACTUAL fallback load, not the failed
    // candidate. When the advice is full rest, the next day's projection must
    // assume rest was taken.
    const advanceLoad = feasible ? chosenLoad : fallbackLoad;
    const advanceEv = feasible ? finalEv : fallbackEv;
    curAcute = advanceEv.nextAcute;
    curChronic = advanceEv.nextChronic;
    curCumSum += advanceLoad;
    curFatigue = advanceEv.nextFatigue;
    recentWindow.push(advanceLoad);
    if (recentWindow.length > 6) recentWindow.shift();
  }

  const avgCeiling = ceilings.reduce((s, c) => s + c.ceilingLoad, 0) / ceilings.length;
  const allWithin = ceilings.every((c) => c.withinTarget);

  const missed = ceilings.filter((c) => !c.withinTarget);

  let message;
  if (ruleBasedOnly) {
    // P0-1: When ruleBasedOnly, never claim model risk is constrained.
    // The ceilings satisfy the transparent load rules only; model risk is
    // displayed separately and does not constrain the cap.
    const ruleList = `ACWR <= ${maxSafeACWR.toFixed(2)}, personal cap ${formatCeiling(personalCap)} AU${isPostSpike ? `, pre-spike median ${formatCeiling(preSpikeMedian)} AU` : ''}`;
    if (allWithin) {
      message = `Highest load within the transparent load rules (${ruleList}) for all ${days} days (average ${avgCeiling.toFixed(0)} AU).`;
    } else {
      message = missed.map((c) => {
        const earlier = c.day > 1 ? ', after training earlier days at the loads below' : '';
        return `No load meets the transparent load rules on Day ${c.day}${earlier}: ${describeShortfall(c, { targetRisk, maxSafeACWR, riskApplied: false })}`;
      }).join(' ');
    }
    const gapDays = ceilings
      .map((c) => [c.day, describeGaps(c)])
      .filter(([, text]) => text)
      .map(([day, text]) => `Day ${day}, ${text}`);
    if (gapDays.length > 0) {
      message += ` Not every load below a ceiling qualifies. These ranges break the rules: ${gapDays.join('; ')}.`;
    }
    const bound = maxCap == null ? `${CEILING_SEARCH_MULTIPLIER}x the starting chronic load average` : `${maxSearchLoad} AU`;
    message += ` The search stops at ${bound}. Each ceiling is the highest qualifying load found within that range.`;
    if (!modelGated) {
      message += ' Model-predicted risk is experimental, shown separately, and does not constrain the cap.';
    }
  } else {
    if (allWithin) {
      message = `Training each day at its ceiling (average ${avgCeiling.toFixed(0)} AU) keeps predicted daily risk at or below ${(targetRisk * 100).toFixed(0)}% and ACWR at or below ${maxSafeACWR.toFixed(2)} for all ${days} days.`;
    } else {
      message = missed.map((c) => {
        const earlier = c.day > 1 ? ', after training earlier days at the loads below' : '';
        return `Rest / recovery needed on Day ${c.day}${earlier}: ${describeShortfall(c, { targetRisk, maxSafeACWR, riskApplied: riskSupported })}`;
      }).join(' ');
    }
    const gapDays = ceilings
      .map((c) => [c.day, describeGaps(c)])
      .filter(([, text]) => text)
      .map(([day, text]) => `Day ${day}, ${text}`);
    if (gapDays.length > 0) {
      message += ` Not every load below a ceiling qualifies. These ranges break the limits: ${gapDays.join('; ')}.`;
    }

    const bound = maxCap == null ? `${CEILING_SEARCH_MULTIPLIER}x the starting chronic load average` : `${maxSearchLoad} AU`;
    message += ` The search stops at ${bound}. Each ceiling is the highest qualifying load found within that range.`;
  }

  // v25 (P1-1): disclose when modeled risk is unavailable instead of showing
  // invented percentages from an unfitted model.
  if (!riskSupported) {
    message += ' Modeled risk is unavailable (no usable outcome labels for model fitting), so all risk figures are N/A.';
  }

  return {
    ceilings,
    targetRisk,
    maxSafeACWR,
    modelType,
    avgCeiling: Math.round(avgCeiling * 10) / 10,
    allWithinTarget: allWithin,
    message,
    ruleBasedOnly,
    modelGated,
    riskSupported,
    personalCap,
    preSpikeMedian,
  };
}
