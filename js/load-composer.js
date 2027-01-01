/**
 * Next-7-Day Load Composer (v28)
 *
 * Counterfactual planning on top of the existing engine: compose the next
 * seven days, run the same EWMA ACWR projection and the same rule-based daily
 * ceiling forward one day at a time, and compare the result with a baseline.
 *
 * Nothing here re-implements the engine. Projections come from projectACWR()
 * and every ceiling shown comes from computeSafeDailyLoadCeiling(), asked for
 * one day at a time so day N's ceiling depends on what THIS plan does on the
 * days before it.
 *
 * The real-runner lookup is descriptive only. The published bands are cut on
 * an uncoupled weekly distance ratio, not on EWMA ACWR, so a plan is matched
 * to a band by its numeric cutoffs. It is never a personal injury probability.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewma, ewmaACWR, LAMBDA_CHRONIC, acwrBandIndex } from './engine/ewma.js';
import {
  projectACWR, computeSafeDailyLoadCeiling, computePersonalCap, computePreSpikeMedian,
  computePrevious7DayTotal, SWEET_SPOT_MAX, PRE_SPIKE_ACWR_THRESHOLD, CEILING_SEARCH_MULTIPLIER,
} from './engine/optimizer.js';
import { computeMonotonySeries } from './engine/datasets.js';
import { HIGH_RISK_ACWR } from './rtp.js';
import { REAL_RUNNERS_SUMMARY } from './data/real-runners-summary.js';

export const COMPOSER_DAYS = 7;

/** Largest day-over-day step up after a spike, same 35% as Auto-Suggest Taper. */
export const POST_SPIKE_RAMP = 0.35;

const EPS = 1e-9;
const sum = (values) => values.reduce((a, b) => a + b, 0);

export const COMPOSER_PRESETS = {
  current: {
    label: 'Current Plan',
  },
  taper: {
    label: 'Taper Limit (-25% peak)',
    description: 'Taper Limit holds every day to 75% of the hardest day in the Current Plan, then to that day\'s ceiling.',
  },
  rampback: {
    label: 'Post-Illness Ramp-Back',
    description: 'Post-Illness Ramp-Back climbs from 20% to 80% of a normal day, never above that day\'s ceiling.',
  },
  overload: {
    label: 'Aggressive Overload',
    description: 'Aggressive Overload builds to 2.6 times a normal day on Day 4.',
  },
};
export const COMPOSER_PRESET_IDS = Object.keys(COMPOSER_PRESETS);

const RAMP_BACK_FRACTIONS = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
const OVERLOAD_MULTIPLES = [1.4, 1.8, 2.2, 2.6, 2.2, 1.8, 1.4];

/**
 * Limits fixed by the logged history. They are computed once and reused for
 * every planned day, exactly as validatePlan() and the ceiling table do.
 *
 * @param {number[]} history - logged daily loads
 */
export function planLimits(history) {
  const n = history.length;
  const startACWR = n ? ewmaACWR(history)[n - 1] : null;
  const chronic = n ? ewma(history, LAMBDA_CHRONIC)[n - 1] : 0;
  // Same base as computeSafeDailyLoadCeiling: chronic EWMA, or the mean
  // training day (100 AU with no training at all) when chronic has decayed out.
  let base = chronic;
  if (base < 1) {
    const trained = history.filter((l) => l > 0);
    base = trained.length ? sum(trained) / trained.length : 100;
  }
  const personalCap = computePersonalCap(history);
  const preSpikeMedian = computePreSpikeMedian(history);
  const isPostSpike = startACWR !== null && startACWR > PRE_SPIKE_ACWR_THRESHOLD;
  const maxCap = base * CEILING_SEARCH_MULTIPLIER;
  return {
    startACWR,
    base,
    maxCap,
    ruleCaps: { personalCap, preSpikeMedian, isPostSpike },
    /** Highest load any single day may carry, whatever its ACWR. */
    dayCap: Math.min(maxCap, personalCap, isPostSpike ? preSpikeMedian : Infinity),
    /** After a spike the planned week must stay strictly below the last one. */
    weekLimit: isPostSpike ? computePrevious7DayTotal(history) : Infinity,
    /** A normal training day: survives both a spike and a long shutdown. */
    normalDay: Math.max(base, Number.isFinite(preSpikeMedian) ? preSpikeMedian : 0),
  };
}

/**
 * Live ceiling for the day after `prior`, from the engine.
 * `load` is 0 and `reachable` false when no load meets the rules that day.
 * P0-1: uses safeCeiling (null when infeasible) so a failed candidate is
 * never presented as a safe load.
 */
function ceilingAfter(history, prior, limits) {
  const [c] = computeSafeDailyLoadCeiling([...history, ...prior], {
    days: 1,
    ruleBasedOnly: true,
    riskSupported: false,
    ruleCaps: limits.ruleCaps,
    maxCap: limits.maxCap,
  }).ceilings;
  return { load: c.safeCeiling ?? 0, reachable: c.withinTarget };
}

/**
 * Band of the 74-runner benchmark for a ratio. Uses the shared acwrBandIndex
 * classifier (P1-5): exact boundaries r < 0.8, 0.8 <= r <= 1.3,
 * 1.3 < r <= 1.5, r > 1.5, identical to the benchmark build script.
 */
export function cohortBand(ratio) {
  const idx = acwrBandIndex(ratio);
  if (idx < 0) return null;
  return REAL_RUNNERS_SUMMARY.acwrBands[idx];
}

/** True when two bands' cluster-bootstrap 95% intervals share any value. */
export function bandsOverlap(a, b) {
  return a.clusterCi95Low <= b.clusterCi95High && b.clusterCi95Low <= a.clusterCi95High;
}

/**
 * Run one 7-day plan through the engine, day by day.
 *
 * @param {number[]} history - logged daily loads
 * @param {number[]} plan - 7 planned daily loads in AU
 * @param {object} [limits=planLimits(history)]
 */
export function evaluatePlan(history, plan, limits = planLimits(history)) {
  const acwr = projectACWR(history, plan);
  const days = plan.map((load, i) => {
    const ceiling = ceilingAfter(history, plan.slice(0, i), limits);
    return {
      day: i + 1,
      load,
      acwr: acwr[i],
      ceiling: ceiling.load,
      reachable: ceiling.reachable,
      over: load > ceiling.load + EPS,
    };
  });
  const known = acwr.filter((v) => v !== null);
  const peakACWR = known.length ? Math.max(...known) : null;
  const total = sum(plan);
  const daysOver = days.filter((d) => d.over).length;
  const overWeek = total >= limits.weekLimit;
  return {
    days,
    total,
    peakACWR,
    peakDay: peakACWR === null ? null : acwr.indexOf(peakACWR) + 1,
    daysOver,
    highRiskDays: known.filter((v) => v > HIGH_RISK_ACWR).length,
    overWeek,
    withinLimits: daysOver === 0 && !overWeek,
    monotony: computeMonotonySeries([...history, ...plan]).at(-1),
    band: cohortBand(peakACWR),
  };
}

/** Highest load the post-spike ramp allows after `previous`. */
function rampCap(previous, limits) {
  if (!limits.ruleCaps.isPostSpike || previous === undefined) return Infinity;
  // Like Auto-Suggest, a day under the 30% floor restarts the ramp at the floor.
  return Math.max(previous, limits.base * 0.3) * (1 + POST_SPIKE_RAMP);
}

/** Walk forward and lower each day to its live ceiling, in whole AU. */
function capForward(history, plan, limits, ramp) {
  const out = [];
  for (const load of plan) {
    const cap = ceilingAfter(history, out, limits).load;
    out.push(Math.floor(Math.min(load, cap, ramp ? rampCap(out.at(-1), limits) : Infinity) + EPS));
  }
  return out;
}

/**
 * Whole-week feasibility with the engine's own recursions. Used only while
 * redistributing, where the full ceiling search would run thousands of times.
 */
function weekFeasible(history, plan, limits) {
  const acwr = projectACWR(history, plan);
  return plan.every((load, i) => load === 0
    || (load <= limits.dayCap + EPS
      && load <= rampCap(plan[i - 1], limits) + EPS
      && (acwr[i] === null || acwr[i] <= SWEET_SPOT_MAX)));
}

/**
 * Auto-Optimize to Safe Ceiling.
 *
 *   1. Cap: walk forward and lower every day to its live ceiling (after a
 *      spike, also to a 35% day-over-day ramp).
 *   2. Redistribute: hand the removed volume to the lightest day that can
 *      take it, rechecking all seven days on every move, because extra load
 *      early in the week usually lowers the ceilings that follow.
 *
 * Volume no day can take under those limits is dropped, never forced. The result never holds
 * more load than the input, and a plan already inside the limits is returned
 * unchanged, so running it twice does nothing.
 *
 * @returns {{loads: number[], changed: boolean, removed: number, redistributed: number}}
 *   removed = AU taken off days, redistributed = AU added back to days
 */
export function optimizeToCeiling(history, plan, limits = planLimits(history)) {
  // P1-6: enforce the 35% daily ramp BEFORE the early no-op return. A plan
  // that violates the post-spike ramp (but not the daily ceilings or the
  // weekly total) must still be fixed, e.g. [0,360,0,0,0,0,0] where day 2
  // exceeds max(0, 0.30*base)*1.35. The restart floor convention: a day at
  // or under the 30% floor restarts the next ramp from the floor, so the cap
  // is max(prevLoad, base*0.3) * 1.35, disclosed in the panel.
  const rampViolation = limits.ruleCaps.isPostSpike && plan.some((load, i) =>
    i > 0 && load > 0 && load > rampCap(plan[i - 1], limits) + EPS
  );
  if (!rampViolation && evaluatePlan(history, plan, limits).withinLimits) {
    return { loads: [...plan], changed: false, removed: 0, redistributed: 0 };
  }

  const target = Math.max(0, Math.min(Math.floor(sum(plan)), Math.ceil(limits.weekLimit) - 1));
  let loads = capForward(history, plan, limits, true);
  if (sum(loads) > target) {
    const scale = target / sum(loads);
    loads = capForward(history, loads.map((l) => Math.floor(l * scale)), limits, true);
  }

  let room = target - sum(loads);
  for (let step = 64; step >= 1; step /= 2) {
    let moved = true;
    while (moved && room >= step) {
      moved = false;
      const lightestFirst = loads.map((_, i) => i).sort((a, b) => loads[a] - loads[b] || a - b);
      for (const i of lightestFirst) {
        const next = loads.map((l, j) => (j === i ? l + step : l));
        if (weekFeasible(history, next, limits)) {
          loads = next;
          room -= step;
          moved = true;
          break;
        }
      }
    }
  }

  return {
    loads,
    changed: true,
    removed: sum(plan.map((l, i) => Math.max(0, l - loads[i]))),
    redistributed: sum(loads.map((l, i) => Math.max(0, l - plan[i]))),
  };
}

/** The 7 daily loads of a preset, in whole AU. */
export function buildPreset(presetId, history, limits = planLimits(history)) {
  const recent = history.slice(-COMPOSER_DAYS);
  const current = Array.from({ length: COMPOSER_DAYS }, (_, i) => Math.round(recent[i % recent.length] ?? 0));
  switch (presetId) {
    case 'current':
      return current;
    case 'taper': {
      const cap = Math.max(...current) * 0.75;
      return capForward(history, current.map((l) => Math.min(l, cap)), limits, false);
    }
    case 'rampback':
      return capForward(history, RAMP_BACK_FRACTIONS.map((f) => f * limits.normalDay), limits, false);
    case 'overload':
      return OVERLOAD_MULTIPLES.map((m) => Math.round(m * limits.normalDay));
    default:
      throw new Error(`Unknown composer preset: ${presetId}`);
  }
}

/** Slider maximum: covers every preset and every load the limits can allow. */
export function composerMax(history, limits = planLimits(history)) {
  const highest = Math.max(limits.dayCap, ...COMPOSER_PRESET_IDS.flatMap((id) => buildPreset(id, history, limits)));
  return Math.max(100, Math.ceil(highest / 50) * 50);
}

/** Weekday names for the 7 days after the last logged date, or '' if undated. */
export function planWeekdays(lastDate) {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const start = /^\d{4}-\d{2}-\d{2}$/.test(lastDate ?? '') ? new Date(`${lastDate}T00:00:00Z`).getUTCDay() : NaN;
  return Array.from({ length: COMPOSER_DAYS }, (_, i) => names[(start + 1 + i) % 7] ?? '');
}
