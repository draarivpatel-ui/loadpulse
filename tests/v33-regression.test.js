import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeSafeDailyLoadCeiling, describeShortfall, TARGET_RISK,
} from '../js/engine/optimizer.js';
import {
  getAllDatasets, computeFatigueSeries, computeMonotonySeries,
} from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import {
  buildMultiFeatureMatrix, trainTestSplit, fitMultiFeatureLogistic, dropNullLabels,
} from '../js/engine/injury-risk.js';
import { VERSION, VERSION_LABEL, CACHE_NAME } from '../js/version.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const EXPORT_JS = readFileSync(join(ROOT, 'js/ui/export.js'), 'utf8');
const OPTIMIZER_JS = readFileSync(join(ROOT, 'js/engine/optimizer.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');

/* ============================================================
   Pooled multi-feature fit mirroring js/main.js fitPooledMultiModel
   and riskLimits() exactly, so the gate is tested under the same
   conditions the live app runs in.
   ============================================================ */

const WARMUP_DAYS = 7;
const MULTI_FIT_OPTS = { learningRate: 0.1, iterations: 3000, l2: 0.01 };
const datasets = getAllDatasets();

function fitPooledMulti() {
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
  const [cleanX, cleanY] = dropNullLabels(allTrainX, allTrainY);
  const weights = fitMultiFeatureLogistic(cleanX, cleanY, MULTI_FIT_OPTS);
  return { weights, trainX: cleanX };
}

const pooled = fitPooledMulti();

function appLimits(overrides = {}) {
  return {
    targetRisk: TARGET_RISK,
    modelType: 'multi',
    weights: pooled.weights,
    trainingFeatures: pooled.trainX,
    l2: MULTI_FIT_OPTS.l2,
    ruleBasedOnly: true,
    modelGated: false,
    riskSupported: true,
    ...overrides,
  };
}

const guard = datasets.find((d) => d.id === 'bball-guard');

/* ============================================================
   P1 fix: saturated extrapolation scores must be flagged so every
   display can render N/A instead of a fabricated-looking percentage.
   ============================================================ */

describe('v33 P1: saturation gate flags extrapolated ceiling risk', () => {
  test('guard day 7 is flagged, days 1-6 are not', () => {
    const res = computeSafeDailyLoadCeiling(guard.loads, { days: 7, ...appLimits() });
    assert.equal(res.ceilings.length, 7);
    for (let i = 0; i < 6; i++) {
      assert.equal(res.ceilings[i].riskExtrapolated, false, `day ${i + 1} should not be flagged`);
    }
    assert.equal(res.ceilings[6].riskExtrapolated, true, 'day 7 must be flagged (saturated monotony extrapolation)');
  });

  test('every demo athlete flags exactly its saturated day 7', () => {
    for (const ds of datasets) {
      const res = computeSafeDailyLoadCeiling(ds.loads, { days: 7, ...appLimits() });
      const flagged = res.ceilings.filter((c) => c.riskExtrapolated).map((c) => c.day);
      assert.deepEqual(flagged, [7], `${ds.id} should flag only day 7, got ${JSON.stringify(flagged)}`);
    }
  });

  test('gate is deterministic across calls', () => {
    const a = computeSafeDailyLoadCeiling(guard.loads, { days: 7, ...appLimits() });
    const b = computeSafeDailyLoadCeiling(guard.loads, { days: 7, ...appLimits() });
    assert.deepEqual(
      a.ceilings.map((c) => c.riskExtrapolated),
      b.ceilings.map((c) => c.riskExtrapolated),
    );
  });

  test('flagged entries still emit the raw score for audit next to the flag', () => {
    const res = computeSafeDailyLoadCeiling(guard.loads, { days: 7, ...appLimits() });
    const d7 = res.ceilings[6];
    assert.equal(typeof d7.predictedRisk, 'number');
    assert.equal(typeof d7.predictedRiskUpper95, 'number');
    assert.ok(d7.predictedRisk > 0.5, 'the raw saturated score stays auditable');
    assert.equal(typeof d7.restRiskExtrapolated, 'boolean');
  });

  test('rule-based outputs are untouched by the gate (film invariants)', () => {
    const res = computeSafeDailyLoadCeiling(guard.loads, { days: 7, ...appLimits() });
    const loads = res.ceilings.map((c) => c.ceilingLoad);
    assert.deepEqual(loads, [206, 368.6, 368.6, 368.6, 368.6, 368.6, 368.6]);
    assert.ok(Math.abs(res.ceilings[6].projectedACWR - 0.846) < 0.001, 'day 7 projected ACWR stays 0.84 at display precision');
    assert.ok(res.ceilings.every((c) => c.withinTarget === true));
    assert.equal(res.allWithinTarget, true);
  });

  test('riskSupported false keeps every risk field null and every flag false', () => {
    const res = computeSafeDailyLoadCeiling(guard.loads, {
      days: 7,
      ...appLimits({ riskSupported: false }),
    });
    for (const c of res.ceilings) {
      assert.equal(c.predictedRisk, null);
      assert.equal(c.predictedRiskUpper95, null);
      assert.equal(c.riskExtrapolated, false);
      assert.equal(c.restRiskExtrapolated, false);
    }
  });

  test(' composer-style riskSupported false call emits no flags', () => {
    // js/load-composer.js ceilingAfter() calls with riskSupported: false and
    // no weights; the gate must stay inert there.
    const res = computeSafeDailyLoadCeiling([...guard.loads, 206], {
      days: 1,
      ruleBasedOnly: true,
      riskSupported: false,
    });
    assert.equal(res.ceilings[0].riskExtrapolated, false);
    assert.equal(res.ceilings[0].predictedRisk, null);
  });
});

describe('v33 P1: describeShortfall renders flagged risk as N/A', () => {
  test('extrapolated rest risk renders risk N/A, never a percentage', () => {
    const msg = describeShortfall({
      fallbackAction: 'full_rest',
      restRisk: 0.99,
      restACWR: 1.4,
      restRiskExtrapolated: true,
    });
    assert.ok(msg.includes('yields risk N/A'), `expected risk N/A in: ${msg}`);
    assert.ok(!msg.includes('99.0% risk'), `must not quote a saturated percentage: ${msg}`);
  });

  test('in-range risk still renders as a percentage', () => {
    const msg = describeShortfall({
      fallbackAction: 'full_rest',
      restRisk: 0.25,
      restACWR: 1.4,
      restRiskExtrapolated: false,
    });
    assert.ok(msg.includes('% risk'), `expected a percentage in: ${msg}`);
  });

  test('extrapolated chosen-load risk renders risk N/A in the recovery branch', () => {
    const msg = describeShortfall({
      fallbackAction: 'recovery',
      fallbackLoad: 100,
      ceilingLoad: 100,
      predictedRisk: 0.999,
      projectedACWR: 1.35,
      riskExtrapolated: true,
      restRisk: 0.5,
      restACWR: 1.2,
      restRiskExtrapolated: false,
    });
    assert.ok(msg.includes('risk N/A'), `expected risk N/A in: ${msg}`);
    assert.ok(!msg.includes('99.9% risk'), `must not quote the saturated score: ${msg}`);
  });
});

/* ============================================================
   UI and export wiring for the gate
   ============================================================ */

describe('v33 P1: UI renders flagged cells as N/A with an explanation', () => {
  test('main.js gates the risk cell on the extrapolation flag', () => {
    assert.ok(MAIN_JS.includes('riskExtrapolated'), 'main.js must read riskExtrapolated');
    assert.ok(
      MAIN_JS.includes('extrapolated || v === null || v === undefined'),
      'main.js riskCell must render N/A for flagged scores',
    );
  });

  test('main.js suppresses danger styling for flagged cells', () => {
    assert.ok(
      MAIN_JS.includes('!c.riskExtrapolated && c.predictedRiskUpper95'),
      'riskExceeds must exclude flagged cells so they keep neutral styling',
    );
  });

  test('main.js explains the N/A cells next to the table', () => {
    assert.ok(
      MAIN_JS.includes('outside the range of scores the model produced on its training data'),
      'main.js must footnote why flagged cells show N/A',
    );
    assert.ok(MAIN_JS.includes('anyExtrapolated'), 'main.js must detect flagged days');
  });

  test('export.js carries the flag next to the raw score', () => {
    assert.ok(EXPORT_JS.includes('risk_extrapolated'), 'JSON export must include risk_extrapolated');
    assert.ok(EXPORT_JS.includes('!!c.riskExtrapolated'), 'export flag must coerce to boolean');
  });

  test('optimizer.js implements the training-logit envelope gate', () => {
    assert.ok(OPTIMIZER_JS.includes('outsideTrainEta'), 'engine must compute the training logit envelope');
    assert.ok(OPTIMIZER_JS.includes('trainEtaLo'), 'engine must track the training logit range');
  });
});

/* ============================================================
   Version bump hygiene (v32 -> v33)
   ============================================================ */

describe('v33 regression: SW cache version loadpulse-v37 (bumped in v36 hardening)', () => {
  test('sw.js CACHE_NAME is loadpulse-v37', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v37'"), 'sw.js must use loadpulse-v37');
    assert.ok(!SW_JS.includes("'loadpulse-v35'"), 'sw.js must not reference loadpulse-v35');
    assert.ok(SW_JS.includes('startsWith(CACHE_PREFIX)'), 'cleanup must filter by prefix');
  });

  test('version.js exports v33 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '33.0.0'"), 'version.js must export 33.0.0');
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v33'"), 'version.js must export v33');
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v37'"), 'version.js must export loadpulse-v37');
    assert.equal(VERSION, '33.0.0');
    assert.equal(VERSION_LABEL, 'v33');
    assert.equal(CACHE_NAME, 'loadpulse-v37');
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '33.0.0');
  });
});

describe('v33 hygiene: zero em/en dashes in changed source files', () => {
  const changed = [
    'js/engine/optimizer.js',
    'js/main.js',
    'js/ui/export.js',
    'sw.js',
    'js/version.js',
  ];
  for (const f of changed) {
    test(`${f} has no em dash or en dash`, () => {
      const content = readFileSync(join(ROOT, f), 'utf8');
      assert.ok(!content.includes('\u2014'), `${f} must not contain em dash`);
      assert.ok(!content.includes('\u2013'), `${f} must not contain en dash`);
    });
  }

  test('new UI footnote adds no external URL', () => {
    const footnote = 'N/A risk cells fall outside the range of scores the model produced on its training data';
    assert.ok(MAIN_JS.includes(footnote));
    assert.ok(!footnote.includes('http'), 'footnote must not contain a URL');
  });
});
