import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTriage, formatVerdict, last7VsNormalWeek,
} from '../js/engine/triage.js';
import { ewmaACWR, uncoupledACWR } from '../js/engine/ewma.js';
import { suggestTaper, SWEET_SPOT_MIN, SWEET_SPOT_MAX } from '../js/engine/optimizer.js';
import { loaoCrossValidate, loaoCrossValidateMultiFeature, buildMultiFeatureMatrix } from '../js/engine/injury-risk.js';
import { computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { parseCSV, rowsToLoadSeries } from '../js/engine/csv.js';

/* ============================================================
   P1-2: Numeric edge cases (v29)
   ============================================================ */

function zeroAthlete(n = 35) {
  const loads = new Array(n).fill(0);
  return {
    id: 'zero', name: 'Zero Athlete', sport: 'Test', loads,
    dates: loads.map((_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`),
    ewma: ewmaACWR(loads), uncoupled: uncoupledACWR(loads), dailyRisk: null,
  };
}

test('P1-2: 35 zero loads produce no -Infinity or NaN in verdict', () => {
  const triage = computeTriage([zeroAthlete(35)], { weights: null, riskSupported: false });
  assert.ok(triage, 'triage should be computed');
  const v = formatVerdict(triage);
  assert.ok(v, 'verdict should be formatted');
  const allText = JSON.stringify(v);
  assert.ok(!allText.includes('-Infinity'), 'no -Infinity anywhere in verdict');
  assert.ok(!allText.includes('Infinity'), 'no Infinity anywhere in verdict');
  assert.ok(!allText.includes('NaN'), 'no NaN anywhere in verdict');
});

test('P1-2: 35 zero loads show zero-denominator reason, not "needs 35 days"', () => {
  const triage = computeTriage([zeroAthlete(35)], { weights: null, riskSupported: false });
  const v = formatVerdict(triage);
  assert.ok(v.uncoupledDetail.includes('zero') || v.uncoupledDetail.includes('denominator'),
    `uncoupledDetail should mention zero denominator, got: ${v.uncoupledDetail}`);
  assert.ok(!v.uncoupledDetail.includes('needs 35'),
    'should not ask for 35 days when the problem is a zero denominator');
  assert.ok(v.weekVsNormalDetail.includes('zero') || v.weekVsNormalDetail.includes('denominator'),
    `weekVsNormalDetail should mention zero denominator, got: ${v.weekVsNormalDetail}`);
});

test('P1-2: 35 zero loads action tells coach to log a non-zero session', () => {
  const triage = computeTriage([zeroAthlete(35)], { weights: null, riskSupported: false });
  const v = formatVerdict(triage);
  assert.ok(v.action.toLowerCase().includes('non-zero') || v.action.toLowerCase().includes('log'),
    `action should direct logging a non-zero session, got: ${v.action}`);
});

test('P1-2: last7VsNormalWeek rejects non-finite loads', () => {
  const loads = new Array(20).fill(100);
  loads[5] = Infinity;
  const r = last7VsNormalWeek(loads);
  assert.equal(r.ratio, null, 'Infinity load should yield null ratio');
  assert.equal(r.label, 'N/A');
});

test('P1-2: last7VsNormalWeek rejects overflowed window sums (1e308)', () => {
  // 14 days of 1e308: each 7-day window sum overflows to Infinity
  const loads = new Array(14).fill(1e308);
  const r = last7VsNormalWeek(loads);
  assert.equal(r.ratio, null, 'overflowed sum should yield null ratio');
  assert.equal(r.label, 'N/A');
  assert.ok(!r.label.includes('Infinity'), 'label must not contain Infinity');
  assert.ok(!r.label.includes('NaN'), 'label must not contain NaN');
});

test('P1-2: last7VsNormalWeek all-zero loads returns N/A (zero denominator)', () => {
  const r = last7VsNormalWeek(new Array(35).fill(0));
  assert.equal(r.ratio, null);
  assert.equal(r.label, 'N/A');
});

test('P1-2: ewmaACWR of all-zero loads is all null (not -Infinity)', () => {
  const acwr = ewmaACWR(new Array(35).fill(0));
  assert.ok(acwr.every((v) => v === null), 'all ACWR values should be null for zero loads');
  assert.ok(!acwr.some((v) => v === -Infinity || v === Infinity || Number.isNaN(v)),
    'no non-finite values');
});

test('P1-2: CSV parser rejects 1e999 (overflow to Infinity)', () => {
  const csv = 'date,load,injury\n2026-01-01,1e999,0\n2026-01-02,100,0';
  const { rows, errors } = parseCSV(csv);
  assert.ok(errors.length > 0, 'should report an error for 1e999');
  assert.equal(rows.length, 1, 'only the valid row should survive');
});

test('P1-2: CSV same-day sum overflow is rejected', () => {
  const csv = 'date,load,injury\n2026-01-01,1e308,0\n2026-01-01,1e308,0';
  const { rows } = parseCSV(csv);
  const series = rowsToLoadSeries(rows);
  assert.ok(series.error !== null, 'same-day overflow should produce an error');
  assert.ok(series.error.includes('overflow') || series.error.includes('Infinity'),
    `error should mention overflow, got: ${series.error}`);
});

test('P1-2: computeTriage recentAvg is null (not Infinity) for overflowed loads', () => {
  const loads = new Array(35).fill(1e308);
  const a = {
    id: 'overflow', name: 'Overflow', sport: 'Test', loads,
    dates: loads.map((_, i) => `day-${i}`),
    ewma: ewmaACWR(loads), uncoupled: uncoupledACWR(loads), dailyRisk: null,
  };
  const triage = computeTriage([a], { weights: null, riskSupported: false });
  assert.ok(triage.lead.recentAvg === null || Number.isFinite(triage.lead.recentAvg),
    'recentAvg must be null or finite, never Infinity');
});

/* ============================================================
   P1-7: Optimizer message from actual endpoint (v29)
   ============================================================ */

test('P1-7: suggestTaper message reflects actual finalACWR, not just starting value', () => {
  // 27 days at 300 followed by a 1,000,000 AU spike
  const loads = [...new Array(27).fill(300), 1000000];
  const result = suggestTaper(loads, { days: 7 });
  assert.ok(result.message.length > 0, 'message should be non-empty');
  // The message must mention the projected Day 7 ACWR endpoint
  assert.ok(result.message.includes('Day 7 ACWR') || result.message.includes('projected'),
    `message should reference the projected endpoint, got: ${result.message}`);
  // It must NOT unconditionally promise "return to the sweet spot"
  if (result.finalACWR === null || result.finalACWR < SWEET_SPOT_MIN || result.finalACWR > SWEET_SPOT_MAX) {
    assert.ok(result.message.includes('NOT') || result.message.includes('does NOT'),
      `message should not promise sweet-spot return when finalACWR=${result.finalACWR} is outside [${SWEET_SPOT_MIN}, ${SWEET_SPOT_MAX}]`);
  }
});

test('P1-7: suggestTaper flags fitness preservation failure in message', () => {
  const loads = [...new Array(27).fill(300), 1000000];
  const result = suggestTaper(loads, { days: 7 });
  if (!result.fitnessPreserved) {
    assert.ok(result.message.includes('Fitness preservation') || result.message.includes('fitness'),
      'message should flag fitness preservation failure');
  }
});

test('P1-7: suggestTaper message for in-band athlete mentions sweet spot', () => {
  // A well-trained athlete already in the sweet spot
  const loads = new Array(42).fill(300);
  const result = suggestTaper(loads, { days: 7 });
  assert.ok(result.message.toLowerCase().includes('sweet'),
    `message should mention sweet spot for in-band athlete, got: ${result.message}`);
});

/* ============================================================
   P2-1: LOAO null-outcome masking (v29)
   ============================================================ */

test('P2-1: loaoCrossValidate masks null outcomes before prevalence and ECE', () => {
  // Two athletes, each with ACWR [1,1,1] and outcomes [1,0,null].
  // Without masking: n=2 observed but calibration count=3, prevalence=1/3, ECE=1/6.
  // With masking: prevalence=1/2, ECE computed on 2 observed outcomes only.
  const athleteData = [
    { name: 'A', acwrValues: [1, 1, 1], labels: [1, 0, null] },
    { name: 'B', acwrValues: [1, 1, 1], labels: [1, 0, null] },
  ];
  const results = loaoCrossValidate(athleteData, {
    fitOpts: { learningRate: 0.1, iterations: 100, l2: 0.01 },
    bootstrapIterations: 100,
    bootstrapSeed: 42,
  });
  assert.equal(results.length, 2);
  for (const r of results) {
    // nSamples counts only observed (non-null) outcomes
    assert.equal(r.nSamples, 2, `nSamples should be 2 (null masked), got ${r.nSamples}`);
    // trainPrevalence: training athlete has labels [1,0,null] -> masked to [1,0] -> 1/2
    assert.ok(Math.abs(r.trainPrevalence - 0.5) < 1e-12,
      `trainPrevalence should be 0.5 (null masked), got ${r.trainPrevalence}`);
    // ECE must be computed on masked data only (2 observations, not 3)
    assert.ok(r.ece === null || Number.isFinite(r.ece), 'ECE must be null or finite');
    // Calibration curve bins must sum to nSamples (2), not 3
    const binCount = r.calibrationCurve.reduce((s, b) => s + b.count, 0);
    assert.equal(binCount, 2, `calibration bins should sum to 2 (null masked), got ${binCount}`);
  }
});

test('P2-1: loaoCrossValidateMultiFeature masks null outcomes before prevalence and ECE', () => {
  const mkFeatures = (acwr) => buildMultiFeatureMatrix(
    acwr, computeFatigueSeries(acwr.map(() => 100)), computeMonotonySeries(acwr.map(() => 100))
  );
  const athleteData = [
    { name: 'A', featureMatrix: mkFeatures([1, 1, 1]), labels: [1, 0, null] },
    { name: 'B', featureMatrix: mkFeatures([1, 1, 1]), labels: [1, 0, null] },
  ];
  const results = loaoCrossValidateMultiFeature(athleteData, {
    fitOpts: { learningRate: 0.1, iterations: 100, l2: 0.01 },
    bootstrapIterations: 100,
    bootstrapSeed: 42,
  });
  assert.equal(results.length, 2);
  for (const r of results) {
    assert.equal(r.nSamples, 2, `nSamples should be 2 (null masked), got ${r.nSamples}`);
    assert.ok(Math.abs(r.trainPrevalence - 0.5) < 1e-12,
      `trainPrevalence should be 0.5 (null masked), got ${r.trainPrevalence}`);
    const binCount = r.calibrationCurve.reduce((s, b) => s + b.count, 0);
    assert.equal(binCount, 2, `calibration bins should sum to 2 (null masked), got ${binCount}`);
  }
});

/* ============================================================
   P1-4: Upload provenance labeling (v29)
   ============================================================ */

test('P1-4: formatVerdict labels upload risk as from uploaded log, not synthetic', () => {
  const loads = new Array(35).fill(300);
  const a = {
    id: 'upload', name: 'Uploaded', sport: 'Test', loads,
    dates: loads.map((_, i) => `day-${i}`),
    ewma: ewmaACWR(loads), uncoupled: uncoupledACWR(loads), dailyRisk: 0.1,
  };
  const weights = [-2.0, 0.05, 0.5, 0.1, 0.6];
  const trainLabels = [0, 0, 1, 0, 0, 1, 0, 0, 0, 1];

  const demoTriage = computeTriage([a], { weights, trainLabels, riskSupported: true, isUpload: false });
  const demoVerdict = formatVerdict(demoTriage);
  assert.ok(demoVerdict.note.includes('synthetic') || demoVerdict.note.includes('demo'),
    'demo verdict should label risk as synthetic/demo');

  const uploadTriage = computeTriage([a], { weights, trainLabels, riskSupported: true, isUpload: true });
  const uploadVerdict = formatVerdict(uploadTriage);
  assert.ok(uploadVerdict.note.includes('uploaded log'),
    `upload verdict should label risk as from uploaded log, got: ${uploadVerdict.note}`);
  assert.ok(!uploadVerdict.note.includes('synthetic demo'),
    'upload verdict should not call the data synthetic demo');
});
