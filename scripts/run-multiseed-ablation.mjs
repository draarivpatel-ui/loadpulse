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
 */
function runOneSeed(seed) {
  const roster = generateRoster(seed);
  const result = computeAblationStudy(roster);
  const out = {};
  for (const t of result.temporal) {
    out[`v${t.variant}_temporal`] = t.meanAuc;
  }
  for (const l of result.loao) {
    out[`v${l.variant}_loao`] = l.meanAuc;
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

// Compute stability statistics per variant
const variants = ABLATION_VARIANTS.map((v) => v.id);
const stats = {};

for (const vid of variants) {
  const temporalAucs = allResults.map((r) => r[`v${vid}_temporal`]);
  const loaoAucs = allResults.map((r) => r[`v${vid}_loao`]);

  const meanTemporal = temporalAucs.reduce((a, b) => a + b, 0) / temporalAucs.length;
  const meanLoao = loaoAucs.reduce((a, b) => a + b, 0) / loaoAucs.length;

  const sdTemporal = Math.sqrt(
    temporalAucs.reduce((s, v) => s + (v - meanTemporal) ** 2, 0) / temporalAucs.length
  );
  const sdLoao = Math.sqrt(
    loaoAucs.reduce((s, v) => s + (v - meanLoao) ** 2, 0) / loaoAucs.length
  );

  // % of seeds where this variant beats variant 1 (ACWR-only baseline)
  const v1Temporal = allResults.map((r) => r['v1_temporal']);
  const v1Loao = allResults.map((r) => r['v1_loao']);

  let temporalWins = 0;
  let loaoWins = 0;
  for (let i = 0; i < allResults.length; i++) {
    if (temporalAucs[i] > v1Temporal[i]) temporalWins++;
    if (loaoAucs[i] > v1Loao[i]) loaoWins++;
  }

  // Mean delta AUC vs variant 1
  const deltaTemporal = temporalAucs.map((v, i) => v - v1Temporal[i]);
  const deltaLoao = loaoAucs.map((v, i) => v - v1Loao[i]);
  const meanDeltaTemporal = deltaTemporal.reduce((a, b) => a + b, 0) / deltaTemporal.length;
  const meanDeltaLoao = deltaLoao.reduce((a, b) => a + b, 0) / deltaLoao.length;
  const sdDeltaTemporal = Math.sqrt(
    deltaTemporal.reduce((s, v) => s + (v - meanDeltaTemporal) ** 2, 0) / deltaTemporal.length
  );
  const sdDeltaLoao = Math.sqrt(
    deltaLoao.reduce((s, v) => s + (v - meanDeltaLoao) ** 2, 0) / deltaLoao.length
  );

  stats[`variant${vid}`] = {
    label: ABLATION_VARIANTS.find((v) => v.id === vid).label,
    features: ABLATION_VARIANTS.find((v) => v.id === vid).features,
    temporal: {
      meanAuc: Math.round(meanTemporal * 10000) / 10000,
      sdAuc: Math.round(sdTemporal * 10000) / 10000,
      meanDeltaAuc: Math.round(meanDeltaTemporal * 10000) / 10000,
      sdDeltaAuc: Math.round(sdDeltaTemporal * 10000) / 10000,
      pctSeedsImproved: Math.round((temporalWins / allResults.length) * 1000) / 10,
    },
    loao: {
      meanAuc: Math.round(meanLoao * 10000) / 10000,
      sdAuc: Math.round(sdLoao * 10000) / 10000,
      meanDeltaAuc: Math.round(meanDeltaLoao * 10000) / 10000,
      sdDeltaAuc: Math.round(sdDeltaLoao * 10000) / 10000,
      pctSeedsImproved: Math.round((loaoWins / allResults.length) * 1000) / 10,
    },
  };
}

const summary = {
  numSeeds: NUM_SEEDS,
  fitOpts: ABLATION_FIT_OPTS,
  warmupDays: WARMUP_DAYS,
  rosterSize: SPORT_PROFILES.length,
  seasonDays: 112,
  description: 'Multi-seed stability of 4-variant feature ablation across repeated simulated seasons. All variants use identical fit options.',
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
