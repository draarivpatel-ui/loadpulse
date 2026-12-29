/**
 * LoadPulse v24 regression tests: Astra High final judge read fixes.
 *
 * Covers every mandatory fix from the v22 final judge read:
 *   1. Coach brief derives verdict + ceiling from ONE athlete ID.
 *   2. Personal daily cap is never violated by ceilings or Auto-Suggest.
 *   3. Missing/blank CSV outcomes never fabricate risk or stale validation.
 *   4. Honest wording: synthetic-fit model vs 74-runner descriptive benchmark.
 *   5. RTP and taper ramps clamp to the personal cap and flag over-cap days.
 *
 * Pure deterministic tests. Zero external dependencies.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  computeSafeDailyLoadCeiling, validatePlan, suggestTaper,
  computePersonalCap, computePreSpikeMedian, TARGET_RISK,
} from '../js/engine/optimizer.js';
import { computeTriage, formatVerdict, repeatWeekRisk, baselineWeekRisk } from '../js/engine/triage.js';
import { computeRosterTriageRow } from '../js/engine/roster-triage.js';
import { loaoCrossValidate, loaoCrossValidateMultiFeature, dropNullLabels, precisionRecallAtThreshold } from '../js/engine/injury-risk.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import { getAllDatasets } from '../js/engine/datasets.js';
import {
  computeRTPProjection, computeAllProtocols, RTP_PROTOCOL_IDS, RTP_DAYS,
} from '../js/rtp.js';
import {
  computeTaperProjection, buildRaceDayVerdict, TAPER_DISCLOSURE, TAPER_STRATEGY_IDS, TAPER_STRATEGIES,
} from '../js/taper.js';
import { RTP_DISCLOSURE } from '../js/rtp.js';
import { computeHeadToHead } from '../js/engine/compare.js';
import { buildPrintSheetModel } from '../js/ui/print-sheet.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const CHARTS_JS = readFileSync(join(ROOT, 'js/charts/charts.js'), 'utf8');
const COMPARE_JS = readFileSync(join(ROOT, 'js/engine/compare.js'), 'utf8');
const DEMO_JS = readFileSync(join(ROOT, 'js/ui/demo.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const PACKAGE_JSON = readFileSync(join(ROOT, 'package.json'), 'utf8');

const RULE_LIMITS = {
  targetRisk: TARGET_RISK,
  modelType: 'multi',
  weights: [0, 0, 0, 0, 0],
  ruleBasedOnly: true,
  modelGated: false,
};

/** Build a triage input row for a synthetic athlete. */
function athleteInput(id, name, loads, dailyRisk = null) {
  const ewma = ewmaACWR(loads);
  return {
    id,
    name,
    sport: 'Test',
    loads,
    dates: loads.map((_, i) => `2026-01-${String(i + 1).padStart(2, '0')}`),
    ewma,
    uncoupled: ewma,
    dailyRisk,
  };
}

// ============================================================
// Fix 1: coach brief derives everything from one athlete ID
// ============================================================

describe('v24 fix 1: single-athlete verdict derivation', () => {
  test('computeTriage on one athlete returns that athlete verdict, not a roster leader', () => {
    // Guard-like athlete in danger, Soccer-like athlete in the sweet spot.
    const guardLoads = [...new Array(35).fill(700), ...new Array(14).fill(1400)];
    const soccerLoads = new Array(49).fill(500);
    const guard = athleteInput('guard', 'Varsity Basketball Guard', guardLoads, 0.4);
    const soccer = athleteInput('soccer', 'Soccer Midfielder', soccerLoads, 0.05);

    const roster = computeTriage([guard, soccer], { weights: [0, 0, 0, 0, 0], riskSupported: true });
    assert.equal(roster.ranked[0].id, 'guard', 'guard should lead the roster');

    // The single-athlete path used by the coach brief export.
    const solo = computeTriage([soccer], { weights: [0, 0, 0, 0, 0], riskSupported: true });
    const v = formatVerdict(solo);
    assert.equal(v.id, 'soccer');
    assert.equal(v.name, 'Soccer Midfielder');
    assert.notEqual(v.name, roster.ranked[0].name);
  });

  test('every preset athlete yields a verdict naming that same athlete', () => {
    for (const ds of getAllDatasets()) {
      const input = athleteInput(ds.id, ds.name, ds.loads, null);
      const v = formatVerdict(computeTriage([input], { weights: [0, 0, 0, 0, 0], riskSupported: true }));
      assert.equal(v.id, ds.id, `verdict id must be ${ds.id}`);
      assert.equal(v.name, ds.name, `verdict name must be ${ds.name}`);
    }
  });

  test('main.js export-brief handler uses getAthleteVerdict, never the roster leader', () => {
    const handler = MAIN_JS.match(/exportBriefBtn[\s\S]*?exportCoachBrief\(report, verdict\);/);
    assert.ok(handler, 'export-brief handler not found');
    assert.ok(handler[0].includes('getAthleteVerdict(ds)'), 'brief must derive the verdict from the active athlete');
    assert.ok(!handler[0].includes('formatVerdict(getTriage())'), 'brief must not use the roster leader verdict');
  });

  test('main.js defines getAthleteVerdict from a single-athlete computeTriage', () => {
    const fn = MAIN_JS.match(/function getAthleteVerdict\(ds\)[\s\S]*?^}/m);
    assert.ok(fn, 'getAthleteVerdict not found');
    assert.ok(fn[0].includes('computeTriage([triageInputFor(ds)]'), 'must triage exactly one athlete');
  });
});

// ============================================================
// Fix 2: personal cap is never violated
// ============================================================

describe('v24 fix 2: personal cap enforcement', () => {
  // The exact judge scenario: 35 days at 10 AU then 14 days at 100 AU.
  const judgeLoads = [...new Array(35).fill(10), ...new Array(14).fill(100)];

  test('judge scenario: ceiling never exceeds the 10 AU personal cap', () => {
    const res = computeSafeDailyLoadCeiling(judgeLoads, { days: 7, ...RULE_LIMITS });
    assert.equal(res.personalCap, 10);
    for (const c of res.ceilings) {
      assert.ok(c.ceilingLoad <= res.personalCap + 1e-9,
        `day ${c.day} ceiling ${c.ceilingLoad} exceeds cap ${res.personalCap}`);
    }
  });

  test('judge scenario: every qualifying ceiling passes manual plan validation', () => {
    const res = computeSafeDailyLoadCeiling(judgeLoads, { days: 7, ...RULE_LIMITS });
    const planned = res.ceilings.map((c) => c.ceilingLoad);
    const v = validatePlan(judgeLoads, planned, { limits: RULE_LIMITS });
    assert.equal(v.valid, true, `ceiling plan must validate: ${v.violations.join('; ')}`);
  });

  test('judge scenario: Auto-Suggest plan respects the cap and validates', () => {
    const sug = suggestTaper(judgeLoads, { days: 7, limits: RULE_LIMITS });
    for (const day of sug.plan) {
      assert.ok(day.suggestedLoad <= 10 + 1e-9,
        `day ${day.day} load ${day.suggestedLoad} exceeds cap 10`);
    }
    const v = validatePlan(judgeLoads, sug.plan.map((p) => p.suggestedLoad), { limits: RULE_LIMITS });
    assert.equal(v.valid, true, `suggested plan must validate: ${v.violations.join('; ')}`);
  });

  test('caps are enforced inside the predicate even when the caller widens maxCap', () => {
    const res = computeSafeDailyLoadCeiling(judgeLoads, { days: 7, maxCap: 100000, ...RULE_LIMITS });
    for (const c of res.ceilings) {
      assert.ok(c.ceilingLoad <= 10 + 1e-9,
        `day ${c.day} ceiling ${c.ceilingLoad} exceeds cap 10 despite widened maxCap`);
    }
  });

  test('post-spike pre-spike median is also enforced inside the predicate', () => {
    // 35 days at 400 then 14 days at 2000: cap 400, pre-spike median 400.
    const loads = [...new Array(35).fill(400), ...new Array(14).fill(2000)];
    const res = computeSafeDailyLoadCeiling(loads, { days: 7, maxCap: 100000, ...RULE_LIMITS });
    const median = computePreSpikeMedian(loads);
    for (const c of res.ceilings) {
      assert.ok(c.ceilingLoad <= Math.min(res.personalCap, median) + 1e-9,
        `day ${c.day} ceiling ${c.ceilingLoad} exceeds cap/median bounds`);
    }
  });

  test('computePersonalCap treats an all-zero baseline as insufficient data', () => {
    assert.equal(computePersonalCap(new Array(42).fill(0)), Infinity);
    assert.equal(computePersonalCap([...new Array(35).fill(10), ...new Array(14).fill(100)]), 10);
    assert.equal(computePersonalCap(new Array(10).fill(500)), Infinity, 'too-short history is undefined');
  });

  test('suggestTaper never plans above the cap when the floor crosses it', () => {
    const sug = suggestTaper(judgeLoads, { days: 7 });
    for (const day of sug.plan) {
      assert.ok(day.suggestedLoad <= 10 + 1e-9, `day ${day.day} load ${day.suggestedLoad} exceeds cap`);
    }
  });

  test('ceiling search still works when bounds cross (searches down to zero)', () => {
    const res = computeSafeDailyLoadCeiling(judgeLoads, { days: 7, ...RULE_LIMITS });
    assert.equal(res.ceilings.length, 7);
    for (const c of res.ceilings) {
      assert.ok(Number.isFinite(c.ceilingLoad) && c.ceilingLoad >= 0);
    }
  });
});

// ============================================================
// Fix 3: missing outcomes never fabricate risk or stale validation
// ============================================================

describe('v24 fix 3: missing-outcome handling', () => {
  test('LOAO returns no results with fewer than 2 athletes (both models)', () => {
    const one = [{ name: 'Solo', acwrValues: new Array(40).fill(1), labels: new Array(40).fill(0) }];
    assert.deepEqual(loaoCrossValidate(one, {}), []);
    const oneMulti = [{
      name: 'Solo',
      featureMatrix: new Array(40).fill([1, 0, 0, 0, 0]),
      labels: new Array(40).fill(0),
    }];
    assert.deepEqual(loaoCrossValidateMultiFeature(oneMulti, {}), []);
    assert.deepEqual(loaoCrossValidate([], {}), []);
  });

  test('riskSupported false nulls risk7 and baseline instead of fabricating 99.2%', () => {
    const loads = new Array(49).fill(500);
    const athlete = athleteInput('u', 'Custom Upload', loads, 0.5);
    // Unfitted all-zero weights would compound 0.5 daily to 99.22% weekly.
    const fabricated = repeatWeekRisk(loads, [0, 0, 0, 0, 0]);
    assert.ok(fabricated > 0.99, 'sanity: zero weights do compound to ~99.2%');

    const triage = computeTriage([athlete], {
      weights: [0, 0, 0, 0, 0],
      trainLabels: [],
      riskSupported: false,
    });
    assert.equal(triage.lead.risk7, null, 'risk7 must be null when the model is unsupported');
    assert.equal(triage.baseline, null, 'baseline must be null with no training labels');
    const v = formatVerdict(triage);
    assert.ok(!v.note.includes('points over baseline'), 'no fabricated risk note');
    assert.ok(!v.note.includes('99.2'), 'no fabricated 99.2% anywhere');
  });

  test('computeRosterTriageRow nulls risk when unsupported', () => {
    const loads = new Array(49).fill(500);
    const row = computeRosterTriageRow(athleteInput('u', 'Custom Upload', loads, 0.5), {
      weights: [0, 0, 0, 0, 0],
      riskSupported: false,
    });
    assert.equal(row.risk7, null);
    assert.equal(row.calibratedRisk, null);
  });

  test('baselineWeekRisk returns null for empty labels (no null-coerced prevalence)', () => {
    assert.equal(baselineWeekRisk([]), null);
    assert.equal(baselineWeekRisk(null), null);
  });

  test('dropNullLabels masks the judge recall example to the honest value', () => {
    // Judge example: scores [0.8, 0.2, 0.1], labels [1, null, 0] at 0.5.
    const [p, y] = dropNullLabels([0.8, 0.2, 0.1], [1, null, 0]);
    assert.deepEqual(p, [0.8, 0.1]);
    assert.deepEqual(y, [1, 0]);
    const pr = precisionRecallAtThreshold(p, y, 0.5);
    assert.equal(pr.recall, 1, 'masked recall must be 1, not 0.5');
  });

  test('main.js pooled fits drop null labels in parallel', () => {
    const fit = MAIN_JS.match(/function fitPooledModel\(datasets\)[\s\S]*?^}/m);
    assert.ok(fit && fit[0].includes('dropNullLabels(allTrainX, allTrainY)'),
      'fitPooledModel must drop null labels in parallel');
    const fitMulti = MAIN_JS.match(/function fitPooledMultiModel\(datasets\)[\s\S]*?^}/m);
    assert.ok(fitMulti && fitMulti[0].includes('dropNullLabels(allTrainX, allTrainY)'),
      'fitPooledMultiModel must drop null labels in parallel');
  });

  test('main.js computeAnalysis returns unsupported evals for zero-label datasets', () => {
    const fn = MAIN_JS.match(/function computeAnalysis\(dataset[\s\S]*?^}/m);
    assert.ok(fn && fn[0].includes('unsupportedEval'), 'computeAnalysis must guard zero-label datasets');
    assert.ok(MAIN_JS.includes('function unsupportedEval('), 'unsupportedEval helper missing');
  });

  test('main.js renderRiskPanel clears stale charts and shows a specific message with no labels', () => {
    const fn = MAIN_JS.match(/function renderRiskPanel\(\)[\s\S]*?riskEval\.unsupported \|\| multiRiskEval\.unsupported[\s\S]*?return;/);
    assert.ok(fn, 'no-label guard missing in renderRiskPanel');
    assert.ok(fn[0].includes('roc-chart'), 'must clear the ROC chart');
    assert.ok(fn[0].includes('No usable outcome labels'), 'must show a specific insufficient-data message');
  });

  test('main.js refreshDerivedModelState gates risk support and LOAO', () => {
    const fn = MAIN_JS.match(/function refreshDerivedModelState\(\)[\s\S]*?^}/m);
    assert.ok(fn, 'refreshDerivedModelState missing');
    assert.ok(fn[0].includes('riskModelSupported'), 'must set the support flag');
    assert.ok(fn[0].includes('computeLOAOResults'), 'must recompute LOAO');
  });

  test('charts.js renderROCChart handles a null AUC without crashing', () => {
    const fn = CHARTS_JS.match(/export function renderROCChart[\s\S]*?^}/m);
    assert.ok(fn, 'renderROCChart not found');
    assert.ok(fn[0].includes('aucFinite'), 'must guard null AUC');
    assert.ok(fn[0].includes('single-class split'), 'must explain the undefined AUC');
    assert.ok(!/aria-label`: `ROC curve, AUC \$\{auc\.toFixed/.test(fn[0]), 'unguarded auc.toFixed remains');
  });
});

// ============================================================
// Fix 4: honest calibration wording
// ============================================================

describe('v24 fix 4: honest calibration wording', () => {
  test('TAPER_DISCLOSURE does not claim 74-runner calibration', () => {
    assert.ok(!TAPER_DISCLOSURE.includes('calibrated on 74'));
    assert.ok(TAPER_DISCLOSURE.includes('do not calibrate this simulator'));
    assert.ok(TAPER_DISCLOSURE.includes('synthetic demo seasons'));
  });

  test('RTP_DISCLOSURE does not claim 74-runner calibration', () => {
    assert.ok(!RTP_DISCLOSURE.includes('calibrated on 74'));
    assert.ok(RTP_DISCLOSURE.includes('do not calibrate this simulator'));
    assert.ok(RTP_DISCLOSURE.includes('descriptive benchmark context only'));
  });

  test('compare.js priority sentences label the synthetic probability, never calibrated', () => {
    assert.ok(!COMPARE_JS.includes('calibrated risk ${'), 'user-facing calibrated risk string remains');
    assert.ok(!COMPARE_JS.includes('calibrated injury risk'), 'user-facing calibrated injury risk remains');
    assert.ok(COMPARE_JS.includes('modeled soreness/complaint probability (synthetic)'));
  });

  test('computeHeadToHead priority action carries the honest label', () => {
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
      { name: 'B', sport: 'Test', analysis }
    );
    assert.ok(!h2h.priorityAction.includes('calibrated'), 'priority action must not say calibrated');
  });

  test('main.js Compare table labels the modeled probability as synthetic', () => {
    assert.ok(MAIN_JS.includes('Modeled Soreness/Complaint Prob. (synthetic)'), 'Compare table label missing');
    assert.ok(!MAIN_JS.includes('<strong>Calibrated Risk</strong>'), 'old Calibrated Risk label remains');
  });

  test('print sheet uses planning language, not clearance language', () => {
    const model = buildPrintSheetModel({
      athleteName: 'Test Athlete',
      sport: 'Test',
      versionLabel: 'v24',
      acwr: 1.0,
      acwrZoneLabel: 'Sweet spot',
      fitness: 100,
      fatigue: 90,
      readinessPct: 50,
      ceiling: { day1Load: 500, withinTarget: true, personalCap: 600, message: '' },
      runners: { totalAthletes: 74, totalRows: 100, totalInjuries: 2, acwrBands: [] },
    });
    assert.equal(model.title, 'LoadPulse Sideline Planning Sheet');
    assert.equal(model.ceiling.heading, 'Highest Load Within Limits (Rule-Based)');
    assert.ok(!JSON.stringify(model).includes('Clearance Sheet'));
  });

  test('demo tour drops the stale test count and calibrated wording', () => {
    assert.ok(!DEMO_JS.includes('654'), 'stale test count remains in demo tour');
    assert.ok(!DEMO_JS.includes('calibrated risk trajectories'), 'calibrated wording remains in demo tour');
  });
});

// ============================================================
// Fix 5: RTP and taper ramps respect the personal cap
// ============================================================

describe('v24 fix 5: ramp clamping against the personal cap', () => {
  // 28 days at 500 AU: cap 500, aggressive ramp exceeds it from week 3.
  const constLoads = new Array(28).fill(500);

  test('RTP aggressive ramp is clamped to the personal cap with flagged days', () => {
    const p = computeRTPProjection(constLoads, 'aggressive', 14);
    assert.equal(p.personalCap, 500);
    assert.ok(p.capExceedanceDays > 0, 'aggressive ramp should exceed the cap on some days');
    for (const d of p.days) {
      assert.ok(d.plannedLoad <= 500 + 1e-9, `day ${d.day} planned ${d.plannedLoad} exceeds cap`);
      assert.equal(d.capExceeded, d.rawPlannedLoad > d.plannedLoad + 1e-9);
    }
    assert.equal(p.summary.capExceedanceDays, p.days.filter((d) => d.capExceeded).length);
    // Raw protocol loads are preserved for honest flagging.
    assert.ok(p.rawRampLoads.some((l) => l > 500), 'raw ramp should exceed the cap pre-clamp');
  });

  test('RTP conservative ramp under the cap has zero exceedance days', () => {
    const p = computeRTPProjection(constLoads, 'conservative', 14);
    assert.equal(p.capExceedanceDays, 0);
    for (const d of p.days) {
      assert.equal(d.capExceeded, false);
      assert.equal(d.plannedLoad, d.rawPlannedLoad);
    }
  });

  test('RTP clamping is skipped when the cap is undefined (short history)', () => {
    const short = new Array(10).fill(500); // <= 14 days: cap undefined
    const p = computeRTPProjection(short, 'aggressive', 7);
    assert.equal(p.personalCap, null);
    assert.equal(p.capExceedanceDays, 0);
    for (const d of p.days) {
      assert.equal(d.plannedLoad, d.rawPlannedLoad);
    }
  });

  test('all RTP protocols never emit a planned load above a finite cap', () => {
    const projections = computeAllProtocols(constLoads, 21);
    for (const id of RTP_PROTOCOL_IDS) {
      const p = projections[id];
      for (const d of p.days) {
        assert.ok(d.plannedLoad <= 500 + 1e-9, `${id} day ${d.day} exceeds cap`);
      }
    }
  });

  test('taper keep-strategy clamps to the cap and flags every over-cap day', () => {
    // 35 days at 100 then 14 days at 1000: baseline (last 7 avg) 1000, cap 100.
    const loads = [...new Array(35).fill(100), ...new Array(14).fill(1000)];
    const p = computeTaperProjection(loads, 'keep', 14);
    assert.equal(p.personalCap, 100);
    assert.equal(p.capExceedanceDays, 14, 'keep at 1000 exceeds the 100 cap on all 14 days');
    for (const d of p.days) {
      assert.ok(d.plannedLoad <= 100 + 1e-9, `day ${d.day} planned ${d.plannedLoad} exceeds cap`);
      assert.equal(d.capExceeded, true);
    }
    assert.ok(p.verdict.detail.includes('clamped to the cap'), 'verdict must flag the clamping');
    assert.notEqual(p.verdict.label, 'Race ready', 'clearance language must be suppressed');
  });

  test('taper strategies under the cap are unclamped', () => {
    const loads = new Array(49).fill(500);
    for (const id of TAPER_STRATEGY_IDS) {
      const p = computeTaperProjection(loads, id, 14);
      assert.equal(p.capExceedanceDays, 0, `${id} should not exceed the cap`);
    }
  });

  test('buildRaceDayVerdict uses planning-band labels and appends the cap note', () => {
    const sweet = buildRaceDayVerdict(
      { acwr: 1.0, acwrZone: 'sweet', readinessPct: 80, injuryRisk: 0.05 },
      { capExceedanceDays: 3, personalCap: 500, horizonDays: 14 }
    );
    assert.equal(sweet.label, 'Within planning band');
    assert.ok(sweet.detail.includes('clamped to the cap'));
    assert.ok(sweet.detail.includes('Experimental modeled risk'));

    const low = buildRaceDayVerdict({ acwr: 0.5, acwrZone: 'low', readinessPct: 50, injuryRisk: 0.1 });
    assert.equal(low.label, 'Below planning band');

    const danger = buildRaceDayVerdict({ acwr: 1.8, acwrZone: 'danger', readinessPct: 50, injuryRisk: 0.3 });
    assert.equal(danger.label, 'Above planning band');

    const noCap = buildRaceDayVerdict({ acwr: 1.0, acwrZone: 'sweet', readinessPct: 80, injuryRisk: 0.05 });
    assert.ok(!noCap.detail.includes('clamped'), 'no cap note without exceedance');
  });

  test('main.js RTP cards show over-cap days and rule-based regain wording', () => {
    assert.ok(MAIN_JS.includes('Days over personal cap'), 'RTP card over-cap row missing');
    assert.ok(MAIN_JS.includes('Regains 90% chronic load (ACWR <= 1.3)'), 'rule-based regain label missing');
    assert.ok(!MAIN_JS.includes('Safely regains'), 'clearance wording remains');
  });
});

// ============================================================
// Additional v24 fixes: print CSS, plan input step, version bump
// ============================================================

describe('v24 additional fixes and hygiene', () => {
  test('print CSS forces a white page on html and body', () => {
    const printBlock = STYLES_CSS.match(/@media print \{[\s\S]*?\n\}/);
    assert.ok(printBlock, 'print block missing');
    assert.ok(/html, body \{[^}]*background: #ffffff !important/.test(printBlock[0]),
      'print must force white html/body background');
  });

  test('plan day inputs use step 0.1 and synchronize on change', () => {
    assert.ok(MAIN_JS.includes('step="0.1"'), 'plan input step must be 0.1');
    assert.ok(!MAIN_JS.includes('step="10"'), 'old step=10 remains');
    const fn = MAIN_JS.match(/querySelectorAll\('\.plan-day-input'\)[\s\S]*?^  \}\);/m);
    assert.ok(fn && fn[0].includes("addEventListener('change'"), 'change sync listener missing');
  });

  test('sw.js cache is bumped to loadpulse-v31', () => {
    assert.ok(SW_JS.includes("const CACHE_NAME = 'loadpulse-v31'"), 'sw.js must use loadpulse-v31');
    assert.ok(!SW_JS.includes("'loadpulse-v23'"), 'sw.js must not reference loadpulse-v23');
  });

  test('version.js and package.json are 28.0.0 / v24', () => {
    assert.ok(VERSION_JS.includes("VERSION = '31.0.0'"));
    assert.ok(VERSION_JS.includes("VERSION_LABEL = 'v31'"));
    assert.ok(VERSION_JS.includes("CACHE_NAME = 'loadpulse-v31'"));
    assert.equal(JSON.parse(PACKAGE_JSON).version, '31.0.0');
  });

  test('changed source files contain no em dash or en dash', () => {
    for (const [name, content] of [
      ['js/main.js', MAIN_JS],
      ['js/engine/optimizer.js', readFileSync(join(ROOT, 'js/engine/optimizer.js'), 'utf8')],
      ['js/engine/triage.js', readFileSync(join(ROOT, 'js/engine/triage.js'), 'utf8')],
      ['js/engine/roster-triage.js', readFileSync(join(ROOT, 'js/engine/roster-triage.js'), 'utf8')],
      ['js/engine/injury-risk.js', readFileSync(join(ROOT, 'js/engine/injury-risk.js'), 'utf8')],
      ['js/engine/compare.js', COMPARE_JS],
      ['js/rtp.js', readFileSync(join(ROOT, 'js/rtp.js'), 'utf8')],
      ['js/taper.js', readFileSync(join(ROOT, 'js/taper.js'), 'utf8')],
      ['js/charts/charts.js', CHARTS_JS],
      ['js/ui/print-sheet.js', readFileSync(join(ROOT, 'js/ui/print-sheet.js'), 'utf8')],
      ['js/ui/demo.js', DEMO_JS],
      ['css/styles.css', STYLES_CSS],
      ['sw.js', SW_JS],
      ['js/version.js', VERSION_JS],
    ]) {
      assert.ok(!content.includes('\u2014'), `${name} contains an em dash`);
      assert.ok(!content.includes('\u2013'), `${name} contains an en dash`);
    }
  });

  test('source files contain no absolute user paths', () => {
    const forbidden = String.fromCharCode(47, 85, 115, 101, 114, 115, 47); // absolute user path prefix
    for (const [name, content] of [
      ['js/main.js', MAIN_JS],
      ['js/rtp.js', readFileSync(join(ROOT, 'js/rtp.js'), 'utf8')],
      ['js/taper.js', readFileSync(join(ROOT, 'js/taper.js'), 'utf8')],
    ]) {
      assert.ok(!content.includes(forbidden), `${name} contains an absolute user path`);
    }
  });
});

// ============================================================
// R2 polish: taper button labels match TAPER_STRATEGIES
// ============================================================

describe('v24 R2: taper button labels match TAPER_STRATEGIES', () => {
  test('index.html does not contain the stale "Exponential Taper" label', () => {
    assert.ok(!INDEX_HTML.includes('Exponential Taper'),
      'index.html must not contain "Exponential Taper"');
  });

  test('index.html taper buttons match TAPER_STRATEGIES labels', () => {
    for (const id of TAPER_STRATEGY_IDS) {
      const label = TAPER_STRATEGIES[id].label;
      const btnPattern = new RegExp(
        `data-strategy="${id}"[^>]*>${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<`,
      );
      assert.ok(btnPattern.test(INDEX_HTML),
        `index.html button for "${id}" must display "${label}"`);
    }
  });

  test('main.js syncs taper button labels from TAPER_STRATEGIES on init', () => {
    const sync = MAIN_JS.match(/TAPER_STRATEGIES\[btn\.getAttribute\('data-strategy'\)\]/);
    assert.ok(sync, 'main.js must sync button labels from TAPER_STRATEGIES');
  });
});
