/**
 * EWMA and Rolling ACWR (Acute:Chronic Workload Ratio) Engine
 * Implements Williams et al. 2017 exponentially weighted moving average
 * and coupled/uncoupled rolling average ACWR formulations.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

/** EWMA decay constant for acute (7-day) window: 2/(N+1) */
export const LAMBDA_ACUTE = 2 / (7 + 1); // 0.25

/** EWMA decay constant for chronic (28-day) window: 2/(N+1) */
export const LAMBDA_CHRONIC = 2 / (28 + 1); // ~0.0689655

/**
 * Sanitize a load value: non-finite inputs (NaN, Infinity, -Infinity) are
 * invalid physical quantities and are treated as 0 (rest day). This prevents
 * NaN/Infinity from poisoning downstream EWMA and ACWR computations when
 * these helpers are called directly rather than through the validating CSV
 * parser. Finite values pass through unchanged, so all SRT-referenced
 * numbers remain bit-exact.
 *
 * @param {*} v
 * @returns {number} finite load value, 0 for non-finite input
 */
function sanitizeLoad(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * Compute EWMA series from a load array.
 * EWMA(t) = lambda * load(t) + (1 - lambda) * EWMA(t-1)
 * Seed: EWMA(0) = load(0)
 *
 * P2-3 (v36): non-finite loads are sanitized to 0 before computation so
 * NaN/Infinity never propagate through the recurrence.
 *
 * @param {number[]} loads - Daily load values
 * @param {number} lambda - Decay constant (0 < lambda <= 1)
 * @returns {number[]} EWMA values, same length as input
 */
export function ewma(loads, lambda) {
  if (!Array.isArray(loads) || loads.length === 0) return [];
  if (lambda <= 0 || lambda > 1) throw new Error('lambda must be in (0, 1]');
  const out = new Array(loads.length);
  out[0] = sanitizeLoad(loads[0]);
  for (let i = 1; i < loads.length; i++) {
    out[i] = lambda * sanitizeLoad(loads[i]) + (1 - lambda) * out[i - 1];
  }
  return out;
}

/**
 * Compute EWMA-based ACWR series.
 * ACWR_EWMA(t) = EWMA_acute(t) / EWMA_chronic(t)
 *
 * P2-3 (v36): non-finite division results (e.g. from non-finite inputs that
 * reached the division) are returned as null instead of NaN/Infinity.
 *
 * @param {number[]} loads - Daily load values
 * @returns {number[]} ACWR values (null where chronic is 0 or result is non-finite)
 */
export function ewmaACWR(loads) {
  const acute = ewma(loads, LAMBDA_ACUTE);
  const chronic = ewma(loads, LAMBDA_CHRONIC);
  return acute.map((a, i) => {
    if (chronic[i] === 0) return null;
    const ratio = a / chronic[i];
    return Number.isFinite(ratio) ? ratio : null;
  });
}

/**
 * Rolling average helper.
 * P2-3 (v36): non-finite values in the window are sanitized to 0 so a single
 * NaN/Infinity cell cannot poison the entire window average.
 * @param {number[]} arr
 * @param {number} start - inclusive
 * @param {number} end - exclusive
 * @returns {number} mean of arr[start..end-1], or 0 if empty
 */
function rollingAvg(arr, start, end) {
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += sanitizeLoad(arr[i]);
  return sum / (e - s);
}

/**
 * Coupled rolling ACWR (7:28).
 * Acute = avg(last 7 days including today)
 * Chronic = avg(last 28 days including today) -- INCLUDES the acute window.
 * This mathematical coupling biases the ratio toward 1.0.
 *
 * At index i:
 *   acute = mean(loads[i-6..i])
 *   chronic = mean(loads[i-27..i])
 *
 * @param {number[]} loads
 * @returns {number[]} ACWR values (null when insufficient data or chronic=0)
 */
export function coupledACWR(loads) {
  const n = loads.length;
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i < 27) continue; // need full 28-day window
    const acute = rollingAvg(loads, i - 6, i + 1);
    const chronic = rollingAvg(loads, i - 27, i + 1);
    if (chronic === 0) continue;
    const ratio = acute / chronic;
    out[i] = Number.isFinite(ratio) ? ratio : null;
  }
  return out;
}

/**
 * Uncoupled rolling ACWR (7:28).
 * Acute = avg(last 7 days including today): loads[i-6..i]
 * Chronic = avg(28 days BEFORE the acute window): loads[i-34..i-7]
 * The windows do NOT overlap, removing mathematical coupling.
 *
 * @param {number[]} loads
 * @returns {number[]} ACWR values (null when insufficient data or chronic=0)
 */
export function uncoupledACWR(loads) {
  const n = loads.length;
  const out = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (i < 34) continue; // need 7 acute + 28 prior chronic days
    const acute = rollingAvg(loads, i - 6, i + 1);
    const chronic = rollingAvg(loads, i - 34, i - 6); // days i-34..i-7
    if (chronic === 0) continue;
    const ratio = acute / chronic;
    out[i] = Number.isFinite(ratio) ? ratio : null;
  }
  return out;
}

/**
 * Shared ACWR band classifier. Single source of truth for band boundaries,
 * used by acwrZone(), the composer cohort lookup, and the benchmark build
 * script. Exact closed-open boundaries (P1-5):
 *   r < 0.8        -> 0 (low / undertrained)
 *   0.8 <= r <= 1.3 -> 1 (sweet / planning band)
 *   1.3 < r <= 1.5  -> 2 (caution)
 *   r > 1.5         -> 3 (danger)
 * Returns -1 for non-finite input.
 * @param {number} r
 * @returns {number} band index 0-3, or -1
 */
export function acwrBandIndex(r) {
  if (typeof r !== 'number' || !Number.isFinite(r)) return -1;
  if (r < 0.8) return 0;
  if (r <= 1.3) return 1;
  if (r <= 1.5) return 2;
  return 3;
}

/**
 * Classify an ACWR value into a risk zone.
 * @param {number|null} acwr
 * @returns {'low'|'sweet'|'caution'|'danger'|'unknown'}
 */
export function acwrZone(acwr) {
  if (acwr === null || acwr === undefined || Number.isNaN(acwr)) return 'unknown';
  const idx = acwrBandIndex(acwr);
  if (idx < 0) return 'unknown';
  return ['low', 'sweet', 'caution', 'danger'][idx];
}

/**
 * Compute the coupling bias at each index: coupled - uncoupled.
 * When the bias is NEGATIVE, the coupled ratio is lower than the uncoupled
 * ratio, meaning the coupled formulation UNDERSTATES a workload spike
 * (the acute window inflates its own chronic denominator, pulling the
 * ratio toward 1.0). When the bias is positive, the coupled ratio
 * overstates the relative load.
 * @param {number[]} loads
 * @returns {number[]} bias values (null when either is null)
 */
export function couplingBias(loads) {
  const coupled = coupledACWR(loads);
  const uncoupled = uncoupledACWR(loads);
  return coupled.map((c, i) => {
    const u = uncoupled[i];
    if (c === null || u === null) return null;
    const bias = c - u;
    return Number.isFinite(bias) ? bias : null;
  });
}
