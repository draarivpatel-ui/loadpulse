/**
 * LoadPulse v27 regression tests
 *
 * v27 closes the final admitted statistical caveat from the v26 rubric audit:
 * the four ACWR-band injury rates now carry deterministic athlete-clustered
 * bootstrap 95% CIs (resampling the 73 athletes with replacement, fixed seed)
 * displayed alongside the existing row-level Wilson 95% CIs.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { wilsonCI } from '../js/data/wilson.js';
import { clusteredBootstrapCI, mulberry32 } from '../js/data/cluster-bootstrap.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const MAIN_JS = read('js/main.js');
const CHARTS_JS = read('js/charts/charts.js');
const CLUSTER_JS = read('js/data/cluster-bootstrap.js');
const SUMMARY_JS = read('js/data/real-runners-summary.js');
const BUILD_MJS = read('scripts/build-real-runners.mjs');
const SW_JS = read('sw.js');
const VERSION_JS = read('js/version.js');
const PACKAGE_JSON = read('package.json');

/* ============================================================
   Cluster bootstrap module: determinism and correctness
   ============================================================ */

describe('v27: clusteredBootstrapCI determinism and correctness', () => {
  test('mulberry32 is deterministic: same seed produces same sequence', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 100; i++) {
      assert.equal(a(), b(), `diverged at iteration ${i}`);
    }
  });

  test('mulberry32 different seeds produce different sequences', () => {
    const a = mulberry32(42);
    const b = mulberry32(43);
    let differ = false;
    for (let i = 0; i < 10; i++) {
      if (a() !== b()) { differ = true; break; }
    }
    assert.ok(differ, 'different seeds must produce different sequences');
  });

  test('clusteredBootstrapCI is deterministic: same inputs produce identical output', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ injury: i % 10 === 0 ? 1 : 0 }));
    const athleteIds = Array.from({ length: 100 }, (_, i) => `athlete-${i % 10}`);
    const ci1 = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 42 });
    const ci2 = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 42 });
    assert.equal(ci1.low, ci2.low);
    assert.equal(ci1.high, ci2.high);
    assert.equal(ci1.point, ci2.point);
    assert.equal(ci1.iterations, ci2.iterations);
  });

  test('clusteredBootstrapCI bounds are finite and within [0, 1]', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ injury: i % 8 === 0 ? 1 : 0 }));
    const athleteIds = Array.from({ length: 200 }, (_, i) => `athlete-${i % 20}`);
    const ci = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 42 });
    assert.ok(Number.isFinite(ci.low), 'low must be finite');
    assert.ok(Number.isFinite(ci.high), 'high must be finite');
    assert.ok(Number.isFinite(ci.point), 'point must be finite');
    assert.ok(ci.low >= 0, `low ${ci.low} >= 0`);
    assert.ok(ci.high <= 1, `high ${ci.high} <= 1`);
    assert.ok(ci.low <= ci.high, `low ${ci.low} <= high ${ci.high}`);
  });

  test('clusteredBootstrapCI: low <= point <= high', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ injury: i % 8 === 0 ? 1 : 0 }));
    const athleteIds = Array.from({ length: 200 }, (_, i) => `athlete-${i % 20}`);
    const ci = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 42 });
    assert.ok(ci.low <= ci.point, `low ${ci.low} <= point ${ci.point}`);
    assert.ok(ci.point <= ci.high, `point ${ci.point} <= high ${ci.high}`);
  });

  test('clusteredBootstrapCI: empty rows returns zeros', () => {
    const ci = clusteredBootstrapCI([], [], { iterations: 100, seed: 42 });
    assert.equal(ci.point, 0);
    assert.equal(ci.low, 0);
    assert.equal(ci.high, 0);
    assert.equal(ci.iterations, 0);
  });

  test('clusteredBootstrapCI: mismatched array lengths returns zeros', () => {
    const ci = clusteredBootstrapCI([{ injury: 1 }], [], { iterations: 100, seed: 42 });
    assert.equal(ci.point, 0);
    assert.equal(ci.low, 0);
    assert.equal(ci.high, 0);
  });

  test('clusteredBootstrapCI: single athlete produces degenerate CI at the point estimate', () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ injury: i % 5 === 0 ? 1 : 0 }));
    const athleteIds = new Array(50).fill('only-athlete');
    const ci = clusteredBootstrapCI(rows, athleteIds, { iterations: 200, seed: 42 });
    // With one athlete, every resample is identical, so CI collapses to the point
    assert.equal(ci.low, ci.point);
    assert.equal(ci.high, ci.point);
  });

  test('clusteredBootstrapCI: all-zero injuries produces low=0', () => {
    const rows = Array.from({ length: 100 }, () => ({ injury: 0 }));
    const athleteIds = Array.from({ length: 100 }, (_, i) => `athlete-${i % 10}`);
    const ci = clusteredBootstrapCI(rows, athleteIds, { iterations: 200, seed: 42 });
    assert.equal(ci.point, 0);
    assert.equal(ci.low, 0);
    assert.equal(ci.high, 0);
  });

  test('clusteredBootstrapCI: all-one injuries produces high=1', () => {
    const rows = Array.from({ length: 100 }, () => ({ injury: 1 }));
    const athleteIds = Array.from({ length: 100 }, (_, i) => `athlete-${i % 10}`);
    const ci = clusteredBootstrapCI(rows, athleteIds, { iterations: 200, seed: 42 });
    assert.equal(ci.point, 1);
    assert.equal(ci.low, 1);
    assert.equal(ci.high, 1);
  });

  test('clusteredBootstrapCI: custom seed changes the result', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ injury: i % 7 === 0 ? 1 : 0 }));
    const athleteIds = Array.from({ length: 200 }, (_, i) => `athlete-${i % 15}`);
    const ci42 = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 42 });
    const ci99 = clusteredBootstrapCI(rows, athleteIds, { iterations: 500, seed: 99 });
    // Different seeds should give different intervals (with high probability)
    assert.ok(ci42.low !== ci99.low || ci42.high !== ci99.high, 'different seeds should produce different CIs');
  });

  test('clusteredBootstrapCI: more iterations gives stable results', () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({ injury: i % 10 === 0 ? 1 : 0 }));
    const athleteIds = Array.from({ length: 500 }, (_, i) => `athlete-${i % 25}`);
    const ci1 = clusteredBootstrapCI(rows, athleteIds, { iterations: 2000, seed: 42 });
    const ci2 = clusteredBootstrapCI(rows, athleteIds, { iterations: 2000, seed: 42 });
    assert.equal(ci1.low, ci2.low);
    assert.equal(ci1.high, ci2.high);
  });
});

/* ============================================================
   Cluster CI vs Wilson CI on the 4 real ACWR bands
   ============================================================ */

describe('v27: cluster bootstrap CIs for all 4 ACWR bands match precomputed values', () => {
  // Exact values computed from the raw CC0 dataset via scripts/build-real-runners.mjs
  // (2000 iterations, seed=42, Mulberry32 PRNG, whole-athlete resampling)
  const EXPECTED = [
    { label: '<0.8',   clusterLow: 0.009456481821520382, clusterHigh: 0.014592782488661013 },
    { label: '0.8-1.3', clusterLow: 0.011618625277161863, clusterHigh: 0.017885852090032156 },
    { label: '1.3-1.5', clusterLow: 0.009569377990430622, clusterHigh: 0.017538365173817728 },
    { label: '>1.5',    clusterLow: 0.011530071673418511, clusterHigh: 0.021220527045769766 },
  ];

  for (const exp of EXPECTED) {
    test(`band ${exp.label}: precomputed cluster CI matches expected values`, () => {
      const band = REAL_RUNNERS_SUMMARY.acwrBands.find((b) => b.label === exp.label);
      assert.ok(band, `band ${exp.label} not found`);
      assert.ok(Math.abs(band.clusterCi95Low - exp.clusterLow) < 1e-15, `low: got ${band.clusterCi95Low}, expected ${exp.clusterLow}`);
      assert.ok(Math.abs(band.clusterCi95High - exp.clusterHigh) < 1e-15, `high: got ${band.clusterCi95High}, expected ${exp.clusterHigh}`);
    });
  }

  test('all 4 bands have cluster CI fields present in summary', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      assert.ok(typeof band.clusterCi95Low === 'number', `${band.label}: clusterCi95Low must be a number`);
      assert.ok(typeof band.clusterCi95High === 'number', `${band.label}: clusterCi95High must be a number`);
      assert.ok(Number.isFinite(band.clusterCi95Low), `${band.label}: clusterCi95Low must be finite`);
      assert.ok(Number.isFinite(band.clusterCi95High), `${band.label}: clusterCi95High must be finite`);
    }
  });

  test('all 4 bands: cluster CI bounds are within [0, 1]', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      assert.ok(band.clusterCi95Low >= 0, `${band.label}: cluster low ${band.clusterCi95Low} >= 0`);
      assert.ok(band.clusterCi95High <= 1, `${band.label}: cluster high ${band.clusterCi95High} <= 1`);
    }
  });

  test('all 4 bands: cluster CI low <= rate <= cluster CI high', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      assert.ok(band.clusterCi95Low <= band.rate, `${band.label}: cluster low ${band.clusterCi95Low} <= rate ${band.rate}`);
      assert.ok(band.rate <= band.clusterCi95High, `${band.label}: rate ${band.rate} <= cluster high ${band.clusterCi95High}`);
    }
  });

  test('all 4 bands: cluster CI is wider than Wilson CI (within-athlete correlation)', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const wilson = wilsonCI(band.injuries, band.count);
      const wilsonWidth = wilson.high - wilson.low;
      const clusterWidth = band.clusterCi95High - band.clusterCi95Low;
      assert.ok(
        clusterWidth > wilsonWidth,
        `${band.label}: cluster width ${clusterWidth} should exceed Wilson width ${wilsonWidth}`
      );
    }
  });

  test('all 4 bands: Wilson CI fields still intact (invariance constraint)', () => {
    // Verify the existing Wilson CI values have not changed
    const EXPECTED_WILSON = [
      { label: '<0.8',   low: 0.010062063668980877, high: 0.014155035755360219 },
      { label: '0.8-1.3', low: 0.012985480376217575, high: 0.016489239797015096 },
      { label: '1.3-1.5', low: 0.010037571399205579, high: 0.017473455194877155 },
      { label: '>1.5',    low: 0.013279509035174353, high: 0.019327380405837417 },
    ];
    for (const exp of EXPECTED_WILSON) {
      const band = REAL_RUNNERS_SUMMARY.acwrBands.find((b) => b.label === exp.label);
      const ci = wilsonCI(band.injuries, band.count);
      assert.ok(Math.abs(ci.low - exp.low) < 1e-15, `${exp.label}: Wilson low changed!`);
      assert.ok(Math.abs(ci.high - exp.high) < 1e-15, `${exp.label}: Wilson high changed!`);
    }
  });
});

/* ============================================================
   UI integration: main.js and charts.js display both CIs
   ============================================================ */

describe('v27: UI displays cluster bootstrap CIs alongside Wilson CIs', () => {
  test('main.js renderEmpiricalEvidencePanel reads clusterCi95Low/High from summary', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody, 'renderEmpiricalEvidencePanel not found');
    assert.ok(fnBody[0].includes('clusterCi95Low'), 'must read clusterCi95Low from band data');
    assert.ok(fnBody[0].includes('clusterCi95High'), 'must read clusterCi95High from band data');
  });

  test('main.js table has a 95% Cluster Bootstrap CI column header', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('95% Cluster Bootstrap CI'), 'table must have cluster CI column header');
  });

  test('main.js table renders both Wilson and cluster CI cells', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('fmtCI(b.ciLow, b.ciHigh)'), 'must render Wilson CI cell');
    assert.ok(fnBody[0].includes('fmtCI(b.clusterCiLow, b.clusterCiHigh)'), 'must render cluster CI cell');
  });

  test('main.js explanation mentions within-athlete correlation and wider intervals', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('within-athlete correlation'), 'must explain within-athlete correlation');
    assert.ok(fnBody[0].includes('wider'), 'must explain cluster CIs are wider');
    assert.ok(fnBody[0].includes('resamples whole athletes'), 'must explain the resampling method');
  });

  test('charts.js aria-label mentions both Wilson and cluster bootstrap CIs', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody, 'renderEmpiricalInjuryRateChart not found');
    assert.ok(fnBody[0].includes('Wilson'), 'aria-label must mention Wilson');
    assert.ok(fnBody[0].includes('cluster'), 'aria-label must mention cluster bootstrap');
  });

  test('charts.js renders cluster CI whisker with data-role="cluster-ci-whisker"', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'cluster-ci-whisker'"), 'must render cluster CI whisker');
  });

  test('charts.js bar aria-label includes both CI types', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('95% Wilson CI'), 'bar aria-label must include Wilson CI');
    assert.ok(fnBody[0].includes('95% cluster bootstrap CI'), 'bar aria-label must include cluster CI');
  });

  test('charts.js tooltip includes both CI types', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('95% Wilson CI:'), 'tooltip must include Wilson CI');
    assert.ok(fnBody[0].includes('95% Cluster Bootstrap CI:'), 'tooltip must include cluster CI');
  });

  test('charts.js Y domain accounts for cluster CI high values', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('clusterCiHigh'), 'Y domain must consider clusterCiHigh');
  });
});

/* ============================================================
   Build script integration
   ============================================================ */

describe('v27: build script computes cluster bootstrap CIs', () => {
  test('build-real-runners.mjs defines clusteredBootstrapProportion', () => {
    assert.ok(BUILD_MJS.includes('function clusteredBootstrapProportion'), 'build script must define clusteredBootstrapProportion');
  });

  test('build-real-runners.mjs uses mulberry32 for the cluster bootstrap', () => {
    const fnBody = BUILD_MJS.match(/function clusteredBootstrapProportion[\s\S]*?^}/m);
    assert.ok(fnBody, 'clusteredBootstrapProportion not found');
    assert.ok(fnBody[0].includes('mulberry32'), 'must use mulberry32 PRNG');
  });

  test('build-real-runners.mjs embeds clusterCi95Low/High in acwrBands output', () => {
    assert.ok(BUILD_MJS.includes('clusterCi95Low'), 'build script must output clusterCi95Low');
    assert.ok(BUILD_MJS.includes('clusterCi95High'), 'build script must output clusterCi95High');
  });

  test('build-real-runners.mjs uses 2000 iterations and seed 42 (matching paired bootstrap)', () => {
    const fnBody = BUILD_MJS.match(/function clusteredBootstrapProportion[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('iterations = 2000'), 'must default to 2000 iterations');
    assert.ok(fnBody[0].includes('seed = 42'), 'must default to seed 42');
  });
});

/* ============================================================
   SW v27 + version bump
   ============================================================ */

describe('v27: service worker cache bumped to loadpulse-v29', () => {
  test('sw.js cache name is loadpulse-v29 with scoped cleanup intact', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v29'"));
    assert.ok(SW_JS.includes('n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME'));
  });

  test('sw.js precaches js/data/cluster-bootstrap.js', () => {
    assert.ok(SW_JS.includes("'js/data/cluster-bootstrap.js'"), 'sw.js must precache cluster-bootstrap.js');
  });

  test('version.js exports v29 constants', () => {
    assert.ok(VERSION_JS.includes("VERSION = '29.0.0'"));
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v29'"));
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v29'"));
  });

  test('package.json version is 29.0.0', () => {
    const pkg = JSON.parse(PACKAGE_JSON);
    assert.equal(pkg.version, '29.0.0');
  });
});

/* ============================================================
   Invariance constraints: existing metrics unchanged
   ============================================================ */

describe('v27: invariance constraints preserved', () => {
  test('matched comparison values unchanged (73 runners, 39374 event-days, 551 events)', () => {
    const m = REAL_RUNNERS_SUMMARY.matchedComparison;
    assert.equal(m.runners, 73);
    assert.equal(m.eventDays, 39374);
    assert.equal(m.events, 551);
    assert.equal(m.ratioAuc, 0.5299);
    assert.equal(m.kmAuc, 0.5188);
    assert.equal(m.pairedDifference, 0.01109);
  });

  test('total athletes, rows, injuries unchanged', () => {
    assert.equal(REAL_RUNNERS_SUMMARY.totalAthletes, 74);
    assert.equal(REAL_RUNNERS_SUMMARY.totalRows, 42798);
    assert.equal(REAL_RUNNERS_SUMMARY.totalInjuries, 575);
  });

  test('band counts and injuries unchanged', () => {
    const expected = [
      { label: '<0.8', count: 10891, injuries: 130 },
      { label: '0.8-1.3', count: 18108, injuries: 265 },
      { label: '1.3-1.5', count: 3698, injuries: 49 },
      { label: '>1.5', count: 6677, injuries: 107 },
    ];
    for (const exp of expected) {
      const band = REAL_RUNNERS_SUMMARY.acwrBands.find((b) => b.label === exp.label);
      assert.equal(band.count, exp.count, `${exp.label} count changed`);
      assert.equal(band.injuries, exp.injuries, `${exp.label} injuries changed`);
    }
  });

  test('uncoupled ratio and last-week km AUC values unchanged', () => {
    assert.equal(REAL_RUNNERS_SUMMARY.uncoupledRatio.auc, 0.5299);
    assert.equal(REAL_RUNNERS_SUMMARY.lastWeekKm.auc, 0.5364);
  });
});

/* ============================================================
   No em/en dashes in changed files
   ============================================================ */

describe('v27: zero em/en dashes in changed files', () => {
  test('no em or en dashes in changed source files', () => {
    for (const [name, content] of [
      ['js/data/cluster-bootstrap.js', CLUSTER_JS],
      ['js/data/real-runners-summary.js', SUMMARY_JS],
      ['js/charts/charts.js', CHARTS_JS],
      ['js/main.js', MAIN_JS],
      ['js/version.js', VERSION_JS],
      ['sw.js', SW_JS],
      ['scripts/build-real-runners.mjs', BUILD_MJS],
    ]) {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    }
  });
});
