import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlanSession } from '../js/engine/plan-session.js';
import { computeTriage, formatVerdict } from '../js/engine/triage.js';
import {
  suggestTaper, validatePlan, computeSafeDailyLoadCeiling, projectDailyRisk, projectACWR, describeGaps,
  computePersonalCap, computePreSpikeMedian,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, TARGET_RISK,
} from '../js/engine/optimizer.js';
import { getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR, uncoupledACWR } from '../js/engine/ewma.js';
import { buildMultiFeatureMatrix, fitMultiFeatureLogistic, trainTestSplit } from '../js/engine/injury-risk.js';
import { buildReport } from '../js/ui/export.js';
import { VERSION } from '../js/version.js';
import { banister } from '../js/engine/banister.js';

const WEEK = [400, 500, 450, 550, 600, 300, 0];
const weeks = (n, scale = 1) => Array.from({ length: n * 7 }, (_, i) => WEEK[i % 7] * scale);

const matrix = (loads) => buildMultiFeatureMatrix(ewmaACWR(loads), computeFatigueSeries(loads), computeMonotonySeries(loads));

/** Fit the pooled model the way the app does after an upload joins the roster. */
function rosterModel(datasets) {
  const X = [];
  const Y = [];
  for (const ds of datasets) {
    const { trainX, trainY, trainSize } = trainTestSplit(matrix(ds.loads), ds.injuries, 0.6);
    const start = trainSize > 7 ? 7 : 0;
    X.push(...trainX.slice(start));
    Y.push(...trainY.slice(start));
  }
  return {
    weights: fitMultiFeatureLogistic(X, Y, { learningRate: 0.1, iterations: 3000, l2: 0.01 }),
    trainingFeatures: X,
    trainLabels: Y,
    l2: 0.01,
  };
}

function makeAnalysis(ds, model) {
  const ewma = ewmaACWR(ds.loads);
  const ban = banister(ds.loads);
  const fat = computeFatigueSeries(ds.loads);
  const mon = computeMonotonySeries(ds.loads);
  const mat = buildMultiFeatureMatrix(ewma, fat, mon);
  return {
    ewma,
    coupled: ewma,
    uncoupled: uncoupledACWR(ds.loads),
    bias: ewma.map(() => 0),
    banister: ban,
    fatigue14: fat,
    monotony7: mon,
    dates: ds.dates,
    loads: ds.loads,
    injuries: ds.injuries,
    riskEval: { fullPredicted: mat.map(() => 0.1), brier: 0.1, bss: 0, ece: 0.05, auc: 0.6, baselineBrier: 0.1 },
    multiRiskEval: { fullPredicted: mat.map(() => 0.1), brier: 0.1, bss: 0, ece: 0.05, auc: 0.6, baselineBrier: 0.1 },
  };
}

test('PlanSession: ensure seeds a baseline, optimize replaces it', () => {
  const plan = new PlanSession();
  const hist = weeks(8);
  plan.ensure('a', hist);
  assert.equal(plan.loads.length, 7);
  assert.equal(plan.coachEdited, false);
  const result = plan.optimize('a', hist, null);
  assert.equal(plan.loads.length, 7);
  assert.ok(result.plan.length === 7);
});

test('PlanSession: manual edits are preserved', () => {
  const plan = new PlanSession();
  const hist = weeks(8);
  plan.ensure('a', hist);
  plan.edit(0, 999);
  assert.equal(plan.coachEdited, true);
  assert.equal(plan.hasEdits('a'), true);
  assert.equal(plan.hasEdits('b'), false);
});

test('P0-1: personal cap constrains all planned days', () => {
  const datasets = getAllDatasets();
  const model = rosterModel(datasets);
  for (const ds of datasets) {
    const cap = computePersonalCap(ds.loads);
    if (!Number.isFinite(cap)) continue;
    const result = suggestTaper(ds.loads, {
      days: 7,
      limits: { ...model, ruleBasedOnly: true, modelGated: false },
    });
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= cap + 0.1,
        `${ds.id} Day ${day.day} load ${day.suggestedLoad} exceeds personal cap ${cap}`);
    }
  }
});

test('P0-1: post-spike plans stay below pre-spike median', () => {
  const datasets = getAllDatasets();
  const model = rosterModel(datasets);
  for (const ds of datasets) {
    const ewma = ewmaACWR(ds.loads);
    const lastACWR = ewma[ewma.length - 1];
    if (lastACWR === null || lastACWR <= 1.30) continue;
    const median = computePreSpikeMedian(ds.loads);
    if (!Number.isFinite(median)) continue;
    const result = suggestTaper(ds.loads, {
      days: 7,
      limits: { ...model, ruleBasedOnly: true, modelGated: false },
    });
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= median + 0.1,
        `${ds.id} Day ${day.day} load ${day.suggestedLoad} exceeds pre-spike median ${median}`);
    }
  }
});

test('P0-1: validatePlan rejects plans exceeding personal cap', () => {
  const hist = weeks(8);
  const cap = computePersonalCap(hist);
  const overCap = new Array(7).fill(cap * 2);
  const result = validatePlan(hist, overCap);
  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.includes('personal cap')));
});

test('P0-1: validatePlan rejects post-spike plans above pre-spike median', () => {
  // Build a history with a clear spike: 35 days at 400, 7 days at 2000
  const hist = [...new Array(35).fill(400), ...new Array(7).fill(2000)];
  const ewma = ewmaACWR(hist);
  const lastACWR = ewma[ewma.length - 1];
  assert.ok(lastACWR > 1.30, `expected ACWR > 1.30, got ${lastACWR}`);
  const median = computePreSpikeMedian(hist);
  const overMedian = new Array(7).fill(median * 2);
  const result = validatePlan(hist, overMedian);
  assert.equal(result.valid, false);
  assert.ok(result.violations.some((v) => v.includes('pre-spike median') || v.includes('7-day total')));
});

test('P0-2: rule-based ceiling ignores model risk for the cap', () => {
  const hist = weeks(8);
  // Use extreme weights that would push risk very high
  const extremeWeights = [10, 10, 10, 10, 10];
  const ruleBased = computeSafeDailyLoadCeiling(hist, {
    days: 7,
    modelType: 'multi',
    weights: extremeWeights,
    ruleBasedOnly: true,
    modelGated: false,
  });
  const modelBased = computeSafeDailyLoadCeiling(hist, {
    days: 7,
    modelType: 'multi',
    weights: extremeWeights,
    ruleBasedOnly: false,
    modelGated: false,
  });
  // Rule-based ceiling should be >= model-based (model risk constrains more)
  assert.ok(ruleBased.avgCeiling >= modelBased.avgCeiling - 1,
    `rule-based ${ruleBased.avgCeiling} should be >= model-based ${modelBased.avgCeiling}`);
  assert.equal(ruleBased.ruleBasedOnly, true);
  assert.equal(ruleBased.modelGated, false);
});

test('P0-2: ceiling result includes personal cap and pre-spike median', () => {
  const hist = weeks(8);
  const result = computeSafeDailyLoadCeiling(hist, { days: 7, ruleBasedOnly: true });
  assert.ok('personalCap' in result);
  assert.ok('preSpikeMedian' in result);
  assert.ok('ruleBasedOnly' in result);
  assert.ok('modelGated' in result);
});

test('every preset taper produces a valid 7-day plan', () => {
  const datasets = getAllDatasets();
  const model = rosterModel(datasets);
  for (const ds of datasets) {
    const result = suggestTaper(ds.loads, {
      days: 7,
      limits: { ...model, ruleBasedOnly: true, modelGated: false },
    });
    assert.equal(result.plan.length, 7, `${ds.id} should have 7 plan days`);
    for (const day of result.plan) {
      assert.ok(Number.isFinite(day.suggestedLoad), `${ds.id} Day ${day.day} load is finite`);
      assert.ok(day.suggestedLoad >= 0, `${ds.id} Day ${day.day} load is non-negative`);
    }
    assert.ok(Number.isFinite(result.finalACWR) || result.finalACWR === null);
  }
});

test('buildReport includes highest_load_within_limits with rule-based fields', () => {
  const datasets = getAllDatasets();
  const model = rosterModel(datasets);
  const ds = datasets[0];
  const analysis = makeAnalysis(ds, model);
  const report = buildReport(ds, analysis, null, model.weights, model.trainingFeatures, model.l2);
  assert.ok(report.highest_load_within_limits);
  assert.equal(report.highest_load_within_limits.rule_based_only, true);
  assert.ok('personal_cap_au' in report.highest_load_within_limits);
  assert.ok('pre_spike_median_au' in report.highest_load_within_limits);
  assert.equal(report.meta.version, VERSION);
});

test('opening the taper after merely rendering the planner optimizes, not the baseline', () => {
  const datasets = getAllDatasets();
  const model = rosterModel(datasets);
  const ds = datasets.find((d) => d.id === 'bball-guard');
  const plan = new PlanSession();
  plan.ensure(ds.id, ds.loads);
  const baselineLoads = [...plan.loads];
  plan.optimize(ds.id, ds.loads, { ...model, ruleBasedOnly: true, modelGated: false });
  // The optimized plan should differ from the baseline (repeat-last-week)
  assert.notDeepEqual(plan.loads, baselineLoads);
});
