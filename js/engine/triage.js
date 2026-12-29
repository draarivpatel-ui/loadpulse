/**
 * Sideline Triage Engine
 *
 * Ranks the active roster with the same priority score the head-to-head
 * comparison uses, then builds the verdict for the athlete who needs action
 * first: ACWR, last-7-days-vs-normal-week load ratio, and tomorrow's
 * highest load within limits.
 *
 * v13: The headline ceiling is driven by transparent load rules ONLY
 * (ACWR planning band, personal cap, ramp limit). Model-predicted risk
 * is shown as "experimental, not used for the cap"; the app always runs
 * rule-based in this build (modelGated: false at every call site).
 *
 * The "Last 7 days vs normal week" tile replaces the old modeled-risk
 * tile: it is a clear, honest, immediate coach metric computed directly
 * from logged loads with no model involved.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewmaACWR, acwrZone } from './ewma.js';
import { computeFatigueSeries, computeMonotonySeries } from './datasets.js';
import { buildMultiFeatureMatrix, predictMultiFeatureRisks } from './injury-risk.js';
import {
  computeSafeDailyLoadCeiling, evaluateCloseCall, describeShortfall, describeGaps, formatCeiling,
  computePersonalCap, computePreSpikeMedian, computePrevious7DayTotal,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, TARGET_RISK, CEILING_SEARCH_MULTIPLIER, PRE_SPIKE_ACWR_THRESHOLD,
} from './optimizer.js';
import { priorityScore } from './compare.js';

export { formatCeiling };
export const HORIZON_DAYS = 7;

export const ZONE_LABELS = {
  low: 'Undertrained',
  sweet: 'Sweet spot',
  caution: 'Caution',
  danger: 'Danger',
  unknown: 'No reading',
};

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Probability of at least one event across a list of daily probabilities. */
export function compoundRisk(dailyRisks) {
  if (!Array.isArray(dailyRisks) || dailyRisks.length === 0 || !dailyRisks.every(isNum)) return null;
  return 1 - dailyRisks.reduce((survive, p) => survive * (1 - p), 1);
}

/**
 * 7-day injury risk if the last 7 logged loads repeat in the same order.
 *
 * @param {number[]} loads
 * @param {number[]|null} weights - multi-feature model weights
 * @returns {number|null}
 */
export function repeatWeekRisk(loads, weights) {
  if (!Array.isArray(loads) || loads.length < HORIZON_DAYS || !Array.isArray(weights)) return null;
  const all = [...loads, ...loads.slice(-HORIZON_DAYS)];
  const matrix = buildMultiFeatureMatrix(
    ewmaACWR(all), computeFatigueSeries(all), computeMonotonySeries(all)
  );
  return compoundRisk(predictMultiFeatureRisks(matrix.slice(-HORIZON_DAYS), weights));
}

/** Training-set daily injury prevalence compounded over the 7-day horizon. */
export function baselineWeekRisk(trainLabels) {
  if (!Array.isArray(trainLabels) || trainLabels.length === 0) return null;
  const prevalence = trainLabels.reduce((a, b) => a + b, 0) / trainLabels.length;
  return compoundRisk(new Array(HORIZON_DAYS).fill(prevalence));
}

/**
 * Compute "Last 7 days vs normal week": the ratio of the last 7 days'
 * total load to the athlete's normal weekly load (median of all prior
 * 7-day windows). A clear, honest, model-free coach metric.
 *
 * @param {number[]} loads - historical daily loads
 * @returns {{ratio: number|null, last7Total: number, normalWeekTotal: number|null, label: string}}
 */
export function last7VsNormalWeek(loads) {
  if (!Array.isArray(loads) || loads.length < 14) {
    return { ratio: null, last7Total: 0, normalWeekTotal: null, label: 'N/A' };
  }
  const last7Total = loads.slice(-7).reduce((a, b) => a + b, 0);

  // Compute all prior 7-day window totals (excluding the last 7 days)
  const priorTotals = [];
  for (let i = 0; i <= loads.length - 14; i++) {
    const total = loads.slice(i, i + 7).reduce((a, b) => a + b, 0);
    priorTotals.push(total);
  }
  if (priorTotals.length === 0) {
    return { ratio: null, last7Total, normalWeekTotal: null, label: 'N/A' };
  }
  priorTotals.sort((a, b) => a - b);
  const mid = Math.floor(priorTotals.length / 2);
  const normalWeekTotal = priorTotals.length % 2 === 0
    ? (priorTotals[mid - 1] + priorTotals[mid]) / 2
    : priorTotals[mid];

  if (normalWeekTotal <= 0) {
    return { ratio: null, last7Total, normalWeekTotal, label: 'N/A' };
  }

  const ratio = last7Total / normalWeekTotal;
  let label;
  if (ratio < 0.8) label = `${(ratio * 100).toFixed(0)}% of normal (low)`;
  else if (ratio <= 1.3) label = `${(ratio * 100).toFixed(0)}% of normal`;
  else if (ratio <= 1.5) label = `${(ratio * 100).toFixed(0)}% of normal (elevated)`;
  else label = `${(ratio * 100).toFixed(0)}% of normal (high)`;

  return { ratio, last7Total, normalWeekTotal, label };
}

/**
 * Rank the roster and build the lead athlete's verdict data.
 *
 * @param {object[]} athletes - {id, name, sport, loads, dates, ewma, uncoupled, dailyRisk}
 * @param {object} model - {weights, trainingFeatures, trainLabels, l2, modelGated, riskSupported}
 * @returns {{lead: object, ranked: object[], baseline: number|null, topRisk: object|null}|null}
 */
export function computeTriage(athletes, model = {}) {
  if (!Array.isArray(athletes) || athletes.length === 0) return null;
  const { weights = null, trainingFeatures = null, trainLabels = null, l2 = 0.01, modelGated = false, riskSupported = true } = model;

  const ranked = athletes.map((a) => {
    const last = a.loads.length - 1;
    const acwr = a.ewma[last] ?? null;
    const zone = acwrZone(acwr);
    const { closeCall } = evaluateCloseCall(acwr);
    // v24: when the risk model is not supported (e.g. an upload with no
    // outcome labels), never fabricate modeled risk from unfitted weights.
    const calibratedRisk = riskSupported && isNum(a.dailyRisk) ? a.dailyRisk : null;
    const weekVsNormal = last7VsNormalWeek(a.loads);
    return {
      id: a.id,
      name: a.name,
      sport: a.sport,
      loads: a.loads,
      asOf: a.dates?.[last] ?? null,
      acwr,
      uncoupled: a.uncoupled[last] ?? null,
      zone,
      risk7: riskSupported ? repeatWeekRisk(a.loads, weights) : null,
      weekVsNormal,
      score: priorityScore({ acwr, zone, calibratedRisk, closeCall }),
    };
  }).sort((x, y) => y.score - x.score);

  const top = ranked[0];
  const recent = top.loads.slice(-HORIZON_DAYS);

  // v13: Use rule-based ceiling (transparent load rules ONLY)
  const { ceilings, avgCeiling, personalCap, preSpikeMedian } = Array.isArray(weights)
    ? computeSafeDailyLoadCeiling(top.loads, {
      days: HORIZON_DAYS,
      targetRisk: TARGET_RISK,
      modelType: 'multi',
      weights,
      trainingFeatures,
      l2,
      ruleBasedOnly: true,
      modelGated,
      riskSupported,
    })
    : { ceilings: [], avgCeiling: null, personalCap: Infinity, preSpikeMedian: Infinity };
  const back = ceilings.find((c) => c.projectedACWR >= SWEET_SPOT_MIN && c.projectedACWR <= SWEET_SPOT_MAX);

  const topRisk = ranked.reduce(
    (best, a) => (a.risk7 !== null && (best === null || a.risk7 > best.risk7) ? a : best), null
  );

  return {
    lead: {
      ...top,
      recentAvg: recent.reduce((a, b) => a + b, 0) / recent.length,
      // P0-1: use safeCeiling (null when no load meets the rules) so an
      // infeasible day never exports a number presented as safe.
      ceilingNext: ceilings[0]?.safeCeiling ?? null,
      limit: ceilings[0] ?? null,
      missedDays: ceilings.filter((c) => !c.withinTarget).length,
      ceilingAvg: ceilings.length > 0 ? avgCeiling : null,
      sweetSpotDay: back?.day ?? null,
      personalCap,
      preSpikeMedian,
    },
    ranked,
    baseline: riskSupported ? baselineWeekRisk(trainLabels) : null,
    topRisk,
    modelGated,
    riskSupported,
  };
}

/** Format a probability; near-certain model output is never shown as 100%. */
export function formatPct(p) {
  if (!isNum(p)) return 'N/A';
  return p > 0.999 ? '>99.9%' : `${(p * 100).toFixed(1)}%`;
}

function ceilingDetail(lead, noSafeLoad, modelGated) {
  if (noSafeLoad) return 'over the limits, not a target';
  const average = lead.missedDays > 0
    ? `no qualifying load on ${lead.missedDays} of ${HORIZON_DAYS} days`
    : `7-day average ${formatCeiling(lead.ceilingAvg)}`;
  const capInfo = Number.isFinite(lead.personalCap)
    ? ` Personal cap ${formatCeiling(lead.personalCap)} AU.`
    : '';
  const modelNote = modelGated
    ? ''
    : ' Modeled risk is experimental, not used for the cap.';
  return `${average}, last week ${formatCeiling(lead.recentAvg)}.${capInfo}${modelNote}`;
}

/**
 * Turn triage data into the strings shown on the sideline board.
 *
 * @param {ReturnType<typeof computeTriage>} triage
 * @returns {object|null}
 */
export function formatVerdict(triage) {
  if (!triage) return null;
  const { lead, baseline, topRisk, modelGated = false } = triage;
  const cap = formatCeiling(lead.ceilingNext);
  const noSafeLoad = lead.limit?.withinTarget === false;
  const gaps = noSafeLoad ? '' : describeGaps(lead.limit ?? {});
  const verb = { low: 'Build, ', sweet: 'Hold, ' }[lead.zone];

  let action;
  if (lead.zone === 'unknown' || (lead.ceilingNext === null && !noSafeLoad)) action = 'Log more sessions';
  // P0-1: use the shared fallbackAction field so every surface (overview,
  // Auto-Suggest, composer, roster, print, exports) produces the identical
  // decision for the same infeasible day.
  else if (noSafeLoad) action = lead.limit.fallbackAction === 'full_rest' ? 'Full rest tomorrow' : 'Recovery only tomorrow';
  else if (lead.ceilingNext < 1) action = 'Full rest tomorrow';
  else if (gaps) action = `${verb ?? ''}${verb ? 'ceiling' : 'Ceiling'} ${cap} AU tomorrow`;
  else if (verb) action = `${verb}up to ${cap} AU tomorrow`;
  else action = `Cap tomorrow at ${cap} AU`;

  let warning = '';
  if (noSafeLoad) warning = `Rest / recovery needed: ${describeShortfall(lead.limit, { riskApplied: false })}`;
  else if (gaps) warning = `${cap} AU is the highest tested load that qualifies, but not every lower load does: ${gaps} would exceed the ACWR planning band.`;

  const notes = [];
  if (!noSafeLoad && lead.zone !== 'sweet' && lead.zone !== 'unknown' && lead.ceilingNext !== null) {
    const range = `${SWEET_SPOT_MIN} to ${SWEET_SPOT_MAX} sweet spot`;
    notes.push(lead.sweetSpotDay !== null
      ? `At the daily ceiling, ACWR is back in the ${range} on day ${lead.sweetSpotDay}.`
      : `Even at the daily ceiling, ACWR stays outside the ${range} for ${HORIZON_DAYS} days.`);
  }

  // v13: Report modeled risk honestly as experimental unless gated.
  // v25 (P1-5): label it as the synthetic soreness/complaint probability.
  if (isNum(lead.risk7) && isNum(baseline)) {
    const points = (lead.risk7 - baseline) * 100;
    const size = Math.abs(points).toFixed(1);
    const prefix = modelGated ? 'Modeled risk' : 'Modeled soreness/complaint probability (synthetic, not used for the cap)';
    if (points >= 0) notes.push(`${prefix} is ${size} points over baseline.`);
    else if (lead.zone === 'sweet' || lead.zone === 'unknown') notes.push(`${prefix} is ${size} points under baseline.`);
    else notes.push(`Flagged on load: ${prefix.toLowerCase()} is ${size} points under baseline.`);
  }
  if (topRisk && topRisk.id !== lead.id && modelGated) {
    notes.push(`Highest modeled risk: ${topRisk.name}, ${formatPct(topRisk.risk7)}.`);
  }

  // v13: "Last 7 days vs normal week" replaces the old risk tile
  const weekVsNormal = lead.weekVsNormal || { ratio: null, label: 'N/A' };

  return {
    id: lead.id,
    zone: lead.zone,
    zoneLabel: ZONE_LABELS[lead.zone],
    name: lead.name,
    action,
    asOf: lead.asOf ? `Log through ${lead.asOf}` : '',
    acwr: isNum(lead.acwr) ? lead.acwr.toFixed(2) : 'N/A',
    uncoupled: isNum(lead.uncoupled) ? lead.uncoupled.toFixed(2) : 'N/A',
    uncoupledZone: acwrZone(lead.uncoupled),
    uncoupledDetail: isNum(lead.uncoupled) ? 'rolling 7:28, no overlap' : 'needs 35 logged days',
    // v13: Last 7 days vs normal week (replaces risk7 tile)
    weekVsNormalLabel: weekVsNormal.label,
    weekVsNormalDetail: weekVsNormal.ratio !== null
      ? `Last 7 days: ${formatCeiling(weekVsNormal.last7Total)} AU vs normal week ${formatCeiling(weekVsNormal.normalWeekTotal)} AU`
      : 'Need at least 14 days of logs',
    // Legacy risk fields (kept for backward compat, labeled experimental)
    risk: modelGated ? formatPct(lead.risk7) : 'experimental',
    baseline: modelGated
      ? `Projected if last week repeats. Cohort baseline: ${formatPct(baseline)}.`
      : 'Modeled risk is experimental and not used for the cap.',
    noSafeLoad,
    // P0-1: when no load qualifies, say so plainly instead of labeling a
    // failed candidate as a "minimum tested" ceiling.
    ceilingLabel: noSafeLoad ? 'No load within limits' : 'Highest load within limits',
    ceiling: noSafeLoad ? 'None' : cap,
    ceilingDetail: ceilingDetail(lead, noSafeLoad, modelGated),
    warning,
    note: notes.join(' '),
  };
}
