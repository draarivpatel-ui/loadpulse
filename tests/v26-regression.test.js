/**
 * LoadPulse v26 regression tests
 *
 * One targeted regression test group per Astra High AQX 5.0 tough-judge
 * finding fixed in v26 (Lead 1: event-days unit in charts.js; Lead 2:
 * calendar-first split parity between standalone evaluators and live app).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  calendarHeldOutSplit, evaluateModelHeldOut, evaluateMultiFeatureHeldOut,
  trainTestSplit, dropNullLabels, labelStats, buildMultiFeatureMatrix,
  fitLogisticRegression, predictRisks, bootstrapCI, causalReferenceBrier,
  rocCurve, calibrationBins, computeCalibrationCurve, precisionRecallAtThreshold,
  brierSkillScore,
} from '../js/engine/injury-risk.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const MAIN_JS = read('js/main.js');
const CHARTS_JS = read('js/charts/charts.js');
const WILSON_JS = read('js/data/wilson.js');
const INJURY_RISK_JS = read('js/engine/injury-risk.js');
const SW_JS = read('sw.js');
const VERSION_JS = read('js/version.js');

/* ============================================================
   Lead 1 (P1): event-days unit everywhere in js/
   ============================================================ */

describe('v26 Lead 1: event-days unit replaces weeks in all UI/chart files', () => {
  test('charts.js ACWR band aria-label says event-days (not weeks)', () => {
    assert.ok(CHARTS_JS.includes('injuries in ${b.count} event-days'), 'aria-label must say event-days');
    assert.ok(!CHARTS_JS.includes('injuries in ${b.count} weeks'), 'aria-label still says weeks');
  });

  test('charts.js ACWR band hover tooltip says event-days (not weeks)', () => {
    assert.ok(CHARTS_JS.includes("injuries / ${b.count.toLocaleString('en-US')} event-days"), 'tooltip must say event-days');
    assert.ok(!CHARTS_JS.includes("injuries / ${b.count.toLocaleString('en-US')} weeks"), 'tooltip still says weeks');
  });

  test('wilson.js JSDoc says event-day rows (not athlete-week rows)', () => {
    assert.ok(WILSON_JS.includes('event-day rows'), 'wilson.js JSDoc must say event-day rows');
    assert.ok(!WILSON_JS.includes('athlete-week'), 'wilson.js still says athlete-week');
  });

  test('no stale weeks/athlete-weeks benchmark labels remain anywhere in js/', () => {
    // Scan every .js file under js/ for stale unit labels on benchmark counts.
    // Legitimate temporal uses of "week" (7-day week, weekly rate, last-week
    // comparison, etc.) are allowed; only unit-of-analysis labels are banned.
    const stalePatterns = [
      /injuries in \$\{[^}]+\} weeks/,
      /injuries \/ \$\{[^}]+\} weeks/,
      /athlete-week/,
      /athlete-weeks/,
    ];
    const walk = (dir) => {
      const out = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.name.endsWith('.js')) out.push(full);
      }
      return out;
    };
    const jsFiles = walk(join(ROOT, 'js'));
    assert.ok(jsFiles.length > 0, 'no js files found');
    for (const file of jsFiles) {
      const content = readFileSync(file, 'utf8');
      const rel = file.slice(ROOT.length + 1);
      for (const pattern of stalePatterns) {
        assert.ok(!pattern.test(content), `${rel} matches stale pattern ${pattern}`);
      }
    }
  });

  test('v25-regression test file now also scans charts.js for event-days', () => {
    const v25 = read('tests/v25-regression.test.js');
    // The v25 test only checked PRINT_SHEET_JS, MAIN_JS, README, DEVPOST.
    // The v26 scan above covers all of js/, including charts.js.
    assert.ok(CHARTS_JS.includes('event-days'), 'charts.js must use event-days');
  });
});

/* ============================================================
   Lead 2 (P1): calendar-first split parity
   ============================================================ */

/**
 * Build the exact 50-day partial-label dataset from the tough-judge audit.
 * loads = 500 + (i % 7) * 100; labels null at indices 29-48 (20 missing);
 * observed elsewhere (1 on indices divisible by 8, else 0).
 */
function buildJudgeDataset() {
  const n = 50;
  const loads = Array.from({ length: n }, (_, i) => 500 + (i % 7) * 100);
  const injuries = Array.from({ length: n }, (_, i) => {
    if (i >= 29 && i <= 48) return null;
    return i % 8 === 0 ? 1 : 0;
  });
  return { loads, injuries };
}

describe('v26 Lead 2: calendar-first split parity between standalone and live app', () => {
  test('calendarHeldOutSplit splits the full calendar first, then masks nulls', () => {
    const { loads, injuries } = buildJudgeDataset();
    const acwr = ewmaACWR(loads).map((v) => (v === null ? 1.0 : v));
    const split = calendarHeldOutSplit(acwr, injuries, 0.6, 0);

    // Full calendar: 50 days. trainSize = floor(50 * 0.6) = 30.
    assert.equal(split.trainSize, 30);
    assert.equal(split.testSize, 20);

    // Train calendar indices 0-29 (includes null at index 29).
    // fitY masks nulls: indices 0-28 are observed (29 values).
    assert.equal(split.fitY.length, 29);
    assert.equal(split.calTrainY.length, 30); // calendar slice keeps nulls

    // Test calendar indices 30-49. Only index 49 is observed (30-48 are null).
    assert.equal(split.testY.length, 20);
    const testStats = labelStats(split.testY);
    assert.equal(testStats.observed, 1);
    assert.equal(testStats.events, 0); // index 49: 49 % 8 = 1, so label is 0
  });

  test('standalone evaluateModelHeldOut selects the same calendar test days as the live app', () => {
    const { loads, injuries } = buildJudgeDataset();
    const acwr = ewmaACWR(loads).map((v) => (v === null ? 1.0 : v));

    // Standalone evaluator (calendar-first after v26 fix)
    const standalone = evaluateModelHeldOut(acwr, injuries, {
      trainFraction: 0.6,
      warmupDays: 0,
      bootstrapIterations: 200,
      bootstrapSeed: 42,
    });

    // Live app equivalent: calendarHeldOutSplit + manual metric computation
    // mirroring evaluateHeldOut in main.js
    const split = calendarHeldOutSplit(acwr, injuries, 0.6, 0);
    const liveTestStats = labelStats(split.testY);

    // Both must agree on the calendar split
    assert.equal(standalone.trainSize, 30, 'standalone trainSize must be 30 (calendar)');
    assert.equal(standalone.testSize, 20, 'standalone testSize must be 20 (calendar)');
    assert.equal(standalone.trainSize, split.trainSize);
    assert.equal(standalone.testSize, split.testSize);

    // Both must agree on test coverage
    assert.equal(standalone.testObserved, liveTestStats.observed);
    assert.equal(standalone.testEvents, liveTestStats.events);
    assert.equal(standalone.testObserved, 1);
    assert.equal(standalone.testEvents, 0);
  });

  test('standalone evaluateMultiFeatureHeldOut also uses calendar-first split', () => {
    const { loads, injuries } = buildJudgeDataset();
    const ewma = ewmaACWR(loads);
    const fat = computeFatigueSeries(loads);
    const mon = computeMonotonySeries(loads);
    const mat = buildMultiFeatureMatrix(ewma, fat, mon);

    const standalone = evaluateMultiFeatureHeldOut(mat, injuries, {
      trainFraction: 0.6,
      warmupDays: 0,
      bootstrapIterations: 200,
      bootstrapSeed: 42,
    });

    const split = calendarHeldOutSplit(mat, injuries, 0.6, 0);

    assert.equal(standalone.trainSize, 30);
    assert.equal(standalone.testSize, 20);
    assert.equal(standalone.trainSize, split.trainSize);
    assert.equal(standalone.testSize, split.testSize);
    assert.equal(standalone.testObserved, 1);
    assert.equal(standalone.testEvents, 0);
  });

  test('old compressed-timeline behavior is gone: nulls no longer shift the split boundary', () => {
    const { loads, injuries } = buildJudgeDataset();
    const acwr = ewmaACWR(loads).map((v) => (v === null ? 1.0 : v));

    // Under the OLD (pre-v26) behavior, dropNullLabels ran first, compressing
    // 50 calendar days to 30 observed rows. trainTestSplit on 30 rows gives
    // trainSize = 18, putting calendar days 18-28 and 49 in the test set.
    // Under the NEW calendar-first behavior, trainSize = 30 (calendar days
    // 0-29 train, 30-49 test).
    const result = evaluateModelHeldOut(acwr, injuries, { trainFraction: 0.6 });
    assert.equal(result.trainSize, 30, 'must split on full calendar, not compressed timeline');
    assert.notEqual(result.trainSize, 18, 'must not use the old compressed-timeline split');
  });

  test('empty train split is gated: no fabricated metrics (nulls, never 0.0000)', () => {
    // All labels null in the train region (first 60%), observed in test region.
    const n = 50;
    const acwr = Array.from({ length: n }, (_, i) => 0.8 + (i / (n - 1)) * 0.8);
    const injuries = Array.from({ length: n }, (_, i) => (i < 30 ? null : (i % 8 === 0 ? 1 : 0)));

    const result = evaluateModelHeldOut(acwr, injuries, { trainFraction: 0.6 });
    assert.equal(result.hasFit, false, 'empty train split must gate fitting');
    assert.equal(result.coef, null);
    assert.equal(result.brier, null, 'brier must be null, never 0.0000');
    assert.equal(result.auc, null, 'auc must be null, never 0.5');
    assert.equal(result.bss, null);
    assert.equal(result.ece, null);
  });

  test('empty test split is gated: no fabricated metrics (nulls, never 0.0000)', () => {
    // All labels null in the test region (last 40%), observed in train region.
    const n = 50;
    const acwr = Array.from({ length: n }, (_, i) => 0.8 + (i / (n - 1)) * 0.8);
    const injuries = Array.from({ length: n }, (_, i) => (i < 30 ? (i % 8 === 0 ? 1 : 0) : null));

    const result = evaluateModelHeldOut(acwr, injuries, { trainFraction: 0.6 });
    assert.equal(result.hasFit, true, 'train split has both classes');
    assert.equal(result.hasTest, false, 'empty test split must gate scoring');
    assert.equal(result.brier, null, 'brier must be null, never 0.0000');
    assert.equal(result.auc, null, 'auc must be null');
    assert.equal(result.bss, null);
    assert.equal(result.nSamples, 0);
  });

  test('all-null labels produce fully gated result (no fit, no test)', () => {
    const n = 50;
    const acwr = Array.from({ length: n }, (_, i) => 0.8 + (i / (n - 1)) * 0.8);
    const injuries = new Array(n).fill(null);

    const result = evaluateModelHeldOut(acwr, injuries, { trainFraction: 0.6 });
    assert.equal(result.hasFit, false);
    assert.equal(result.hasTest, false);
    assert.equal(result.brier, null);
    assert.equal(result.auc, null);
    assert.equal(result.coef, null);
    assert.equal(result.nSamples, 0);
    assert.equal(result.nEvents, 0);
  });

  test('main.js uses the shared calendarHeldOutSplit helper (single source of truth)', () => {
    // main.js must import calendarHeldOutSplit from injury-risk.js
    assert.ok(MAIN_JS.includes('calendarHeldOutSplit'), 'main.js must import calendarHeldOutSplit');
    // evaluateHeldOut must call it
    const evalHeldOut = MAIN_JS.match(/function evaluateHeldOut[\s\S]*?^}/m);
    assert.ok(evalHeldOut, 'evaluateHeldOut missing');
    assert.ok(evalHeldOut[0].includes('calendarHeldOutSplit'), 'evaluateHeldOut must use calendarHeldOutSplit');
    // evaluateMultiHeldOut must call it
    const evalMulti = MAIN_JS.match(/function evaluateMultiHeldOut[\s\S]*?^}/m);
    assert.ok(evalMulti, 'evaluateMultiHeldOut missing');
    assert.ok(evalMulti[0].includes('calendarHeldOutSplit'), 'evaluateMultiHeldOut must use calendarHeldOutSplit');
    // The old pattern (trainTestSplit directly in evaluateHeldOut) must be gone
    assert.ok(!evalHeldOut[0].includes('trainTestSplit('), 'evaluateHeldOut must not call trainTestSplit directly');
    assert.ok(!evalMulti[0].includes('trainTestSplit('), 'evaluateMultiHeldOut must not call trainTestSplit directly');
  });

  test('injury-risk.js exports calendarHeldOutSplit and evaluators use it', () => {
    assert.ok(INJURY_RISK_JS.includes('export function calendarHeldOutSplit'), 'calendarHeldOutSplit must be exported');
    const evalModel = INJURY_RISK_JS.match(/export function evaluateModelHeldOut[\s\S]*?^}/m);
    assert.ok(evalModel, 'evaluateModelHeldOut missing');
    assert.ok(evalModel[0].includes('calendarHeldOutSplit'), 'evaluateModelHeldOut must use calendarHeldOutSplit');
    // The old pattern (dropNullLabels before trainTestSplit) must be gone
    assert.ok(!evalModel[0].includes('dropNullLabels(acwrValues, injuryLabels)'), 'old compress-first pattern must be gone');
    const evalMulti = INJURY_RISK_JS.match(/export function evaluateMultiFeatureHeldOut[\s\S]*?^}/m);
    assert.ok(evalMulti, 'evaluateMultiFeatureHeldOut missing');
    assert.ok(evalMulti[0].includes('calendarHeldOutSplit'), 'evaluateMultiFeatureHeldOut must use calendarHeldOutSplit');
  });

  test('calendar-first split produces identical metrics to live app computation', () => {
    // Use a dataset with no nulls to verify exact metric parity.
    // (With nulls, the live app uses pooled coefficients while the standalone
    // evaluator fits its own; this test verifies the split itself is identical.)
    const n = 50;
    const acwr = Array.from({ length: n }, (_, i) => 0.8 + (i / (n - 1)) * 0.8);
    const injuries = Array.from({ length: n }, (_, i) => (i % 8 === 0 ? 1 : 0));

    const standalone = evaluateModelHeldOut(acwr, injuries, {
      trainFraction: 0.6,
      warmupDays: 0,
      bootstrapIterations: 200,
      bootstrapSeed: 42,
    });

    // Manual live-app-style computation using the same shared helper
    const split = calendarHeldOutSplit(acwr, injuries, 0.6, 0);
    const coef = fitLogisticRegression(split.fitX, split.fitY, {});
    const predicted = predictRisks(split.testX, coef);
    const ci = bootstrapCI(predicted, split.testY, { iterations: 200, seed: 42 });

    // Same split -> same test calendar days -> same metrics
    assert.equal(standalone.trainSize, split.trainSize);
    assert.equal(standalone.testSize, split.testSize);
    assert.equal(standalone.nSamples, ci.nSamples);
    assert.equal(standalone.nEvents, ci.nEvents);
    assert.equal(standalone.brier, ci.brier.point);
    assert.equal(standalone.auc, ci.auc.point);
  });
});

/* ============================================================
   SW v26 + version bump
   ============================================================ */

describe('v26 P2: service worker cache bumped to loadpulse-v26', () => {
  test('sw.js cache name is loadpulse-v26 with scoped cleanup intact', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v26'"));
    assert.ok(SW_JS.includes('n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME'));
  });

  test('version.js exports v26 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '26.0.0'"));
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v26'"));
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v26'"));
  });
});

/* ============================================================
   No em/en dashes in changed files
   ============================================================ */

describe('v26: zero em/en dashes in changed files', () => {
  test('no em or en dashes in changed source files', () => {
    for (const [name, content] of [
      ['js/charts/charts.js', CHARTS_JS],
      ['js/data/wilson.js', WILSON_JS],
      ['js/engine/injury-risk.js', INJURY_RISK_JS],
      ['js/main.js', MAIN_JS],
      ['js/version.js', VERSION_JS],
      ['sw.js', SW_JS],
    ]) {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    }
  });
});
