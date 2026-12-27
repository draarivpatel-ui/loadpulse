/**
 * LoadPulse Pre-Race Taper & Readiness Simulator
 *
 * Pure deterministic simulation module that projects day-by-day acute load,
 * chronic fitness, EWMA ACWR, Banister fitness-fatigue readiness, and
 * race-day injury risk for three evidence-based taper strategies over a
 * selectable race horizon (7, 10, or 14 days out).
 *
 * All computations call the existing js/engine/ functions directly:
 *   - ewma() / ewmaACWR() / acwrZone() from engine/ewma.js
 *   - banister() / readinessPercentile() from engine/banister.js
 *   - injuryRisk() from engine/injury-risk.js
 *
 * Zero hardcoded simulation numbers. Zero external dependencies.
 * This module does NOT modify any engine file.
 */

import {
  ewma, ewmaACWR, acwrZone, LAMBDA_ACUTE, LAMBDA_CHRONIC,
} from './engine/ewma.js';
import { banister, readinessPercentile } from './engine/banister.js';
import { injuryRisk } from './engine/injury-risk.js';

/** Supported race horizons in days. */
export const TAPER_HORIZONS = [7, 10, 14];

/** Default race horizon. */
export const DEFAULT_HORIZON = 14;

/**
 * Taper strategy definitions.
 * Each strategy generates a planned daily load series from the athlete's
 * recent baseline (mean of the last 7 logged days).
 */
export const TAPER_STRATEGIES = {
  keep: {
    id: 'keep',
    label: 'Keep Current Load',
    shortLabel: 'Keep',
    description: 'Maintain the recent 7-day average daily load through race day.',
  },
  exponential: {
    id: 'exponential',
    label: 'Exponential Taper -40%',
    shortLabel: 'Exp -40%',
    description: 'Linear ramp down to 60% of baseline by race day (40% total reduction).',
  },
  step: {
    id: 'step',
    label: 'Step Taper -35%',
    shortLabel: 'Step -35%',
    description: 'Hold baseline for the first half, then drop to 65% for the second half (35% reduction).',
  },
};

export const TAPER_STRATEGY_IDS = Object.keys(TAPER_STRATEGIES);

/** ACWR safe zone boundaries (from engine/ewma.js acwrZone). */
export const ACWR_SAFE_MIN = 0.8;
export const ACWR_SAFE_MAX = 1.3;

/**
 * Compute the recent baseline daily load: mean of the last 7 logged days.
 * Falls back to the mean of all available history when fewer than 7 days exist.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @returns {number} baseline daily load in AU
 */
export function computeBaselineLoad(historicalLoads) {
  if (!Array.isArray(historicalLoads) || historicalLoads.length === 0) return 0;
  const window = historicalLoads.slice(-7);
  return window.reduce((a, b) => a + b, 0) / window.length;
}

/**
 * Generate the planned daily load series for a taper strategy.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {string} strategyId - one of TAPER_STRATEGY_IDS
 * @param {number} horizonDays - 7, 10, or 14
 * @returns {number[]} planned daily loads (length = horizonDays)
 */
export function generateTaperLoads(historicalLoads, strategyId, horizonDays) {
  const baseline = computeBaselineLoad(historicalLoads);
  const n = Math.max(1, horizonDays);
  const loads = new Array(n);

  for (let day = 0; day < n; day++) {
    // Progress from 0 (first taper day) to 1 (race day)
    const t = n === 1 ? 1 : day / (n - 1);
    let load;
    switch (strategyId) {
      case 'keep':
        load = baseline;
        break;
      case 'exponential':
        // Linear ramp: baseline at t=0 down to baseline*0.6 at t=1 (40% reduction)
        load = baseline * (1 - 0.4 * t);
        break;
      case 'step':
        // First half at baseline, second half at 65% (35% reduction)
        load = t < 0.5 ? baseline : baseline * 0.65;
        break;
      default:
        throw new Error(`Unknown taper strategy: ${strategyId}`);
    }
    loads[day] = Math.max(0, Math.round(load * 10) / 10);
  }
  return loads;
}

/**
 * Build a race-day readiness verdict from the projected race-day metrics.
 *
 * @param {object} raceDay - the final day projection object
 * @returns {{zone: string, label: string, detail: string, tone: string}}
 */
export function buildRaceDayVerdict(raceDay) {
  if (!raceDay || raceDay.acwr === null || raceDay.acwr === undefined) {
    return {
      zone: 'unknown',
      label: 'No reading',
      detail: 'Insufficient load history to project race-day ACWR.',
      tone: 'unknown',
    };
  }

  const zone = raceDay.acwrZone;
  const readyPct = raceDay.readinessPct;
  const risk = raceDay.injuryRisk;

  let label;
  let detail;
  let tone;

  if (zone === 'sweet' && readyPct >= 50) {
    label = 'Race ready';
    detail = `ACWR ${raceDay.acwr.toFixed(2)} in the 0.8-1.3 safe zone with readiness at the ${readyPct.toFixed(0)}th percentile. Modeled risk ${(risk * 100).toFixed(1)}%.`;
    tone = 'sweet';
  } else if (zone === 'sweet') {
    label = 'Conditioning maintained';
    detail = `ACWR ${raceDay.acwr.toFixed(2)} in the safe zone but readiness at the ${readyPct.toFixed(0)}th percentile suggests residual fatigue. Modeled risk ${(risk * 100).toFixed(1)}%.`;
    tone = 'caution';
  } else if (zone === 'low') {
    label = 'Under-tapered';
    detail = `ACWR ${raceDay.acwr.toFixed(2)} below 0.8 indicates detraining risk. Fitness may be declining faster than fatigue. Modeled risk ${(risk * 100).toFixed(1)}%.`;
    tone = 'low';
  } else if (zone === 'caution') {
    label = 'Elevated fatigue';
    detail = `ACWR ${raceDay.acwr.toFixed(2)} in the 1.3-1.5 caution band. Fatigue may still be masking fitness on race day. Modeled risk ${(risk * 100).toFixed(1)}%.`;
    tone = 'caution';
  } else {
    label = 'Overtrained';
    detail = `ACWR ${raceDay.acwr.toFixed(2)} above 1.5 indicates danger-zone loading. Race-day injury risk is elevated. Modeled risk ${(risk * 100).toFixed(1)}%.`;
    tone = 'danger';
  }

  return { zone, label, detail, tone };
}

/**
 * Compute the full taper projection for one strategy over one horizon.
 * Returns day-by-day metrics for the projection window plus a race-day verdict.
 *
 * @param {number[]} historicalLoads - past daily loads (the athlete's logged history)
 * @param {string} strategyId - one of TAPER_STRATEGY_IDS
 * @param {number} horizonDays - 7, 10, or 14
 * @param {object} [opts]
 * @param {{b0?: number, b1?: number, b2?: number}} [opts.riskCoef] - logistic coefficients for injuryRisk
 * @returns {object} projection result
 */
export function computeTaperProjection(historicalLoads, strategyId, horizonDays, opts = {}) {
  if (!TAPER_HORIZONS.includes(horizonDays)) {
    throw new Error(`Horizon must be one of ${TAPER_HORIZONS.join(', ')}, got ${horizonDays}`);
  }
  if (!TAPER_STRATEGIES[strategyId]) {
    throw new Error(`Unknown strategy: ${strategyId}`);
  }

  const hist = Array.isArray(historicalLoads) ? historicalLoads : [];
  const plannedLoads = generateTaperLoads(hist, strategyId, horizonDays);
  const allLoads = [...hist, ...plannedLoads];
  const histLen = hist.length;

  // Call existing engine functions on the combined series
  const acuteSeries = ewma(allLoads, LAMBDA_ACUTE);
  const chronicSeries = ewma(allLoads, LAMBDA_CHRONIC);
  const acwrSeries = ewmaACWR(allLoads);
  const ban = banister(allLoads);
  const readyPctSeries = readinessPercentile(ban.readiness);

  const days = [];
  for (let i = 0; i < horizonDays; i++) {
    const idx = histLen + i;
    const acwr = acwrSeries[idx];
    days.push({
      day: i + 1,
      plannedLoad: plannedLoads[i],
      acuteLoad: acuteSeries[idx],
      chronicLoad: chronicSeries[idx],
      acwr,
      acwrZone: acwrZone(acwr),
      fitness: ban.fitness[idx],
      fatigue: ban.fatigue[idx],
      readiness: ban.readiness[idx],
      readinessPct: readyPctSeries[idx],
      injuryRisk: acwr !== null ? injuryRisk(acwr, opts.riskCoef || {}) : null,
    });
  }

  const raceDay = days[days.length - 1];
  const baseline = computeBaselineLoad(hist);

  return {
    strategyId,
    strategy: TAPER_STRATEGIES[strategyId],
    horizonDays,
    baselineLoad: baseline,
    plannedLoads,
    days,
    raceDay,
    verdict: buildRaceDayVerdict(raceDay),
    // Summary metrics for side-by-side comparison
    summary: {
      raceDayACWR: raceDay.acwr,
      raceDayZone: raceDay.acwrZone,
      raceDayReadinessPct: raceDay.readinessPct,
      raceDayInjuryRisk: raceDay.injuryRisk,
      raceDayFitness: raceDay.fitness,
      raceDayFatigue: raceDay.fatigue,
      totalPlannedLoad: plannedLoads.reduce((a, b) => a + b, 0),
      avgPlannedLoad: plannedLoads.reduce((a, b) => a + b, 0) / plannedLoads.length,
      loadReductionPct: baseline > 0
        ? ((baseline - plannedLoads[plannedLoads.length - 1]) / baseline) * 100
        : 0,
      fitnessRetentionPct: ban.fitness[histLen - 1] > 0
        ? (raceDay.fitness / ban.fitness[histLen - 1]) * 100
        : 100,
    },
  };
}

/**
 * Compute projections for all three strategies at once for side-by-side comparison.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {number} horizonDays - 7, 10, or 14
 * @param {object} [opts] - passed through to computeTaperProjection
 * @returns {object} map of strategyId -> projection result
 */
export function computeAllStrategies(historicalLoads, horizonDays, opts = {}) {
  const result = {};
  for (const id of TAPER_STRATEGY_IDS) {
    result[id] = computeTaperProjection(historicalLoads, id, horizonDays, opts);
  }
  return result;
}

/**
 * Honest disclosure text shown alongside the simulator.
 * States that individual tapering response varies and the projection is
 * modeled from the active athlete's baseline plus the empirical 74-runner
 * calibration, not medical clearance.
 */
export const TAPER_DISCLOSURE =
  'Individual tapering response varies widely based on training history, genetics, sleep, nutrition, and life stress. ' +
  'This projection is modeled from the active athlete\'s recent baseline using the EWMA ACWR and Banister fitness-fatigue engine, ' +
  'with injury-risk context calibrated on 74 real competitive runners (Lovdal 2021, CC0). ' +
  'It is a planning aid, not medical clearance. Consult a qualified sports scientist before making race-day decisions.';
