import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TAPER_HORIZONS, DEFAULT_HORIZON, TAPER_STRATEGIES, TAPER_STRATEGY_IDS,
  ACWR_SAFE_MIN, ACWR_SAFE_MAX, TAPER_DISCLOSURE,
  computeBaselineLoad, generateTaperLoads, computeTaperProjection,
  computeAllStrategies, buildRaceDayVerdict,
} from '../js/taper.js';
import { ewma, ewmaACWR, acwrZone, LAMBDA_ACUTE, LAMBDA_CHRONIC } from '../js/engine/ewma.js';
import { banister, readinessPercentile } from '../js/engine/banister.js';
import { injuryRisk } from '../js/engine/injury-risk.js';
import { getAllDatasets } from '../js/engine/datasets.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SW_JS = readFileSync(join(ROOT, 'sw.js'), 'utf8');
const VERSION_JS = readFileSync(join(ROOT, 'js/version.js'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'index.html'), 'utf8');
const MAIN_JS = readFileSync(join(ROOT, 'js/main.js'), 'utf8');
const TAPER_CHART_JS = readFileSync(join(ROOT, 'js/charts/taper-chart.js'), 'utf8');
const STYLES_CSS = readFileSync(join(ROOT, 'css/styles.css'), 'utf8');

// Standard test history: 28 days of constant load
const CONST_LOADS = new Array(28).fill(500);
// Varied history
const VARIED_LOADS = [300, 450, 200, 500, 350, 400, 250, 600, 300, 450,
  200, 500, 350, 400, 250, 600, 300, 450, 200, 500,
  350, 400, 250, 600, 300, 450, 200, 500];
// Zero-load athlete
const ZERO_LOADS = new Array(28).fill(0);

// ============================================================
// Constants and strategy definitions
// ============================================================

describe('taper: constants and strategy definitions', () => {
  test('TAPER_HORIZONS is [7, 10, 14]', () => {
    assert.deepEqual(TAPER_HORIZONS, [7, 10, 14]);
  });

  test('DEFAULT_HORIZON is 14', () => {
    assert.equal(DEFAULT_HORIZON, 14);
  });

  test('three strategies are defined', () => {
    assert.equal(TAPER_STRATEGY_IDS.length, 3);
    assert.deepEqual(TAPER_STRATEGY_IDS, ['keep', 'exponential', 'step']);
  });

  test('each strategy has id, label, shortLabel, description', () => {
    for (const id of TAPER_STRATEGY_IDS) {
      const s = TAPER_STRATEGIES[id];
      assert.equal(s.id, id);
      assert.ok(typeof s.label === 'string' && s.label.length > 0);
      assert.ok(typeof s.shortLabel === 'string' && s.shortLabel.length > 0);
      assert.ok(typeof s.description === 'string' && s.description.length > 0);
    }
  });

  test('strategy labels match spec', () => {
    assert.equal(TAPER_STRATEGIES.keep.label, 'Keep Current Load');
    assert.equal(TAPER_STRATEGIES.exponential.label, 'Linear Taper (40% final-day cut)');
    assert.equal(TAPER_STRATEGIES.step.label, 'Step Taper (35% final-day cut)');
  });

  test('ACWR safe zone constants match engine', () => {
    assert.equal(ACWR_SAFE_MIN, 0.8);
    assert.equal(ACWR_SAFE_MAX, 1.3);
  });

  test('TAPER_DISCLOSURE mentions individual variation and honest 74-runner context', () => {
    assert.ok(TAPER_DISCLOSURE.includes('Individual tapering response varies'));
    assert.ok(TAPER_DISCLOSURE.includes('74 real competitive runners'));
    assert.ok(TAPER_DISCLOSURE.includes('not medical clearance'));
    // v24: the disclosure must not claim the 74 runners calibrate the simulator
    assert.ok(!TAPER_DISCLOSURE.includes('calibrated on 74'));
    assert.ok(TAPER_DISCLOSURE.includes('do not calibrate this simulator'));
  });

  test('TAPER_DISCLOSURE contains no em dash or en dash', () => {
    assert.ok(!TAPER_DISCLOSURE.includes('\u2014'));
    assert.ok(!TAPER_DISCLOSURE.includes('\u2013'));
  });
});

// ============================================================
// computeBaselineLoad
// ============================================================

describe('taper: computeBaselineLoad', () => {
  test('constant load returns that load', () => {
    assert.equal(computeBaselineLoad(CONST_LOADS), 500);
  });

  test('uses last 7 days only', () => {
    const loads = [...new Array(21).fill(100), ...new Array(7).fill(700)];
    assert.equal(computeBaselineLoad(loads), 700);
  });

  test('falls back to all history when fewer than 7 days', () => {
    assert.equal(computeBaselineLoad([100, 200, 300]), 200);
  });

  test('empty array returns 0', () => {
    assert.equal(computeBaselineLoad([]), 0);
  });

  test('non-array returns 0', () => {
    assert.equal(computeBaselineLoad(null), 0);
    assert.equal(computeBaselineLoad(undefined), 0);
  });

  test('zero loads return 0', () => {
    assert.equal(computeBaselineLoad(ZERO_LOADS), 0);
  });
});

// ============================================================
// generateTaperLoads
// ============================================================

describe('taper: generateTaperLoads', () => {
  test('keep strategy returns constant baseline', () => {
    const loads = generateTaperLoads(CONST_LOADS, 'keep', 14);
    assert.equal(loads.length, 14);
    for (const l of loads) assert.equal(l, 500);
  });

  test('exponential strategy starts at baseline and ends at 60%', () => {
    const loads = generateTaperLoads(CONST_LOADS, 'exponential', 14);
    assert.equal(loads.length, 14);
    assert.equal(loads[0], 500); // t=0: baseline
    assert.equal(loads[13], 300); // t=1: 500 * 0.6 = 300 (40% reduction)
  });

  test('exponential strategy decreases monotonically', () => {
    const loads = generateTaperLoads(CONST_LOADS, 'exponential', 14);
    for (let i = 1; i < loads.length; i++) {
      assert.ok(loads[i] <= loads[i - 1], `day ${i} should be <= day ${i - 1}`);
    }
  });

  test('step strategy holds baseline first half then drops to 65%', () => {
    const loads = generateTaperLoads(CONST_LOADS, 'step', 14);
    assert.equal(loads.length, 14);
    // First half (days 0-6, t < 0.5): baseline
    for (let i = 0; i < 7; i++) assert.equal(loads[i], 500);
    // Second half (days 7-13, t >= 0.5): 65% = 325
    for (let i = 7; i < 14; i++) assert.equal(loads[i], 325);
  });

  test('step strategy at horizon 7', () => {
    const loads = generateTaperLoads(CONST_LOADS, 'step', 7);
    assert.equal(loads.length, 7);
    // t values: 0, 1/6, 2/6, 3/6, 4/6, 5/6, 1
    // t < 0.5: days 0,1,2 (t=0, 0.167, 0.333)
    // t >= 0.5: days 3,4,5,6 (t=0.5, 0.667, 0.833, 1.0)
    assert.equal(loads[0], 500);
    assert.equal(loads[1], 500);
    assert.equal(loads[2], 500);
    assert.equal(loads[3], 325);
    assert.equal(loads[6], 325);
  });

  test('horizon 10 produces 10 days', () => {
    for (const strategy of TAPER_STRATEGY_IDS) {
      const loads = generateTaperLoads(CONST_LOADS, strategy, 10);
      assert.equal(loads.length, 10);
    }
  });

  test('zero-load athlete produces zero planned loads', () => {
    for (const strategy of TAPER_STRATEGY_IDS) {
      const loads = generateTaperLoads(ZERO_LOADS, strategy, 14);
      for (const l of loads) assert.equal(l, 0);
    }
  });

  test('unknown strategy throws', () => {
    assert.throws(() => generateTaperLoads(CONST_LOADS, 'invalid', 14), /Unknown taper strategy/);
  });

  test('all loads are non-negative', () => {
    for (const strategy of TAPER_STRATEGY_IDS) {
      const loads = generateTaperLoads(VARIED_LOADS, strategy, 14);
      for (const l of loads) assert.ok(l >= 0);
    }
  });

  test('loads are rounded to 1 decimal place', () => {
    const loads = generateTaperLoads(VARIED_LOADS, 'exponential', 14);
    for (const l of loads) {
      assert.equal(l, Math.round(l * 10) / 10);
    }
  });

  test('determinism: same inputs produce identical outputs', () => {
    for (const strategy of TAPER_STRATEGY_IDS) {
      const a = generateTaperLoads(VARIED_LOADS, strategy, 14);
      const b = generateTaperLoads(VARIED_LOADS, strategy, 14);
      assert.deepEqual(a, b);
    }
  });
});

// ============================================================
// computeTaperProjection
// ============================================================

describe('taper: computeTaperProjection', () => {
  test('returns correct structure', () => {
    const p = computeTaperProjection(CONST_LOADS, 'keep', 14);
    assert.equal(p.strategyId, 'keep');
    assert.equal(p.horizonDays, 14);
    assert.equal(p.days.length, 14);
    assert.ok(p.raceDay);
    assert.ok(p.verdict);
    assert.ok(p.summary);
    assert.ok(Array.isArray(p.plannedLoads));
    assert.equal(p.plannedLoads.length, 14);
  });

  test('each day has all required fields', () => {
    const p = computeTaperProjection(CONST_LOADS, 'exponential', 10);
    for (const d of p.days) {
      assert.ok(typeof d.day === 'number');
      assert.ok(typeof d.plannedLoad === 'number');
      assert.ok(typeof d.acuteLoad === 'number');
      assert.ok(typeof d.chronicLoad === 'number');
      assert.ok(d.acwr === null || typeof d.acwr === 'number');
      assert.ok(typeof d.acwrZone === 'string');
      assert.ok(typeof d.fitness === 'number');
      assert.ok(typeof d.fatigue === 'number');
      assert.ok(typeof d.readiness === 'number');
      assert.ok(typeof d.readinessPct === 'number');
      assert.ok(d.injuryRisk === null || typeof d.injuryRisk === 'number');
    }
  });

  test('invalid horizon throws', () => {
    assert.throws(() => computeTaperProjection(CONST_LOADS, 'keep', 5), /Horizon must be/);
    assert.throws(() => computeTaperProjection(CONST_LOADS, 'keep', 0), /Horizon must be/);
    assert.throws(() => computeTaperProjection(CONST_LOADS, 'keep', 21), /Horizon must be/);
  });

  test('invalid strategy throws', () => {
    assert.throws(() => computeTaperProjection(CONST_LOADS, 'invalid', 14), /Unknown strategy/);
  });

  test('determinism: same inputs produce identical outputs', () => {
    const a = computeTaperProjection(VARIED_LOADS, 'exponential', 14);
    const b = computeTaperProjection(VARIED_LOADS, 'exponential', 14);
    assert.deepEqual(a.plannedLoads, b.plannedLoads);
    assert.deepEqual(a.days, b.days);
    assert.deepEqual(a.summary, b.summary);
  });

  test('acute load drops monotonically for exponential taper', () => {
    const p = computeTaperProjection(CONST_LOADS, 'exponential', 14);
    for (let i = 1; i < p.days.length; i++) {
      assert.ok(
        p.days[i].acuteLoad <= p.days[i - 1].acuteLoad + 1e-10,
        `acute load day ${i} (${p.days[i].acuteLoad}) should be <= day ${i - 1} (${p.days[i - 1].acuteLoad})`
      );
    }
  });

  test('acute load drops for step taper in second half', () => {
    const p = computeTaperProjection(CONST_LOADS, 'step', 14);
    // After the step down (day 7+), acute load should decrease
    for (let i = 8; i < p.days.length; i++) {
      assert.ok(
        p.days[i].acuteLoad <= p.days[i - 1].acuteLoad + 1e-10,
        `acute load day ${i} should be <= day ${i - 1} after step`
      );
    }
  });

  test('chronic fitness is retained better with taper than without', () => {
    // Use a high-load history so taper has a visible effect
    const highLoads = new Array(28).fill(800);
    const keep = computeTaperProjection(highLoads, 'keep', 14);
    const exp = computeTaperProjection(highLoads, 'exponential', 14);
    // Exponential taper should preserve more fitness relative to fatigue
    // (lower fatigue accumulation means fitness-fatigue balance improves)
    assert.ok(exp.raceDay.fitness <= keep.raceDay.fitness + 1e-10);
    assert.ok(exp.raceDay.fatigue < keep.raceDay.fatigue);
  });

  test('ACWR values match direct ewmaACWR computation', () => {
    const hist = VARIED_LOADS;
    const p = computeTaperProjection(hist, 'keep', 7);
    const allLoads = [...hist, ...p.plannedLoads];
    const directAcwr = ewmaACWR(allLoads);
    const histLen = hist.length;
    for (let i = 0; i < 7; i++) {
      const expected = directAcwr[histLen + i];
      const actual = p.days[i].acwr;
      if (expected === null) {
        assert.equal(actual, null);
      } else {
        assert.ok(Math.abs(actual - expected) < 1e-10);
      }
    }
  });

  test('acute load matches direct ewma computation', () => {
    const hist = VARIED_LOADS;
    const p = computeTaperProjection(hist, 'step', 10);
    const allLoads = [...hist, ...p.plannedLoads];
    const directAcute = ewma(allLoads, LAMBDA_ACUTE);
    const histLen = hist.length;
    for (let i = 0; i < 10; i++) {
      assert.ok(Math.abs(p.days[i].acuteLoad - directAcute[histLen + i]) < 1e-10);
    }
  });

  test('chronic load matches direct ewma computation', () => {
    const hist = VARIED_LOADS;
    const p = computeTaperProjection(hist, 'exponential', 14);
    const allLoads = [...hist, ...p.plannedLoads];
    const directChronic = ewma(allLoads, LAMBDA_CHRONIC);
    const histLen = hist.length;
    for (let i = 0; i < 14; i++) {
      assert.ok(Math.abs(p.days[i].chronicLoad - directChronic[histLen + i]) < 1e-10);
    }
  });

  test('fitness matches direct banister computation', () => {
    const hist = VARIED_LOADS;
    const p = computeTaperProjection(hist, 'keep', 7);
    const allLoads = [...hist, ...p.plannedLoads];
    const directBan = banister(allLoads);
    const histLen = hist.length;
    for (let i = 0; i < 7; i++) {
      assert.ok(Math.abs(p.days[i].fitness - directBan.fitness[histLen + i]) < 1e-10);
      assert.ok(Math.abs(p.days[i].fatigue - directBan.fatigue[histLen + i]) < 1e-10);
    }
  });

  test('injury risk matches direct injuryRisk computation', () => {
    const hist = VARIED_LOADS;
    const p = computeTaperProjection(hist, 'keep', 7);
    for (const d of p.days) {
      if (d.acwr !== null) {
        const expected = injuryRisk(d.acwr);
        assert.ok(Math.abs(d.injuryRisk - expected) < 1e-10);
      }
    }
  });

  test('zero-load athlete produces null ACWR and zero loads', () => {
    const p = computeTaperProjection(ZERO_LOADS, 'keep', 14);
    for (const d of p.days) {
      assert.equal(d.plannedLoad, 0);
      assert.equal(d.acwr, null);
      assert.equal(d.acwrZone, 'unknown');
      assert.equal(d.injuryRisk, null);
    }
    assert.equal(p.verdict.zone, 'unknown');
    assert.equal(p.verdict.label, 'No reading');
  });

  test('summary.fitnessRetentionPct is computed correctly', () => {
    const p = computeTaperProjection(CONST_LOADS, 'keep', 14);
    const histLen = CONST_LOADS.length;
    const allLoads = [...CONST_LOADS, ...p.plannedLoads];
    const ban = banister(allLoads);
    const lastHistFitness = ban.fitness[histLen - 1];
    const expected = lastHistFitness > 0
      ? (p.raceDay.fitness / lastHistFitness) * 100
      : 100;
    assert.ok(Math.abs(p.summary.fitnessRetentionPct - expected) < 1e-10);
  });

  test('summary.loadReductionPct is 0 for keep strategy', () => {
    const p = computeTaperProjection(CONST_LOADS, 'keep', 14);
    assert.ok(Math.abs(p.summary.loadReductionPct) < 1e-10);
  });

  test('summary.loadReductionPct is ~40 for exponential at race day', () => {
    const p = computeTaperProjection(CONST_LOADS, 'exponential', 14);
    assert.ok(Math.abs(p.summary.loadReductionPct - 40) < 0.1);
  });

  test('summary.loadReductionPct is ~35 for step at race day', () => {
    const p = computeTaperProjection(CONST_LOADS, 'step', 14);
    assert.ok(Math.abs(p.summary.loadReductionPct - 35) < 0.1);
  });

  test('all horizons produce correct day counts', () => {
    for (const h of TAPER_HORIZONS) {
      const p = computeTaperProjection(CONST_LOADS, 'keep', h);
      assert.equal(p.days.length, h);
      assert.equal(p.plannedLoads.length, h);
      assert.equal(p.raceDay.day, h);
    }
  });
});

// ============================================================
// computeAllStrategies
// ============================================================

describe('taper: computeAllStrategies', () => {
  test('returns all three strategies', () => {
    const all = computeAllStrategies(CONST_LOADS, 14);
    assert.equal(Object.keys(all).length, 3);
    for (const id of TAPER_STRATEGY_IDS) {
      assert.ok(all[id]);
      assert.equal(all[id].strategyId, id);
    }
  });

  test('each strategy has independent projections', () => {
    const all = computeAllStrategies(CONST_LOADS, 14);
    // keep should have higher race-day load than exponential
    assert.ok(all.keep.raceDay.plannedLoad > all.exponential.raceDay.plannedLoad);
    assert.ok(all.keep.raceDay.plannedLoad > all.step.raceDay.plannedLoad);
  });

  test('determinism across calls', () => {
    const a = computeAllStrategies(VARIED_LOADS, 10);
    const b = computeAllStrategies(VARIED_LOADS, 10);
    for (const id of TAPER_STRATEGY_IDS) {
      assert.deepEqual(a[id].days, b[id].days);
    }
  });
});

// ============================================================
// buildRaceDayVerdict
// ============================================================

describe('taper: buildRaceDayVerdict', () => {
  test('null ACWR returns unknown verdict', () => {
    const v = buildRaceDayVerdict({ acwr: null, acwrZone: 'unknown', readinessPct: 50, injuryRisk: null });
    assert.equal(v.zone, 'unknown');
    assert.equal(v.label, 'No reading');
    assert.equal(v.tone, 'unknown');
  });

  test('sweet zone with high readiness returns within planning band', () => {
    const v = buildRaceDayVerdict({ acwr: 1.0, acwrZone: 'sweet', readinessPct: 80, injuryRisk: 0.05 });
    assert.equal(v.label, 'Within planning band');
    assert.equal(v.tone, 'sweet');
    assert.ok(v.detail.includes('0.8-1.3'));
  });

  test('sweet zone with low readiness returns conditioning maintained', () => {
    const v = buildRaceDayVerdict({ acwr: 1.0, acwrZone: 'sweet', readinessPct: 30, injuryRisk: 0.05 });
    assert.equal(v.label, 'Conditioning maintained');
    assert.equal(v.tone, 'caution');
  });

  test('low zone returns below planning band', () => {
    const v = buildRaceDayVerdict({ acwr: 0.5, acwrZone: 'low', readinessPct: 50, injuryRisk: 0.10 });
    assert.equal(v.label, 'Below planning band');
    assert.equal(v.tone, 'low');
  });

  test('caution zone returns elevated fatigue', () => {
    const v = buildRaceDayVerdict({ acwr: 1.4, acwrZone: 'caution', readinessPct: 50, injuryRisk: 0.15 });
    assert.equal(v.label, 'Elevated fatigue');
    assert.equal(v.tone, 'caution');
  });

  test('danger zone returns above planning band', () => {
    const v = buildRaceDayVerdict({ acwr: 1.8, acwrZone: 'danger', readinessPct: 50, injuryRisk: 0.30 });
    assert.equal(v.label, 'Above planning band');
    assert.equal(v.tone, 'danger');
  });

  test('null input returns unknown', () => {
    const v = buildRaceDayVerdict(null);
    assert.equal(v.zone, 'unknown');
  });
});

// ============================================================
// Monotonic acute-load drop vs chronic fitness retention
// ============================================================

describe('taper: monotonic acute-load drop vs chronic fitness retention', () => {
  const highLoads = new Array(28).fill(800);

  test('exponential: acute load drops every day', () => {
    const p = computeTaperProjection(highLoads, 'exponential', 14);
    for (let i = 1; i < p.days.length; i++) {
      assert.ok(p.days[i].acuteLoad < p.days[i - 1].acuteLoad);
    }
  });

  test('exponential: chronic load drops slower than acute (fitness retained)', () => {
    const p = computeTaperProjection(highLoads, 'exponential', 14);
    const acuteDrop = p.days[0].acuteLoad - p.days[13].acuteLoad;
    const chronicDrop = p.days[0].chronicLoad - p.days[13].chronicLoad;
    // Acute (lambda=0.25) responds faster than chronic (lambda~0.069)
    assert.ok(acuteDrop > chronicDrop);
  });

  test('step: acute load is flat then drops', () => {
    const p = computeTaperProjection(highLoads, 'step', 14);
    // First half: roughly flat (small EWMA adjustments)
    // After step (day 7+): clear drop
    assert.ok(p.days[13].acuteLoad < p.days[6].acuteLoad);
  });

  test('keep: acute load stays near baseline', () => {
    const p = computeTaperProjection(highLoads, 'keep', 14);
    // With constant load, acute EWMA converges to the constant
    const lastAcute = p.days[13].acuteLoad;
    assert.ok(Math.abs(lastAcute - 800) < 50); // close to baseline
  });

  test('taper reduces race-day fatigue vs keep', () => {
    const keep = computeTaperProjection(highLoads, 'keep', 14);
    const exp = computeTaperProjection(highLoads, 'exponential', 14);
    const step = computeTaperProjection(highLoads, 'step', 14);
    assert.ok(exp.raceDay.fatigue < keep.raceDay.fatigue);
    assert.ok(step.raceDay.fatigue < keep.raceDay.fatigue);
  });

  test('taper improves race-day readiness vs keep for overloaded athlete', () => {
    const keep = computeTaperProjection(highLoads, 'keep', 14);
    const exp = computeTaperProjection(highLoads, 'exponential', 14);
    // Lower fatigue means higher readiness (base + fitness - fatigue)
    assert.ok(exp.raceDay.readiness > keep.raceDay.readiness);
  });
});

// ============================================================
// Horizon edge cases
// ============================================================

describe('taper: horizon edge cases', () => {
  test('horizon 7 with zero-load athlete', () => {
    const p = computeTaperProjection(ZERO_LOADS, 'keep', 7);
    assert.equal(p.days.length, 7);
    assert.equal(p.verdict.zone, 'unknown');
  });

  test('horizon 10 with zero-load athlete', () => {
    const p = computeTaperProjection(ZERO_LOADS, 'exponential', 10);
    assert.equal(p.days.length, 10);
    assert.equal(p.verdict.zone, 'unknown');
  });

  test('horizon 14 with zero-load athlete', () => {
    const p = computeTaperProjection(ZERO_LOADS, 'step', 14);
    assert.equal(p.days.length, 14);
    assert.equal(p.verdict.zone, 'unknown');
  });

  test('horizon 7 with single-day history', () => {
    const p = computeTaperProjection([500], 'keep', 7);
    assert.equal(p.days.length, 7);
    assert.equal(p.baselineLoad, 500);
  });

  test('horizon 14 with empty history', () => {
    const p = computeTaperProjection([], 'keep', 14);
    assert.equal(p.days.length, 14);
    assert.equal(p.baselineLoad, 0);
    for (const d of p.days) {
      assert.equal(d.plannedLoad, 0);
    }
  });

  test('horizon 7 exponential: first day is baseline, last is 60%', () => {
    const p = computeTaperProjection(CONST_LOADS, 'exponential', 7);
    assert.equal(p.days[0].plannedLoad, 500);
    assert.equal(p.days[6].plannedLoad, 300);
  });

  test('horizon 10 step: correct split point', () => {
    const p = computeTaperProjection(CONST_LOADS, 'step', 10);
    // t values: 0, 1/9, 2/9, 3/9, 4/9, 5/9, 6/9, 7/9, 8/9, 1
    // t < 0.5: days 0-4 (t=0, 0.111, 0.222, 0.333, 0.444)
    // t >= 0.5: days 5-9 (t=0.556, 0.667, 0.778, 0.889, 1.0)
    assert.equal(p.days[0].plannedLoad, 500);
    assert.equal(p.days[4].plannedLoad, 500);
    assert.equal(p.days[5].plannedLoad, 325);
    assert.equal(p.days[9].plannedLoad, 325);
  });
});

// ============================================================
// Safe-DOM SVG construction
// ============================================================

describe('taper: safe-DOM SVG construction', () => {
  test('taper-chart.js uses createElementNS, not innerHTML with dynamic data', () => {
    assert.ok(TAPER_CHART_JS.includes('createElementNS'));
    // Should use replaceChildren for clearing, not innerHTML = ''
    assert.ok(TAPER_CHART_JS.includes('replaceChildren'));
    // No innerHTML assignments with template literals or dynamic content
    const innerhtmlMatches = TAPER_CHART_JS.match(/innerHTML\s*=[^=]/g);
    assert.ok(!innerhtmlMatches, 'taper-chart.js must not assign innerHTML');
  });

  test('taper-chart.js uses textContent for text, not innerHTML', () => {
    assert.ok(TAPER_CHART_JS.includes('textContent'));
  });

  test('main.js renderTaperSimulator uses safe DOM (replaceChildren, createElement, textContent)', () => {
    const start = MAIN_JS.indexOf('function renderTaperSimulator');
    const end = MAIN_JS.indexOf('function renderOptimizerPlan');
    assert.ok(start > 0, 'renderTaperSimulator not found in main.js');
    const body = MAIN_JS.slice(start, end > start ? end : start + 5000);
    assert.ok(body.includes('replaceChildren'), 'must use replaceChildren');
    assert.ok(body.includes('createElement'), 'must use createElement');
    assert.ok(body.includes('textContent'), 'must use textContent');
    assert.ok(!body.includes('innerHTML'), 'renderTaperSimulator must not use innerHTML');
  });

  test('taper-chart.js contains no em dash or en dash', () => {
    assert.ok(!TAPER_CHART_JS.includes('\u2014'));
    assert.ok(!TAPER_CHART_JS.includes('\u2013'));
  });

  test('taper.js contains no em dash or en dash', () => {
    const content = readFileSync(join(ROOT, 'js/taper.js'), 'utf8');
    assert.ok(!content.includes('\u2014'));
    assert.ok(!content.includes('\u2013'));
  });

  test('taper.js uses no unseeded Math.random', () => {
    const content = readFileSync(join(ROOT, 'js/taper.js'), 'utf8');
    assert.ok(!content.includes('Math.random'));
  });

  test('taper-chart.js uses no unseeded Math.random', () => {
    assert.ok(!TAPER_CHART_JS.includes('Math.random'));
  });
});

// ============================================================
// Service worker v19 parity
// ============================================================

describe('taper: loadpulse-v34 SW parity', () => {
  test('sw.js cache name is loadpulse-v34', () => {
    assert.ok(SW_JS.includes("'loadpulse-v34'"));
    assert.ok(!SW_JS.includes("'loadpulse-v20'"));
  });

  test('sw.js precaches js/taper.js', () => {
    assert.ok(SW_JS.includes("'js/taper.js'"));
  });

  test('sw.js precaches js/charts/taper-chart.js', () => {
    assert.ok(SW_JS.includes("'js/charts/taper-chart.js'"));
  });

  test('version.js exports v33 constants', () => {
    assert.ok(VERSION_JS.includes("'33.0.0'"));
    assert.ok(VERSION_JS.includes("'v33'"));
    assert.ok(VERSION_JS.includes("'loadpulse-v34'"));
  });

  test('package.json version is 33.0.0', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.version, '33.0.0');
  });
});

// ============================================================
// index.html wiring
// ============================================================

describe('taper: index.html wiring', () => {
  test('taper simulator card exists in optimizer panel', () => {
    assert.ok(INDEX_HTML.includes('id="taper-sim-card"'));
  });

  test('horizon select exists with 7/10/14 options', () => {
    assert.ok(INDEX_HTML.includes('id="taper-horizon"'));
    assert.ok(INDEX_HTML.includes('value="7"'));
    assert.ok(INDEX_HTML.includes('value="10"'));
    assert.ok(INDEX_HTML.includes('value="14"'));
  });

  test('three strategy buttons exist', () => {
    assert.ok(INDEX_HTML.includes('data-strategy="keep"'));
    assert.ok(INDEX_HTML.includes('data-strategy="exponential"'));
    assert.ok(INDEX_HTML.includes('data-strategy="step"'));
  });

  test('strategy buttons have role=tab and aria-selected', () => {
    const matches = INDEX_HTML.match(/taper-strategy-btn[^>]*role="tab"/g);
    assert.ok(matches && matches.length === 3);
  });

  test('chart container exists', () => {
    assert.ok(INDEX_HTML.includes('id="taper-chart"'));
  });

  test('verdict container exists with aria-live', () => {
    assert.ok(INDEX_HTML.includes('id="taper-verdict"'));
    assert.ok(INDEX_HTML.includes('aria-live="polite"'));
  });

  test('comparison container exists', () => {
    assert.ok(INDEX_HTML.includes('id="taper-comparison"'));
  });

  test('disclosure element exists', () => {
    assert.ok(INDEX_HTML.includes('id="taper-disclosure"'));
  });

  test('index.html has no em dash or en dash in taper section', () => {
    const m = INDEX_HTML.match(/<div class="card" id="taper-sim-card">[\s\S]*?<\/div>\s*<\/section>/);
    assert.ok(m, 'taper card not found');
    assert.ok(!m[0].includes('\u2014'));
    assert.ok(!m[0].includes('\u2013'));
  });
});

// ============================================================
// CSS accessibility
// ============================================================

describe('taper: CSS accessibility', () => {
  test('strategy buttons have min-height 44px', () => {
    assert.ok(STYLES_CSS.includes('.taper-strategy-btn'));
    const m = STYLES_CSS.match(/\.taper-strategy-btn\s*\{[^}]*min-height:\s*44px/);
    assert.ok(m, 'taper-strategy-btn must have min-height: 44px');
  });

  test('strategy tabs stack vertically on mobile', () => {
    const mobileBlock = STYLES_CSS.match(/@media \(max-width: 768px\)\s*\{[\s\S]*?\n\}/);
    assert.ok(mobileBlock);
    assert.ok(mobileBlock[0].includes('.taper-strategy-tabs'));
    assert.ok(mobileBlock[0].includes('flex-direction: column'));
  });

  test('taper chart svg scrolls on mobile like other charts', () => {
    const mobileBlock = STYLES_CSS.match(/@media \(max-width: 768px\)\s*\{[\s\S]*?\n\}/);
    assert.ok(mobileBlock);
    assert.ok(mobileBlock[0].includes('#taper-chart svg'));
  });

  test('taper-verdict has zone-specific color classes', () => {
    for (const zone of ['sweet', 'caution', 'danger', 'low', 'unknown']) {
      assert.ok(STYLES_CSS.includes(`.taper-verdict.${zone}`), `missing .taper-verdict.${zone}`);
    }
  });

  test('taper-row-active highlight exists', () => {
    assert.ok(STYLES_CSS.includes('.taper-row-active'));
  });

  test('styles.css has no em dash or en dash in taper section', () => {
    const m = STYLES_CSS.match(/\/\* -+ v18: Pre-Race Taper[\s\S]*?\/\* -+ Upload/);
    assert.ok(m, 'taper CSS section not found');
    assert.ok(!m[0].includes('\u2014'));
    assert.ok(!m[0].includes('\u2013'));
  });
});

// ============================================================
// main.js wiring
// ============================================================

describe('taper: main.js wiring', () => {
  test('main.js imports from ./taper.js', () => {
    assert.ok(MAIN_JS.includes("from './taper.js'"));
  });

  test('main.js imports renderTaperChart from ./charts/taper-chart.js', () => {
    assert.ok(MAIN_JS.includes("from './charts/taper-chart.js'"));
  });

  test('main.js has taperHorizon and taperStrategy in state', () => {
    assert.ok(MAIN_JS.includes('taperHorizon'));
    assert.ok(MAIN_JS.includes('taperStrategy'));
  });

  test('main.js renderOptimizerPanel calls renderTaperSimulator', () => {
    const start = MAIN_JS.indexOf('function renderOptimizerPanel');
    const end = MAIN_JS.indexOf('function renderTaperSimulator');
    assert.ok(start > 0 && end > start);
    const body = MAIN_JS.slice(start, end);
    assert.ok(body.includes('renderTaperSimulator()'));
  });

  test('main.js wires taper-horizon change listener', () => {
    assert.ok(MAIN_JS.includes("$('taper-horizon')"));
  });

  test('main.js wires taper-strategy-btn click listeners', () => {
    assert.ok(MAIN_JS.includes('.taper-strategy-btn'));
  });

  test('main.js has no em dash or en dash in taper code', () => {
    const start = MAIN_JS.indexOf('v18: Pre-Race Taper');
    const end = MAIN_JS.indexOf('function renderOptimizerPlan');
    assert.ok(start > 0);
    const body = MAIN_JS.slice(start, end > start ? end : start + 5000);
    assert.ok(!body.includes('\u2014'));
    assert.ok(!body.includes('\u2013'));
  });
});

// ============================================================
// Integration with real dataset
// ============================================================

describe('taper: integration with real preset datasets', () => {
  const datasets = getAllDatasets();

  test('all preset athletes produce valid projections for all strategies and horizons', () => {
    for (const ds of datasets) {
      for (const h of TAPER_HORIZONS) {
        const all = computeAllStrategies(ds.loads, h);
        for (const id of TAPER_STRATEGY_IDS) {
          const p = all[id];
          assert.equal(p.days.length, h);
          assert.ok(p.verdict);
          assert.ok(p.verdict.label.length > 0);
          assert.ok(p.summary);
          assert.ok(Number.isFinite(p.summary.fitnessRetentionPct));
        }
      }
    }
  });

  test('projections are deterministic across dataset regenerations', () => {
    const ds1 = getAllDatasets()[0];
    const ds2 = getAllDatasets()[0];
    const p1 = computeTaperProjection(ds1.loads, 'exponential', 14);
    const p2 = computeTaperProjection(ds2.loads, 'exponential', 14);
    assert.deepEqual(p1.days, p2.days);
  });

  test('red-zone athlete (basketball guard) benefits from taper', () => {
    const guard = datasets.find((d) => d.id === 'bball-guard');
    assert.ok(guard);
    const keep = computeTaperProjection(guard.loads, 'keep', 14);
    const exp = computeTaperProjection(guard.loads, 'exponential', 14);
    // The guard ends in a red-zone pattern; taper should reduce race-day ACWR
    assert.ok(exp.raceDay.acwr < keep.raceDay.acwr);
  });
});
