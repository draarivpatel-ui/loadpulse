/**
 * LoadPulse 28-Day Return-to-Play (RTP) Post-Injury Ramp-Up Planner
 *
 * Pure deterministic simulation module that projects day-by-day EWMA ACWR,
 * Banister fitness-fatigue readiness, and logistic injury risk across a
 * simulated injury/illness layoff (7, 14, or 21 rest days appended to the
 * active athlete's logged history) followed by a 28-day ramp-up comparing
 * three concrete return-to-play protocols:
 *   1. Conservative Ramp (+10%/wk)
 *   2. Standard Ramp (+15%/wk)
 *   3. Aggressive Ramp (+25%/wk)
 *
 * The chronic-load denominator trap: after a layoff the 28-day EWMA chronic
 * load decays sharply, so even ordinary training days can spike the EWMA
 * ACWR above 1.5 (the classic return-to-play re-injury trap). This module
 * makes that denominator decay visible and comparable across protocols.
 *
 * All computations call the existing js/engine/ functions directly:
 *   - ewma() / ewmaACWR() / acwrZone() from engine/ewma.js
 *   - banister() / readinessPercentile() from engine/banister.js
 *   - injuryRisk() from engine/injury-risk.js
 *   - toCSV() from engine/csv.js (OWASP CSV-injection neutralization)
 *
 * Zero hardcoded simulation numbers. Zero external dependencies.
 * This module does NOT modify any engine file.
 */

import {
  ewma, ewmaACWR, acwrZone, LAMBDA_ACUTE, LAMBDA_CHRONIC,
} from './engine/ewma.js';
import { banister, readinessPercentile } from './engine/banister.js';
import { injuryRisk } from './engine/injury-risk.js';
import { computePersonalCap } from './engine/optimizer.js';
import { toCSV } from './engine/csv.js';
import { computeBaselineLoad } from './taper.js';

/** Supported layoff durations in days. */
export const RTP_LAYOFFS = [7, 14, 21];

/** Default layoff duration. */
export const DEFAULT_LAYOFF = 14;

/** Length of the simulated ramp-up window in days. */
export const RTP_DAYS = 28;

/** EWMA ACWR high-risk threshold (danger zone lower bound). */
export const HIGH_RISK_ACWR = 1.5;

/** EWMA ACWR caution threshold (safe-zone upper bound). */
export const CAUTION_ACWR = 1.3;

/** Fraction of pre-layoff chronic load considered "regained". */
export const CHRONIC_RECOVERY_TARGET = 0.9;

/**
 * Return-to-play protocol definitions.
 * Each protocol ramps the planned daily load from a starting fraction of
 * the athlete's pre-layoff baseline (mean of the last 7 logged days),
 * compounding once per 7-day week at the protocol's weekly rate.
 */
export const RTP_PROTOCOLS = {
  conservative: {
    id: 'conservative',
    label: 'Conservative Ramp (+10%/wk)',
    shortLabel: 'Conservative +10%/wk',
    weeklyRate: 0.10,
    startFraction: 0.50,
    description: 'Restart at 50% of the pre-layoff baseline and add 10% per week. The slowest return; keeps the acute numerator from outrunning the decayed chronic denominator.',
  },
  standard: {
    id: 'standard',
    label: 'Standard Ramp (+15%/wk)',
    shortLabel: 'Standard +15%/wk',
    weeklyRate: 0.15,
    startFraction: 0.65,
    description: 'Restart at 65% of the pre-layoff baseline and add 15% per week. A middle-ground return that regains most of the chronic load inside 28 days.',
  },
  aggressive: {
    id: 'aggressive',
    label: 'Aggressive Ramp (+25%/wk)',
    shortLabel: 'Aggressive +25%/wk',
    weeklyRate: 0.25,
    startFraction: 0.80,
    description: 'Restart at 80% of the pre-layoff baseline and add 25% per week. The fastest return; most likely to spike EWMA ACWR above 1.5 while the chronic denominator is still depleted.',
  },
};

export const RTP_PROTOCOL_IDS = Object.keys(RTP_PROTOCOLS);

/**
 * Generate the planned daily load series for one RTP protocol.
 * Weekly step ramp: days 0-6 at startFraction, days 7-13 at
 * startFraction * (1 + weeklyRate), and so on, compounded weekly.
 *
 * @param {number} baselineLoad - pre-layoff baseline daily load in AU
 * @param {string} protocolId - one of RTP_PROTOCOL_IDS
 * @returns {number[]} planned daily loads (length = RTP_DAYS)
 */
export function generateRampLoads(baselineLoad, protocolId) {
  const protocol = RTP_PROTOCOLS[protocolId];
  if (!protocol) {
    throw new Error(`Unknown RTP protocol: ${protocolId}`);
  }
  const base = Number.isFinite(baselineLoad) && baselineLoad > 0 ? baselineLoad : 0;
  const loads = new Array(RTP_DAYS);
  for (let day = 0; day < RTP_DAYS; day++) {
    const week = Math.floor(day / 7);
    const fraction = protocol.startFraction * Math.pow(1 + protocol.weeklyRate, week);
    loads[day] = Math.max(0, Math.round(base * fraction * 10) / 10);
  }
  return loads;
}

/**
 * Build the simulated load series: logged history, then layoffDays of
 * zero load, then the 28-day protocol ramp.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {string} protocolId - one of RTP_PROTOCOL_IDS
 * @param {number} layoffDays - 7, 14, or 21
 * @returns {{allLoads: number[], rampLoads: number[], rampStartIndex: number, baselineLoad: number}}
 */
export function buildRTPSimulation(historicalLoads, protocolId, layoffDays) {
  if (!RTP_LAYOFFS.includes(layoffDays)) {
    throw new Error(`Layoff must be one of ${RTP_LAYOFFS.join(', ')}, got ${layoffDays}`);
  }
  const hist = Array.isArray(historicalLoads) ? historicalLoads : [];
  const baselineLoad = computeBaselineLoad(hist);
  const rampLoads = generateRampLoads(baselineLoad, protocolId);
  const layoffLoads = new Array(layoffDays).fill(0);
  const allLoads = [...hist, ...layoffLoads, ...rampLoads];
  return {
    allLoads,
    rampLoads,
    rampStartIndex: hist.length + layoffDays,
    baselineLoad,
  };
}

/**
 * Compute the full RTP projection for one protocol over one layoff.
 * Every metric is produced by the real engine functions called on the
 * combined history + layoff + ramp series, so the projection is exactly
 * what the LoadPulse EWMA ACWR, Banister, and injury-risk engines compute.
 *
 * @param {number[]} historicalLoads - past daily loads (the athlete's logged history)
 * @param {string} protocolId - one of RTP_PROTOCOL_IDS
 * @param {number} layoffDays - 7, 14, or 21
 * @param {object} [opts]
 * @param {{b0?: number, b1?: number, b2?: number}} [opts.riskCoef] - logistic coefficients for injuryRisk
 * @param {boolean} [opts.riskSupported=true] - v25 (P1-1): when false, no usable model
 *   fit exists (blank outcomes or an empty/single-class training split), so every
 *   modeled-risk field is null instead of an invented percentage.
 * @returns {object} projection result
 */
export function computeRTPProjection(historicalLoads, protocolId, layoffDays, opts = {}) {
  if (!RTP_PROTOCOLS[protocolId]) {
    throw new Error(`Unknown RTP protocol: ${protocolId}`);
  }
  const hist = Array.isArray(historicalLoads) ? historicalLoads : [];
  // v25 (P1-1): suppress modeled risk entirely when no usable fit exists.
  const riskSupported = opts.riskSupported !== false;
  const sim = buildRTPSimulation(hist, protocolId, layoffDays);
  const histLen = hist.length;

  // v24: clamp the protocol ramp to the athlete's personal cap so the
  // projection never silently contradicts the cap shown on the board.
  // Days where the raw protocol ramp exceeded the cap are flagged.
  const personalCap = computePersonalCap(hist);
  const rawRampLoads = sim.rampLoads;
  const rampLoads = rawRampLoads.map((l) =>
    (Number.isFinite(personalCap) ? Math.min(l, Math.max(0, personalCap)) : l));
  const capExceedanceDays = rawRampLoads.reduce(
    (n, l, i) => n + (l > rampLoads[i] + 1e-9 ? 1 : 0), 0
  );
  const layoffLoads = new Array(layoffDays).fill(0);
  const allLoads = [...hist, ...layoffLoads, ...rampLoads];
  const rampStartIndex = histLen + layoffDays;
  const baselineLoad = sim.baselineLoad;

  // Call the existing engine functions on the combined series
  const acuteSeries = ewma(allLoads, LAMBDA_ACUTE);
  const chronicSeries = ewma(allLoads, LAMBDA_CHRONIC);
  const acwrSeries = ewmaACWR(allLoads);
  const ban = banister(allLoads);
  const readyPctSeries = readinessPercentile(ban.readiness);

  const preLayoffChronicLoad = histLen > 0 ? chronicSeries[histLen - 1] : 0;
  const chronicAtReturn = rampStartIndex > 0 ? chronicSeries[rampStartIndex - 1] : 0;

  const days = [];
  for (let i = 0; i < RTP_DAYS; i++) {
    const idx = rampStartIndex + i;
    const acwr = acwrSeries[idx];
    days.push({
      day: i + 1,
      plannedLoad: rampLoads[i],
      rawPlannedLoad: rawRampLoads[i],
      capExceeded: rawRampLoads[i] > rampLoads[i] + 1e-9,
      acuteLoad: acuteSeries[idx],
      chronicLoad: chronicSeries[idx],
      acwr,
      acwrZone: acwrZone(acwr),
      fitness: ban.fitness[idx],
      fatigue: ban.fatigue[idx],
      readiness: ban.readiness[idx],
      readinessPct: readyPctSeries[idx],
      injuryRisk: riskSupported && acwr !== null ? injuryRisk(acwr, opts.riskCoef || {}) : null,
    });
  }

  // Summary metrics
  let peakACWR = null;
  let peakACWRDay = null;
  let highRiskDays = 0;
  let cautionDays = 0;
  let peakInjuryRisk = null;
  for (const d of days) {
    if (d.acwr === null || Number.isNaN(d.acwr)) continue;
    if (peakACWR === null || d.acwr > peakACWR) {
      peakACWR = d.acwr;
      peakACWRDay = d.day;
    }
    if (d.acwr > HIGH_RISK_ACWR) highRiskDays++;
    else if (d.acwr > CAUTION_ACWR) cautionDays++;
    if (d.injuryRisk !== null && (peakInjuryRisk === null || d.injuryRisk > peakInjuryRisk)) {
      peakInjuryRisk = d.injuryRisk;
    }
  }

  // First ramp day that both regains >= 90% of the pre-layoff chronic load
  // AND stays inside the ACWR planning band (<= 1.3): the "regained within
  // the planning band" day. This is a rule-based planning milestone, not
  // medical clearance.
  let dayRegains90 = null;
  if (preLayoffChronicLoad > 0) {
    const target = CHRONIC_RECOVERY_TARGET * preLayoffChronicLoad;
    for (const d of days) {
      if (d.chronicLoad >= target && d.acwr !== null && d.acwr <= CAUTION_ACWR) {
        dayRegains90 = d.day;
        break;
      }
    }
  }

  const endDay = days[days.length - 1];

  return {
    protocolId,
    protocol: RTP_PROTOCOLS[protocolId],
    layoffDays,
    baselineLoad,
    personalCap: Number.isFinite(personalCap) ? personalCap : null,
    capExceedanceDays,
    preLayoffChronicLoad,
    chronicAtReturn,
    chronicDecayPct: preLayoffChronicLoad > 0
      ? ((preLayoffChronicLoad - chronicAtReturn) / preLayoffChronicLoad) * 100
      : 0,
    rampLoads,
    rawRampLoads,
    days,
    summary: {
      peakACWR,
      peakACWRDay,
      highRiskDays,
      cautionDays,
      dayRegains90,
      peakInjuryRisk,
      capExceedanceDays,
      personalCap: Number.isFinite(personalCap) ? personalCap : null,
      endChronicLoad: endDay.chronicLoad,
      chronicRecoveryPct: preLayoffChronicLoad > 0
        ? (endDay.chronicLoad / preLayoffChronicLoad) * 100
        : 0,
      endReadinessPct: endDay.readinessPct,
      totalRampLoad: rampLoads.reduce((a, b) => a + b, 0),
    },
  };
}

/**
 * Compute projections for all three protocols at once for side-by-side
 * comparison across one layoff duration.
 *
 * @param {number[]} historicalLoads - past daily loads
 * @param {number} layoffDays - 7, 14, or 21
 * @param {object} [opts] - passed through to computeRTPProjection
 * @returns {object} map of protocolId -> projection result
 */
export function computeAllProtocols(historicalLoads, layoffDays, opts = {}) {
  const result = {};
  for (const id of RTP_PROTOCOL_IDS) {
    result[id] = computeRTPProjection(historicalLoads, id, layoffDays, opts);
  }
  return result;
}

/**
 * Build an OWASP-safe CSV string for the RTP comparison.
 * Routes every cell through the engine's toCSV(), which neutralizes
 * spreadsheet formula injection (leading =, +, -, @, tab, CR, LF get a
 * protective apostrophe) before quoting. The athlete name travels as a
 * plain data cell, never as a formula.
 *
 * @param {object} projections - map of protocolId -> projection from computeAllProtocols()
 * @param {number} layoffDays - the simulated layoff duration
 * @param {string} athleteName - active athlete name (neutralized by toCSV)
 * @returns {string} CSV text
 */
export function buildRTPCsv(projections, layoffDays, athleteName) {
  const rows = [];
  for (const id of RTP_PROTOCOL_IDS) {
    const p = projections[id];
    if (!p) continue;
    for (const d of p.days) {
      rows.push({
        athlete: String(athleteName ?? ''),
        protocol: p.protocol.label,
        layoff_days: layoffDays,
        day: d.day,
        planned_load_au: d.plannedLoad,
        raw_protocol_load_au: d.rawPlannedLoad,
        over_personal_cap: d.capExceeded ? 'yes' : 'no',
        personal_cap_au: p.personalCap !== null ? Number(p.personalCap.toFixed(1)) : '',
        acute_load_au: Number(d.acuteLoad.toFixed(4)),
        chronic_load_au: Number(d.chronicLoad.toFixed(4)),
        ewma_acwr: d.acwr === null ? '' : Number(d.acwr.toFixed(4)),
        acwr_zone: d.acwrZone,
        fitness: Number(d.fitness.toFixed(2)),
        fatigue: Number(d.fatigue.toFixed(2)),
        readiness_pct: Number(d.readinessPct.toFixed(1)),
        injury_risk: d.injuryRisk === null ? '' : Number(d.injuryRisk.toFixed(4)),
      });
    }
  }
  return toCSV(rows);
}

/**
 * Honest disclosure text shown alongside the RTP planner.
 * References the Lovdal 2021 CC0 74-runner benchmark as descriptive context
 * only (it does not calibrate this simulator), states that protocol ramps
 * are clamped to the athlete-specific personal cap with exceedance days
 * flagged, and never claims clinical clearance.
 */
export const RTP_DISCLOSURE =
  'After a layoff the 28-day EWMA chronic load (the ACWR denominator) decays sharply, so even ordinary training days can spike the ratio above 1.5. ' +
  'These projections call the same LoadPulse EWMA ACWR, Banister fitness-fatigue, and logistic injury-risk engine on the active athlete\'s logged history plus a simulated layoff. ' +
  'The injury-risk numbers come from the logistic model fitted on the synthetic demo seasons (or your uploaded CSV); the 74 real competitive runners (Lovdal et al. 2021, CC0) are descriptive benchmark context only and do not calibrate this simulator. ' +
  'Protocol ramps are rule-based planning conventions clamped to the athlete-specific personal cap; any day where the raw protocol ramp exceeded the cap is flagged as over cap. ' +
  'Individual return-to-play response varies with injury type, tissue healing, sleep, and life stress. ' +
  'This is a planning aid, not clinical clearance. Consult a qualified sports scientist or physician before real return-to-play decisions.';
