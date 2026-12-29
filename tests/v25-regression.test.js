/**
 * LoadPulse v25 regression tests
 *
 * One targeted regression test group per Astra High AQX 5.0 tough-judge
 * finding fixed in v25 (P1-1 through P1-5, P2-1 through P2-4).
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  bootstrapCI, labelStats, evaluateModelHeldOut, evaluateMultiFeatureHeldOut,
  buildMultiFeatureMatrix, dropNullLabels,
} from '../js/engine/injury-risk.js';
import {
  suggestTaper, validatePlan, computeSafeDailyLoadCeiling, computePersonalCap,
  computePreSpikeMedian, describeShortfall,
} from '../js/engine/optimizer.js';
import { computeTaperProjection } from '../js/taper.js';
import { computeRTPProjection, buildRTPCsv, computeAllProtocols, RTP_PROTOCOL_IDS } from '../js/rtp.js';
import { priorityScore, computeHeadToHead } from '../js/engine/compare.js';
import { buildReport } from '../js/ui/export.js';
import { buildPrintSheetModel } from '../js/ui/print-sheet.js';
import { REAL_RUNNERS_SUMMARY } from '../js/data/real-runners-summary.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { banister } from '../js/engine/banister.js';
import { computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const MAIN_JS = read('js/main.js');
const SW_JS = read('sw.js');
const VERSION_JS = read('js/version.js');
const DEMO_JS = read('js/ui/demo.js');
const RTP_CHART_JS = read('js/charts/rtp-chart.js');
const PRINT_SHEET_JS = read('js/ui/print-sheet.js');
const COMPARE_JS = read('js/engine/compare.js');
const BUILD_SCRIPT = read('scripts/build-real-runners.mjs');
const README = read('README.md');
const DEVPOST = read('DEVPOST_SUBMISSION_PACK.md');

const LIMITS = {
  targetRisk: 0.2,
  modelType: 'multi',
  weights: [0, 0, 0, 0, 0],
  l2: 0.01,
  ruleBasedOnly: true,
  modelGated: false,
};

/* ============================================================
   P1-1: no invented risk estimates on blank & partial outcomes
   ============================================================ */

describe('v25 P1-1: unsupported outcomes never yield invented risk numbers', () => {
  test('labelStats counts observed outcomes and classes', () => {
    assert.deepEqual(labelStats([0, 1, null, 1, undefined]), { observed: 3, events: 2, hasBothClasses: true });
    assert.deepEqual(labelStats([0, 0, null]), { observed: 2, events: 0, hasBothClasses: false });
    assert.deepEqual(labelStats([null, null]), { observed: 0, events: 0, hasBothClasses: false });
    assert.deepEqual(labelStats([]), { observed: 0, events: 0, hasBothClasses: false });
  });

  test('bootstrapCI returns null Brier (never 0.0000) on 0/0 observations', () => {
    const r = bootstrapCI([], []);
    assert.equal(r.brier.point, null);
    assert.equal(r.brier.low, null);
    assert.equal(r.brier.high, null);
    assert.equal(r.nSamples, 0);
    const r2 = bootstrapCI([0.5, 0.5], [null, null]);
    assert.equal(r2.brier.point, null);
    assert.equal(r2.nSamples, 0);
    assert.equal(r2.auc.point, null);
  });

  test('bootstrapCI masks missing outcomes after calendar-time block resampling', () => {
    // 14 calendar days, labels only on the last 7. Blocks must still span 7
    // consecutive calendar days; nSamples counts labeled days only.
    const predictions = new Array(14).fill(0.5);
    const labels = [null, null, null, null, null, null, null, 0, 1, 0, 1, 0, 1, 0];
    const r = bootstrapCI(predictions, labels, { iterations: 200, seed: 42 });
    assert.equal(r.nSamples, 7);
    assert.equal(r.nEvents, 3);
    assert.equal(typeof r.brier.point, 'number');
  });

  test('evaluateModelHeldOut gates an empty or single-class train split (hasFit false)', () => {
    const x = Array.from({ length: 49 }, (_, i) => 0.8 + (i / 48) * 0.8);
    const allNull = new Array(49).fill(null);
    const r1 = evaluateModelHeldOut(x, allNull);
    assert.equal(r1.hasFit, false);
    assert.equal(r1.auc, null);
    assert.equal(r1.brier, null);
    assert.equal(r1.coef, null);
    // single-class train (all zeros)
    const r2 = evaluateModelHeldOut(x, new Array(49).fill(0));
    assert.equal(r2.hasFit, false);
    assert.equal(r2.brier, null);
    // labels only in the test region -> engine compresses, but a 20-label
    // upload still fits; the app-level gate covers the calendar split.
    const partial = new Array(49).fill(null).map((_, i) => (i >= 29 ? (i % 8 === 0 ? 1 : 0) : null));
    const r3 = evaluateModelHeldOut(x, partial);
    assert.equal(typeof r3.hasFit, 'boolean');
    assert.equal(typeof r3.hasTest, 'boolean');
  });

  test('evaluateModelHeldOut nulls every metric when no outcomes are observed', () => {
    // All-blank outcomes: no fit and no scoring possible at any level.
    const x = Array.from({ length: 49 }, (_, i) => 0.8 + (i / 48) * 0.8);
    const r = evaluateModelHeldOut(x, new Array(49).fill(null));
    assert.equal(r.hasFit, false);
    assert.equal(r.hasTest, false);
    assert.equal(r.brier, null);
    assert.equal(r.auc, null);
    assert.equal(r.ece, null);
    assert.equal(r.bss, null);
    assert.equal(r.nSamples, 0);
    // The app-level calendar split (main.js gateTestScoring) additionally
    // nulls scored metrics when the test region has 0 observed outcomes.
    const gate = MAIN_JS.match(/function gateTestScoring[\s\S]*?^}/m);
    assert.ok(gate, 'gateTestScoring missing');
    assert.ok(gate[0].includes('coverage.testObserved > 0'), 'test-coverage gate missing');
    assert.ok(gate[0].includes('testGated: true'), 'testGated flag missing');
  });

  test('evaluateMultiFeatureHeldOut carries the same hasFit/hasTest gates', () => {
    const loads = new Array(49).fill(500);
    const mat = buildMultiFeatureMatrix(ewmaACWR(loads), computeFatigueSeries(loads), computeMonotonySeries(loads));
    const r = evaluateMultiFeatureHeldOut(mat, new Array(49).fill(null));
    assert.equal(r.hasFit, false);
    assert.equal(r.brier, null);
    assert.equal(r.auc, null);
  });

  test('taper simulator suppresses modeled risk when the fit is unsupported', () => {
    const loads = new Array(49).fill(500);
    const p = computeTaperProjection(loads, 'keep', 14, { riskCoef: { b0: -2.5, b1: 0, b2: 3 }, riskSupported: false });
    assert.ok(p.days.every((d) => d.injuryRisk === null));
    assert.equal(p.summary.raceDayInjuryRisk, null);
    // supported fit still produces numbers
    const p2 = computeTaperProjection(loads, 'keep', 14, { riskCoef: { b0: -2.5, b1: 0, b2: 3 }, riskSupported: true });
    assert.equal(typeof p2.summary.raceDayInjuryRisk, 'number');
  });

  test('RTP projection and CSV suppress modeled risk when the fit is unsupported', () => {
    const loads = new Array(49).fill(500);
    const p = computeRTPProjection(loads, 'conservative', 14, { riskCoef: {}, riskSupported: false });
    assert.ok(p.days.every((d) => d.injuryRisk === null));
    assert.equal(p.summary.peakInjuryRisk, null);
    const all = computeAllProtocols(loads, 14, { riskCoef: {}, riskSupported: false });
    const csv = buildRTPCsv(all, 14, 'Test Athlete');
    const lines = csv.trim().split('\n');
    const header = lines[0].split(',');
    const riskIdx = header.indexOf('injury_risk');
    assert.ok(riskIdx >= 0);
    for (const line of lines.slice(1)) {
      assert.equal(line.split(',')[riskIdx], '', 'RTP CSV must leave injury_risk blank when unsupported');
    }
  });

  test('ceiling search nulls every risk field when the fit is unsupported', () => {
    const loads = new Array(60).fill(100);
    const c = computeSafeDailyLoadCeiling(loads, { days: 3, ...LIMITS, riskSupported: false });
    for (const day of c.ceilings) {
      assert.equal(day.predictedRisk, null);
      assert.equal(day.predictedRiskUpper95, null);
      assert.equal(day.restRisk, null);
    }
    assert.ok(c.message.includes('N/A'));
    assert.equal(c.riskSupported, false);
    // supported fit still produces numbers
    const c2 = computeSafeDailyLoadCeiling(loads, { days: 3, ...LIMITS, riskSupported: true });
    assert.equal(typeof c2.ceilings[0].predictedRisk, 'number');
  });

  test('describeShortfall renders N/A (never 0.0%) for null risk', () => {
    const text = describeShortfall({ ceilingLoad: 10, predictedRisk: null, projectedACWR: 1.4, restRisk: null, restACWR: 1.1 }, { riskApplied: false });
    assert.ok(text.includes('risk N/A'));
    assert.ok(!text.includes('0.0%'));
  });

  test('buildReport carries model_supported, outcome coverage and null ceiling risk', () => {
    const loads = new Array(49).fill(500);
    const injuries = new Array(49).fill(null);
    const dataset = { name: 'Upload', sport: 'Custom', position: 'Athlete', days: 49, dates: loads.map((_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`), loads, injuries };
    const analysis = {
      ewma: ewmaACWR(loads),
      coupled: ewmaACWR(loads),
      uncoupled: ewmaACWR(loads),
      banister: banister(loads),
      riskEval: { fullPredicted: null, predicted: [], brier: null, bss: null, ece: null, auc: null },
      multiRiskEval: { fullPredicted: null, predicted: [], brier: null, bss: null, ece: null, auc: null },
    };
    const report = buildReport(dataset, analysis, null, [0, 0, 0, 0, 0], null, 0.01, false);
    assert.equal(report.summary.model_supported, false);
    assert.equal(report.summary.observed_outcomes, 0);
    assert.equal(report.summary.total_injuries, 0);
    for (const c of report.highest_load_within_limits.daily_ceilings) {
      assert.equal(c.predicted_risk, null);
      assert.equal(c.predicted_risk_upper_95ci, null);
    }
    // JSON serialization keeps nulls (never 0.5 / 0.9766 from zero weights)
    const json = JSON.stringify(report);
    assert.ok(!json.includes('0.9766'));
  });

  test('main.js gates fitting and test scoring separately and carries riskSupported', () => {
    assert.ok(MAIN_JS.includes('function gateTestScoring'), 'gateTestScoring missing');
    assert.ok(MAIN_JS.includes('state.riskModelSupported'), 'model support flag missing');
    assert.ok(MAIN_JS.includes('riskSupported: state.riskModelSupported'), 'riskLimits must carry riskSupported');
    assert.ok(MAIN_JS.includes('riskEval.unsupported || multiRiskEval.unsupported'), 'renderRiskPanel guard missing');
    assert.ok(MAIN_JS.includes('observed outcomes'), 'explicit outcome coverage missing');
    assert.ok(MAIN_JS.includes('function splitCoverage'), 'splitCoverage missing');
  });
});

/* ============================================================
   P1-2: wrong-athlete state on upload, share links, print binding
   ============================================================ */

describe('v25 P1-2: single upload clears multi-athlete state; sharing is safe', () => {
  test('handleCSVUpload clears compare selections and stale multi-athlete DOM', () => {
    const fn = MAIN_JS.match(/function handleCSVUpload[\s\S]*?^}/m);
    assert.ok(fn, 'handleCSVUpload missing');
    assert.ok(fn[0].includes('state.compareAthleteA = null'), 'compare selection A not cleared');
    assert.ok(fn[0].includes('state.compareAthleteB = null'), 'compare selection B not cleared');
    assert.ok(fn[0].includes("'compare-delta-table'"), 'stale compare table not cleared');
    assert.ok(fn[0].includes("'ablation-table'"), 'stale ablation table not cleared');
  });

  test('renderHeadToHeadPanel shows an explicit one-athlete state', () => {
    const fn = MAIN_JS.match(/function renderHeadToHeadPanel[\s\S]*?^}/m);
    assert.ok(fn, 'renderHeadToHeadPanel missing');
    assert.ok(fn[0].includes('Compare needs two athletes'), 'one-athlete state message missing');
    assert.ok(fn[0].includes('state.datasets.length < 2'), 'one-athlete guard missing');
  });

  test('share links are disabled for temporary CSV uploads', () => {
    const fn = MAIN_JS.match(/async function handleCopyShareLink[\s\S]*?^}/m);
    assert.ok(fn, 'handleCopyShareLink missing');
    assert.ok(fn[0].includes("'custom-upload'"), 'upload guard missing');
    assert.ok(fn[0].includes('Share links are disabled for temporary CSV uploads'), 'explanation missing');
    const payload = MAIN_JS.match(/function currentSharePayload[\s\S]*?^}/m);
    assert.ok(payload[0].includes("ds.id === 'custom-upload'"), 'payload must refuse custom uploads');
  });

  test('receiver explains an unresolvable shared link instead of silently reopening', () => {
    const fn = MAIN_JS.match(/function applySharedPlan[\s\S]*?^}/m);
    assert.ok(fn, 'applySharedPlan missing');
    assert.ok(fn[0].includes('Shared link not loaded'), 'invalid-hash explanation missing');
  });

  test('coach actions name the selected athlete', () => {
    const fn = MAIN_JS.match(/function updateCoachActionLabels[\s\S]*?^}/m);
    assert.ok(fn, 'updateCoachActionLabels missing');
    assert.ok(fn[0].includes('Print Sideline Sheet: ${ds.name}'), 'print button must name the athlete');
    assert.ok(MAIN_JS.includes('updateCoachActionLabels();'), 'labels must be refreshed');
  });
});

/* ============================================================
   P1-3: ceiling, validator, print disclosure and rest rules agree
   ============================================================ */

describe('v25 P1-3: exact bounds and consistent prescribed-rest rules', () => {
  test('validator rejects 0.1 AU over the personal cap with a precise message', () => {
    const hist = new Array(60).fill(100);
    assert.equal(computePersonalCap(hist), 100);
    const v = validatePlan(hist, [100.1, 100, 100, 100, 100, 100, 100]);
    assert.equal(v.valid, false);
    assert.ok(v.violations.some((x) => x.includes('100.1') && x.includes('exceeds personal cap 100')),
      `expected a precise cap violation, got: ${v.violations.join(' | ')}`);
    // exactly at the cap still passes
    const v2 = validatePlan(hist, new Array(7).fill(100));
    assert.equal(v2.valid, true);
  });

  test('validator rejects any load above the pre-spike median (no 0.1 slack)', () => {
    const hist = [...new Array(35).fill(500), ...new Array(14).fill(2000)];
    const median = computePreSpikeMedian(hist);
    const v = validatePlan(hist, [median + 0.05, 100, 100, 100, 100, 100, 100]);
    assert.ok(v.violations.some((x) => x.includes('exceeds pre-spike median')),
      `expected a pre-spike median violation, got: ${v.violations.join(' | ')}`);
  });

  test('35 zeros + 14x100: Auto-Suggest rest days are not flagged by the validator', () => {
    const hist = [...new Array(35).fill(0), ...new Array(14).fill(100)];
    const t = suggestTaper(hist, { days: 7, limits: LIMITS });
    const loads = t.plan.map((p) => p.suggestedLoad);
    assert.ok(loads.every((l) => l === 0), `expected a full-rest plan, got ${loads}`);
    const v = validatePlan(hist, loads, { limits: LIMITS });
    assert.equal(v.valid, true, `validator flagged its own rest days: ${v.violations.join(' | ')}`);
    assert.ok(!v.violations.some((x) => x.includes('zero load')));
  });

  test('print sheet disclosure states the exact enforced bounds', () => {
    assert.ok(PRINT_SHEET_JS.includes('upper ACWR bound (projected ACWR <= 1.30)'), 'exact upper bound missing');
    assert.ok(PRINT_SHEET_JS.includes('Auto-Suggest targets, not hard ceiling rules'), 'suggestion-only ramp disclosure missing');
    assert.ok(!PRINT_SHEET_JS.includes('and a ramp limit'), 'stale ramp-limit promise remains');
  });

  test('main.js ceiling note distinguishes hard rules from suggestion-only smoothing', () => {
    assert.ok(MAIN_JS.includes('suggestion-only') || MAIN_JS.includes('Auto-Suggest targets, not hard ceiling rules'),
      'ceiling note must distinguish suggestion-only smoothing');
  });
});

/* ============================================================
   P1-4: matched-row real-runner benchmark and event-days unit
   ============================================================ */

describe('v25 P1-4: matched-row paired benchmark and event-days unit', () => {
  test('summary carries the matched-row paired comparison', () => {
    const m = REAL_RUNNERS_SUMMARY.matchedComparison;
    assert.ok(m, 'matchedComparison missing');
    assert.equal(m.runners, 73);
    assert.equal(m.eventDays, 39374);
    assert.equal(m.events, 551);
    assert.equal(m.ratioAuc, 0.5299);
    assert.equal(m.kmAuc, 0.5188);
    assert.ok(Math.abs(m.pairedDifference - 0.01109) < 1e-9, `paired difference ${m.pairedDifference}`);
    assert.ok(m.pairedCi95Low < 0 && m.pairedCi95High > 0, 'paired interval must cross zero (uncertain order)');
    // all-row km benchmark still present
    assert.equal(REAL_RUNNERS_SUMMARY.totalAthletes, 74);
    assert.equal(REAL_RUNNERS_SUMMARY.totalRows, 42798);
    assert.equal(REAL_RUNNERS_SUMMARY.lastWeekKm.n, 42798);
  });

  test('builder computes the paired athlete-bootstrap difference', () => {
    assert.ok(BUILD_SCRIPT.includes('pairedBootstrapDiff'), 'paired bootstrap missing from builder');
    assert.ok(BUILD_SCRIPT.includes('matchedComparison'), 'matched comparison missing from builder output');
    assert.ok(BUILD_SCRIPT.includes('matchedKmScores'), 'matched km scores missing from builder');
  });

  test('event-days unit replaces athlete-weeks in the print sheet and UI', () => {
    assert.ok(PRINT_SHEET_JS.includes('event-days'), 'print sheet must say event-days');
    assert.ok(!PRINT_SHEET_JS.includes('athlete-weeks'), 'athlete-weeks remains in print sheet');
    assert.ok(MAIN_JS.includes("'Event-days'"), 'print table header must say Event-days');
    assert.ok(!MAIN_JS.includes('athlete-week'), 'athlete-week remains in main.js');
  });

  test('docs state the matched comparison without overclaiming', () => {
    for (const [name, doc] of [['README', README], ['DEVPOST', DEVPOST]]) {
      assert.ok(!doc.includes('athlete-week'), `${name} still says athlete-week`);
      assert.ok(!doc.includes('cannot beat'), `${name} still claims the ratio cannot beat raw km`);
      assert.ok(!/\bproving\b/.test(doc), `${name} still uses proving language`);
      assert.ok(doc.includes('event-days') || doc.includes('event-days'.toUpperCase()), `${name} must use the event-days unit`);
    }
    assert.ok(README.includes('0.5188'), 'README missing matched km AUC');
    assert.ok(README.includes('0.0111') || README.includes('+0.0111'), 'README missing paired difference');
  });
});

/* ============================================================
   P1-5: synthetic wording and rule-based priority ranking
   ============================================================ */

describe('v25 P1-5: synthetic labeling and rule-based priority', () => {
  test('priorityScore ignores the experimental model probability', () => {
    const base = { acwr: 1.0, zone: 'sweet', closeCall: false };
    assert.equal(
      priorityScore({ ...base, calibratedRisk: 0.9 }),
      priorityScore({ ...base, calibratedRisk: 0.1 }),
      'priority must not depend on calibratedRisk'
    );
    assert.equal(priorityScore({ ...base, calibratedRisk: null }), priorityScore({ ...base, calibratedRisk: 0.5 }));
    // rule-based terms still work
    assert.ok(priorityScore({ acwr: 1.6, zone: 'danger', closeCall: false, calibratedRisk: null })
      > priorityScore({ acwr: 1.0, zone: 'sweet', closeCall: false, calibratedRisk: 0.99 }));
  });

  test('compare.js labels the modeled probability as synthetic', () => {
    assert.ok(COMPARE_JS.includes('modeled soreness/complaint probability (synthetic)'));
    assert.ok(!COMPARE_JS.includes('calibratedRisk * 200'), 'experimental probability still ranked');
  });

  test('head-to-head priority action carries the synthetic label', () => {
    const loads = new Array(49).fill(500);
    const analysis = {
      loads,
      ewma: ewmaACWR(loads),
      monotony7: new Array(49).fill(1),
      banister: { readiness: new Array(49).fill(0) },
      riskEval: { fullPredicted: new Array(49).fill(0.1) },
      multiRiskEval: { fullPredicted: new Array(49).fill(0.1) },
    };
    const h2h = computeHeadToHead(
      { name: 'A', sport: 'Test', analysis },
      { name: 'B', sport: 'Test', analysis: { ...analysis, loads: new Array(49).fill(900), ewma: ewmaACWR(new Array(49).fill(900)) } }
    );
    assert.ok(h2h.priorityAction.includes('synthetic') || h2h.priorityAction.includes('N/A'),
      `priority action missing synthetic label: ${h2h.priorityAction}`);
  });

  test('roster table labels the 7-day probability as synthetic', () => {
    assert.ok(MAIN_JS.includes('Modeled 7d Soreness/Complaint Prob. (synthetic)'));
  });

  test('ablation is described as planted-signal recovery, not clinical validation', () => {
    assert.ok(README.includes('planted'), 'README must describe the ablation as planted-signal recovery');
    assert.ok(DEVPOST.includes('planted'), 'DEVPOST must describe the ablation as planted-signal recovery');
  });
});

/* ============================================================
   P2-1..P2-4: SW v26, mobile tour, RTP chart, clean docs
   ============================================================ */

describe('v25 P2: service worker, mobile tour, RTP chart, clean pack', () => {
  test('P2-1: cache bumped to loadpulse-v32 with scoped cleanup intact', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v32'"));
    assert.ok(SW_JS.includes("n.startsWith(CACHE_PREFIX) && n !== CACHE_NAME"));
    assert.ok(VERSION_JS.includes("VERSION = '32.0.0'"));
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v32'"));
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v32'"));
  });

  test('P2-3: demo tour scrolls its title into view instead of the page top', () => {
    const open = DEMO_JS.match(/open\(\) \{[\s\S]*?^  \}/m);
    assert.ok(open, 'demo open() missing');
    assert.ok(open[0].includes('_ensureTitleVisible'), 'open() must scroll the title into view');
    assert.ok(!open[0].includes('window.scrollTo(0, 0)'), 'open() must not scroll to the page top');
    assert.ok(DEMO_JS.includes('scrollIntoView'), 'title scroll missing');
  });

  test('P2-3: RTP chart expands its domain and adds a scroll cue', () => {
    assert.ok(RTP_CHART_JS.includes('const Y_MIN = 0.5'), 'default domain floor must remain');
    assert.ok(RTP_CHART_JS.includes("'data-y-min'"), 'expanded domain must be exposed');
    assert.ok(RTP_CHART_JS.includes('chart-scroll-cue'), 'scroll cue missing');
    assert.ok(RTP_CHART_JS.includes('dataMin'), 'domain expansion must read the data');
  });

  test('P2-4: docs drop internal review history and clearance wording', () => {
    assert.ok(!DEVPOST.includes('71/100'), 'internal review score remains in the pack');
    for (const [name, doc] of [['README', README], ['DEVPOST', DEVPOST]]) {
      assert.ok(!/clearance/i.test(doc), `${name} still uses clearance wording`);
      assert.ok(!/safe return/i.test(doc), `${name} still uses safe-return wording`);
    }
  });

  test('P2-4: tagline and pitch keep their exact character counts', () => {
    const tagline = DEVPOST.match(/## Short Tagline \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(tagline, 'tagline section missing');
    assert.equal(parseInt(tagline[1], 10), 55);
    assert.equal(tagline[2].length, 55);
    const pitch = DEVPOST.match(/## Elevator Pitch \((\d+) chars\)\n\n([^\n]+)/);
    assert.ok(pitch, 'pitch section missing');
    assert.equal(parseInt(pitch[1], 10), 240);
    assert.equal(pitch[2].length, 240);
  });

  test('P2-4: no em or en dashes in changed source files', () => {
    for (const [name, content] of [
      ['js/main.js', MAIN_JS],
      ['js/engine/injury-risk.js', read('js/engine/injury-risk.js')],
      ['js/engine/optimizer.js', read('js/engine/optimizer.js')],
      ['js/engine/compare.js', COMPARE_JS],
      ['js/ui/print-sheet.js', PRINT_SHEET_JS],
      ['js/charts/rtp-chart.js', RTP_CHART_JS],
      ['js/ui/demo.js', DEMO_JS],
      ['README.md', README],
      ['DEVPOST_SUBMISSION_PACK.md', DEVPOST],
    ]) {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    }
  });
});
