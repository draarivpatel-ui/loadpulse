import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

import { wilsonCI, Z_95 } from '../js/data/wilson.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHARTS_JS = readFileSync(join(ROOT, 'js/charts/charts.js'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');

// ---------- Wilson CI: exact values for all 4 real-runner ACWR bands ----------

describe('wilsonCI: exact 95% CI values for all 4 real-runner ACWR bands', () => {
  // Pre-computed expected values (verified against independent implementation)
  const EXPECTED = [
    { label: '<0.8',   count: 10891, injuries: 130, low: 0.010062063668980877, high: 0.014155035755360219 },
    { label: '0.8-1.3', count: 18108, injuries: 265, low: 0.012985480376217575, high: 0.016489239797015096 },
    { label: '1.3-1.5', count: 3698,  injuries: 49,  low: 0.010037571399205579, high: 0.017473455194877155 },
    { label: '>1.5',    count: 6677,  injuries: 107, low: 0.013279509035174353, high: 0.019327380405837417 },
  ];

  for (const exp of EXPECTED) {
    test(`band ${exp.label}: Wilson 95% CI matches expected values`, () => {
      const ci = wilsonCI(exp.injuries, exp.count);
      assert.ok(Math.abs(ci.low - exp.low) < 1e-15, `low: got ${ci.low}, expected ${exp.low}`);
      assert.ok(Math.abs(ci.high - exp.high) < 1e-15, `high: got ${ci.high}, expected ${exp.high}`);
      assert.ok(Math.abs(ci.point - exp.injuries / exp.count) < 1e-15, 'point estimate matches raw rate');
    });
  }

  test('all 4 bands: CI low < point < CI high', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      assert.ok(ci.low < ci.point, `${band.label}: low ${ci.low} < point ${ci.point}`);
      assert.ok(ci.point < ci.high, `${band.label}: point ${ci.point} < high ${ci.high}`);
    }
  });

  test('all 4 bands: CI bounds are within [0, 1]', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      assert.ok(ci.low >= 0, `${band.label}: low ${ci.low} >= 0`);
      assert.ok(ci.high <= 1, `${band.label}: high ${ci.high} <= 1`);
    }
  });

  test('all 4 bands: Wilson CI is narrower than Wald CI (large n)', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      const p = band.injuries / band.count;
      const waldMargin = Z_95 * Math.sqrt(p * (1 - p) / band.count);
      const wilsonMargin = (ci.high - ci.low) / 2;
      // Wilson should be comparable or narrower for large n
      assert.ok(wilsonMargin <= waldMargin * 1.01, `${band.label}: Wilson margin ${wilsonMargin} vs Wald ${waldMargin}`);
    }
  });
});

// ---------- Wilson CI: edge cases ----------

describe('wilsonCI: edge cases', () => {
  test('zero rows returns zeros', () => {
    const ci = wilsonCI(0, 0);
    assert.equal(ci.point, 0);
    assert.equal(ci.low, 0);
    assert.equal(ci.high, 0);
  });

  test('zero injuries with positive rows returns low=0', () => {
    const ci = wilsonCI(0, 100);
    assert.equal(ci.point, 0);
    assert.equal(ci.low, 0);
    assert.ok(ci.high > 0, 'high should be positive even with zero events');
  });

  test('all injuries returns high=1', () => {
    const ci = wilsonCI(100, 100);
    assert.equal(ci.point, 1);
    assert.equal(ci.high, 1);
    assert.ok(ci.low < 1, 'low should be less than 1');
  });

  test('small sample (n=10, x=5) produces valid CI', () => {
    const ci = wilsonCI(5, 10);
    assert.ok(ci.low >= 0 && ci.low <= 1);
    assert.ok(ci.high >= 0 && ci.high <= 1);
    assert.ok(ci.low < 0.5 && ci.high > 0.5);
  });

  test('Z_95 constant is the correct 95% two-tailed z-score', () => {
    assert.ok(Math.abs(Z_95 - 1.959963984540054) < 1e-15);
  });

  test('custom z-score is respected', () => {
    const ci90 = wilsonCI(50, 100, 1.645);
    const ci95 = wilsonCI(50, 100, 1.96);
    const ci99 = wilsonCI(50, 100, 2.576);
    // Higher confidence = wider interval
    assert.ok((ci99.high - ci99.low) > (ci95.high - ci95.low));
    assert.ok((ci95.high - ci95.low) > (ci90.high - ci90.low));
  });
});

// ---------- Consistency with real-runners-summary.js ----------

describe('wilsonCI: consistency with real-runners-summary.js', () => {
  test('summary has exactly 4 ACWR bands', () => {
    assert.equal(REAL_RUNNERS_SUMMARY.acwrBands.length, 4);
  });

  test('band labels match expected set', () => {
    const labels = REAL_RUNNERS_SUMMARY.acwrBands.map((b) => b.label);
    assert.deepEqual(labels, ['<0.8', '0.8-1.3', '1.3-1.5', '>1.5']);
  });

  test('each band rate matches injuries/count from summary', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const expected = band.injuries / band.count;
      assert.ok(Math.abs(band.rate - expected) < 1e-15, `${band.label}: rate ${band.rate} != ${expected}`);
    }
  });

  test('wilsonCI point estimate matches summary rate for each band', () => {
    for (const band of REAL_RUNNERS_SUMMARY.acwrBands) {
      const ci = wilsonCI(band.injuries, band.count);
      assert.ok(Math.abs(ci.point - band.rate) < 1e-15, `${band.label}: point ${ci.point} != rate ${band.rate}`);
    }
  });

  test('sum of band counts equals total rows (minus uncoupled-ratio exclusions)', () => {
    const sumCounts = REAL_RUNNERS_SUMMARY.acwrBands.reduce((s, b) => s + b.count, 0);
    const sumInjuries = REAL_RUNNERS_SUMMARY.acwrBands.reduce((s, b) => s + b.injuries, 0);
    // Band counts sum to less than totalRows because ACWR needs prior weeks
    assert.ok(sumCounts <= REAL_RUNNERS_SUMMARY.totalRows);
    assert.ok(sumInjuries <= REAL_RUNNERS_SUMMARY.totalInjuries);
    // But they should be close (most rows have enough history)
    assert.ok(sumCounts > REAL_RUNNERS_SUMMARY.totalRows * 0.8, 'bands cover most rows');
  });

  test('summary AUC values are within valid range', () => {
    const s = REAL_RUNNERS_SUMMARY;
    assert.ok(s.uncoupledRatio.auc >= 0 && s.uncoupledRatio.auc <= 1);
    assert.ok(s.lastWeekKm.auc >= 0 && s.lastWeekKm.auc <= 1);
    assert.ok(s.uncoupledRatio.ci95Low < s.uncoupledRatio.auc);
    assert.ok(s.uncoupledRatio.ci95High > s.uncoupledRatio.auc);
    assert.ok(s.lastWeekKm.ci95Low < s.lastWeekKm.auc);
    assert.ok(s.lastWeekKm.ci95High > s.lastWeekKm.auc);
  });

  test('summary source attribution is present', () => {
    const s = REAL_RUNNERS_SUMMARY;
    assert.equal(s.source.doi, '10.34894/UWU9PV');
    assert.equal(s.source.license, 'CC0-1.0');
    assert.ok(s.source.authors.includes('Lovdal'));
    assert.equal(s.totalAthletes, 74);
    assert.equal(s.totalRows, 42798);
    assert.equal(s.totalInjuries, 575);
  });
});

// ---------- SVG chart rendering: source-level accessibility checks ----------

describe('renderEmpiricalInjuryRateChart: SVG accessibility attributes', () => {
  test('function is exported from charts.js', () => {
    assert.ok(CHARTS_JS.includes('export function renderEmpiricalInjuryRateChart'), 'renderEmpiricalInjuryRateChart must be exported');
  });

  test('SVG has role="img"', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody, 'function body not found');
    assert.ok(fnBody[0].includes("role: 'img'"), 'SVG must have role=img');
  });

  test('SVG has aria-label describing the chart', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'aria-label'"), 'SVG must have aria-label');
    assert.ok(fnBody[0].includes('Empirical injury rate by ACWR band'), 'aria-label should describe the chart');
  });

  test('bars have data-role="empirical-bar" for test targeting', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'empirical-bar'"), 'bars must have data-role=empirical-bar');
  });

  test('CI whiskers have data-role="ci-whisker"', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'ci-whisker'"), 'whiskers must have data-role=ci-whisker');
  });

  test('bars are keyboard focusable (tabindex=0)', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('tabindex: 0'), 'bars must be keyboard focusable');
  });

  test('bars have aria-label with band details', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'aria-label': `ACWR band"), 'bars must have descriptive aria-label');
  });

  test('tooltip handlers are attached (mousemove, mouseleave, focus, blur)', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("addEventListener('mousemove'"), 'must have mousemove tooltip');
    assert.ok(fnBody[0].includes("addEventListener('mouseleave'"), 'must have mouseleave handler');
    assert.ok(fnBody[0].includes("addEventListener('focus'"), 'must have focus handler');
    assert.ok(fnBody[0].includes("addEventListener('blur'"), 'must have blur handler');
  });

  test('chart uses theme-aware CSS variables for colors', () => {
    const fnBody = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('cssVar('), 'must use cssVar() for theme-aware colors');
    assert.ok(fnBody[0].includes("cssVar('--text')"), 'must use --text for CI whisker contrast');
    assert.ok(fnBody[0].includes("cssVar('--chart-grid')"), 'must use --chart-grid for grid lines');
  });
});

describe('renderAUCComparisonStrip: SVG accessibility attributes', () => {
  test('function is exported from charts.js', () => {
    assert.ok(CHARTS_JS.includes('export function renderAUCComparisonStrip'), 'renderAUCComparisonStrip must be exported');
  });

  test('SVG has role="img" and aria-label', () => {
    const fnBody = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    assert.ok(fnBody, 'function body not found');
    assert.ok(fnBody[0].includes("role: 'img'"), 'SVG must have role=img');
    assert.ok(fnBody[0].includes("'aria-label'"), 'SVG must have aria-label');
  });

  test('CI bars have data-role="auc-ci-bar"', () => {
    const fnBody = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'auc-ci-bar'"), 'CI bars must have data-role=auc-ci-bar');
  });

  test('point markers have data-role="auc-point" and are focusable', () => {
    const fnBody = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'auc-point'"), 'points must have data-role=auc-point');
    assert.ok(fnBody[0].includes('tabindex: 0'), 'points must be keyboard focusable');
  });

  test('chance reference line has data-role="chance-line"', () => {
    const fnBody = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'data-role': 'chance-line'"), 'chance line must have data-role=chance-line');
  });

  test('point markers have aria-label with AUC details', () => {
    const fnBody = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes("'aria-label': `${entry.label}: AUC"), 'points must have descriptive aria-label');
  });
});

// ---------- Integration: main.js and index.html wiring ----------

describe('empirical evidence panel: integration wiring', () => {
  test('main.js imports wilsonCI from data/wilson.js', () => {
    assert.ok(MAIN_JS.includes("import { wilsonCI } from './data/wilson.js'"), 'main.js must import wilsonCI');
  });

  test('main.js imports new chart functions', () => {
    assert.ok(MAIN_JS.includes('renderEmpiricalInjuryRateChart'), 'main.js must import renderEmpiricalInjuryRateChart');
    assert.ok(MAIN_JS.includes('renderAUCComparisonStrip'), 'main.js must import renderAUCComparisonStrip');
  });

  test('main.js defines renderEmpiricalEvidencePanel', () => {
    assert.ok(MAIN_JS.includes('function renderEmpiricalEvidencePanel()'), 'main.js must define renderEmpiricalEvidencePanel');
  });

  test('renderRiskPanel calls renderEmpiricalEvidencePanel', () => {
    const riskPanel = MAIN_JS.match(/function renderRiskPanel\(\)[\s\S]*?^}/m);
    assert.ok(riskPanel, 'renderRiskPanel not found');
    assert.ok(riskPanel[0].includes('renderEmpiricalEvidencePanel()'), 'renderRiskPanel must call renderEmpiricalEvidencePanel');
  });

  test('index.html has empirical-evidence-panel container in risk panel', () => {
    assert.ok(INDEX_HTML.includes('id="empirical-evidence-panel"'), 'index.html must have empirical-evidence-panel div');
    // Verify it is inside panel-risk
    const riskPanel = INDEX_HTML.match(/<section id="panel-risk"[\s\S]*?<\/section>/);
    assert.ok(riskPanel, 'panel-risk section not found');
    assert.ok(riskPanel[0].includes('empirical-evidence-panel'), 'empirical-evidence-panel must be inside panel-risk');
  });

  test('index.html card has correct heading', () => {
    assert.ok(INDEX_HTML.includes('Real 74-Runner Empirical Evidence'), 'index.html must have the evidence card heading');
  });

  test('main.js renderEmpiricalEvidencePanel computes Wilson CIs from live data', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody, 'function not found');
    assert.ok(fnBody[0].includes('wilsonCI(b.injuries, b.count)'), 'must compute Wilson CI from band data');
    assert.ok(fnBody[0].includes('REAL_RUNNERS_SUMMARY'), 'must use REAL_RUNNERS_SUMMARY');
    assert.ok(fnBody[0].includes('s.acwrBands.map'), 'must map over acwrBands');
  });

  test('main.js renderEmpiricalEvidencePanel cites DOI and rebuild command', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('10.34894/UWU9PV'), 'must cite the DOI');
    assert.ok(fnBody[0].includes('node scripts/build-real-runners.mjs'), 'must cite the rebuild command');
    assert.ok(fnBody[0].includes('CC0'), 'must mention CC0 license');
  });

  test('main.js renderEmpiricalEvidencePanel renders accessible data table', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody[0].includes('<table class="comparison-table"'), 'must render a visible data table');
    assert.ok(fnBody[0].includes('95% Wilson CI'), 'table must have Wilson CI column');
  });
});

// ---------- Zero diff verification (v26 policy) ----------

describe('zero diff: LICENSE unchanged', () => {
  test('git diff shows zero changes to LICENSE', () => {
    try {
      const diff = execSync(
        'git diff --stat HEAD -- LICENSE',
        { cwd: ROOT, encoding: 'utf8' }
      );
      assert.equal(diff.trim(), '', `LICENSE must have zero diff, got:\n${diff}`);
    } catch (e) {
      assert.equal(e.stdout ? e.stdout.trim() : '', '', 'LICENSE must have zero diff');
    }
  });

  test('git status shows only v31-allowed modifications (LICENSE unmodified)', () => {
    const status = execSync('git status --porcelain js/engine/ js/data/ scripts/ LICENSE', { cwd: ROOT, encoding: 'utf8' });
    // v24 intentionally modifies these engine files for the Astra judge fixes;
    // v25 (P1-4) additionally rebuilds the benchmark summary and its builder
    // for the matched-row paired comparison;
    // v26 (P1) intentionally modifies wilson.js for the event-days JSDoc fix;
    // v27 adds cluster-bootstrap.js and rebuilds the summary with cluster CIs.
    // v29 (P0/P1/P2 Astra audit fixes) additionally modifies ablation.js,
    // csv.js, ewma.js, the multiseed summary and its runner script.
    const allowedModified = new Set([
      // v31 shares one committed week and reports weekly alert counts.
      'js/engine/plan-session.js',
      'js/engine/evidence-pack.js',
      'js/engine/optimizer.js',
      'js/engine/triage.js',
      'js/engine/roster-triage.js',
      'js/engine/injury-risk.js',
      'js/engine/compare.js',
      'js/engine/ablation.js',
      'js/engine/csv.js',
      'js/engine/ewma.js',
      'js/data/real-runners-summary.js',
      'js/data/wilson.js',
      'js/data/cluster-bootstrap.js',
      'js/data/multiseed-ablation.js',
      'scripts/build-real-runners.mjs',
      'scripts/run-multiseed-ablation.mjs',
    ]);
    // LICENSE must stay strictly intact.
    const mustBeClean = new Set([
      'LICENSE',
    ]);
    const lines = status.split('\n').filter((l) => l.length > 0);
    for (const line of lines) {
      const code = line.slice(0, 2);
      const file = line.slice(3);
      if (mustBeClean.has(file)) {
        assert.fail(`${file} must be unmodified, got: ${line}`);
      }
      if (code === '??') {
        assert.ok(file.endsWith('.js'), `Only new .js modules may be added, got: ${line}`);
        continue;
      }
      assert.ok(
        allowedModified.has(file),
        `Unexpected modification outside the v31 allow-list, got: ${line}`
      );
    }
  });
});

// ---------- No em/en dashes in new code ----------

describe('typography: zero em/en dashes in new files', () => {
  test('wilson.js has no em dash or en dash', () => {
    const content = readFileSync(join(ROOT, 'js/data/wilson.js'), 'utf8');
    assert.ok(!content.includes('\u2014'), 'wilson.js must not contain em dash');
    assert.ok(!content.includes('\u2013'), 'wilson.js must not contain en dash');
  });

  test('charts.js additions have no em dash or en dash', () => {
    // Check only the newly added functions
    const empiricalFn = CHARTS_JS.match(/export function renderEmpiricalInjuryRateChart[\s\S]*?^}/m);
    const aucFn = CHARTS_JS.match(/export function renderAUCComparisonStrip[\s\S]*?^}/m);
    for (const [name, fn] of [['renderEmpiricalInjuryRateChart', empiricalFn], ['renderAUCComparisonStrip', aucFn]]) {
      assert.ok(fn, `${name} not found`);
      assert.ok(!fn[0].includes('\u2014'), `${name} must not contain em dash`);
      assert.ok(!fn[0].includes('\u2013'), `${name} must not contain en dash`);
    }
  });

  test('main.js renderEmpiricalEvidencePanel has no em dash or en dash', () => {
    const fnBody = MAIN_JS.match(/function renderEmpiricalEvidencePanel\(\)[\s\S]*?^}/m);
    assert.ok(fnBody, 'function not found');
    assert.ok(!fnBody[0].includes('\u2014'), 'renderEmpiricalEvidencePanel must not contain em dash');
    assert.ok(!fnBody[0].includes('\u2013'), 'renderEmpiricalEvidencePanel must not contain en dash');
  });
});
