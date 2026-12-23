/**
 * Deterministic Synthetic Multi-Sport Season Datasets
 *
 * Four realistic 16-week (112-day) season datasets with daily load,
 * ACWR-derived injury labels, and sport-specific load patterns.
 * Uses a seeded PRNG (mulberry32) for full determinism.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

import { ewmaACWR } from './ewma.js';
import { injuryRisk } from './injury-risk.js';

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

  // Generate injury labels: probabilistic based on ACWR risk.
  // Uses a steep U-shaped risk curve so the logistic regression has a
  // clear signal to learn from. Extreme ACWR values (very high or very
  // low) produce high injury probability; mid-range ACWR is protective.
  // risk = sigmoid(-3.0 + 10.0 * (acwr - 1.0)^2) * injuryPropensity
  const injuries = [];
  const injuryRng = mulberry32(profile.seed + 999);
  const labelCoef = { b0: -3.0, b1: 0, b2: 10.0 };
  for (let d = 0; d < days; d++) {
    const acwr = acwrSeries[d];
    if (acwr === null || d < 28) {
      injuries.push(0);
      continue;
    }
    const risk = Math.min(0.95, injuryRisk(acwr, labelCoef) * profile.injuryPropensity);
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
