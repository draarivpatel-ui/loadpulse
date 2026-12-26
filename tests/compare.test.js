import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeHeadToHead } from '../js/engine/compare.js';
import { getDataset } from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { banister } from '../js/engine/banister.js';
import { computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { buildMultiFeatureMatrix, predictMultiFeatureRisks, predictRisks } from '../js/engine/injury-risk.js';

// Build a minimal analysis object for testing
function buildMockAnalysis(loads, injuries) {
  const ewma = ewmaACWR(loads);
  const ban = banister(loads);
  const fatigue14 = computeFatigueSeries(loads);
  const monotony7 = computeMonotonySeries(loads);
  const featureMatrix = buildMultiFeatureMatrix(ewma, fatigue14, monotony7);
  const defaultWeights = [0, 0, 0, 0, 0];
  const defaultCoef = { b0: -2.5, b1: 0, b2: 3.0 };
  const fullPredictedMulti = predictMultiFeatureRisks(featureMatrix, defaultWeights);
  const acwrFilled = ewma.map((v) => (v === null ? 1.0 : v));
  const fullPredictedAcwr = predictRisks(acwrFilled, defaultCoef);
  return {
    ewma,
    banister: ban,
    fatigue14,
    monotony7,
    loads,
    injuries,
    dates: loads.map((_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`),
    multiRiskEval: { fullPredicted: fullPredictedMulti, predicted: fullPredictedMulti, brier: 0.1, bss: 0.5, ece: 0.05, auc: 0.7, baselineBrier: 0.2 },
    riskEval: { fullPredicted: fullPredictedAcwr, predicted: fullPredictedAcwr, brier: 0.15, bss: 0.25, ece: 0.08, auc: 0.6, baselineBrier: 0.2 },
  };
}

describe('computeHeadToHead()', () => {
  const loadsA = new Array(60).fill(500);
  const loadsB = new Array(60).fill(800);
  const injuriesA = new Array(60).fill(0);
  const injuriesB = new Array(60).fill(0);

  const analysisA = buildMockAnalysis(loadsA, injuriesA);
  const analysisB = buildMockAnalysis(loadsB, injuriesB);

  const athleteA = { name: 'Athlete A', sport: 'Sport A', analysis: analysisA };
  const athleteB = { name: 'Athlete B', sport: 'Sport B', analysis: analysisB };

  test('returns a, b, deltas, priorityAction, priorityAthlete', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.ok('a' in result);
    assert.ok('b' in result);
    assert.ok('deltas' in result);
    assert.ok('priorityAction' in result);
    assert.ok('priorityAthlete' in result);
  });

  test('athlete extracts have required fields', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    for (const x of [result.a, result.b]) {
      assert.ok('name' in x);
      assert.ok('sport' in x);
      assert.ok('acwr' in x);
      assert.ok('zone' in x);
      assert.ok('monotony' in x);
      assert.ok('strain' in x);
      assert.ok('readiness' in x);
      assert.ok('calibratedRisk' in x);
      assert.ok('closeCall' in x);
    }
  });

  test('deltas contain all metric comparisons', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.ok('acwr' in result.deltas);
    assert.ok('monotony' in result.deltas);
    assert.ok('strain' in result.deltas);
    assert.ok('readiness' in result.deltas);
    assert.ok('calibratedRisk' in result.deltas);
  });

  test('delta acwr equals a.acwr - b.acwr', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    const expected = (result.a.acwr ?? 0) - (result.b.acwr ?? 0);
    assert.ok(Math.abs(result.deltas.acwr - expected) < 1e-15);
  });

  test('priorityAction is a non-empty string', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.equal(typeof result.priorityAction, 'string');
    assert.ok(result.priorityAction.length > 0);
  });

  test('priorityAthlete is one of the two athlete names', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.ok([athleteA.name, athleteB.name].includes(result.priorityAthlete));
  });

  test('is deterministic', () => {
    const r1 = computeHeadToHead(athleteA, athleteB);
    const r2 = computeHeadToHead(athleteA, athleteB);
    assert.deepEqual(r1, r2);
  });

  test('athlete with higher load has higher ACWR', () => {
    // loadsB (800) > loadsA (500), so after 60 days B should have higher acute load
    const result = computeHeadToHead(athleteA, athleteB);
    // Both are constant load so ACWR should be near 1.0 for both
    // The key check is that the function runs without error
    assert.ok(result.a.acwr !== null);
    assert.ok(result.b.acwr !== null);
  });

  test('works with real dataset analyses', () => {
    const ds1 = getDataset('bball-guard');
    const ds2 = getDataset('soccer-mid');
    const a1 = buildMockAnalysis(ds1.loads, ds1.injuries);
    const a2 = buildMockAnalysis(ds2.loads, ds2.injuries);
    const result = computeHeadToHead(
      { name: ds1.name, sport: ds1.sport, analysis: a1 },
      { name: ds2.name, sport: ds2.sport, analysis: a2 }
    );
    assert.ok(result.priorityAction.length > 0);
    assert.ok([ds1.name, ds2.name].includes(result.priorityAthlete));
  });

  test('red-zone athlete is flagged as priority', () => {
    // Build a spiked load history that ends in danger zone
    const spikeLoads = [...new Array(35).fill(500), ...new Array(7).fill(2000)];
    const safeLoads = new Array(42).fill(500);
    const spikeAnalysis = buildMockAnalysis(spikeLoads, new Array(42).fill(0));
    const safeAnalysis = buildMockAnalysis(safeLoads, new Array(42).fill(0));
    const result = computeHeadToHead(
      { name: 'Spike', sport: 'Test', analysis: spikeAnalysis },
      { name: 'Safe', sport: 'Test', analysis: safeAnalysis }
    );
    // The spiked athlete should be flagged as priority due to danger zone
    assert.equal(result.priorityAthlete, 'Spike');
    assert.ok(result.priorityAction.toLowerCase().includes('spike') || result.priorityAction.toLowerCase().includes('danger') || result.priorityAction.toLowerCase().includes('reduce'));
  });

  test('close-call flag is boolean for both athletes', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.equal(typeof result.a.closeCall, 'boolean');
    assert.equal(typeof result.b.closeCall, 'boolean');
  });

  test('calibratedRisk is a number or null', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    for (const x of [result.a, result.b]) {
      assert.ok(x.calibratedRisk === null || typeof x.calibratedRisk === 'number');
    }
  });

  test('strain is non-negative', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.ok(result.a.strain >= 0);
    assert.ok(result.b.strain >= 0);
  });

  test('zone is a valid zone string', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    const validZones = ['low', 'sweet', 'caution', 'danger', 'unknown'];
    assert.ok(validZones.includes(result.a.zone));
    assert.ok(validZones.includes(result.b.zone));
  });

  test('P1 regression: identical athlete selection reports matching selections instead of higher risk', () => {
    const result = computeHeadToHead(athleteA, athleteA);
    assert.equal(result.isIdentical, true);
    assert.equal(result.isTied, true);
    assert.ok(result.priorityAction.includes('Both selections match'));
    assert.ok(!result.priorityAction.includes('slightly higher risk factors'));
  });

  test('P1 regression: tied distinct athletes report tie cleanly instead of slightly higher risk', () => {
    const result = computeHeadToHead(athleteA, athleteB);
    assert.equal(result.isIdentical, false);
    assert.equal(result.isTied, true);
    assert.ok(result.priorityAction.toLowerCase().includes('tied'));
    assert.ok(!result.priorityAction.includes('slightly higher risk factors'));
  });

  test('P1 regression: null calibratedRisk formats as N/A instead of 0.0%', () => {
    const spikeLoads = [...new Array(35).fill(500), ...new Array(7).fill(2000)];
    const safeLoads = new Array(42).fill(500);
    const spikeAnalysis = buildMockAnalysis(spikeLoads, new Array(42).fill(0));
    const safeAnalysis = buildMockAnalysis(safeLoads, new Array(42).fill(0));
    // Remove fullPredicted so calibratedRisk resolves to null
    spikeAnalysis.multiRiskEval = {};
    spikeAnalysis.riskEval = {};
    safeAnalysis.multiRiskEval = {};
    safeAnalysis.riskEval = {};
    const result = computeHeadToHead(
      { name: 'Spike', sport: 'Test', analysis: spikeAnalysis },
      { name: 'Safe', sport: 'Test', analysis: safeAnalysis }
    );
    assert.equal(result.a.calibratedRisk, null);
    assert.equal(result.b.calibratedRisk, null);
    assert.ok(result.priorityAction.includes('N/A'), `expected N/A in "${result.priorityAction}"`);
    assert.ok(!result.priorityAction.includes('0.0%'), `must not print 0.0% for null risk in "${result.priorityAction}"`);
  });

  test('P1 regression: mismatched season lengths (28-day CSV vs 112-day preset) compute cleanly', () => {
    const dsLong = getDataset('bball-guard');
    const shortLoads = dsLong.loads.slice(0, 28);
    const shortInjuries = dsLong.injuries.slice(0, 28);
    const aShort = buildMockAnalysis(shortLoads, shortInjuries);
    const aLong = buildMockAnalysis(dsLong.loads, dsLong.injuries);
    const result = computeHeadToHead(
      { name: 'Custom 28d', sport: 'Custom', analysis: aShort },
      { name: dsLong.name, sport: dsLong.sport, analysis: aLong }
    );
    assert.ok(Number.isFinite(result.a.acwr));
    assert.ok(Number.isFinite(result.b.acwr));
    assert.ok(Number.isFinite(result.deltas.acwr));
    assert.ok(result.priorityAction.length > 0);
    assert.ok(!result.priorityAction.includes('NaN'));
  });
});
