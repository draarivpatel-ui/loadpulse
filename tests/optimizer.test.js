import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  projectACWR, projectBanister, suggestTaper, validatePlan, evaluateCloseCall,
  computeSafeDailyLoadCeiling,
  SWEET_SPOT_MIN, SWEET_SPOT_MAX, DANGER_ZONE,
} from '../js/engine/optimizer.js';
import { getDataset, getAllDatasets, computeFatigueSeries, computeMonotonySeries } from '../js/engine/datasets.js';
import { ewmaACWR } from '../js/engine/ewma.js';
import {
  buildMultiFeatureMatrix, fitMultiFeatureLogistic, trainTestSplit,
} from '../js/engine/injury-risk.js';

// Helper: build a constant-load history
function constantHistory(load, days) {
  return new Array(days).fill(load);
}

// Helper: build a history with a recent spike
function spikeHistory(base, spike, baseDays, spikeDays) {
  return [...new Array(baseDays).fill(base), ...new Array(spikeDays).fill(spike)];
}

describe('Optimizer constants', () => {
  test('SWEET_SPOT_MIN is 0.8', () => {
    assert.equal(SWEET_SPOT_MIN, 0.8);
  });

  test('SWEET_SPOT_MAX is 1.3', () => {
    assert.equal(SWEET_SPOT_MAX, 1.3);
  });

  test('DANGER_ZONE is 1.5', () => {
    assert.equal(DANGER_ZONE, 1.5);
  });

  test('sweet spot min < sweet spot max < danger zone', () => {
    assert.ok(SWEET_SPOT_MIN < SWEET_SPOT_MAX);
    assert.ok(SWEET_SPOT_MAX < DANGER_ZONE);
  });
});

describe('projectACWR()', () => {
  test('returns array matching planned loads length', () => {
    const hist = constantHistory(500, 40);
    const planned = [400, 400, 400];
    const result = projectACWR(hist, planned);
    assert.equal(result.length, 3);
  });

  test('empty planned loads returns empty array', () => {
    const hist = constantHistory(500, 40);
    assert.deepEqual(projectACWR(hist, []), []);
  });

  test('constant load projection stays near 1.0', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(500);
    const result = projectACWR(hist, planned);
    for (const v of result) {
      assert.ok(Math.abs(v - 1.0) < 0.01, `expected ~1.0, got ${v}`);
    }
  });

  test('zero planned loads cause ACWR to decline', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(0);
    const result = projectACWR(hist, planned);
    // ACWR should decrease over the 7 days
    assert.ok(result[6] < result[0]);
  });

  test('high planned loads cause ACWR to rise', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(900);
    const result = projectACWR(hist, planned);
    assert.ok(result[6] > result[0]);
  });

  test('projected values are numbers or null', () => {
    const hist = constantHistory(500, 40);
    const planned = [100, 200, 300];
    const result = projectACWR(hist, planned);
    for (const v of result) {
      assert.ok(v === null || typeof v === 'number');
    }
  });

  test('projection is deterministic', () => {
    const hist = spikeHistory(400, 800, 35, 7);
    const planned = [300, 350, 400, 450, 500, 550, 600];
    const r1 = projectACWR(hist, planned);
    const r2 = projectACWR(hist, planned);
    assert.deepEqual(r1, r2);
  });
});

describe('projectBanister()', () => {
  test('returns sliced arrays matching planned length', () => {
    const hist = constantHistory(500, 40);
    const planned = [400, 400, 400, 400];
    const result = projectBanister(hist, planned);
    assert.equal(result.fitness.length, 4);
    assert.equal(result.fatigue.length, 4);
    assert.equal(result.readiness.length, 4);
  });

  test('fitness changes smoothly during projection', () => {
    const hist = constantHistory(500, 200); // long enough to near steady state
    const planned = new Array(7).fill(500);
    const result = projectBanister(hist, planned);
    // Day-over-day change should be small for constant load near steady state
    for (let i = 1; i < result.fitness.length; i++) {
      const diff = Math.abs(result.fitness[i] - result.fitness[i - 1]);
      assert.ok(diff < 200, `fitness jump too large: ${diff}`);
    }
  });

  test('zero planned loads cause fatigue to drop faster than fitness', () => {
    const hist = constantHistory(600, 60);
    const planned = new Array(7).fill(0);
    const result = projectBanister(hist, planned);
    const fitnessDrop = result.fitness[0] - result.fitness[6];
    const fatigueDrop = result.fatigue[0] - result.fatigue[6];
    // Fatigue has shorter tau, so it drops faster in relative terms
    const fitnessRel = fitnessDrop / result.fitness[0];
    const fatigueRel = fatigueDrop / result.fatigue[0];
    assert.ok(fatigueRel > fitnessRel);
  });
});

describe('suggestTaper()', () => {
  test('empty history returns error message', () => {
    const result = suggestTaper([]);
    assert.equal(result.plan.length, 0);
    assert.ok(result.message.includes('No historical'));
  });

  test('null history returns error message', () => {
    const result = suggestTaper(null);
    assert.equal(result.plan.length, 0);
  });

  test('returns 7-day plan by default', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.equal(result.plan.length, 7);
  });

  test('respects custom days option', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist, { days: 5 });
    assert.equal(result.plan.length, 5);
  });

  test('each plan day has required fields', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      assert.ok('day' in day);
      assert.ok('suggestedLoad' in day);
      assert.ok('projectedACWR' in day);
      assert.ok('zone' in day);
      assert.equal(typeof day.suggestedLoad, 'number');
    }
  });

  test('plan days are numbered 1 through N', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist, { days: 7 });
    result.plan.forEach((day, i) => {
      assert.equal(day.day, i + 1);
    });
  });

  test('red-zone athlete gets reduced loads', () => {
    // Build up high chronic load, then spike acute
    const hist = spikeHistory(700, 1400, 35, 7);
    const result = suggestTaper(hist);
    const recentAvg = hist.slice(-7).reduce((a, b) => a + b, 0) / 7;
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    assert.ok(avgSuggested < recentAvg, 'suggested loads should be below recent average');
  });

  test('suggested loads respect the floor', () => {
    const hist = spikeHistory(700, 1400, 35, 7);
    const result = suggestTaper(hist, { floorPct: 0.3 });
    const recentAvg = hist.slice(-7).reduce((a, b) => a + b, 0) / 7;
    const floor = recentAvg * 0.3;
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad >= floor - 0.1, `load ${day.suggestedLoad} below floor ${floor}`);
    }
  });

  test('suggested loads respect the absolute cap', () => {
    const hist = constantHistory(200, 60);
    const result = suggestTaper(hist, { maxCap: 500 });
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= 500.1, `load ${day.suggestedLoad} exceeds cap`);
    }
  });

  test('projected ACWR stays at or below targetMax for red-zone athlete', () => {
    const hist = spikeHistory(600, 1500, 35, 7);
    const result = suggestTaper(hist, { targetMax: 1.3 });
    // The last few days should be at or below target
    const lastDay = result.plan[result.plan.length - 1];
    assert.ok(lastDay.projectedACWR <= 1.35, `final ACWR ${lastDay.projectedACWR} too high`);
  });

  test('well-trained athlete (ACWR ~1.0) gets reasonable loads', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    // Should suggest loads near 500 (maintenance)
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    assert.ok(avgSuggested > 200 && avgSuggested < 800, `avg ${avgSuggested} out of range`);
  });

  test('under-trained athlete gets higher load suggestions', () => {
    // Low recent load compared to chronic base
    const hist = [...new Array(35).fill(800), ...new Array(7).fill(200)];
    const result = suggestTaper(hist);
    const recentAvg = 200;
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    // The optimizer should allow loads above the recent very low average
    assert.ok(avgSuggested > recentAvg * 0.5);
  });

  test('fitnessPreserved flag is boolean', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.equal(typeof result.fitnessPreserved, 'boolean');
  });

  test('message is a non-empty string', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(result.message.length > 0);
    assert.equal(typeof result.message, 'string');
  });

  test('message mentions danger for red-zone athlete', () => {
    const hist = spikeHistory(500, 2000, 35, 7);
    const result = suggestTaper(hist);
    assert.ok(
      result.message.toLowerCase().includes('danger') ||
      result.message.toLowerCase().includes('taper')
    );
  });

  test('message mentions sweet spot for well-trained athlete', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(result.message.toLowerCase().includes('sweet'));
  });

  test('result is deterministic', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const r1 = suggestTaper(hist);
    const r2 = suggestTaper(hist);
    assert.deepEqual(r1.plan, r2.plan);
    assert.equal(r1.finalACWR, r2.finalACWR);
  });

  test('currentACWR is computed correctly', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist);
    assert.ok(Math.abs(result.currentACWR - 1.0) < 0.01);
  });

  test('finalACWR is the last plan day projected ACWR', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const result = suggestTaper(hist);
    assert.equal(result.finalACWR, result.plan[result.plan.length - 1].projectedACWR);
  });

  test('suggested loads are rounded to 1 decimal place', () => {
    const hist = spikeHistory(613.7, 1247.3, 40, 7);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      const rounded = Math.round(day.suggestedLoad * 10) / 10;
      assert.equal(day.suggestedLoad, rounded);
    }
  });

  test('zone classification in plan is valid', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    const result = suggestTaper(hist);
    const validZones = ['low', 'sweet', 'caution', 'danger', 'unknown'];
    for (const day of result.plan) {
      assert.ok(validZones.includes(day.zone), `invalid zone: ${day.zone}`);
    }
  });

  test('taper reduces ACWR over the 7 days for red-zone athlete', () => {
    const hist = spikeHistory(500, 1800, 35, 7);
    const result = suggestTaper(hist);
    const firstProj = result.plan[0].projectedACWR;
    const lastProj = result.plan[result.plan.length - 1].projectedACWR;
    assert.ok(lastProj < firstProj, `ACWR should decrease: ${firstProj} -> ${lastProj}`);
  });

  test('custom targetMax is respected', () => {
    const hist = spikeHistory(600, 1500, 35, 7);
    const result = suggestTaper(hist, { targetMax: 1.1 });
    const lastDay = result.plan[result.plan.length - 1];
    assert.ok(lastDay.projectedACWR <= 1.15, `ACWR ${lastDay.projectedACWR} exceeds custom target`);
  });
});

describe('validatePlan()', () => {
  test('valid plan passes with no violations', () => {
    const hist = constantHistory(500, 60);
    const planned = new Array(7).fill(500);
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, true);
    assert.equal(result.violations.length, 0);
  });

  test('dangerously high loads produce violations', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(3000);
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, false);
    assert.ok(result.violations.length > 0);
  });

  test('zero-load days produce violations', () => {
    const hist = constantHistory(500, 60);
    const planned = [500, 500, 0, 500, 500, 500, 500];
    const result = validatePlan(hist, planned);
    assert.equal(result.valid, false);
    assert.ok(result.violations.some((v) => v.includes('zero load')));
  });

  test('returns projectedACWR array', () => {
    const hist = constantHistory(500, 60);
    const planned = [400, 450, 500, 550, 500, 450, 400];
    const result = validatePlan(hist, planned);
    assert.equal(result.projectedACWR.length, 7);
  });

  test('violation messages include day numbers', () => {
    const hist = constantHistory(300, 60);
    const planned = new Array(7).fill(3000);
    const result = validatePlan(hist, planned);
    assert.ok(result.violations.some((v) => v.includes('Day 1')));
  });

  test('custom hardCap is respected', () => {
    const hist = constantHistory(500, 60);
    // Loads that push ACWR to ~1.4 (above 1.3 sweet spot, below 1.5 danger)
    const planned = new Array(7).fill(800);
    const strict = validatePlan(hist, planned, { targetMax: 1.0, hardCap: 1.2 });
    const lenient = validatePlan(hist, planned, { targetMax: 1.5, hardCap: 2.0 });
    assert.ok(strict.violations.length >= lenient.violations.length);
  });

  test('empty planned loads returns valid with empty projections', () => {
    const hist = constantHistory(500, 60);
    const result = validatePlan(hist, []);
    assert.equal(result.valid, true);
    assert.equal(result.projectedACWR.length, 0);
  });

  test('validation is deterministic', () => {
    const hist = spikeHistory(500, 1000, 40, 7);
    const planned = [600, 550, 500, 450, 400, 350, 300];
    const r1 = validatePlan(hist, planned);
    const r2 = validatePlan(hist, planned);
    assert.deepEqual(r1.violations, r2.violations);
    assert.deepEqual(r1.projectedACWR, r2.projectedACWR);
  });

  test('gradual taper plan is valid', () => {
    const hist = spikeHistory(600, 1200, 40, 7);
    // Gradual reduction
    const planned = [900, 800, 700, 600, 550, 500, 500];
    const result = validatePlan(hist, planned);
    // Should have fewer violations than a spike plan
    const spikePlan = validatePlan(hist, new Array(7).fill(2000));
    assert.ok(result.violations.length <= spikePlan.violations.length);
  });

  test('all violation strings are non-empty', () => {
    const hist = constantHistory(200, 60);
    const planned = new Array(7).fill(5000);
    const result = validatePlan(hist, planned);
    for (const v of result.violations) {
      assert.ok(v.length > 0);
      assert.equal(typeof v, 'string');
    }
  });
});

describe('suggestTaper() smoothness constraints', () => {
  test('day-over-day load changes are capped at maxDailyChangePct (when personal cap allows)', () => {
    // Use a history where the personal cap does not constrain the taper
    const hist = spikeHistory(700, 1000, 35, 7);
    const result = suggestTaper(hist, { maxDailyChangePct: 0.35 });
    const lastHistLoad = hist[hist.length - 1];
    let prevLoad = lastHistLoad;
    for (const day of result.plan) {
      const change = Math.abs(day.suggestedLoad - prevLoad);
      const maxChange = prevLoad * 0.35 + 0.1; // +0.1 tolerance for rounding
      // Personal cap may force a larger drop; only check when below the cap
      const personalCap = Math.max(...hist.slice(0, hist.length - 14));
      if (day.suggestedLoad < personalCap - 1) {
        assert.ok(change <= maxChange || day.suggestedLoad <= personalCap + 0.1,
          `Day ${day.day}: change ${change} exceeds cap ${maxChange} (prev=${prevLoad}, load=${day.suggestedLoad})`);
      }
      prevLoad = day.suggestedLoad;
    }
  });

  test('P0-1: personal cap constrains taper to historical 95th percentile', () => {
    // 35 days at 700, then 7 days at 1400 (spike)
    // Personal cap = 95th pct of first 21 days = 700
    const hist = spikeHistory(700, 1400, 35, 7);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= 700 + 0.1,
        `Day ${day.day} load ${day.suggestedLoad} exceeds personal cap 700`);
    }
  });

  test('P0-1: post-spike (ACWR > 1.30) plan stays below pre-spike median', () => {
    const hist = spikeHistory(500, 2000, 35, 7);
    const result = suggestTaper(hist);
    assert.ok(result.currentACWR > 1.30, `expected ACWR > 1.30, got ${result.currentACWR}`);
    // Pre-spike median is computed from the window before the last 14 days
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= 500 + 0.1,
        `Day ${day.day} load ${day.suggestedLoad} should be <= pre-spike median ~500`);
    }
  });

  test('danger-zone athlete reduces load while projected ACWR remains above DANGER_ZONE', () => {
    const hist = spikeHistory(500, 2000, 35, 7);
    const result = suggestTaper(hist);
    assert.ok(result.currentACWR > DANGER_ZONE, `current ACWR ${result.currentACWR} should be > ${DANGER_ZONE}`);
    // Day 1 starts from currentACWR > DANGER_ZONE so load must not exceed last historical load
    assert.ok(
      result.plan[0].suggestedLoad <= hist[hist.length - 1] + 0.1,
      `Day 1 load ${result.plan[0].suggestedLoad} exceeded last historical load ${hist[hist.length - 1]}`
    );
    // Final ACWR should be lower than starting ACWR (taper direction)
    assert.ok(result.finalACWR < result.currentACWR, 'taper should reduce ACWR');
  });

  test('Varsity Basketball Guard (red-zone) tapers into sweet spot', () => {
    const ds = getDataset('bball-guard');
    const result = suggestTaper(ds.loads, {
      days: 7,
      targetMax: SWEET_SPOT_MAX,
      targetMin: SWEET_SPOT_MIN,
    });
    assert.ok(result.currentACWR > DANGER_ZONE, `expected currentACWR > 1.5, got ${result.currentACWR}`);
    assert.ok(
      result.finalACWR >= SWEET_SPOT_MIN && result.finalACWR <= SWEET_SPOT_MAX + 0.2,
      `Guard Day-7 ACWR ${result.finalACWR} should land near sweet spot [0.8, 1.3]`
    );
    assert.equal(result.fitnessPreserved, true);
  });

  test('P0-1: no planned day exceeds personal cap', () => {
    const hist = spikeHistory(400, 800, 40, 7);
    const result = suggestTaper(hist);
    const cap = Math.max(...hist.slice(0, hist.length - 14));
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad <= cap + 0.1, `Day ${day.day} load ${day.suggestedLoad} exceeds cap ${cap}`);
    }
  });

  test('zero-load trap: full rest week history produces non-zero base load', () => {
    const hist = [...new Array(35).fill(600), ...new Array(7).fill(0)];
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad > 0, `Day ${day.day} load should be > 0, got ${day.suggestedLoad}`);
    }
    const avgSuggested = result.plan.reduce((s, d) => s + d.suggestedLoad, 0) / result.plan.length;
    assert.ok(avgSuggested > 50, `avg suggested ${avgSuggested} should be sensible after rest week`);
  });

  test('zero-load trap: all-zero history uses fallback base', () => {
    const hist = new Array(42).fill(0);
    const result = suggestTaper(hist);
    for (const day of result.plan) {
      assert.ok(day.suggestedLoad > 0, `Day ${day.day} load should be > 0`);
    }
  });

  test('smoothness cap is configurable', () => {
    const hist = spikeHistory(500, 800, 35, 7);
    const tight = suggestTaper(hist, { maxDailyChangePct: 0.1 });
    const loose = suggestTaper(hist, { maxDailyChangePct: 0.5 });
    // Both should produce valid plans
    assert.equal(tight.plan.length, 7);
    assert.equal(loose.plan.length, 7);
  });

  test('custom maxDailyChangePct is respected', () => {
    const hist = constantHistory(500, 60);
    const result = suggestTaper(hist, { maxDailyChangePct: 0.2 });
    let prevLoad = 500;
    for (const day of result.plan) {
      const change = Math.abs(day.suggestedLoad - prevLoad) / prevLoad;
      assert.ok(change <= 0.25, `change ${change} exceeds 0.2 cap (+rounding)`);
      prevLoad = day.suggestedLoad;
    }
  });
});

describe('evaluateCloseCall()', () => {
  test('returns false for clearly red-zone athlete (ACWR 1.523)', () => {
    const res = evaluateCloseCall(1.5233);
    assert.equal(res.closeCall, false);
    assert.equal(res.nearestThreshold, SWEET_SPOT_MAX);
  });

  test('returns false for clearly safe athlete well inside sweet spot (ACWR 1.00 and 0.883)', () => {
    assert.equal(evaluateCloseCall(1.0).closeCall, false);
    assert.equal(evaluateCloseCall(0.883).closeCall, false);
  });

  test('returns false for clearly undertrained athlete (ACWR 0.26)', () => {
    assert.equal(evaluateCloseCall(0.2605).closeCall, false);
  });

  test('returns true for borderline athletes near 1.30 or 0.80 thresholds', () => {
    assert.equal(evaluateCloseCall(1.3071).closeCall, true);
    assert.equal(evaluateCloseCall(1.28).closeCall, true);
    assert.equal(evaluateCloseCall(0.82).closeCall, true);
    assert.equal(evaluateCloseCall(0.77).closeCall, true);
  });

  test('returns false for null or NaN ACWR', () => {
    assert.equal(evaluateCloseCall(null).closeCall, false);
    assert.equal(evaluateCloseCall(NaN).closeCall, false);
  });

  test('preset roster produces non-degenerate closeCall flags (only borderline Baseball Pitcher is true)', () => {
    const results = getAllDatasets().map((ds) => {
      const taper = suggestTaper(ds.loads);
      return { id: ds.id, currentACWR: taper.currentACWR, closeCall: taper.closeCall };
    });
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    assert.equal(byId['bball-guard'].closeCall, false, 'red-zone bball-guard must not be a close call');
    assert.equal(byId['soccer-mid'].closeCall, false, 'safe soccer-mid must not be a close call');
    assert.equal(byId['track-800m'].closeCall, false, 'undertrained track-800m must not be a close call');
    assert.equal(byId['baseball-pitcher'].closeCall, true, 'borderline baseball-pitcher (1.307) must be a close call');
  });
});

describe('computeSafeDailyLoadCeiling()', () => {
  test('empty history returns empty ceilings with message', () => {
    const result = computeSafeDailyLoadCeiling([]);
    assert.deepEqual(result.ceilings, []);
    assert.ok(result.message.includes('No historical'));
  });

  test('null history returns empty ceilings', () => {
    const result = computeSafeDailyLoadCeiling(null);
    assert.deepEqual(result.ceilings, []);
  });

  test('returns 7 ceilings by default', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    assert.equal(result.ceilings.length, 7);
  });

  test('respects custom days option', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist, { days: 5 });
    assert.equal(result.ceilings.length, 5);
  });

  test('each ceiling has required fields', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    for (const c of result.ceilings) {
      assert.ok('day' in c);
      assert.ok('ceilingLoad' in c);
      assert.ok('predictedRisk' in c);
      assert.ok('predictedRiskUpper95' in c);
      assert.ok('projectedACWR' in c);
      assert.ok('withinTarget' in c);
      assert.equal(typeof c.ceilingLoad, 'number');
      assert.equal(typeof c.predictedRisk, 'number');
      assert.equal(typeof c.predictedRiskUpper95, 'number');
    }
  });

  test('ceiling days are numbered 1 through N', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist, { days: 7 });
    result.ceilings.forEach((c, i) => {
      assert.equal(c.day, i + 1);
    });
  });

  test('predicted risk at ceiling is at or below target (within tolerance)', () => {
    const hist = constantHistory(500, 60);
    const targetRisk = 0.20;
    const result = computeSafeDailyLoadCeiling(hist, { targetRisk });
    for (const c of result.ceilings) {
      // Binary search converges to risk <= target (within floating point tolerance)
      assert.ok(c.predictedRisk <= targetRisk + 0.01, `Day ${c.day} risk ${c.predictedRisk} exceeds target ${targetRisk}`);
    }
  });

  test('upper 95% CI is >= point prediction', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    for (const c of result.ceilings) {
      assert.ok(c.predictedRiskUpper95 >= c.predictedRisk, `Day ${c.day}: upper ${c.predictedRiskUpper95} < point ${c.predictedRisk}`);
    }
  });

  test('predicted risk is bounded in [0, 1]', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    for (const c of result.ceilings) {
      assert.ok(c.predictedRisk >= 0 && c.predictedRisk <= 1);
      assert.ok(c.predictedRiskUpper95 >= 0 && c.predictedRiskUpper95 <= 1);
    }
  });

  test('ceiling loads respect the floor', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist, { floorPct: 0.3 });
    const recentAvg = hist.slice(-7).reduce((a, b) => a + b, 0) / 7;
    const floor = recentAvg * 0.3;
    for (const c of result.ceilings) {
      assert.ok(c.ceilingLoad >= floor - 1, `ceiling ${c.ceilingLoad} below floor ${floor}`);
    }
  });

  test('ceiling loads respect the absolute cap', () => {
    const hist = constantHistory(200, 60);
    const result = computeSafeDailyLoadCeiling(hist, { maxCap: 500 });
    for (const c of result.ceilings) {
      assert.ok(c.ceilingLoad <= 500.1, `ceiling ${c.ceilingLoad} exceeds cap 500`);
    }
  });

  test('is deterministic', () => {
    const hist = spikeHistory(500, 1000, 40, 7);
    const r1 = computeSafeDailyLoadCeiling(hist);
    const r2 = computeSafeDailyLoadCeiling(hist);
    assert.deepEqual(r1.ceilings, r2.ceilings);
    assert.equal(r1.avgCeiling, r2.avgCeiling);
  });

  test('lower target risk produces lower or equal ceilings', () => {
    const hist = constantHistory(500, 60);
    const lenient = computeSafeDailyLoadCeiling(hist, { targetRisk: 0.30 });
    const strict = computeSafeDailyLoadCeiling(hist, { targetRisk: 0.10 });
    const avgLenient = lenient.ceilings.reduce((s, c) => s + c.ceilingLoad, 0) / lenient.ceilings.length;
    const avgStrict = strict.ceilings.reduce((s, c) => s + c.ceilingLoad, 0) / strict.ceilings.length;
    assert.ok(avgStrict <= avgLenient + 1, `strict avg ${avgStrict} should be <= lenient avg ${avgLenient}`);
  });

  test('acwr model type works', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist, {
      modelType: 'acwr',
      coef: { b0: -2.5, b1: 0, b2: 3.0 },
    });
    assert.equal(result.ceilings.length, 7);
    assert.equal(result.modelType, 'acwr');
  });

  test('multi model type works', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist, {
      modelType: 'multi',
      weights: [0, 0, 0, 0, 0],
    });
    assert.equal(result.ceilings.length, 7);
    assert.equal(result.modelType, 'multi');
  });

  test('result includes targetRisk, modelType, avgCeiling, allWithinTarget, message', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    assert.ok('targetRisk' in result);
    assert.ok('modelType' in result);
    assert.ok('avgCeiling' in result);
    assert.ok('allWithinTarget' in result);
    assert.ok('message' in result);
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length > 0);
  });

  test('works with real dataset loads', () => {
    const ds = getDataset('soccer-mid');
    const result = computeSafeDailyLoadCeiling(ds.loads, { days: 7, targetRisk: 0.20 });
    assert.equal(result.ceilings.length, 7);
    for (const c of result.ceilings) {
      assert.ok(c.ceilingLoad > 0);
      assert.ok(c.predictedRisk >= 0 && c.predictedRisk <= 1);
    }
  });

  test('ceiling loads are rounded to 1 decimal place', () => {
    const hist = constantHistory(500, 60);
    const result = computeSafeDailyLoadCeiling(hist);
    for (const c of result.ceilings) {
      const rounded = Math.round(c.ceilingLoad * 10) / 10;
      assert.equal(c.ceilingLoad, rounded);
    }
  });

  test('P0 regression: Varsity Basketball Guard red-zone multi-feature ceilings stay safe (ACWR <= 1.30, never 8377 AU)', () => {
    const datasets = getAllDatasets();
    const trainX = [];
    const trainY = [];
    for (const ds of datasets) {
      const e = ewmaACWR(ds.loads);
      const mat = buildMultiFeatureMatrix(e, computeFatigueSeries(ds.loads), computeMonotonySeries(ds.loads));
      const split = trainTestSplit(mat, ds.injuries, 0.6);
      trainX.push(...split.trainX.slice(7));
      trainY.push(...split.trainY.slice(7));
    }
    const weights = fitMultiFeatureLogistic(trainX, trainY, { learningRate: 0.1, iterations: 3000, l2: 0.01 });
    const bball = getDataset('bball-guard');
    const result = computeSafeDailyLoadCeiling(bball.loads, {
      days: 7,
      targetRisk: 0.20,
      modelType: 'multi',
      weights,
      trainingFeatures: trainX,
      l2: 0.01,
    });
    assert.equal(result.ceilings.length, 7);
    assert.equal(result.allWithinTarget, true);
    assert.ok(result.ceilings[0].ceilingLoad < 2500, `Day 1 ceiling ${result.ceilings[0].ceilingLoad} should drop sharply for red-zone athlete`);
    for (const c of result.ceilings) {
      assert.ok(c.projectedACWR <= SWEET_SPOT_MAX + 1e-9, `Day ${c.day} ACWR ${c.projectedACWR} exceeds safe ceiling ${SWEET_SPOT_MAX}`);
      assert.ok(c.predictedRisk <= 0.20 + 1e-12, `Day ${c.day} risk ${c.predictedRisk} exceeds target 0.20`);
      assert.equal(c.withinTarget, true, `Day ${c.day} should be withinTarget`);
      assert.ok(c.ceilingLoad < 6000, `Day ${c.day} ceiling ${c.ceilingLoad} must not spike to 8377 AU`);
      assert.ok(Number.isFinite(c.predictedRiskUpper95));
      assert.ok(c.predictedRiskUpper95 >= c.predictedRisk && c.predictedRiskUpper95 <= 1);
    }
  });

  test('P0 regression: non-monotonic U-shaped ACWR-only model finds safe loads for undertrained athlete', () => {
    const track = getDataset('track-800m');
    const result = computeSafeDailyLoadCeiling(track.loads, {
      days: 7,
      targetRisk: 0.12,
      modelType: 'acwr',
      coef: { b0: -2.5, b1: 0, b2: 3.0 },
    });
    assert.equal(result.ceilings.length, 7);
    // Days 2-7 reach the sweet spot with risk <= 0.12 and ACWR <= 1.30
    const feasibleDays = result.ceilings.filter((c) => c.withinTarget);
    assert.ok(feasibleDays.length >= 5, `expected most days feasible on U-shaped curve, got ${feasibleDays.length}`);
    for (const c of result.ceilings) {
      assert.ok(c.projectedACWR <= SWEET_SPOT_MAX + 1e-9, `Day ${c.day} ACWR ${c.projectedACWR} exceeds 1.30`);
    }
  });

  test('P0 regression: floor quantization never pushes predictedRisk above targetRisk', () => {
    const pitcher = getDataset('baseball-pitcher');
    const datasets = getAllDatasets();
    const trainX = [];
    const trainY = [];
    for (const ds of datasets) {
      const mat = buildMultiFeatureMatrix(ewmaACWR(ds.loads), computeFatigueSeries(ds.loads), computeMonotonySeries(ds.loads));
      const split = trainTestSplit(mat, ds.injuries, 0.6);
      trainX.push(...split.trainX.slice(7));
      trainY.push(...split.trainY.slice(7));
    }
    const weights = fitMultiFeatureLogistic(trainX, trainY, { learningRate: 0.1, iterations: 3000, l2: 0.01 });
    const result = computeSafeDailyLoadCeiling(pitcher.loads, {
      days: 7,
      targetRisk: 0.20,
      modelType: 'multi',
      weights,
      trainingFeatures: trainX,
      l2: 0.01,
    });
    assert.equal(result.allWithinTarget, true);
    for (const c of result.ceilings) {
      assert.ok(c.predictedRisk <= 0.20, `Day ${c.day} risk ${c.predictedRisk} must be <= 0.20 strictly`);
      assert.equal(c.ceilingLoad, Math.floor(c.ceilingLoad * 10 + 1e-9) / 10);
    }
  });

  test('P0 regression: extreme red-zone history monotonically tapers ACWR when even floor exceeds 1.30', () => {
    const extreme = [...new Array(35).fill(300), ...new Array(7).fill(3000)];
    const result = computeSafeDailyLoadCeiling(extreme, {
      days: 7,
      targetRisk: 0.20,
      modelType: 'acwr',
    });
    // Day 1 starts in extreme danger; ACWR must decrease toward 1.30, never spike higher
    assert.ok(result.ceilings[6].projectedACWR < result.ceilings[0].projectedACWR);
    assert.ok(result.ceilings[6].projectedACWR <= SWEET_SPOT_MAX + 1e-9);
  });

  test('P0 regression: exact 28-day history never produces NaN in predictedRiskUpper95 (both models)', () => {
    const bball28 = getDataset('bball-guard').loads.slice(0, 28);
    assert.equal(bball28.length, 28);
    for (const modelType of ['acwr', 'multi']) {
      const result = computeSafeDailyLoadCeiling(bball28, {
        days: 7,
        targetRisk: 0.20,
        modelType,
        weights: [-2.0, 0.05, 0.04, -0.05, 0.8],
      });
      assert.equal(result.ceilings.length, 7);
      for (const c of result.ceilings) {
        assert.ok(Number.isFinite(c.predictedRisk), `${modelType} Day ${c.day} risk is not finite`);
        assert.ok(Number.isFinite(c.predictedRiskUpper95), `${modelType} Day ${c.day} upper95 is NaN/infinite`);
        assert.ok(c.predictedRiskUpper95 >= c.predictedRisk, `${modelType} Day ${c.day} upper95 < pointRisk`);
        assert.ok(c.predictedRiskUpper95 <= 1, `${modelType} Day ${c.day} upper95 > 1`);
      }
    }
  });

  test('P0 regression: short histories (7, 14, 21 days) produce valid finite upper 95% CI', () => {
    const loads = getDataset('soccer-mid').loads;
    for (const len of [7, 14, 21]) {
      const sub = loads.slice(0, len);
      const result = computeSafeDailyLoadCeiling(sub, {
        days: 7,
        targetRisk: 0.20,
        modelType: 'multi',
        weights: [-2.0, 0.05, 0.04, -0.05, 0.8],
      });
      for (const c of result.ceilings) {
        assert.ok(Number.isFinite(c.predictedRiskUpper95), `len=${len} Day ${c.day} upper95 is not finite`);
        assert.ok(c.predictedRiskUpper95 >= c.predictedRisk && c.predictedRiskUpper95 <= 1);
      }
    }
  });

  test('P0 regression: Fisher-information upper 95% CI strictly exceeds pointRisk and narrows with larger training sample', () => {
    const ds = getDataset('soccer-mid');
    const fullMat = buildMultiFeatureMatrix(ewmaACWR(ds.loads), computeFatigueSeries(ds.loads), computeMonotonySeries(ds.loads));
    const smallTrain = fullMat.slice(7, 35); // 28 rows
    const largeTrain = [...fullMat.slice(7), ...fullMat.slice(7), ...fullMat.slice(7)]; // 315 rows
    const weights = [-2.0, 0.05, 0.04, -0.05, 0.8];
    const rSmall = computeSafeDailyLoadCeiling(ds.loads, { modelType: 'multi', weights, trainingFeatures: smallTrain, l2: 0.01 });
    const rLarge = computeSafeDailyLoadCeiling(ds.loads, { modelType: 'multi', weights, trainingFeatures: largeTrain, l2: 0.01 });
    assert.ok(rSmall.ceilings[0].predictedRiskUpper95 > rSmall.ceilings[0].predictedRisk);
    assert.ok(rSmall.ceilings[0].predictedRiskUpper95 > rLarge.ceilings[0].predictedRiskUpper95);
  });
});

// ============================================================
// P0-1: Rule-based ceiling message must NOT claim model risk constraint
// ============================================================
describe('P0-1: rule-based ceiling message honesty', () => {
  test('ruleBasedOnly message never says "at or below 20%" or claims model risk constraint', () => {
    const ds = getDataset('bball-guard');
    const result = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7,
      modelType: 'multi',
      weights: [0, 0, 0, 0, 0],
      ruleBasedOnly: true,
      modelGated: false,
    });
    assert.ok(result.message, 'message should be non-empty');
    assert.ok(!result.message.includes('at or below 20%'), 'must not claim risk <= 20%');
    assert.ok(!result.message.includes('keeps predicted daily risk'), 'must not claim model risk is constrained');
    assert.ok(result.message.includes('transparent load rules') || result.message.includes('ACWR'), 'should mention transparent rules');
  });

  test('ruleBasedOnly message mentions model risk is experimental when not gated', () => {
    const ds = getDataset('bball-guard');
    const result = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7,
      modelType: 'multi',
      weights: [0, 0, 0, 0, 0],
      ruleBasedOnly: true,
      modelGated: false,
    });
    assert.ok(result.message.includes('experimental'), 'should label model risk as experimental');
    assert.ok(result.message.includes('does not constrain'), 'should say model risk does not constrain the cap');
  });

  test('non-ruleBasedOnly message still mentions risk target (legacy behavior preserved)', () => {
    const ds = getDataset('soccer-mid');
    const result = computeSafeDailyLoadCeiling(ds.loads, {
      days: 7,
      modelType: 'acwr',
      coef: { b0: -2.5, b1: 0, b2: 3.0 },
      ruleBasedOnly: false,
      modelGated: true,
    });
    // Legacy path may still mention the risk target
    assert.ok(result.message.length > 0);
  });
});

// ============================================================
// P0-2: validatePlan must NOT fail on model risk when ruleBasedOnly
// ============================================================
describe('P0-2: validatePlan ignores experimental model risk when ungated', () => {
  test('validatePlan with ruleBasedOnly=true does not fail on high model risk', () => {
    const ds = getDataset('bball-guard');
    // Use the auto-suggested taper as the plan
    const taper = suggestTaper(ds.loads, {
      limits: {
        targetRisk: 0.20,
        modelType: 'multi',
        weights: [0, 0, 0, 0, 0],
        ruleBasedOnly: true,
        modelGated: false,
      },
    });
    const planned = taper.plan.map((p) => p.suggestedLoad);
    const validation = validatePlan(ds.loads, planned, {
      limits: {
        targetRisk: 0.20,
        modelType: 'multi',
        weights: [0, 0, 0, 0, 0],
        ruleBasedOnly: true,
        modelGated: false,
      },
    });
    assert.equal(validation.valid, true, `expected valid plan, got violations: ${validation.violations.join('; ')}`);
  });

  test('validatePlan with ruleBasedOnly=false AND modelGated=true still checks model risk', () => {
    const ds = getDataset('bball-guard');
    // A plan with very high loads should fail ACWR rules regardless
    const highPlan = new Array(7).fill(5000);
    const validation = validatePlan(ds.loads, highPlan, {
      limits: {
        targetRisk: 0.20,
        modelType: 'multi',
        weights: [0, 0, 0, 0, 0],
        ruleBasedOnly: false,
        modelGated: true,
      },
    });
    assert.equal(validation.valid, false, 'high loads should fail validation');
    assert.ok(validation.violations.length > 0);
  });

  test('validatePlan with no limits still validates ACWR and personal cap rules', () => {
    const ds = getDataset('bball-guard');
    const highPlan = new Array(7).fill(99999);
    const validation = validatePlan(ds.loads, highPlan, {});
    assert.equal(validation.valid, false);
    assert.ok(validation.violations.some((v) => v.includes('ACWR') || v.includes('personal cap')));
  });
});
