/**
 * Coach Decision Summary Engine (v30)
 *
 * Builds a crisp, zero-jargon decision summary for the top of the Overview:
 * (a) current status and the rule-based safe ceiling (or an explicit
 *     Rest/Recovery fallback when no load meets the rules),
 * (b) the exact why-this-limit-fired rule trace across the three transparent
 *     load rules (projected ACWR <= 1.30, 95th-percentile personal cap,
 *     pre-spike median after a spike),
 * (c) one-click jump targets for the Auto-Optimize Taper Planner and the
 *     Real-Runner 74-Athlete Benchmark.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import {
  SWEET_SPOT_MAX, PRE_SPIKE_ACWR_THRESHOLD, formatCeiling,
} from './optimizer.js';

const RULE_EPSILON = 0.05;

/**
 * Determine which transparent load rule fired for a given day's ceiling.
 *
 * @param {object} dayCeiling - one entry from computeSafeDailyLoadCeiling().ceilings
 * @param {object} ceilingResult - the full computeSafeDailyLoadCeiling() result
 * @param {boolean} isPostSpike - whether starting ACWR exceeded 1.30
 * @returns {{fired: string[], trace: string}}
 */
export function ruleTraceForDay(dayCeiling, ceilingResult, isPostSpike) {
  const fired = [];
  if (!dayCeiling || dayCeiling.withinTarget === false) {
    return {
      fired: ['no_feasible_load'],
      trace: 'No tested load satisfies all rules on this day.',
    };
  }

  const load = dayCeiling.safeCeiling;
  const personalCap = ceilingResult.personalCap;
  const preSpikeMedian = ceilingResult.preSpikeMedian;
  const maxACWR = ceilingResult.maxSafeACWR ?? SWEET_SPOT_MAX;

  // Rule 1: projected ACWR at the ceiling sits at the upper bound.
  if (dayCeiling.projectedACWR !== null && dayCeiling.projectedACWR !== undefined
    && Math.abs(dayCeiling.projectedACWR - maxACWR) <= RULE_EPSILON) {
    fired.push('acwr_bound');
  }

  // Rule 2: the ceiling sits at the personal cap (95th percentile).
  if (Number.isFinite(personalCap) && Math.abs(load - personalCap) <= RULE_EPSILON) {
    fired.push('personal_cap');
  }

  // Rule 3: post-spike, the ceiling sits at the pre-spike median.
  if (isPostSpike && Number.isFinite(preSpikeMedian) && Math.abs(load - preSpikeMedian) <= RULE_EPSILON) {
    fired.push('pre_spike_median');
  }

  // If no rule is within epsilon, the search-bound cap fired (2.5x chronic).
  if (fired.length === 0) {
    fired.push('search_bound');
  }

  const parts = [];
  if (fired.includes('acwr_bound')) {
    parts.push(`ACWR at ${dayCeiling.projectedACWR.toFixed(2)} hits the ${maxACWR.toFixed(2)} upper bound`);
  }
  if (fired.includes('personal_cap')) {
    parts.push(`load capped at the 95th-percentile personal cap of ${formatCeiling(personalCap)} AU`);
  }
  if (fired.includes('pre_spike_median')) {
    parts.push(`post-spike load capped at the pre-spike median of ${formatCeiling(preSpikeMedian)} AU`);
  }
  if (fired.includes('search_bound')) {
    parts.push('highest load inside the conservative search range');
  }

  return { fired, trace: parts.join('; ') };
}

/**
 * Build the full Coach Decision Summary from a triage result and the
 * corresponding ceiling computation.
 *
 * @param {object} triage - result of computeTriage()
 * @param {object} ceilingResult - result of computeSafeDailyLoadCeiling() for the lead athlete
 * @param {boolean} isPostSpike - whether the lead athlete's starting ACWR > 1.30
 * @returns {object|null}
 */
export function buildCoachSummary(triage, ceilingResult, isPostSpike) {
  if (!triage || !triage.lead) return null;
  const { lead } = triage;
  const day1 = ceilingResult && Array.isArray(ceilingResult.ceilings)
    ? ceilingResult.ceilings[0]
    : null;

  const zoneLabel = lead.zone === 'danger' ? 'Danger zone'
    : lead.zone === 'caution' ? 'Caution zone'
    : lead.zone === 'sweet' ? 'Sweet spot'
    : lead.zone === 'low' ? 'Undertrained'
    : 'No reading';

  const acwrText = (lead.acwr !== null && lead.acwr !== undefined && Number.isFinite(lead.acwr))
    ? `ACWR ${lead.acwr.toFixed(2)}`
    : 'ACWR unavailable';

  let decisionLine;
  let decisionKind;
  if (!day1 || day1.withinTarget === false) {
    const fallback = day1 && day1.fallbackAction === 'full_rest' ? 'Full rest tomorrow' : 'Recovery only tomorrow';
    decisionLine = fallback;
    decisionKind = 'rest';
  } else if (day1.safeCeiling !== null && day1.safeCeiling !== undefined) {
    decisionLine = `Cap tomorrow at ${formatCeiling(day1.safeCeiling)} AU`;
    decisionKind = 'ceiling';
  } else {
    decisionLine = 'Log more sessions for a reading';
    decisionKind = 'unknown';
  }

  const { fired, trace } = day1
    ? ruleTraceForDay(day1, ceilingResult, isPostSpike)
    : { fired: [], trace: 'No ceiling computed.' };

  // Build the explicit three-rule trace string for audit.
  const personalCap = ceilingResult ? ceilingResult.personalCap : Infinity;
  const preSpikeMedian = ceilingResult ? ceilingResult.preSpikeMedian : Infinity;
  const maxACWR = ceilingResult ? (ceilingResult.maxSafeACWR ?? SWEET_SPOT_MAX) : SWEET_SPOT_MAX;
  const ruleTraceParts = [
    `ACWR bound: projected ${day1 && day1.projectedACWR !== null ? day1.projectedACWR.toFixed(2) : 'N/A'} vs ${maxACWR.toFixed(2)} cap`,
    `Personal cap (95th pct): ${Number.isFinite(personalCap) ? formatCeiling(personalCap) + ' AU' : 'N/A'}`,
    isPostSpike
      ? `Pre-spike median: ${Number.isFinite(preSpikeMedian) ? formatCeiling(preSpikeMedian) + ' AU' : 'N/A'} (active, starting ACWR > ${PRE_SPIKE_ACWR_THRESHOLD.toFixed(2)})`
      : 'Pre-spike median: not active (starting ACWR <= 1.30)',
  ];

  return {
    athleteName: lead.name,
    zone: lead.zone,
    zoneLabel,
    statusLine: `${zoneLabel} (${acwrText})`,
    decisionLine,
    decisionKind,
    ruleTrace: {
      fired,
      summary: trace,
      detail: ruleTraceParts.join(' | '),
      personalCap: Number.isFinite(personalCap) ? personalCap : null,
      preSpikeMedian: Number.isFinite(preSpikeMedian) ? preSpikeMedian : null,
      isPostSpike: Boolean(isPostSpike),
      maxSafeACWR: maxACWR,
      projectedACWR: day1 && day1.projectedACWR !== null ? day1.projectedACWR : null,
      safeCeiling: day1 && day1.safeCeiling !== null ? day1.safeCeiling : null,
      fallbackAction: day1 ? day1.fallbackAction : null,
    },
    jumps: {
      optimize: { tab: 'optimizer', label: 'Auto-Optimize Taper' },
      benchmark: { target: 'real-runners-panel', label: '74-Runner Benchmark' },
    },
  };
}
