import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import {
  trainTestSplit, fitLogisticRegression, fitMultiFeatureLogistic,
  predictRisks, predictMultiFeatureRisks, buildMultiFeatureMatrix,
  bootstrapCI, causalReferenceBrier, brierSkillScore,
  computeCalibrationCurve, loaoCrossValidate, loaoCrossValidateMultiFeature,
} from '../js/engine/injury-risk.js';
import { computeAblationStudy, WARMUP_DAYS } from '../js/engine/ablation.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const DEVPOST = readFileSync(join(ROOT, 'DEVPOST_SUBMISSION_PACK.md'), 'utf8');

// Exact fit opts from js/main.js
const ACWR_FIT_OPTS = { learningRate: 0.5, iterations: 3000, l2: 0.001 };
const MULTI_FIT_OPTS = { learningRate: 0.1, iterations: 3000, l2: 0.01 };

const datasets = getAllDatasets();

// ---- Recompute live engine values (mirrors js/main.js computation paths) ----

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

function evalTemporalACWR(ds, coef, pooledTrainY) {
  const ewma = ewmaACWR(ds.loads);
  const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
  const { testX, testY } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
  const predicted = predictRisks(testX, coef);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(pooledTrainY, testY);
  const calCurve = computeCalibrationCurve(predicted, testY, 10);
  const bss = ci.nEvents === 0 ? null : brierSkillScore(ci.brier.point, baselineBrier);
  return { name: ds.name, auc: ci.auc.point, brier: ci.brier.point, bss, ece: calCurve.ece, baselineBrier, nEvents: ci.nEvents, nSamples: ci.nSamples };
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
  return { name: ds.name, auc: ci.auc.point, brier: ci.brier.point, bss, ece: calCurve.ece, baselineBrier, nEvents: ci.nEvents, nSamples: ci.nSamples };
}

// Compute all live values once
const pooledACWR = fitPooledACWR(datasets);
const pooledMulti = fitPooledMulti(datasets);
const liveTemporalACWR = datasets.map((ds) => evalTemporalACWR(ds, pooledACWR.coef, pooledACWR.trainY));
const liveTemporalMulti = datasets.map((ds) => evalTemporalMulti(ds, pooledMulti.weights, pooledMulti.trainY));

const loaoACWRData = datasets.map((ds) => {
  const ewma = ewmaACWR(ds.loads);
  return { name: ds.name, acwrValues: ewma.map((v) => (v === null ? 1.0 : v)), labels: ds.injuries };
});
const liveLoaoACWR = loaoCrossValidate(loaoACWRData, { fitOpts: ACWR_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS });

const loaoMultiData = datasets.map((ds) => {
  const ewma = ewmaACWR(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  return { name: ds.name, featureMatrix: buildMultiFeatureMatrix(ewma, fat, mon), labels: ds.injuries };
});
const liveLoaoMulti = loaoCrossValidateMultiFeature(loaoMultiData, { fitOpts: MULTI_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS });

const liveAblation = computeAblationStudy(datasets);

function f4(v) {
  if (v === null || v === undefined) return 'N/A';
  return v.toFixed(4);
}

// Extract a 4-decimal number that appears in a doc near a given athlete name and label
function docHasNumber(doc, athleteName, value) {
  const formatted = f4(value);
  // Look for the athlete row containing this value
  const lines = doc.split('\n');
  for (const line of lines) {
    if (line.includes(athleteName) && line.includes(formatted)) return true;
  }
  return false;
}

describe('doc-parity: README.md matches live engine output', () => {
  test('temporal ACWR-only per-athlete AUC values match', () => {
    for (const r of liveTemporalACWR) {
      assert.ok(docHasNumber(README, r.name, r.auc), `README missing temporal ACWR AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('temporal multi-feature per-athlete AUC values match', () => {
    for (const r of liveTemporalMulti) {
      assert.ok(docHasNumber(README, r.name, r.auc), `README missing temporal multi AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('LOAO ACWR-only per-athlete AUC values match', () => {
    for (const r of liveLoaoACWR) {
      assert.ok(docHasNumber(README, r.name, r.auc), `README missing LOAO ACWR AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('LOAO multi-feature per-athlete AUC values match', () => {
    for (const r of liveLoaoMulti) {
      assert.ok(docHasNumber(README, r.name, r.auc), `README missing LOAO multi AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('ablation table mean AUC values match', () => {
    for (const t of liveAblation.temporal) {
      assert.ok(README.includes(f4(t.meanAuc)), `README missing ablation temporal mean AUC ${f4(t.meanAuc)} for ${t.label}`);
    }
    for (const l of liveAblation.loao) {
      assert.ok(README.includes(f4(l.meanAuc)), `README missing ablation LOAO mean AUC ${f4(l.meanAuc)} for ${l.label}`);
    }
  });

  test('ablation table mean Brier values match', () => {
    for (const t of liveAblation.temporal) {
      assert.ok(README.includes(f4(t.meanBrier)), `README missing ablation temporal mean Brier ${f4(t.meanBrier)} for ${t.label}`);
    }
    for (const l of liveAblation.loao) {
      assert.ok(README.includes(f4(l.meanBrier)), `README missing ablation LOAO mean Brier ${f4(l.meanBrier)} for ${l.label}`);
    }
  });

  test('no stale fabricated numbers remain (old wrong values)', () => {
    // Old fabricated point estimates that do NOT appear anywhere in the recomputed data
    const staleValues = ['0.6352', '0.4044', '0.4657', '0.4421', '0.5446', '0.5282', '0.5742', '0.5757', '0.4101', '0.6694', '0.6816', '0.1870', '0.1915', '0.1931', '0.1950', '0.1588', '0.1648', '0.1651', '0.1650'];
    for (const sv of staleValues) {
      assert.ok(!README.includes(sv), `README still contains stale value ${sv}`);
    }
  });
});

describe('doc-parity: DEVPOST_SUBMISSION_PACK.md matches live engine output', () => {
  test('temporal ACWR-only per-athlete AUC values match', () => {
    for (const r of liveTemporalACWR) {
      assert.ok(docHasNumber(DEVPOST, r.name, r.auc), `DEVPOST missing temporal ACWR AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('temporal multi-feature per-athlete AUC values match', () => {
    for (const r of liveTemporalMulti) {
      assert.ok(docHasNumber(DEVPOST, r.name, r.auc), `DEVPOST missing temporal multi AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('LOAO ACWR-only per-athlete AUC values match', () => {
    for (const r of liveLoaoACWR) {
      assert.ok(docHasNumber(DEVPOST, r.name, r.auc), `DEVPOST missing LOAO ACWR AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('LOAO multi-feature per-athlete AUC values match', () => {
    for (const r of liveLoaoMulti) {
      assert.ok(docHasNumber(DEVPOST, r.name, r.auc), `DEVPOST missing LOAO multi AUC ${f4(r.auc)} for ${r.name}`);
    }
  });

  test('ablation table mean AUC values match', () => {
    for (const t of liveAblation.temporal) {
      assert.ok(DEVPOST.includes(f4(t.meanAuc)), `DEVPOST missing ablation temporal mean AUC ${f4(t.meanAuc)} for ${t.label}`);
    }
    for (const l of liveAblation.loao) {
      assert.ok(DEVPOST.includes(f4(l.meanAuc)), `DEVPOST missing ablation LOAO mean AUC ${f4(l.meanAuc)} for ${l.label}`);
    }
  });

  test('no stale fabricated numbers remain (old wrong values)', () => {
    const staleValues = ['0.6352', '0.4044', '0.4657', '0.4421', '0.5446', '0.5282', '0.5742', '0.5757', '0.4101', '0.6694', '0.6816', '0.1870', '0.1915', '0.1931', '0.1950', '0.1588', '0.1648', '0.1651', '0.1650'];
    for (const sv of staleValues) {
      assert.ok(!DEVPOST.includes(sv), `DEVPOST still contains stale value ${sv}`);
    }
  });

  test('elevator pitch header char count matches actual pitch length', () => {
    const match = DEVPOST.match(/## Elevator Pitch \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(match, 'Could not find elevator pitch section');
    const claimedLen = parseInt(match[1], 10);
    const actualLen = match[2].length;
    assert.equal(claimedLen, actualLen, `Header claims ${claimedLen} chars but pitch is ${actualLen} chars`);
  });
});
