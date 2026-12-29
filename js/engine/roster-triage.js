/**
 * Multi-Athlete Roster Triage Board Engine (v23)
 *
 * Computes an actionable triage row for every athlete on the roster:
 * current EWMA ACWR and zone, tomorrow's rule-based safe daily load
 * ceiling (AU), the recent 7-day average load, a violation flag when
 * that recent average exceeds the safe ceiling, and the 7-day
 * compounded modeled risk. Rows are ranked by the same priority score
 * the sideline verdict board and head-to-head comparison use.
 *
 * This is the "mission control" view: a coach sees the entire roster
 * at once, not one athlete (sideline board) or two (head-to-head).
 *
 * All computations call the existing js/engine/ functions directly.
 * This module does NOT modify any pre-existing engine file.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewmaACWR, acwrZone } from './ewma.js';
import {
  computeSafeDailyLoadCeiling, evaluateCloseCall, formatCeiling,
  TARGET_RISK, SWEET_SPOT_MIN, SWEET_SPOT_MAX,
} from './optimizer.js';
import { priorityScore } from './compare.js';
import { repeatWeekRisk, baselineWeekRisk, compoundRisk } from './triage.js';
import { toCSV } from './csv.js';

export const ROSTER_TRIAGE_VERSION = 1;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Zone labels shared with the sideline board. */
export const ROSTER_ZONE_LABELS = {
  low: 'Undertrained',
  sweet: 'Sweet spot',
  caution: 'Caution',
  danger: 'Danger',
  unknown: 'No reading',
};

/**
 * Compute the recent 7-day average daily load.
 * @param {number[]} loads
 * @returns {number|null}
 */
export function recentWeeklyAverage(loads) {
  if (!Array.isArray(loads) || loads.length === 0) return null;
  const window = loads.slice(-7);
  return window.reduce((a, b) => a + b, 0) / window.length;
}

/**
 * Determine whether the athlete's recent loading violates the computed
 * safe daily ceiling. Returns 'over' when the recent 7-day average
 * exceeds the Day-1 ceiling, 'rest' when no load meets the limits,
 * 'safe' otherwise, or 'unknown' when data is insufficient.
 *
 * @param {number|null} recentAvg - recent 7-day average load
 * @param {object|null} dayOneLimit - Day-1 ceiling result from computeSafeDailyLoadCeiling
 * @returns {'over'|'rest'|'safe'|'unknown'}
 */
export function ceilingViolationFlag(recentAvg, dayOneLimit) {
  if (!isNum(recentAvg) || !dayOneLimit) return 'unknown';
  if (dayOneLimit.withinTarget === false) return 'rest';
  const ceiling = dayOneLimit.ceilingLoad;
  if (!isNum(ceiling)) return 'unknown';
  return recentAvg > ceiling ? 'over' : 'safe';
}

/**
 * Build a single triage row for one athlete.
 *
 * @param {object} athlete - {id, name, sport, loads, dates, ewma, uncoupled, dailyRisk}
 * @param {object} model - {weights, trainingFeatures, trainLabels, l2, modelGated, riskSupported}
 * @returns {object} triage row
 */
export function computeRosterTriageRow(athlete, model = {}) {
  const {
    weights = null,
    trainingFeatures = null,
    trainLabels = null,
    l2 = 0.01,
    modelGated = false,
    riskSupported = true,
  } = model;

  const loads = Array.isArray(athlete.loads) ? athlete.loads : [];
  const last = loads.length - 1;
  const acwr = last >= 0 && Array.isArray(athlete.ewma) ? (athlete.ewma[last] ?? null) : null;
  const uncoupled = last >= 0 && Array.isArray(athlete.uncoupled) ? (athlete.uncoupled[last] ?? null) : null;
  const zone = acwrZone(acwr);
  const { closeCall } = evaluateCloseCall(acwr);
  // v24: when the risk model is not supported (e.g. an upload with no
  // outcome labels), never fabricate modeled risk from unfitted weights.
  const calibratedRisk = riskSupported && isNum(athlete.dailyRisk) ? athlete.dailyRisk : null;
  const recentAvg = recentWeeklyAverage(loads);
  const risk7 = riskSupported ? repeatWeekRisk(loads, weights) : null;

  // Rule-based Day-1 safe ceiling (transparent load rules only)
  let dayOneLimit = null;
  let personalCap = Infinity;
  let ceilingNext = null;
  if (loads.length > 0) {
    const result = computeSafeDailyLoadCeiling(loads, {
      days: 1,
      targetRisk: TARGET_RISK,
      modelType: 'multi',
      weights: Array.isArray(weights) ? weights : [0, 0, 0, 0, 0],
      trainingFeatures,
      l2,
      ruleBasedOnly: true,
      modelGated,
      riskSupported,
    });
    dayOneLimit = result.ceilings[0] ?? null;
    personalCap = result.personalCap;
    // P0-1: use safeCeiling (null when no load meets the rules) so the roster
    // table and CSV never present a failed candidate as a safe ceiling.
    ceilingNext = dayOneLimit?.safeCeiling ?? null;
  }

  const violation = ceilingViolationFlag(recentAvg, dayOneLimit);
  const score = priorityScore({ acwr, zone, calibratedRisk, closeCall });

  return {
    id: athlete.id,
    name: athlete.name,
    sport: athlete.sport,
    asOf: Array.isArray(athlete.dates) && last >= 0 ? (athlete.dates[last] ?? null) : null,
    acwr,
    uncoupled,
    zone,
    zoneLabel: ROSTER_ZONE_LABELS[zone] || zone,
    closeCall,
    calibratedRisk,
    risk7,
    recentAvg,
    ceilingNext,
    ceilingDisplay: ceilingNext !== null ? formatCeiling(ceilingNext) : 'N/A',
    recentAvgDisplay: recentAvg !== null ? formatCeiling(recentAvg) : 'N/A',
    personalCap: Number.isFinite(personalCap) ? personalCap : null,
    violation,
    withinTarget: dayOneLimit?.withinTarget ?? null,
    score,
  };
}

/**
 * Compute the full roster triage board: every athlete ranked by
 * priority score (highest first), plus summary counts.
 *
 * @param {object[]} athletes - array of {id, name, sport, loads, dates, ewma, uncoupled, dailyRisk}
 * @param {object} model - {weights, trainingFeatures, trainLabels, l2, modelGated, riskSupported}
 * @returns {{rows: object[], summary: object, baseline: number|null}|null}
 */
export function computeRosterTriage(athletes, model = {}) {
  if (!Array.isArray(athletes) || athletes.length === 0) return null;

  const rows = athletes.map((a) => computeRosterTriageRow(a, model));
  rows.sort((x, y) => y.score - x.score);

  // Assign rank after sorting
  rows.forEach((row, i) => { row.rank = i + 1; });

  const summary = {
    total: rows.length,
    danger: rows.filter((r) => r.zone === 'danger').length,
    caution: rows.filter((r) => r.zone === 'caution').length,
    sweet: rows.filter((r) => r.zone === 'sweet').length,
    low: rows.filter((r) => r.zone === 'low').length,
    unknown: rows.filter((r) => r.zone === 'unknown').length,
    overCeiling: rows.filter((r) => r.violation === 'over').length,
    restNeeded: rows.filter((r) => r.violation === 'rest').length,
    safe: rows.filter((r) => r.violation === 'safe').length,
  };

  const baseline = model.riskSupported === false ? null : baselineWeekRisk(model.trainLabels ?? null);

  return { rows, summary, baseline, modelGated: model.modelGated ?? false, riskSupported: model.riskSupported !== false };
}

/**
 * Build an OWASP-safe CSV string for the roster triage board.
 * Uses toCSV() which neutralizes spreadsheet formula injection.
 *
 * @param {{rows: object[], summary: object}} board - from computeRosterTriage
 * @returns {string} CSV text
 */
export function buildRosterTriageCsv(board) {
  if (!board || !Array.isArray(board.rows) || board.rows.length === 0) return '';
  const header = [
    'rank', 'athlete', 'sport', 'acwr', 'zone', 'uncoupled_acwr',
    'safe_ceiling_au', 'recent_7d_avg_au', 'violation',
    'risk_7d', 'close_call', 'as_of',
  ];
  const data = board.rows.map((r) => ({
    rank: r.rank,
    athlete: r.name,
    sport: r.sport,
    acwr: isNum(r.acwr) ? r.acwr.toFixed(4) : 'N/A',
    zone: r.zoneLabel,
    uncoupled_acwr: isNum(r.uncoupled) ? r.uncoupled.toFixed(4) : 'N/A',
    safe_ceiling_au: r.ceilingNext !== null ? Math.floor(r.ceilingNext) : (r.withinTarget === false ? 'none' : 'N/A'),
    recent_7d_avg_au: r.recentAvg !== null ? Math.floor(r.recentAvg) : 'N/A',
    violation: r.violation,
    risk_7d: isNum(r.risk7) ? (r.risk7 * 100).toFixed(1) + '%' : 'N/A',
    close_call: r.closeCall ? 'yes' : 'no',
    as_of: r.asOf ?? 'N/A',
  }));
  return toCSV(data, header);
}

/**
 * Format a violation flag as a short display label.
 * @param {string} violation
 * @returns {string}
 */
export function formatViolationLabel(violation) {
  switch (violation) {
    case 'over': return 'Over ceiling';
    case 'rest': return 'Rest needed';
    case 'safe': return 'Within limits';
    default: return 'No reading';
  }
}

/**
 * Format a violation flag as a CSS class suffix.
 * @param {string} violation
 * @returns {string}
 */
export function violationClass(violation) {
  switch (violation) {
    case 'over': return 'danger';
    case 'rest': return 'caution';
    case 'safe': return 'sweet';
    default: return 'unknown';
  }
}
