/**
 * Head-to-Head Athlete Comparison Engine
 *
 * Pure deterministic comparison of two athlete analyses.
 * Computes metric deltas and a plain-language priority action sentence
 * for coach decision support.
 *
 * Zero external dependencies.
 */

import { acwrZone } from './ewma.js';
import { evaluateCloseCall, SWEET_SPOT_MIN, SWEET_SPOT_MAX, DANGER_ZONE } from './optimizer.js';
import { readinessPercentile } from './banister.js';

function fmtNum(val, decimals = 2) {
  return val !== null && val !== undefined && Number.isFinite(val)
    ? val.toFixed(decimals)
    : 'N/A';
}

function fmtRiskPct(val) {
  return val !== null && val !== undefined && Number.isFinite(val)
    ? `${(val * 100).toFixed(1)}%`
    : 'N/A';
}

/**
 * Coach priority score shared by the head-to-head view and the sideline
 * triage board. Combines zone severity and close-call status only; higher
 * means act sooner.
 *
 * v25 (P1-5): the experimental modeled probability is NOT part of the
 * ranking. The daily caps are rule-based and independent of the model, so
 * priority matches the rule-based caps instead of an experimental number.
 *
 * @param {{acwr: number|null, zone: string, calibratedRisk: number|null, closeCall: boolean}} x
 * @returns {number}
 */
export function priorityScore(x) {
  let score = 0;
  if (x.zone === 'danger') score += 100;
  else if (x.zone === 'caution') score += 50;
  else if (x.zone === 'low') score += 20;
  if (x.closeCall) score += 10;
  if (x.acwr !== null && x.acwr > DANGER_ZONE) score += 50;
  return score;
}

/**
 * Compute a head-to-head comparison between two athletes.
 *
 * @param {object} athleteA - {name, sport, analysis} where analysis has ewma, monotony7, banister, riskEval, multiRiskEval, loads
 * @param {object} athleteB - same shape as athleteA
 * @returns {{a: object, b: object, deltas: object, priorityAction: string, priorityAthlete: string, isTied: boolean, isIdentical: boolean}}
 */
export function computeHeadToHead(athleteA, athleteB) {
  const extract = (athlete) => {
    const { analysis, name, sport } = athlete;
    const lastIdx = analysis.loads.length - 1;
    const acwr = lastIdx >= 0 ? analysis.ewma[lastIdx] : null;
    const monotony = lastIdx >= 0 ? analysis.monotony7[lastIdx] : null;
    const readiness = lastIdx >= 0
      ? readinessPercentile(analysis.banister.readiness)[lastIdx]
      : null;
    // Training strain = monotony * weekly load (Foster 1998)
    const weeklyLoad = analysis.loads.slice(-7).reduce((a, b) => a + b, 0);
    const strain = monotony !== null && Number.isFinite(monotony) ? monotony * weeklyLoad : null;
    // Modeled risk (experimental, from the synthetic-fit logistic model): multi-feature full predicted for last day
    const multiRisk = analysis.multiRiskEval;
    const rawRisk = multiRisk && multiRisk.fullPredicted && lastIdx >= 0
      ? multiRisk.fullPredicted[lastIdx]
      : (analysis.riskEval && analysis.riskEval.fullPredicted && lastIdx >= 0
        ? analysis.riskEval.fullPredicted[lastIdx]
        : null);
    const calibratedRisk = rawRisk !== null && rawRisk !== undefined && Number.isFinite(rawRisk)
      ? rawRisk
      : null;
    const zone = acwrZone(acwr);
    const closeCall = evaluateCloseCall(acwr, {
      targetMin: SWEET_SPOT_MIN,
      targetMax: SWEET_SPOT_MAX,
    });
    return {
      name,
      sport,
      acwr,
      zone,
      monotony,
      strain,
      readiness,
      calibratedRisk,
      closeCall: closeCall.closeCall,
      closeCallReason: closeCall.reason,
    };
  };

  const a = extract(athleteA);
  const b = extract(athleteB);

  const deltas = {
    acwr: (a.acwr ?? 0) - (b.acwr ?? 0),
    monotony: (a.monotony ?? 0) - (b.monotony ?? 0),
    strain: (a.strain ?? 0) - (b.strain ?? 0),
    readiness: (a.readiness ?? 0) - (b.readiness ?? 0),
    calibratedRisk: (a.calibratedRisk ?? 0) - (b.calibratedRisk ?? 0),
  };

  // Determine priority athlete: higher priority score wins
  const scoreA = priorityScore(a);
  const scoreB = priorityScore(b);
  const eps = 1e-9;
  const isIdentical = a.name === b.name
    && a.sport === b.sport
    && a.zone === b.zone
    && Math.abs(deltas.acwr) < eps
    && Math.abs(deltas.monotony) < eps
    && Math.abs(deltas.strain) < eps
    && Math.abs(deltas.readiness) < eps
    && Math.abs(deltas.calibratedRisk) < eps;
  const isTied = isIdentical || (Math.abs(scoreA - scoreB) < eps && a.zone === b.zone);

  const priorityAthlete = scoreA >= scoreB ? a.name : b.name;
  const priority = scoreA >= scoreB ? a : b;
  const other = scoreA >= scoreB ? b : a;

  // Build plain-language priority action sentence. Modeled probabilities are
  // labeled as synthetic soreness/complaint probabilities (v25, P1-5); the
  // ranking itself is rule-based only (see priorityScore).
  const riskLabel = 'modeled soreness/complaint probability (synthetic)';
  let priorityAction;
  if (isIdentical) {
    priorityAction = `Both selections match (${a.name}, ACWR ${fmtNum(a.acwr)}, ${riskLabel} ${fmtRiskPct(a.calibratedRisk)}). Select a second athlete to compare workload priorities.`;
  } else if (isTied) {
    if (a.zone === 'danger') {
      priorityAction = `${a.name} and ${b.name} are tied in the danger zone (ACWR ${fmtNum(a.acwr)} vs ${fmtNum(b.acwr)}, ${riskLabel} ${fmtRiskPct(a.calibratedRisk)} vs ${fmtRiskPct(b.calibratedRisk)}). Both require immediate load reduction.`;
    } else if (a.zone === 'caution') {
      priorityAction = `${a.name} and ${b.name} are tied in the caution zone (ACWR ${fmtNum(a.acwr)} vs ${fmtNum(b.acwr)}, ${riskLabel} ${fmtRiskPct(a.calibratedRisk)} vs ${fmtRiskPct(b.calibratedRisk)}). Consider moderate tapers for both.`;
    } else if (a.zone === 'low') {
      priorityAction = `${a.name} and ${b.name} are tied below the sweet spot (ACWR ${fmtNum(a.acwr)} vs ${fmtNum(b.acwr)}, ${riskLabel} ${fmtRiskPct(a.calibratedRisk)} vs ${fmtRiskPct(b.calibratedRisk)}). Consider gradual load increases for both.`;
    } else if (a.closeCall && b.closeCall) {
      priorityAction = `${a.name} and ${b.name} are tied as close calls near a sweet-spot threshold (ACWR ${fmtNum(a.acwr)} vs ${fmtNum(b.acwr)}). Monitor both closely and use coach judgment.`;
    } else {
      priorityAction = `Both athletes are tied in the sweet spot (ACWR ${fmtNum(a.acwr)} vs ${fmtNum(b.acwr)}, ${riskLabel} ${fmtRiskPct(a.calibratedRisk)} vs ${fmtRiskPct(b.calibratedRisk)}). Maintain current loading with routine monitoring.`;
    }
  } else if (priority.zone === 'danger') {
    priorityAction = `${priority.name} needs load reduction first: ACWR ${fmtNum(priority.acwr)} is in the danger zone (above ${DANGER_ZONE}), with ${riskLabel} at ${fmtRiskPct(priority.calibratedRisk)}. Reduce daily load immediately.`;
  } else if (priority.zone === 'caution') {
    priorityAction = `${priority.name} needs load reduction first: ACWR ${fmtNum(priority.acwr)} is in the caution zone (${SWEET_SPOT_MAX}-${DANGER_ZONE}), with ${riskLabel} at ${fmtRiskPct(priority.calibratedRisk)}. Consider a moderate taper.`;
  } else if (priority.zone === 'low') {
    priorityAction = `${priority.name} needs attention first: ACWR ${fmtNum(priority.acwr)} is below the sweet spot (under-trained), with ${riskLabel} at ${fmtRiskPct(priority.calibratedRisk)}. Consider gradual load increase.`;
  } else if (priority.closeCall) {
    priorityAction = `${priority.name} is a close call: ACWR ${fmtNum(priority.acwr)} sits near a sweet-spot threshold. ${priority.closeCallReason} Monitor closely and use coach judgment.`;
  } else {
    priorityAction = `Both athletes are in the sweet spot. ${priority.name} has slightly higher risk factors (${riskLabel} ${fmtRiskPct(priority.calibratedRisk)} vs ${fmtRiskPct(other.calibratedRisk)}). Maintain current loading with routine monitoring.`;
  }

  return {
    a,
    b,
    deltas,
    priorityAction,
    priorityAthlete,
    isTied,
    isIdentical,
  };
}
