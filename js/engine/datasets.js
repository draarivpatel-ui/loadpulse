/**
 * Deterministic Synthetic Multi-Sport Season Datasets
 *
 * Four realistic 16-week (112-day) season datasets with daily load,
 * soreness/complaint labels generated from a confounder-rich physiological
 * hazard model, and sport-specific load patterns. Uses a seeded PRNG
 * (mulberry32) for full determinism.
 *
 * Soreness labels are generated from a hazard model that shares some
 * feature formulas with the models being evaluated (ACWR thresholds,
 * causal fatigue, causal monotony). This is NOT circular-validation-free:
 * the generator and the models draw from overlapping feature spaces.
 * These are reproducible synthetic benchmark seasons for demonstration
 * only. Real-world predictive validity is assessed separately against
 * the CC0 competitive runners dataset (see js/data/real-runners-summary.js).
 *
 * The binary labels represent soreness / complaint days (the athlete
 * reported soreness or a minor complaint), not time-loss injuries.
 * Real injuries depend on contact events, prior injury history,
 * biomechanics, and other factors not modeled here.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewmaACWR } from './ewma.js';

/**
 * Mulberry32 seeded PRNG. Returns a function producing floats in [0, 1).
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute strictly causal trailing 7-day Foster (1998) Training Monotony.
 * Formula: monotony = mean / SD over the causal trailing window (days max(0, d-6)..d),
 * capped at 10 with SD floored at 10% of the window mean to avoid division by zero.
 * High monotony (> 2.0) represents repetitive low-variation daily loads that elevate
 * injury risk; low monotony (< 1.5) represents varied hard/easy days.
 * Strictly causal: day d uses only loads[0..d], zero future leakage.
 *
 * @param {number[]} loads - daily training loads
 * @returns {number[]} daily monotony series (same length as loads)
 */
export function computeMonotonySeries(loads) {
  const n = loads.length;
  const series = new Array(n);
  for (let d = 0; d < n; d++) {
    // Foster (1998) Training Monotony requires a full 7-day trailing window
    if (d < 6) {
      series[d] = 0;
      continue;
    }
    const start = d - 6;
    const count = 7;
    let sum = 0;
    for (let i = start; i <= d; i++) {
      sum += loads[i];
    }
    const wMean = sum / count;
    if (wMean <= 0) {
      series[d] = 0;
      continue;
    }
    let varSum = 0;
    for (let i = start; i <= d; i++) {
      const diff = loads[i] - wMean;
      varSum += diff * diff;
    }
    const wVar = varSum / count;
    const wStd = Math.sqrt(wVar);
    series[d] = Math.min(10, wMean / Math.max(wStd, wMean * 0.1));
  }
  return series;
}

/**
 * Compute strictly causal 14-day cumulative fatigue EWMA of normalized load.
 * Each day's load is normalized by the causal expanding mean of days 0..d
 * (never the full-season mean, preventing any future leakage).
 * Decay constant: lambda = 2 / (14 + 1).
 *
 * @param {number[]} loads - daily training loads
 * @returns {number[]} daily causal 14-day fatigue EWMA (same length as loads)
 */
export function computeFatigueSeries(loads) {
  const n = loads.length;
  const fatigueLambda = 2 / (14 + 1);
  const series = new Array(n);
  let cumSum = 0;
  for (let d = 0; d < n; d++) {
    cumSum += loads[d];
    const runningMean = cumSum / (d + 1);
    const normLoad = runningMean > 0 ? loads[d] / runningMean : 0;
    series[d] = d === 0
      ? normLoad
      : fatigueLambda * normLoad + (1 - fatigueLambda) * series[d - 1];
  }
  return series;
}

/**
 * Generate strictly causal daily soreness/complaint labels from a load series
 * and sport profile using a confounder-rich physiological hazard model:
 *   1. Non-quadratic piecewise ACWR threshold hazard (< 0.8 linear, > 1.3 exponential)
 *   2. Causal 14-day EWMA cumulative fatigue (expanding-mean normalized)
 *   3. Causal trailing 7-day Foster (1998) training monotony (mean / SD)
 *   4. Seeded daily sleep/recovery variability (unobserved confounder)
 *   5. 7-day warm-up period with zero labels
 *
 * Labels represent soreness / complaint days (athlete-reported soreness or
 * minor complaints), NOT time-loss injuries. Baseline rate is calibrated to
 * be realistic (~3-5% of days) rather than producing impossible clusters.
 *
 * Strictly causal: day d depends ONLY on loads[0..d] and PRNG draws up to day d.
 * Modifying any future load at day > d never changes fatigue, monotony, or
 * labels on days 0..d.
 *
 * @param {number[]} loads - daily training loads
 * @param {{seed: number, injuryPropensity: number}} profile
 * @param {(number|null)[]} [acwrSeries] - optional precomputed causal ewmaACWR(loads)
 * @returns {{injuries: number[], fatigueEWMA: number[], monotonySeries: number[]}}
 */
export function generateInjuryLabels(loads, profile, acwrSeries = ewmaACWR(loads)) {
  const days = loads.length;
  const injuries = [];
  const injuryRng = mulberry32(profile.seed + 999);
  const sleepRng = mulberry32(profile.seed + 7777);

  // Precompute strictly causal 14-day cumulative fatigue EWMA (days 0..d only)
  const fatigueEWMA = computeFatigueSeries(loads);

  // Precompute strictly causal trailing 7-day Foster (1998) Training Monotony
  const monotonySeries = computeMonotonySeries(loads);

  const WARMUP_DAYS = 7;

  for (let d = 0; d < days; d++) {
    if (d < WARMUP_DAYS) {
      injuries.push(0);
      continue;
    }

    const acwr = acwrSeries[d];
    const effectiveAcwr = acwr === null ? 1.0 : acwr;

    // Component 1: Non-quadratic piecewise threshold hazard
    let thresholdHazard = 0;
    if (effectiveAcwr < 0.8) {
      // Undertraining: linear ramp as ACWR drops below 0.8
      thresholdHazard = 0.15 * (0.8 - effectiveAcwr) / 0.8;
    } else if (effectiveAcwr > 1.3) {
      // Overtraining: exponential ramp above 1.3 (accelerating danger)
      const excess = effectiveAcwr - 1.3;
      thresholdHazard = 0.08 * Math.exp(2.0 * excess) - 0.08;
    }
    // Sweet spot (0.8-1.3): thresholdHazard stays near zero

    // Component 2: Cumulative fatigue effect (causal 14-day EWMA, centered at 1.0)
    const fatigueEffect = 0.10 * Math.max(0, fatigueEWMA[d] - 1.2);

    // Component 3: Foster (1998) Training Monotony effect (mean / SD; > 2.0 elevates risk)
    const monotonyEffect = 0.08 * Math.max(0, monotonySeries[d] - 2.0);

    // Component 4: Sleep/recovery variability (seeded daily factor)
    // Simulates nights of poor sleep or inadequate recovery between sessions
    const sleepFactor = 0.5 + sleepRng(); // range [0.5, 1.5)
    const recoveryMultiplier = sleepFactor < 0.8 ? 1.5 : sleepFactor > 1.2 ? 0.7 : 1.0;

    // Baseline hazard after warm-up: ~3% daily soreness rate (realistic for
    // athlete-reported soreness/complaints, not time-loss injuries)
    const baselineHazard = 0.03;

    // Combine components multiplicatively with propensity
    const rawRisk = (baselineHazard + thresholdHazard + fatigueEffect + monotonyEffect)
      * recoveryMultiplier
      * profile.injuryPropensity;

    const risk = Math.min(0.95, Math.max(0, rawRisk));
    injuries.push(injuryRng() < risk ? 1 : 0);
  }

  return { injuries, fatigueEWMA, monotonySeries };
}

/**
 * Generate a deterministic synthetic season for a given sport profile.
 *
 * @param {object} profile
 * @param {string} profile.id
 * @param {string} profile.name
 * @param {string} profile.sport
 * @param {string} profile.position
 * @param {number} profile.seed
 * @param {number} profile.baseLoad - typical daily load
 * @param {number} profile.weeklyVariation - 0..1 amplitude of weekly cycle
 * @param {number[]} profile.gameDays - days of week (0=Mon) with games
 * @param {number} profile.injuryPropensity - multiplier on injury probability
 * @param {string} [profile.endingPattern='steady'] - how the season ends:
 *   'red-zone' (final spike ACWR > 1.5), 'sweet-spot' (0.8-1.3),
 *   'undertrained' (< 0.8), 'caution' (1.3-1.5), or 'steady'
 * @param {number} [days=112]
 * @returns {object} dataset
 */
export function generateSeason(profile, days = 112) {
  const rng = mulberry32(profile.seed);
  const loads = [];
  const dates = [];
  const endingPattern = profile.endingPattern || 'steady';
  const totalWeeks = Math.ceil(days / 7);

  const startDate = new Date('2026-01-05T00:00:00Z');

  for (let d = 0; d < days; d++) {
    const dow = d % 7; // 0=Mon
    const week = Math.floor(d / 7);
    const date = new Date(startDate.getTime() + d * 86400000);
    dates.push(date.toISOString().slice(0, 10));

    let load = profile.baseLoad;

    // Weekly cycle: harder early week, taper before game, rest after
    const isGameDay = profile.gameDays.includes(dow);
    const isPostGame = profile.gameDays.includes((dow - 1 + 7) % 7);
    const isPreGame = profile.gameDays.includes((dow + 1) % 7);

    if (isGameDay) {
      load *= 1.6 + rng() * 0.4; // game day spike
    } else if (isPostGame) {
      load *= 0.3 + rng() * 0.2; // recovery day
    } else if (isPreGame) {
      load *= 0.7 + rng() * 0.2; // taper
    } else {
      load *= 0.85 + rng() * 0.4; // normal practice
    }

    // Progressive overload across the season (building phase)
    const seasonFactor = 1 + 0.15 * Math.sin((week / 16) * Math.PI);
    load *= seasonFactor;

    // Occasional high-intensity spike (tournament, double session)
    if (rng() < 0.06) {
      load *= 1.5 + rng() * 0.5;
    }

    // Deload week every 4th week, EXCEPT the final week when an
    // ending pattern needs to control the closing ACWR zone.
    const isFinalWeek = week === totalWeeks - 1;
    const isPenultimateWeek = week === totalWeeks - 2;
    if (week % 4 === 3 && !(isFinalWeek && endingPattern !== 'steady')) {
      load *= 0.6;
    }

    // Ending pattern overrides for the final two weeks.
    // Loads are kept realistic: a hard tournament week might double normal
    // load, not multiply it by 7.5x. The red-zone story comes from a sustained
    // elevated final week on top of normal loading, which pushes ACWR above 1.5
    // without impossible single-day loads. The Guard's game days include Sunday
    // so the season ends on a championship game day (~1,300 AU, realistic).
    if (endingPattern === 'red-zone' && isFinalWeek) {
      // Tournament crunch: elevated final week. No penultimate-week spike;
      // the chronic EWMA stays near baseline so the acute spike pushes
      // ACWR into the danger zone (> 1.5) with realistic daily loads.
      load *= 2.2;
    } else if (endingPattern === 'undertrained' && (isFinalWeek || isPenultimateWeek)) {
      // Post-season shutdown: drastically reduced load
      load *= isFinalWeek ? 0.10 : 0.25;
    } else if (endingPattern === 'caution' && isFinalWeek) {
      // Moderate ramp into playoffs
      load *= 1.8;
    } else if (endingPattern === 'sweet-spot' && isFinalWeek) {
      // Controlled taper into championship week
      load *= 0.85;
    }

    loads.push(Math.round(load * 10) / 10);
  }

  // Compute EWMA ACWR for injury label generation
  const acwrSeries = ewmaACWR(loads);

  // Generate strictly causal injury labels with physiological confounders
  // (non-quadratic ACWR thresholds, causal 14-day fatigue, causal trailing
  // 7-day Foster 1998 monotony, and unobserved sleep/recovery variability).
  // The ACWR-only baseline sees only same-day ACWR; the multi-feature model
  // adds causal fatigue and monotony, while neither sees sleep/recovery noise.
  const { injuries } = generateInjuryLabels(loads, profile, acwrSeries);

  return {
    id: profile.id,
    name: profile.name,
    sport: profile.sport,
    position: profile.position,
    days,
    dates,
    loads,
    injuries,
    acwrSeries,
  };
}

/** Sport profile definitions */
export const SPORT_PROFILES = [
  {
    id: 'bball-guard',
    name: 'Varsity Basketball Guard',
    sport: 'Basketball',
    position: 'Point Guard',
    seed: 42001,
    baseLoad: 350,
    weeklyVariation: 0.7,
    gameDays: [5, 6], // Sat, Sun (season ends on a Sunday championship game)
    injuryPropensity: 1.1,
    endingPattern: 'red-zone',
    description:
      'High-intensity guard with frequent game days, sharp weekly spikes, and minimal recovery windows. Ends season in a tournament crunch with ACWR in the danger zone.',
  },
  {
    id: 'soccer-mid',
    name: 'Soccer Midfielder',
    sport: 'Soccer',
    position: 'Central Midfielder',
    seed: 42002,
    baseLoad: 480,
    weeklyVariation: 0.6,
    gameDays: [5], // Sat
    injuryPropensity: 1.0,
    endingPattern: 'sweet-spot',
    description:
      'High-volume midfielder covering 10-12km per match. Sustained aerobic load with weekly match spikes. Ends season in the sweet spot with a controlled taper.',
  },
  {
    id: 'track-800m',
    name: 'Track 800m Sprinter',
    sport: 'Track & Field',
    position: '800m Runner',
    seed: 42003,
    baseLoad: 320,
    weeklyVariation: 0.8,
    gameDays: [2, 5], // Wed, Sat (dual meets)
    injuryPropensity: 1.3,
    endingPattern: 'undertrained',
    description:
      'Middle-distance runner with high-intensity interval sessions. Elevated injury propensity from sprint work. Ends season undertrained after a post-season shutdown.',
  },
  {
    id: 'baseball-pitcher',
    name: 'Baseball Pitcher',
    sport: 'Baseball',
    position: 'Starting Pitcher',
    seed: 42004,
    baseLoad: 380,
    weeklyVariation: 0.9,
    gameDays: [4], // Fri (rotation start)
    injuryPropensity: 1.5,
    endingPattern: 'caution',
    description:
      'Starting pitcher on a 5-day rotation. Extreme game-day spikes with structured recovery between starts. Ends season in the caution zone ramping into playoffs.',
  },
];

/**
 * Get all four synthetic datasets.
 * @returns {object[]}
 */
export function getAllDatasets() {
  return SPORT_PROFILES.map((p) => generateSeason(p));
}

/**
 * Get a single dataset by id.
 * @param {string} id
 * @returns {object|undefined}
 */
export function getDataset(id) {
  const profile = SPORT_PROFILES.find((p) => p.id === id);
  if (!profile) return undefined;
  return generateSeason(profile);
}
