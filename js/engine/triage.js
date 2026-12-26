/**
 * Sideline Triage Engine
 *
 * Ranks the active roster with the same priority score the head-to-head
 * comparison uses, then builds the verdict for the athlete who needs action
 * first: ACWR, 7-day injury risk against the cohort baseline, and tomorrow's
 * load ceiling. When no load meets the risk and ACWR limits, the verdict says
 * so and calls for rest or recovery instead of presenting a ceiling as safe.
 *
 * 7-day risk compounds the multi-feature model's daily probabilities over the
 * next 7 days, assuming the last 7 logged loads repeat in order:
 *   risk7 = 1 - product(1 - p_day)
 * The baseline compounds the training-set daily prevalence over the same
 * horizon. Both treat days as conditionally independent.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewmaACWR, acwrZone } from './ewma.js';
import { computeFatigueSeries, computeMonotonySeries } from './datasets.js';
import { buildMultiFeatureMatrix, predictMultiFeatureRisks } from './injury-risk.js';
import {
  computeSafeDailyLoadCeiling, evaluateCloseCall, describeShortfall, describeGaps, formatCeiling,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, TARGET_RISK, CEILING_SEARCH_MULTIPLIER,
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
 * Rank the roster and build the lead athlete's verdict data.
 *
 * @param {object[]} athletes - {id, name, sport, loads, dates, ewma, uncoupled, dailyRisk}
 * @param {object} model - {weights, trainingFeatures, trainLabels, l2}
 * @returns {{lead: object, ranked: object[], baseline: number|null, topRisk: object|null}|null}
 */
export function computeTriage(athletes, model = {}) {
  if (!Array.isArray(athletes) || athletes.length === 0) return null;
  const { weights = null, trainingFeatures = null, trainLabels = null, l2 = 0.01 } = model;

  const ranked = athletes.map((a) => {
    const last = a.loads.length - 1;
    const acwr = a.ewma[last] ?? null;
    const zone = acwrZone(acwr);
    const { closeCall } = evaluateCloseCall(acwr);
    const calibratedRisk = isNum(a.dailyRisk) ? a.dailyRisk : null;
    return {
      id: a.id,
      name: a.name,
      sport: a.sport,
      loads: a.loads,
      asOf: a.dates?.[last] ?? null,
      acwr,
      uncoupled: a.uncoupled[last] ?? null,
      zone,
      risk7: repeatWeekRisk(a.loads, weights),
      score: priorityScore({ acwr, zone, calibratedRisk, closeCall }),
    };
  }).sort((x, y) => y.score - x.score);

  const top = ranked[0];
  const recent = top.loads.slice(-HORIZON_DAYS);
  const { ceilings, avgCeiling } = Array.isArray(weights)
    ? computeSafeDailyLoadCeiling(top.loads, {
      days: HORIZON_DAYS, targetRisk: TARGET_RISK, modelType: 'multi', weights, trainingFeatures, l2,
    })
    : { ceilings: [], avgCeiling: null };
  const back = ceilings.find((c) => c.projectedACWR >= SWEET_SPOT_MIN && c.projectedACWR <= SWEET_SPOT_MAX);

  const topRisk = ranked.reduce(
    (best, a) => (a.risk7 !== null && (best === null || a.risk7 > best.risk7) ? a : best), null
  );

  return {
    lead: {
      ...top,
      recentAvg: recent.reduce((a, b) => a + b, 0) / recent.length,
      ceilingNext: ceilings[0]?.ceilingLoad ?? null,
      limit: ceilings[0] ?? null,
      missedDays: ceilings.filter((c) => !c.withinTarget).length,
      ceilingAvg: ceilings.length > 0 ? avgCeiling : null,
      sweetSpotDay: back?.day ?? null,
    },
    ranked,
    baseline: baselineWeekRisk(trainLabels),
    topRisk,
  };
}

/** Format a probability; near-certain model output is never shown as 100%. */
export function formatPct(p) {
  if (!isNum(p)) return 'N/A';
  return p > 0.999 ? '>99.9%' : `${(p * 100).toFixed(1)}%`;
}

function ceilingDetail(lead, noSafeLoad) {
  if (noSafeLoad) return 'over the limits, not a target';
  const average = lead.missedDays > 0
    ? `no qualifying load on ${lead.missedDays} of ${HORIZON_DAYS} days`
    : `7-day average ${formatCeiling(lead.ceilingAvg)}`;
  return `${average}, last week ${formatCeiling(lead.recentAvg)}. Search capped at ${CEILING_SEARCH_MULTIPLIER}x the chronic load average.`;
}

/**
 * Turn triage data into the strings shown on the sideline board.
 *
 * @param {ReturnType<typeof computeTriage>} triage
 * @returns {object|null}
 */
export function formatVerdict(triage) {
  if (!triage) return null;
  const { lead, baseline, topRisk } = triage;
  const cap = formatCeiling(lead.ceilingNext);
  const noSafeLoad = lead.limit?.withinTarget === false;
  const gaps = noSafeLoad ? '' : describeGaps(lead.limit ?? {});
  const verb = { low: 'Build, ', sweet: 'Hold, ' }[lead.zone];

  let action;
  if (lead.zone === 'unknown' || lead.ceilingNext === null) action = 'Log more sessions';
  else if (noSafeLoad) action = lead.limit.recoveryLoad === 0 ? 'Full rest tomorrow' : 'Recovery only tomorrow';
  else if (lead.ceilingNext < 1) action = 'Full rest tomorrow';
  else if (gaps) action = `${verb ?? ''}${verb ? 'ceiling' : 'Ceiling'} ${cap} AU tomorrow`;
  else if (verb) action = `${verb}up to ${cap} AU tomorrow`;
  else action = `Cap tomorrow at ${cap} AU`;

  let warning = '';
  if (noSafeLoad) warning = `Rest / recovery needed: ${describeShortfall(lead.limit)}`;
  else if (gaps) warning = `${cap} AU is the highest tested load that qualifies, but not every lower load does: ${gaps} would exceed ${(TARGET_RISK * 100).toFixed(0)}% modeled daily risk.`;

  const notes = [];
  if (!noSafeLoad && lead.zone !== 'sweet' && lead.zone !== 'unknown' && lead.ceilingNext !== null) {
    const range = `${SWEET_SPOT_MIN} to ${SWEET_SPOT_MAX} sweet spot`;
    notes.push(lead.sweetSpotDay !== null
      ? `At the daily ceiling, ACWR is back in the ${range} on day ${lead.sweetSpotDay}.`
      : `Even at the daily ceiling, ACWR stays outside the ${range} for ${HORIZON_DAYS} days.`);
  }
  if (isNum(lead.risk7) && isNum(baseline)) {
    const points = (lead.risk7 - baseline) * 100;
    const size = Math.abs(points).toFixed(1);
    if (points >= 0) notes.push(`Modeled risk is ${size} points over baseline.`);
    else if (lead.zone === 'sweet' || lead.zone === 'unknown') notes.push(`Modeled risk is ${size} points under baseline.`);
    else notes.push(`Flagged on load: modeled risk is ${size} points under baseline.`);
  }
  if (topRisk && topRisk.id !== lead.id) {
    notes.push(`Highest modeled risk: ${topRisk.name}, ${formatPct(topRisk.risk7)}.`);
  }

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
    risk: formatPct(lead.risk7),
    baseline: `Projected if last week repeats. Cohort baseline: ${formatPct(baseline)}.`,
    noSafeLoad,
    ceilingLabel: noSafeLoad ? 'Minimum load tested' : 'Day 1 ceiling',
    ceiling: cap,
    ceilingDetail: ceilingDetail(lead, noSafeLoad),
    warning,
    note: notes.join(' '),
  };
}
