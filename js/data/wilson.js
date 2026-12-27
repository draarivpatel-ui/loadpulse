/**
 * Wilson score interval for binomial proportions.
 *
 * Used to compute 95% confidence intervals for empirical injury rates
 * on the real-runner ACWR bands. This is a display-layer statistic,
 * not part of the analytics engine (js/engine/ is untouched).
 *
 * Reference: Wilson, E. B. (1927). "Probable inference, the law of
 * succession, and statistical inference." JASA, 22(158), 209-212.
 */

/** z-score for 95% confidence (two-tailed). */
export const Z_95 = 1.959963984540054;

/**
 * Compute the Wilson score interval for a binomial proportion.
 *
 * @param {number} injuries - number of positive events (e.g. injuries)
 * @param {number} rows - total number of trials (e.g. athlete-week rows)
 * @param {number} [z=Z_95] - z-score for the desired confidence level
 * @returns {{point: number, low: number, high: number}} point estimate and CI bounds
 */
export function wilsonCI(injuries, rows, z = Z_95) {
  if (rows <= 0) return { point: 0, low: 0, high: 0 };
  const p = injuries / rows;
  // Edge case: zero events -> lower bound is exactly 0
  if (injuries === 0) {
    const z2 = z * z;
    const denom = 1 + z2 / rows;
    const high = (z2 / (2 * rows) + z * Math.sqrt(z2 / (4 * rows * rows))) / denom;
    return { point: 0, low: 0, high: Math.min(1, high) };
  }
  // Edge case: all events -> upper bound is exactly 1
  if (injuries === rows) {
    const z2 = z * z;
    const denom = 1 + z2 / rows;
    const low = (1 + z2 / (2 * rows) - z * Math.sqrt(z2 / (4 * rows * rows))) / denom;
    return { point: 1, low: Math.max(0, low), high: 1 };
  }
  const z2 = z * z;
  const denom = 1 + z2 / rows;
  const center = (p + z2 / (2 * rows)) / denom;
  const margin = (z / denom) * Math.sqrt((p * (1 - p)) / rows + z2 / (4 * rows * rows));
  return {
    point: p,
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
  };
}
