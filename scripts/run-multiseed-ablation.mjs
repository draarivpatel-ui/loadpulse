#!/usr/bin/env node
/**
 * Multi-Seed Ablation Stability Study
 *
 * Runs the 4-variant feature ablation across N deterministic synthetic
 * seasons (seeds 1..N) to measure how often each feature helps out-of-sample.
 * All variants use IDENTICAL fit options (ABLATION_FIT_OPTS) so no variant
 * is confounded. Writes a compact JS module to js/data/multiseed-ablation.js.
 *
 * Usage: node scripts/run-multiseed-ablation.mjs [numSeeds]
 * Default: 50 seeds. Use 100 for the full study.
 *
 * Zero external dependencies. Pure Node.
 */

import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// Import engine modules
const datasetsPath = join(ROOT, 'js', 'engine', 'datasets.js');
const ablationPath = join(ROOT, 'js', 'engine', 'ablation.js');
const ewmaPath = join(ROOT, 'js', 'engine', 'ewma.js');

const { generateSeason, SPORT_PROFILES, computeFatigueSeries, computeMonotonySeries } =
  await import(datasetsPath);
const { computeAblationStudy, ABLATION_VARIANTS, ABLATION_FIT_OPTS, WARMUP_DAYS } =
  await import(ablationPath);
const { ewmaACWR } = await import(ewmaPath);
const { trainTestSplit } = await import(join(ROOT, 'js', 'engine', 'injury-risk.js'));

const NUM_SEEDS = parseInt(process.argv[2] || '50', 10);

/**
 * Generate a synthetic roster of 4 athletes for a given seed.
 * Each athlete uses a different sport profile but the seed determines
 * the PRNG stream, so different seeds produce different seasons.
 */
function generateRoster(seed) {
  return SPORT_PROFILES.map((profile, i) =>
    generateSeason({ ...profile, seed: seed * 1000 + i }, 112)
  );
}

/**
 * Run the ablation study on one roster and extract per-variant mean AUCs.
 * P0-2: meanAuc can be null when no athlete-fold is AUC-eligible for a
 * variant (shared mask across variants). Null means are filtered out at
 * the aggregation step, never added as 0.
 */
function runOneSeed(seed) {
  const roster = generateRoster(seed);
  const result = computeAblationStudy(roster);
  const out = {};
  for (const t of result.temporal) {
    out[`v${t.variant}_temporal`] = t.meanAuc;
    out[`v${t.variant}_temporal_nEligible`] = t.nEligible;
    out[`v${t.variant}_temporal_nTotal`] = t.nTotal;
  }
  for (const l of result.loao) {
    out[`v${l.variant}_loao`] = l.meanAuc;
    out[`v${l.variant}_loao_nEligible`] = l.nEligible;
    out[`v${l.variant}_loao_nTotal`] = l.nTotal;
  }
  return out;
}

console.log(`Running multi-seed ablation with ${NUM_SEEDS} seeds...`);
console.log(`Fit opts (identical across all variants): ${JSON.stringify(ABLATION_FIT_OPTS)}`);

const allResults = [];
for (let seed = 1; seed <= NUM_SEEDS; seed++) {
  const r = runOneSeed(seed);
  allResults.push(r);
  if (seed % 10 === 0) console.log(`  Completed seed ${seed}/${NUM_SEEDS}`);
}

// Compute stability statistics per variant.
// P0-2: filter null (undefined single-class) AUC means out of every
// aggregate. Each seed with a finite mean gets equal weight. Eligible
// denominators are reported alongside every statistic.
const variants = ABLATION_VARIANTS.map((v) => v.id);
const stats = {};

/** Mean, SD and count over finite values only; null when none are finite. */
function finiteStats(values) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finite.length === 0) return { mean: null, sd: null, n: 0 };
  const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
  const sd = Math.sqrt(finite.reduce((s, v) => s + (v - mean) ** 2, 0) / finite.length);
  return { mean, sd, n: finite.length };
}

for (const vid of variants) {
  const temporalAucs = allResults.map((r) => r[`v${vid}_temporal`]);
  const loaoAucs = allResults.map((r) => r[`v${vid}_loao`]);

  const tStats = finiteStats(temporalAucs);
  const lStats = finiteStats(loaoAucs);

  // Eligible athlete-fold denominators (summed across seeds with finite means)
  const temporalNEligible = allResults.reduce((s, r) => s + (r[`v${vid}_temporal_nEligible`] ?? 0), 0);
  const temporalNTotal = allResults.reduce((s, r) => s + (r[`v${vid}_temporal_nTotal`] ?? 0), 0);
  const loaoNEligible = allResults.reduce((s, r) => s + (r[`v${vid}_loao_nEligible`] ?? 0), 0);
  const loaoNTotal = allResults.reduce((s, r) => s + (r[`v${vid}_loao_nTotal`] ?? 0), 0);

  // % of seeds where this variant beats variant 1 (ACWR-only baseline).
  // P0-2: only compare seeds where BOTH variants have finite means.
  const v1Temporal = allResults.map((r) => r['v1_temporal']);
  const v1Loao = allResults.map((r) => r['v1_loao']);

  let temporalWins = 0;
  let temporalComparable = 0;
  let loaoWins = 0;
  let loaoComparable = 0;
  for (let i = 0; i < allResults.length; i++) {
    const tA = temporalAucs[i];
    const tB = v1Temporal[i];
    if (Number.isFinite(tA) && Number.isFinite(tB)) {
      temporalComparable++;
      if (tA > tB) temporalWins++;
    }
    const lA = loaoAucs[i];
    const lB = v1Loao[i];
    if (Number.isFinite(lA) && Number.isFinite(lB)) {
      loaoComparable++;
      if (lA > lB) loaoWins++;
    }
  }

  // Mean delta AUC vs variant 1, over seeds where both are finite.
  const deltaTemporal = allResults
    .map((r, i) => (Number.isFinite(temporalAucs[i]) && Number.isFinite(v1Temporal[i]) ? temporalAucs[i] - v1Temporal[i] : null))
    .filter((v) => v !== null);
  const deltaLoao = allResults
    .map((r, i) => (Number.isFinite(loaoAucs[i]) && Number.isFinite(v1Loao[i]) ? loaoAucs[i] - v1Loao[i] : null))
    .filter((v) => v !== null);
  const dTStats = finiteStats(deltaTemporal);
  const dLStats = finiteStats(deltaLoao);

  const round4 = (v) => (v === null ? null : Math.round(v * 10000) / 10000);

  stats[`variant${vid}`] = {
    label: ABLATION_VARIANTS.find((v) => v.id === vid).label,
    features: ABLATION_VARIANTS.find((v) => v.id === vid).features,
    temporal: {
      meanAuc: round4(tStats.mean),
      sdAuc: round4(tStats.sd),
      nSeedsEligible: tStats.n,
      nSeedsTotal: NUM_SEEDS,
      nAthleteFoldsEligible: temporalNEligible,
      nAthleteFoldsTotal: temporalNTotal,
      meanDeltaAuc: round4(dTStats.mean),
      sdDeltaAuc: round4(dTStats.sd),
      pctSeedsImproved: temporalComparable > 0 ? Math.round((temporalWins / temporalComparable) * 1000) / 10 : null,
      nSeedsComparable: temporalComparable,
    },
    loao: {
      meanAuc: round4(lStats.mean),
      sdAuc: round4(lStats.sd),
      nSeedsEligible: lStats.n,
      nSeedsTotal: NUM_SEEDS,
      nAthleteFoldsEligible: loaoNEligible,
      nAthleteFoldsTotal: loaoNTotal,
      meanDeltaAuc: round4(dLStats.mean),
      sdDeltaAuc: round4(dLStats.sd),
      pctSeedsImproved: loaoComparable > 0 ? Math.round((loaoWins / loaoComparable) * 1000) / 10 : null,
      nSeedsComparable: loaoComparable,
    },
  };
}

const summary = {
  numSeeds: NUM_SEEDS,
  fitOpts: ABLATION_FIT_OPTS,
  warmupDays: WARMUP_DAYS,
  rosterSize: SPORT_PROFILES.length,
  seasonDays: 112,
  description: 'Multi-seed stability of 4-variant feature ablation across repeated simulated seasons. All variants use identical fit options. P0-2: undefined single-class AUCs are filtered with a shared eligibility mask across variants (never added as 0); eligible denominators are reported per variant.',
  variants: stats,
};

console.log('\nResults:');
console.log(JSON.stringify(summary, null, 2));

// Write module
const dataDir = join(ROOT, 'js', 'data');
if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

const moduleContent = `/**
 * Multi-Seed Ablation Stability Summary
 *
 * Precomputed by scripts/run-multiseed-ablation.mjs across ${NUM_SEEDS}
 * deterministic synthetic seasons (seeds 1..${NUM_SEEDS}).
 * All 4 variants use IDENTICAL fit options so no variant is confounded.
 *
 * Zero runtime network calls. This module is generated, do not edit by hand.
 * Reproduce with: node scripts/run-multiseed-ablation.mjs ${NUM_SEEDS}
 */

export const MULTISEED_ABLATION = ${JSON.stringify(summary, null, 2)};
`;

const outPath = join(dataDir, 'multiseed-ablation.js');
writeFileSync(outPath, moduleContent);
console.log(`\nWrote ${outPath}`);
