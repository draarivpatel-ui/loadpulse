#!/usr/bin/env node
/**
 * Recompute all documentation tables directly from the live engine.
 * Mirrors the exact computation paths in js/main.js so docs match code
 * to the last decimal. Usage: node scripts/recompute-docs.mjs
 */

import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import {
  trainTestSplit, fitLogisticRegression, fitMultiFeatureLogistic,
  predictRisks, predictMultiFeatureRisks, buildMultiFeatureMatrix,
  bootstrapCI, causalReferenceBrier, brierSkillScore,
  computeCalibrationCurve, loaoCrossValidate, loaoCrossValidateMultiFeature,
  acwrFeatures,
} from '../js/engine/injury-risk.js';
import { computeAblationStudy, ABLATION_FIT_OPTS, WARMUP_DAYS } from '../js/engine/ablation.js';

// Exact fit opts from js/main.js lines 66-67
const ACWR_FIT_OPTS = { learningRate: 0.5, iterations: 3000, l2: 0.001 };
const MULTI_FIT_OPTS = { learningRate: 0.1, iterations: 3000, l2: 0.01 };

const datasets = getAllDatasets();

function f4(v) { return v === null || v === undefined ? 'N/A' : v.toFixed(4); }

// ---- Pooled temporal training (matches fitPooledModel / fitPooledMultiModel in main.js) ----
function fitPooledACWR(datasets) {
  const allTrainX = [];
  const allTrainY = [];
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
    const { trainX, trainY, trainSize } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
    const start = trainSize > WARMUP_DAYS ? WARMUP_DAYS : 0;
    allTrainX.push(...trainX.slice(start));
    allTrainY.push(...trainY.slice(start));
  }
  const coef = fitLogisticRegression(allTrainX, allTrainY, ACWR_FIT_OPTS);
  return { coef, trainY: allTrainY };
}

function fitPooledMulti(datasets) {
  const allTrainX = [];
  const allTrainY = [];
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const fat = computeFatigueSeries(ds.loads);
    const mon = computeMonotonySeries(ds.loads);
    const mat = buildMultiFeatureMatrix(ewma, fat, mon);
    const { trainX, trainY, trainSize } = trainTestSplit(mat, ds.injuries, 0.6);
    const start = trainSize > WARMUP_DAYS ? WARMUP_DAYS : 0;
    allTrainX.push(...trainX.slice(start));
    allTrainY.push(...trainY.slice(start));
  }
  const weights = fitMultiFeatureLogistic(allTrainX, allTrainY, MULTI_FIT_OPTS);
  return { weights, trainY: allTrainY };
}

// ---- Per-athlete temporal evaluation (matches evaluateHeldOut / evaluateMultiHeldOut in main.js) ----
function evalTemporalACWR(ds, coef, pooledTrainY) {
  const ewma = ewmaACWR(ds.loads);
  const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
  const { testX, testY } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
  const predicted = predictRisks(testX, coef);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(pooledTrainY, testY);
  const calCurve = computeCalibrationCurve(predicted, testY, 10);
  const bss = ci.nEvents === 0 ? null : brierSkillScore(ci.brier.point, baselineBrier);
  return {
    name: ds.name,
    auc: ci.auc.point, aucLow: ci.auc.low, aucHigh: ci.auc.high,
    brier: ci.brier.point, brierLow: ci.brier.low, brierHigh: ci.brier.high,
    bss, ece: calCurve.ece, baselineBrier,
    nEvents: ci.nEvents, nSamples: ci.nSamples,
  };
}

function evalTemporalMulti(ds, weights, pooledTrainY) {
  const ewma = ewmaACWR(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  const mat = buildMultiFeatureMatrix(ewma, fat, mon);
  const { testX, testY } = trainTestSplit(mat, ds.injuries, 0.6);
  const predicted = predictMultiFeatureRisks(testX, weights);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(pooledTrainY, testY);
  const calCurve = computeCalibrationCurve(predicted, testY, 10);
  const bss = ci.nEvents === 0 ? null : brierSkillScore(ci.brier.point, baselineBrier);
  return {
    name: ds.name,
    auc: ci.auc.point, aucLow: ci.auc.low, aucHigh: ci.auc.high,
    brier: ci.brier.point, brierLow: ci.brier.low, brierHigh: ci.brier.high,
    bss, ece: calCurve.ece, baselineBrier,
    nEvents: ci.nEvents, nSamples: ci.nSamples,
  };
}

// ===== RUN ALL COMPUTATIONS =====

const pooledACWR = fitPooledACWR(datasets);
const pooledMulti = fitPooledMulti(datasets);

console.log('===== TEMPORAL HELD-OUT: ACWR-Only Baseline =====');
const temporalACWR = datasets.map((ds) => evalTemporalACWR(ds, pooledACWR.coef, pooledACWR.trainY));
for (const r of temporalACWR) {
  console.log(`${r.name} | AUC ${f4(r.auc)} (${f4(r.aucLow)} to ${f4(r.aucHigh)}) | Brier ${f4(r.brier)} (${f4(r.brierLow)} to ${f4(r.brierHigh)}) | BSS ${f4(r.bss)} | ECE ${f4(r.ece)} | RefBrier ${f4(r.baselineBrier)} | Events ${r.nEvents}/${r.nSamples}`);
}
const tAcwrAucs = temporalACWR.map((r) => r.auc).filter((v) => v !== null);
console.log(`AUC range: ${f4(Math.min(...tAcwrAucs))} to ${f4(Math.max(...tAcwrAucs))}`);

console.log('\n===== TEMPORAL HELD-OUT: Multi-Feature =====');
const temporalMulti = datasets.map((ds) => evalTemporalMulti(ds, pooledMulti.weights, pooledMulti.trainY));
for (const r of temporalMulti) {
  console.log(`${r.name} | AUC ${f4(r.auc)} (${f4(r.aucLow)} to ${f4(r.aucHigh)}) | Brier ${f4(r.brier)} (${f4(r.brierLow)} to ${f4(r.brierHigh)}) | BSS ${f4(r.bss)} | ECE ${f4(r.ece)} | RefBrier ${f4(r.baselineBrier)} | Events ${r.nEvents}/${r.nSamples}`);
}
const tMultiAucs = temporalMulti.map((r) => r.auc).filter((v) => v !== null);
console.log(`AUC range: ${f4(Math.min(...tMultiAucs))} to ${f4(Math.max(...tMultiAucs))}`);

console.log('\n===== LOAO-CV: ACWR-Only Baseline =====');
const loaoACWRData = datasets.map((ds) => {
  const ewma = ewmaACWR(ds.loads);
  return { name: ds.name, acwrValues: ewma.map((v) => (v === null ? 1.0 : v)), labels: ds.injuries };
});
const loaoACWR = loaoCrossValidate(loaoACWRData, {
  fitOpts: ACWR_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS,
});
for (const r of loaoACWR) {
  console.log(`${r.name} | AUC ${f4(r.auc)} (${f4(r.aucCI.low)} to ${f4(r.aucCI.high)}) | Brier ${f4(r.brier)} (${f4(r.brierCI.low)} to ${f4(r.brierCI.high)}) | BSS ${f4(r.bss)} | ECE ${f4(r.ece)} | RefBrier ${f4(r.baselineBrier)} | Events ${r.nEvents}/${r.nSamples}`);
}
const lAcwrAucs = loaoACWR.map((r) => r.auc).filter((v) => v !== null);
console.log(`AUC range: ${f4(Math.min(...lAcwrAucs))} to ${f4(Math.max(...lAcwrAucs))}`);

console.log('\n===== LOAO-CV: Multi-Feature =====');
const loaoMultiData = datasets.map((ds) => {
  const ewma = ewmaACWR(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  return { name: ds.name, featureMatrix: buildMultiFeatureMatrix(ewma, fat, mon), labels: ds.injuries };
});
const loaoMulti = loaoCrossValidateMultiFeature(loaoMultiData, {
  fitOpts: MULTI_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS,
});
for (const r of loaoMulti) {
  console.log(`${r.name} | AUC ${f4(r.auc)} (${f4(r.aucCI.low)} to ${f4(r.aucCI.high)}) | Brier ${f4(r.brier)} (${f4(r.brierCI.low)} to ${f4(r.brierCI.high)}) | BSS ${f4(r.bss)} | ECE ${f4(r.ece)} | RefBrier ${f4(r.baselineBrier)} | Events ${r.nEvents}/${r.nSamples}`);
}
const lMultiAucs = loaoMulti.map((r) => r.auc).filter((v) => v !== null);
console.log(`AUC range: ${f4(Math.min(...lMultiAucs))} to ${f4(Math.max(...lMultiAucs))}`);

console.log('\n===== FEATURE ABLATION STUDY (4 variants) =====');
const ablation = computeAblationStudy(datasets);
console.log('Variant | Temporal AUC | Temporal Brier | LOAO AUC | LOAO Brier');
for (let i = 0; i < ablation.temporal.length; i++) {
  const t = ablation.temporal[i];
  const l = ablation.loao[i];
  console.log(`${t.label} | ${f4(t.meanAuc)} | ${f4(t.meanBrier)} | ${f4(l.meanAuc)} | ${f4(l.meanBrier)}`);
}

console.log('\n===== ABLATION PER-ATHLETE DETAIL =====');
for (const t of ablation.temporal) {
  console.log(`\n--- Temporal, ${t.label} ---`);
  for (const a of t.perAthlete) {
    console.log(`  ${a.name}: AUC ${f4(a.auc)}, Brier ${f4(a.brier)}, RefBrier ${f4(a.baselineBrier)}, Events ${a.nEvents}/${a.nSamples}`);
  }
}
for (const l of ablation.loao) {
  console.log(`\n--- LOAO, ${l.label} ---`);
  for (const a of l.perAthlete) {
    console.log(`  ${a.name}: AUC ${f4(a.auc)}, Brier ${f4(a.brier)}, RefBrier ${f4(a.baselineBrier)}, Events ${a.nEvents}/${a.nSamples}`);
  }
}

// Output JSON for doc generation
console.log('\n===== JSON OUTPUT =====');
const json = {
  temporalACWR, temporalMulti, loaoACWR, loaoMulti,
  ablation: {
    temporal: ablation.temporal.map((t) => ({ variant: t.variant, label: t.label, meanAuc: t.meanAuc, meanBrier: t.meanBrier })),
    loao: ablation.loao.map((l) => ({ variant: l.variant, label: l.label, meanAuc: l.meanAuc, meanBrier: l.meanBrier })),
  },
};
console.log(JSON.stringify(json, null, 2));
