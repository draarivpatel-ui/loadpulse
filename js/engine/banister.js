/**
 * Banister Impulse-Response (Fitness-Fatigue) Performance Model
 *
 * Fitness(t) = Fitness(t-1) * exp(-1/tau1) + k1 * load(t)   [tau1 = 42 days]
 * Fatigue(t) = Fatigue(t-1) * exp(-1/tau2) + k2 * load(t)   [tau2 = 7 days]
 * Readiness(t) = base + Fitness(t) - Fatigue(t)
 *
 * Pure deterministic JS. Zero external dependencies.
 */

export const TAU_FITNESS = 42;
export const TAU_FATIGUE = 7;
export const DEFAULT_K1 = 1.0;
export const DEFAULT_K2 = 2.0;
export const DEFAULT_BASE = 50;

/**
 * Compute the Banister fitness-fatigue series.
 *
 * @param {number[]} loads - Daily training load values
 * @param {object} [opts]
 * @param {number} [opts.tau1=42] - Fitness time constant (days)
 * @param {number} [opts.tau2=7] - Fatigue time constant (days)
 * @param {number} [opts.k1=1] - Fitness gain factor
 * @param {number} [opts.k2=2] - Fatigue gain factor
 * @param {number} [opts.base=50] - Baseline performance/readiness
 * @returns {{fitness: number[], fatigue: number[], readiness: number[]}}
 */
export function banister(loads, opts = {}) {
  const {
    tau1 = TAU_FITNESS,
    tau2 = TAU_FATIGUE,
    k1 = DEFAULT_K1,
    k2 = DEFAULT_K2,
    base = DEFAULT_BASE,
  } = opts;

  if (!Array.isArray(loads) || loads.length === 0) {
    return { fitness: [], fatigue: [], readiness: [] };
  }

  const decayF = Math.exp(-1 / tau1);
  const decayG = Math.exp(-1 / tau2);

  const fitness = new Array(loads.length);
  const fatigue = new Array(loads.length);
  const readiness = new Array(loads.length);

  fitness[0] = k1 * loads[0];
  fatigue[0] = k2 * loads[0];
  readiness[0] = base + fitness[0] - fatigue[0];

  for (let i = 1; i < loads.length; i++) {
    fitness[i] = fitness[i - 1] * decayF + k1 * loads[i];
    fatigue[i] = fatigue[i - 1] * decayG + k2 * loads[i];
    readiness[i] = base + fitness[i] - fatigue[i];
  }

  return { fitness, fatigue, readiness };
}

/**
 * Compute the impulse response of the Banister model to a single
 * unit training impulse at t=0. Useful for verifying tau values.
 *
 * @param {number} days - Number of days to simulate
 * @param {object} [opts] - Same options as banister()
 * @returns {{fitness: number[], fatigue: number[], readiness: number[]}}
 */
export function impulseResponse(days, opts = {}) {
  const loads = new Array(days).fill(0);
  loads[0] = 1;
  return banister(loads, opts);
}

/**
 * Normalize a readiness series to 0-100 scale using min-max normalization.
 * @param {number[]} readiness
 * @returns {number[]}
 */
export function normalizeReadiness(readiness) {
  if (!readiness.length) return [];
  const min = Math.min(...readiness);
  const max = Math.max(...readiness);
  if (max === min) return readiness.map(() => 50);
  return readiness.map((r) => ((r - min) / (max - min)) * 100);
}
