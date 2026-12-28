/**
 * Deterministic athlete-clustered bootstrap confidence intervals for
 * binomial proportions.
 *
 * Used to compute 95% CIs for empirical injury rates on the real-runner
 * ACWR bands that account for within-athlete correlation across overlapping
 * event-days. This is a display-layer statistic, not part of the analytics
 * engine (js/engine/ is untouched).
 *
 * Methodology matches the existing paired athlete-bootstrap used for the
 * matched AUC comparison (scripts/build-real-runners.mjs): whole athletes
 * are resampled with replacement using a fixed-seed Mulberry32 PRNG, and
 * the band injury rate is recomputed on each resample. Because event-days
 * from the same athlete are correlated (overlapping weekly windows), the
 * cluster bootstrap CI is wider than a naive row-level Wilson CI, which
 * incorrectly treats every event-day as independent.
 *
 * Reference: Efron, B. & Tibshirani, R. J. (1993). "An Introduction to the
 * Bootstrap." Chapman & Hall/CRC.
 */

/**
 * Mulberry32 seeded PRNG. Same implementation as the analytics engine and
 * scripts/build-real-runners.mjs, guaranteeing deterministic reproducibility.
 *
 * @param {number} seed - 32-bit integer seed
 * @returns {() => number} PRNG function returning floats in [0, 1)
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Compute a deterministic athlete-clustered bootstrap percentile CI for a
 * binomial proportion (e.g. injury rate within an ACWR band).
 *
 * Resamples whole athletes with replacement. On each resample, all event-day
 * rows belonging to the sampled athletes are pooled and the proportion is
 * recomputed. The 95% CI is the 2.5th and 97.5th percentiles of the
 * bootstrap distribution.
 *
 * @param {Array<{injury: number}>} rows - per-event-day rows with an `injury` field (0 or 1)
 * @param {Array<string|} athleteIds - parallel array of athlete identifiers (one per row)
 * @param {object} [opts] - optional settings
 * @param {number} [opts.iterations=2000] - number of bootstrap resamples
 * @param {number} [opts.seed=42] - fixed PRNG seed for determinism
 * @param {number} [opts.alpha=0.05] - two-tailed alpha (0.05 gives a 95% CI)
 * @returns {{point: number, low: number, high: number, iterations: number}} point estimate and CI bounds
 */
export function clusteredBootstrapCI(rows, athleteIds, opts = {}) {
  const iterations = opts.iterations ?? 2000;
  const seed = opts.seed ?? 42;
  const alpha = opts.alpha ?? 0.05;

  if (rows.length === 0 || rows.length !== athleteIds.length) {
    return { point: 0, low: 0, high: 0, iterations: 0 };
  }

  const point = rows.reduce((s, r) => s + r.injury, 0) / rows.length;

  const uniqueAthletes = [...new Set(athleteIds)];
  if (uniqueAthletes.length === 0) {
    return { point, low: point, high: point, iterations: 0 };
  }

  const byAthlete = new Map();
  for (const a of uniqueAthletes) byAthlete.set(a, []);
  for (let i = 0; i < rows.length; i++) {
    byAthlete.get(athleteIds[i]).push(i);
  }

  const rng = mulberry32(seed);
  const samples = [];
  for (let it = 0; it < iterations; it++) {
    let injuries = 0;
    let count = 0;
    for (let k = 0; k < uniqueAthletes.length; k++) {
      const a = uniqueAthletes[Math.floor(rng() * uniqueAthletes.length)];
      for (const idx of byAthlete.get(a)) {
        injuries += rows[idx].injury;
        count++;
      }
    }
    if (count > 0) samples.push(injuries / count);
  }

  if (samples.length === 0) {
    return { point, low: point, high: point, iterations: 0 };
  }

  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor((alpha / 2) * samples.length)] ?? point;
  const hi = samples[Math.min(samples.length - 1, Math.ceil((1 - alpha / 2) * samples.length) - 1)] ?? point;

  return {
    point,
    low: Math.max(0, Math.min(1, lo)),
    high: Math.max(0, Math.min(1, hi)),
    iterations: samples.length,
  };
}
