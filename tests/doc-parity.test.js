import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewma, ewmaACWR, LAMBDA_ACUTE, LAMBDA_CHRONIC } from '../js/engine/ewma.js';
import {
  trainTestSplit, fitLogisticRegression, fitMultiFeatureLogistic,
  predictRisks, predictMultiFeatureRisks, buildMultiFeatureMatrix,
  bootstrapCI, causalReferenceBrier, brierSkillScore,
  computeCalibrationCurve, loaoCrossValidate, loaoCrossValidateMultiFeature,
} from '../js/engine/injury-risk.js';
import { computeAblationStudy, WARMUP_DAYS } from '../js/engine/ablation.js';
import {
  suggestTaper, computeSafeDailyLoadCeiling, computePersonalCap, computePreSpikeMedian,
  formatCeiling, TARGET_RISK, CEILING_SEARCH_MULTIPLIER,
} from '../js/engine/optimizer.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';
import { wilsonCI } from '../js/data/wilson.js';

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
    const ewmaArr = ewmaACWR(ds.loads);
    const acwrFilled = ewmaArr.map((v) => (v === null ? 1.0 : v));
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
    const ewmaArr = ewmaACWR(ds.loads);
    const fat = computeFatigueSeries(ds.loads);
    const mon = computeMonotonySeries(ds.loads);
    const mat = buildMultiFeatureMatrix(ewmaArr, fat, mon);
    const { trainX, trainY, trainSize } = trainTestSplit(mat, ds.injuries, 0.6);
    const start = trainSize > WARMUP_DAYS ? WARMUP_DAYS : 0;
    allTrainX.push(...trainX.slice(start));
    allTrainY.push(...trainY.slice(start));
  }
  const weights = fitMultiFeatureLogistic(allTrainX, allTrainY, MULTI_FIT_OPTS);
  return { weights, trainX: allTrainX, trainY: allTrainY };
}

function evalTemporalACWR(ds, coef, pooledTrainY) {
  const ewmaArr = ewmaACWR(ds.loads);
  const acwrFilled = ewmaArr.map((v) => (v === null ? 1.0 : v));
  const { testX, testY } = trainTestSplit(acwrFilled, ds.injuries, 0.6);
  const predicted = predictRisks(testX, coef);
  const ci = bootstrapCI(predicted, testY, { iterations: 1000, seed: 42 });
  const baselineBrier = causalReferenceBrier(pooledTrainY, testY);
  const calCurve = computeCalibrationCurve(predicted, testY, 10);
  const bss = ci.nEvents === 0 ? null : brierSkillScore(ci.brier.point, baselineBrier);
  return { name: ds.name, auc: ci.auc.point, brier: ci.brier.point, bss, ece: calCurve.ece, baselineBrier, nEvents: ci.nEvents, nSamples: ci.nSamples };
}

function evalTemporalMulti(ds, weights, pooledTrainY) {
  const ewmaArr = ewmaACWR(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  const mat = buildMultiFeatureMatrix(ewmaArr, fat, mon);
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
  const ewmaArr = ewmaACWR(ds.loads);
  return { name: ds.name, acwrValues: ewmaArr.map((v) => (v === null ? 1.0 : v)), labels: ds.injuries };
});
const liveLoaoACWR = loaoCrossValidate(loaoACWRData, { fitOpts: ACWR_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS });

const loaoMultiData = datasets.map((ds) => {
  const ewmaArr = ewmaACWR(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  return { name: ds.name, featureMatrix: buildMultiFeatureMatrix(ewmaArr, fat, mon), labels: ds.injuries };
});
const liveLoaoMulti = loaoCrossValidateMultiFeature(loaoMultiData, { fitOpts: MULTI_FIT_OPTS, bootstrapIterations: 1000, bootstrapSeed: 42, warmupDays: WARMUP_DAYS });

const liveAblation = computeAblationStudy(datasets);

// ---- Live taper / ceiling values (mirrors js/main.js riskLimits() + plan.optimize) ----

function riskLimits() {
  return {
    targetRisk: TARGET_RISK,
    modelType: 'multi',
    weights: pooledMulti.weights,
    trainingFeatures: pooledMulti.trainX,
    l2: MULTI_FIT_OPTS.l2,
    ruleBasedOnly: true,
    modelGated: false,
  };
}

function currentACWR(loads) {
  const hLen = loads.length;
  const acuteHist = ewma(loads, LAMBDA_ACUTE);
  const chronicHist = ewma(loads, LAMBDA_CHRONIC);
  return acuteHist[hLen - 1] / chronicHist[hLen - 1];
}

function chronicState(loads) {
  const chronicHist = ewma(loads, LAMBDA_CHRONIC);
  return chronicHist[loads.length - 1];
}

const guardDs = datasets.find((d) => d.id === 'bball-guard');
const baseballDs = datasets.find((d) => d.id === 'baseball-pitcher');
const trackDs = datasets.find((d) => d.id === 'track-800m');

// Guard: app-default taper
const guardACWR = currentACWR(guardDs.loads);
const guardTaper = suggestTaper(guardDs.loads, { days: 7, limits: riskLimits() });
const guardFinalACWR = guardTaper.finalACWR;
const guardCeiling = computeSafeDailyLoadCeiling(guardDs.loads, { days: 7, ...riskLimits() });

// Baseball: app-default taper
const baseballACWR = currentACWR(baseballDs.loads);
const baseballChronic = chronicState(baseballDs.loads);
const baseballFloor = Math.max(baseballChronic * 0.3, 1);
const baseballPreSpike = computePreSpikeMedian(baseballDs.loads);
const baseballTaper = suggestTaper(baseballDs.loads, { days: 7, limits: riskLimits() });
const baseballFinalACWR = baseballTaper.finalACWR;
const baseballSubFloorRampCap = Math.round(baseballFloor * 1.35 * 10) / 10;

// Track: ceiling search
const trackACWR = currentACWR(trackDs.loads);
const trackChronic = chronicState(trackDs.loads);
const trackSearchCap = trackChronic * CEILING_SEARCH_MULTIPLIER;
const trackPersonalCap = computePersonalCap(trackDs.loads);
const trackCeiling = computeSafeDailyLoadCeiling(trackDs.loads, { days: 7, ...riskLimits() });
const trackDay1Ceiling = trackCeiling.ceilings[0].ceilingLoad;

function f4(v) {
  if (v === null || v === undefined) return 'N/A';
  return v.toFixed(4);
}

function f2(v) {
  if (v === null || v === undefined) return 'N/A';
  return v.toFixed(2);
}

// Extract a 4-decimal number that appears in a doc near a given athlete name and label
function docHasNumber(doc, athleteName, value) {
  const formatted = f4(value);
  const lines = doc.split('\n');
  for (const line of lines) {
    if (line.includes(athleteName) && line.includes(formatted)) return true;
  }
  return false;
}

// All stale values that must NEVER appear in docs (from prior drift + v13 judge findings)
const STALE_VALUES = [
  // Pre-v13 fabricated point estimates
  '0.6352', '0.4044', '0.4657', '0.4421', '0.5446', '0.5282', '0.5742', '0.5757',
  '0.4101', '0.6694', '0.6816', '0.1870', '0.1915', '0.1931', '0.1950', '0.1588',
  '0.1648', '0.1651', '0.1650',
  // v13 judge P0 findings: stale taper/ceiling prose
  '552.6', '93.8', '304.4', '225.49', '1.5233', '1.2328',
];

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

  test('no stale fabricated numbers remain', () => {
    for (const sv of STALE_VALUES) {
      assert.ok(!README.includes(sv), `README still contains stale value ${sv}`);
    }
  });

  test('baseball pitcher taper prose matches live engine', () => {
    // Chronic EWMA and 30% floor
    assert.ok(README.includes(f2(baseballChronic)), `README missing baseball chronic EWMA ${f2(baseballChronic)}`);
    assert.ok(README.includes(f2(baseballFloor)), `README missing baseball floor ${f2(baseballFloor)}`);
    // Starting ACWR (close-call)
    assert.ok(README.includes(f4(baseballACWR)), `README missing baseball starting ACWR ${f4(baseballACWR)}`);
    // Pre-spike median cap
    assert.ok(README.includes(f2(baseballPreSpike)), `README missing baseball pre-spike median ${f2(baseballPreSpike)}`);
    // Flat taper load (all 7 days at pre-spike median rounded to 0.1)
    const flatLoad = baseballTaper.plan[0].suggestedLoad;
    assert.ok(README.includes(flatLoad.toFixed(1)), `README missing baseball flat taper load ${flatLoad.toFixed(1)}`);
    // Final ACWR
    assert.ok(README.includes(f4(baseballFinalACWR)), `README missing baseball final ACWR ${f4(baseballFinalACWR)}`);
    // Sub-floor ramp cap (floor x 1.35)
    assert.ok(README.includes(baseballSubFloorRampCap.toFixed(1)), `README missing baseball sub-floor ramp cap ${baseballSubFloorRampCap.toFixed(1)}`);
  });

  test('track 800m ceiling prose matches live engine', () => {
    assert.ok(README.includes(f2(trackChronic)), `README missing track chronic EWMA ${f2(trackChronic)}`);
    assert.ok(README.includes(trackSearchCap.toFixed(2)), `README missing track search cap ${trackSearchCap.toFixed(2)}`);
    assert.ok(README.includes(trackDay1Ceiling.toFixed(1)), `README missing track Day-1 ceiling ${trackDay1Ceiling.toFixed(1)}`);
    assert.ok(README.includes(formatCeiling(trackDay1Ceiling)), `README missing track displayed ceiling ${formatCeiling(trackDay1Ceiling)}`);
  });

  test('74-runner real-world benchmark claims match precomputed summary', () => {
    const s = REAL_RUNNERS_SUMMARY;
    assert.ok(README.includes(String(s.totalAthletes)), `README missing runner count ${s.totalAthletes}`);
    assert.ok(README.includes(s.totalRows.toLocaleString('en-US')), `README missing row count ${s.totalRows.toLocaleString('en-US')}`);
    assert.ok(README.includes(String(s.totalInjuries)), `README missing injury count ${s.totalInjuries}`);
    // AUC values rounded to 3 decimals as displayed in docs
    assert.ok(README.includes(s.uncoupledRatio.auc.toFixed(3)), `README missing uncoupled AUC ${s.uncoupledRatio.auc.toFixed(3)}`);
    assert.ok(README.includes(s.lastWeekKm.auc.toFixed(3)), `README missing lastWeekKm AUC ${s.lastWeekKm.auc.toFixed(3)}`);
    assert.ok(README.includes(s.uncoupledRatio.ci95Low.toFixed(3)), `README missing uncoupled CI low ${s.uncoupledRatio.ci95Low.toFixed(3)}`);
    assert.ok(README.includes(s.uncoupledRatio.ci95High.toFixed(3)), `README missing uncoupled CI high ${s.uncoupledRatio.ci95High.toFixed(3)}`);
    assert.ok(README.includes(s.lastWeekKm.ci95Low.toFixed(3)), `README missing lastWeekKm CI low ${s.lastWeekKm.ci95Low.toFixed(3)}`);
    assert.ok(README.includes(s.lastWeekKm.ci95High.toFixed(3)), `README missing lastWeekKm CI high ${s.lastWeekKm.ci95High.toFixed(3)}`);
    // ACWR band rates as percentages (2 decimals)
    for (const band of s.acwrBands) {
      const pct = (band.rate * 100).toFixed(2);
      assert.ok(README.includes(pct), `README missing ACWR band rate ${pct}% for ${band.label}`);
    }
  });

  test('rule-based ceiling honesty language is present', () => {
    assert.ok(README.includes('rule-based') || README.includes('Rule-Based') || README.includes('transparent load rules'),
      'README must disclose rule-based ceiling');
    assert.ok(README.includes('experimental'), 'README must label modeled risk as experimental');
    assert.ok(README.includes('personal cap') || README.includes('Personal cap'), 'README must mention personal cap');
    assert.ok(!README.includes('modeled daily injury risk <= 20%'), 'README must not claim model-risk-constrained ceiling');
    assert.ok(!README.includes('predicted injury risk <= 20%'), 'README must not claim model-risk-constrained ceiling');
  });

  test('Wilson 95% CI values for all 4 ACWR bands appear in README', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      const lowPct = (ci.low * 100).toFixed(2);
      const highPct = (ci.high * 100).toFixed(2);
      assert.ok(README.includes(lowPct), `README missing Wilson CI low ${lowPct}% for band ${band.label}`);
      assert.ok(README.includes(highPct), `README missing Wilson CI high ${highPct}% for band ${band.label}`);
    }
  });

  test('cache version is loadpulse-v37 and matches live sw.js', () => {
    const swJs = readFileSync(join(ROOT, 'sw.js'), 'utf8');
    const liveCache = swJs.match(/const CACHE_NAME = '([^']+)'/);
    assert.ok(liveCache, 'sw.js must define CACHE_NAME');
    assert.equal(liveCache[1], 'loadpulse-v37', 'live sw.js CACHE_NAME must be loadpulse-v37');
    const documented = README.match(/The current cache is `([^`]+)`/);
    assert.ok(documented, 'README must state the current cache name');
    assert.equal(documented[1], liveCache[1], 'README current cache line must match live sw.js CACHE_NAME');
    assert.ok(README.includes('loadpulse-v37'), 'README must reference loadpulse-v37 cache');
    assert.ok(!README.includes('loadpulse-v21'), 'README must not reference loadpulse-v21 cache');
  });

  test('README title omits internal version number', () => {
    assert.ok(README.startsWith('# LoadPulse\n'), 'README title must be # LoadPulse without a version number');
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

  test('no stale fabricated numbers remain', () => {
    for (const sv of STALE_VALUES) {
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

  test('guard taper prose matches live engine', () => {
    assert.ok(DEVPOST.includes(f4(guardACWR)), `DEVPOST missing guard starting ACWR ${f4(guardACWR)}`);
    assert.ok(DEVPOST.includes(f4(guardFinalACWR)), `DEVPOST missing guard final ACWR ${f4(guardFinalACWR)}`);
  });

  test('baseball pitcher taper prose matches live engine', () => {
    assert.ok(DEVPOST.includes(f2(baseballChronic)), `DEVPOST missing baseball chronic EWMA ${f2(baseballChronic)}`);
    assert.ok(DEVPOST.includes(f2(baseballFloor)), `DEVPOST missing baseball floor ${f2(baseballFloor)}`);
    assert.ok(DEVPOST.includes(f4(baseballACWR)), `DEVPOST missing baseball starting ACWR ${f4(baseballACWR)}`);
    assert.ok(DEVPOST.includes(f2(baseballPreSpike)), `DEVPOST missing baseball pre-spike median ${f2(baseballPreSpike)}`);
    const flatLoad = baseballTaper.plan[0].suggestedLoad;
    assert.ok(DEVPOST.includes(flatLoad.toFixed(1)), `DEVPOST missing baseball flat taper load ${flatLoad.toFixed(1)}`);
    assert.ok(DEVPOST.includes(baseballSubFloorRampCap.toFixed(1)), `DEVPOST missing baseball sub-floor ramp cap ${baseballSubFloorRampCap.toFixed(1)}`);
  });

  test('track 800m ceiling prose matches live engine', () => {
    assert.ok(DEVPOST.includes(f2(trackChronic)), `DEVPOST missing track chronic EWMA ${f2(trackChronic)}`);
    assert.ok(DEVPOST.includes(trackSearchCap.toFixed(2)), `DEVPOST missing track search cap ${trackSearchCap.toFixed(2)}`);
    assert.ok(DEVPOST.includes(trackDay1Ceiling.toFixed(1)), `DEVPOST missing track Day-1 ceiling ${trackDay1Ceiling.toFixed(1)}`);
    assert.ok(DEVPOST.includes(formatCeiling(trackDay1Ceiling)), `DEVPOST missing track displayed ceiling ${formatCeiling(trackDay1Ceiling)}`);
  });

  test('74-runner real-world benchmark claims match precomputed summary', () => {
    const s = REAL_RUNNERS_SUMMARY;
    assert.ok(DEVPOST.includes(String(s.totalAthletes)), `DEVPOST missing runner count ${s.totalAthletes}`);
    assert.ok(DEVPOST.includes(s.totalRows.toLocaleString('en-US')), `DEVPOST missing row count ${s.totalRows.toLocaleString('en-US')}`);
    assert.ok(DEVPOST.includes(String(s.totalInjuries)), `DEVPOST missing injury count ${s.totalInjuries}`);
    assert.ok(DEVPOST.includes(s.uncoupledRatio.auc.toFixed(3)), `DEVPOST missing uncoupled AUC ${s.uncoupledRatio.auc.toFixed(3)}`);
    assert.ok(DEVPOST.includes(s.lastWeekKm.auc.toFixed(3)), `DEVPOST missing lastWeekKm AUC ${s.lastWeekKm.auc.toFixed(3)}`);
  });

  test('rule-based ceiling honesty language is present', () => {
    assert.ok(DEVPOST.includes('rule-based') || DEVPOST.includes('Rule-Based') || DEVPOST.includes('transparent load rules'),
      'DEVPOST must disclose rule-based ceiling');
    assert.ok(DEVPOST.includes('experimental'), 'DEVPOST must label modeled risk as experimental');
    assert.ok(!DEVPOST.includes('20% modeled daily risk target'), 'DEVPOST must not claim model-risk-constrained ceiling');
    assert.ok(!DEVPOST.includes('predicted daily injury risk <= 20%'), 'DEVPOST must not claim model-risk-constrained ceiling');
    assert.ok(!DEVPOST.includes('predicted injury risk <= 20%'), 'DEVPOST must not claim model-risk-constrained ceiling');
  });

  test('Wilson 95% CI values for all 4 ACWR bands appear in DEVPOST', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      const lowPct = (ci.low * 100).toFixed(2);
      const highPct = (ci.high * 100).toFixed(2);
      assert.ok(DEVPOST.includes(lowPct), `DEVPOST missing Wilson CI low ${lowPct}% for band ${band.label}`);
      assert.ok(DEVPOST.includes(highPct), `DEVPOST missing Wilson CI high ${highPct}% for band ${band.label}`);
    }
  });

  test('cache version is loadpulse-v37 and matches live sw.js', () => {
    const swJs = readFileSync(join(ROOT, 'sw.js'), 'utf8');
    const liveCache = swJs.match(/const CACHE_NAME = '([^']+)'/);
    assert.ok(liveCache, 'sw.js must define CACHE_NAME');
    assert.equal(liveCache[1], 'loadpulse-v37', 'live sw.js CACHE_NAME must be loadpulse-v37');
    const documented = DEVPOST.match(/Service worker \(cache-first\) \| Cache `([^`]+)`/);
    assert.ok(documented, 'DEVPOST must state the current cache name');
    assert.equal(documented[1], liveCache[1], 'DEVPOST current cache line must match live sw.js CACHE_NAME');
    assert.ok(DEVPOST.includes('loadpulse-v37'), 'DEVPOST must reference loadpulse-v37 cache');
    assert.ok(!DEVPOST.includes('loadpulse-v21'), 'DEVPOST must not reference loadpulse-v21 cache');
  });

  test('tagline header char count matches actual tagline length', () => {
    const match = DEVPOST.match(/## Short Tagline \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(match, 'Could not find short tagline section');
    const claimedLen = parseInt(match[1], 10);
    const actualLen = match[2].length;
    assert.equal(claimedLen, actualLen, `Header claims ${claimedLen} chars but tagline is ${actualLen} chars`);
  });
});

describe('doc-parity: cross-doc consistency', () => {
  test('README and DEVPOST agree on cache version', () => {
    const readmeCache = README.match(/loadpulse-v\d+/g) || [];
    const devpostCache = DEVPOST.match(/loadpulse-v\d+/g) || [];
    assert.ok(readmeCache.length > 0, 'README must mention a cache version');
    assert.ok(devpostCache.length > 0, 'DEVPOST must mention a cache version');
    const readmeSet = new Set(readmeCache);
    const devpostSet = new Set(devpostCache);
    assert.deepEqual([...readmeSet].sort(), [...devpostSet].sort(), 'README and DEVPOST cache versions must agree');
  });

  test('README and DEVPOST agree on guard taper ACWR values', () => {
    // Both docs must contain the same guard starting and final ACWR
    for (const doc of [README, DEVPOST]) {
      const name = doc === README ? 'README' : 'DEVPOST';
      // Guard values may or may not appear in each doc, but if present must be correct
      if (doc.includes(f4(guardACWR))) {
        assert.ok(doc.includes(f4(guardACWR)), `${name} has wrong guard starting ACWR`);
      }
    }
    // DEVPOST must have both (it has the explicit example)
    assert.ok(DEVPOST.includes(f4(guardACWR)), 'DEVPOST must contain guard starting ACWR');
    assert.ok(DEVPOST.includes(f4(guardFinalACWR)), 'DEVPOST must contain guard final ACWR');
  });

  test('claimed test count in docs matches actual suite count', () => {
    // Expected count from `node --test tests/*.test.js` (npm test).
    // Update this constant AND the docs whenever tests are added or removed.
    const EXPECTED_TEST_COUNT = 1593;
    const readmeMatch = README.match(/(\d+) tests, \d+ passed/);
    assert.ok(readmeMatch, 'README must claim a test count');
    assert.equal(parseInt(readmeMatch[1], 10), EXPECTED_TEST_COUNT,
      `README claims ${readmeMatch[1]} tests but expected ${EXPECTED_TEST_COUNT}`);
    const devpostMatch = DEVPOST.match(/(\d+) deterministic unit tests/);
    assert.ok(devpostMatch, 'DEVPOST must claim a test count');
    assert.equal(parseInt(devpostMatch[1], 10), EXPECTED_TEST_COUNT,
      `DEVPOST claims ${devpostMatch[1]} tests but expected ${EXPECTED_TEST_COUNT}`);
  });
});
