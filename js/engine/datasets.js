/**
 * Deterministic Synthetic Multi-Sport Season Datasets
 *
 * Four realistic 16-week (112-day) season datasets with daily load,
 * injury labels generated from a confounder-rich physiological hazard
 * model, and sport-specific load patterns. Uses a seeded PRNG
 * (mulberry32) for full determinism.
 *
 * Injury labels are NOT generated from the same [1, x, x^2] logistic
 * form the validation model fits. The true hazard incorporates
 * non-quadratic ACWR threshold effects, 14-day cumulative fatigue,
 * weekly training monotony, and seeded sleep/recovery variability,
 * breaking circular validation. A 7-day warm-up period precedes
 * baseline injury risk.
 *
 * These are reproducible synthetic benchmark seasons for demonstration.
 * They differ from real team medical logs in that real injuries depend
 * on contact events, prior injury history, biomechanics, and other
 * factors not modeled here. Coaches are invited to upload real CSVs.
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

    // Ending pattern overrides for the final two weeks
    if (endingPattern === 'red-zone' && (isFinalWeek || isPenultimateWeek)) {
      // Tournament crunch: massive load spike to push ACWR above 1.5
      load *= isFinalWeek ? 7.5 : 5.0;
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

  // Generate injury labels with realistic physiological confounders.
  // This BREAKS the [1, x, x^2] circularity: the true hazard model below
  // uses a non-quadratic threshold function plus multi-day cumulative
  // fatigue, weekly monotony, and seeded sleep/recovery variability.
  // The logistic model being validated only sees same-day ACWR, so it
  // cannot perfectly recover the generating process. This mirrors real
  // team medical logs where injury risk depends on factors beyond a
  // single ACWR value.
  //
  // Hazard components:
  //   1. ACWR threshold hazard: piecewise hinge (NOT quadratic)
  //      - Below 0.8: linear ramp as ACWR drops (undertraining risk)
  //      - 0.8 to 1.3: near-zero baseline (sweet spot is protective)
  //      - Above 1.3: exponential ramp (overtraining risk accelerates)
  //   2. Cumulative fatigue: 14-day EWMA of normalized daily load,
  //      a different timescale from the 7:28 ACWR windows
  //   3. Monotony: within-week coefficient of variation of load
  //      (Foster 1998 training monotony)
  //   4. Sleep/recovery variability: seeded daily random factor
  //      simulating variable recovery quality between sessions
  //   5. 7-day warm-up: baseline risk applies after day 7, not day 28
  const injuries = [];
  const injuryRng = mulberry32(profile.seed + 999);
  const sleepRng = mulberry32(profile.seed + 7777);

  // Precompute 14-day cumulative fatigue EWMA (different from ACWR windows)
  const fatigueLambda = 2 / (14 + 1);
  const fatigueEWMA = [];
  const meanLoad = loads.reduce((a, b) => a + b, 0) / loads.length;
  for (let d = 0; d < days; d++) {
    const normLoad = loads[d] / (meanLoad || 1);
    fatigueEWMA.push(d === 0 ? normLoad : fatigueLambda * normLoad + (1 - fatigueLambda) * fatigueEWMA[d - 1]);
  }

  // Precompute weekly monotony (CV of load within each 7-day block)
  const weeklyMonotony = [];
  for (let d = 0; d < days; d++) {
    const weekStart = Math.floor(d / 7) * 7;
    const weekLoads = loads.slice(weekStart, Math.min(weekStart + 7, days));
    const wMean = weekLoads.reduce((a, b) => a + b, 0) / weekLoads.length;
    const wVar = weekLoads.reduce((s, l) => s + (l - wMean) * (l - wMean), 0) / weekLoads.length;
    weeklyMonotony.push(wMean > 0 ? Math.sqrt(wVar) / wMean : 0);
  }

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
      thresholdHazard = 0.30 * (0.8 - effectiveAcwr) / 0.8;
    } else if (effectiveAcwr > 1.3) {
      // Overtraining: exponential ramp above 1.3 (accelerating danger)
      const excess = effectiveAcwr - 1.3;
      thresholdHazard = 0.15 * Math.exp(2.5 * excess) - 0.15;
    }
    // Sweet spot (0.8-1.3): thresholdHazard stays near zero

    // Component 2: Cumulative fatigue effect (14-day EWMA, centered at 1.0)
    const fatigueEffect = 0.20 * Math.max(0, fatigueEWMA[d] - 1.2);

    // Component 3: Monotony effect (high within-week variance elevates risk)
    const monotonyEffect = 0.15 * Math.max(0, weeklyMonotony[d] - 0.5);

    // Component 4: Sleep/recovery variability (seeded daily factor)
    // Simulates nights of poor sleep or inadequate recovery between sessions
    const sleepFactor = 0.5 + sleepRng(); // range [0.5, 1.5)
    const recoveryMultiplier = sleepFactor < 0.8 ? 1.5 : sleepFactor > 1.2 ? 0.7 : 1.0;

    // Baseline hazard after warm-up (non-zero risk even in sweet spot)
    const baselineHazard = 0.08;

    // Combine components multiplicatively with propensity
    const rawRisk = (baselineHazard + thresholdHazard + fatigueEffect + monotonyEffect)
      * recoveryMultiplier
      * profile.injuryPropensity;

    const risk = Math.min(0.95, Math.max(0, rawRisk));
    injuries.push(injuryRng() < risk ? 1 : 0);
  }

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
    baseLoad: 620,
    weeklyVariation: 0.7,
    gameDays: [4, 5], // Fri, Sat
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
    baseLoad: 780,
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
    baseLoad: 450,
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
    baseLoad: 520,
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
