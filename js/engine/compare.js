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

/**
 * Compute a head-to-head comparison between two athletes.
 *
 * @param {object} athleteA - {name, sport, analysis} where analysis has ewma, monotony7, banister, riskEval, multiRiskEval, loads
 * @param {object} athleteB - same shape as athleteA
 * @returns {{a: object, b: object, deltas: object, priorityAction: string, priorityAthlete: string}}
 */
export function computeHeadToHead(athleteA, athleteB) {
  const extract = (athlete) => {
    const { analysis, name, sport } = athlete;
    const lastIdx = analysis.loads.length - 1;
    const acwr = analysis.ewma[lastIdx];
    const monotony = analysis.monotony7[lastIdx];
    const readiness = analysis.banister.readiness[lastIdx];
    // Training strain = monotony * weekly load (Foster 1998)
    const weeklyLoad = analysis.loads.slice(-7).reduce((a, b) => a + b, 0);
    const strain = monotony * weeklyLoad;
    // Calibrated risk: use multi-feature full predicted for last day
    const multiRisk = analysis.multiRiskEval;
    const calibratedRisk = multiRisk && multiRisk.fullPredicted
      ? multiRisk.fullPredicted[lastIdx]
      : (analysis.riskEval && analysis.riskEval.fullPredicted
        ? analysis.riskEval.fullPredicted[lastIdx]
        : null);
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

  // Determine priority athlete: higher risk score wins
  // Risk score combines zone severity, calibrated risk, and close-call status
  const riskScore = (x) => {
    let score = 0;
    if (x.zone === 'danger') score += 100;
    else if (x.zone === 'caution') score += 50;
    else if (x.zone === 'low') score += 20;
    if (x.calibratedRisk !== null) score += x.calibratedRisk * 200;
    if (x.closeCall) score += 10;
    if (x.acwr !== null && x.acwr > DANGER_ZONE) score += 50;
    return score;
  };

  const scoreA = riskScore(a);
  const scoreB = riskScore(b);
  const priorityAthlete = scoreA >= scoreB ? a.name : b.name;
  const priority = scoreA >= scoreB ? a : b;
  const other = scoreA >= scoreB ? b : a;

  // Build plain-language priority action sentence
  let priorityAction;
  if (priority.zone === 'danger') {
    priorityAction = `${priority.name} needs load reduction first: ACWR ${priority.acwr?.toFixed(2)} is in the danger zone (above ${DANGER_ZONE}), with calibrated injury risk at ${(priority.calibratedRisk * 100)?.toFixed(1)}%. Reduce daily load immediately.`;
  } else if (priority.zone === 'caution') {
    priorityAction = `${priority.name} needs load reduction first: ACWR ${priority.acwr?.toFixed(2)} is in the caution zone (${SWEET_SPOT_MAX}-${DANGER_ZONE}), with calibrated injury risk at ${(priority.calibratedRisk * 100)?.toFixed(1)}%. Consider a moderate taper.`;
  } else if (priority.zone === 'low') {
    priorityAction = `${priority.name} needs attention first: ACWR ${priority.acwr?.toFixed(2)} is below the sweet spot (under-trained), with calibrated injury risk at ${(priority.calibratedRisk * 100)?.toFixed(1)}%. Consider gradual load increase.`;
  } else if (priority.closeCall) {
    priorityAction = `${priority.name} is a close call: ACWR ${priority.acwr?.toFixed(2)} sits near a sweet-spot threshold. ${priority.closeCallReason} Monitor closely and use coach judgment.`;
  } else {
    priorityAction = `Both athletes are in the sweet spot. ${priority.name} has slightly higher risk factors (calibrated risk ${(priority.calibratedRisk * 100)?.toFixed(1)}% vs ${(other.calibratedRisk * 100)?.toFixed(1)}%). Maintain current loading with routine monitoring.`;
  }

  return {
    a,
    b,
    deltas,
    priorityAction,
    priorityAthlete,
  };
}
